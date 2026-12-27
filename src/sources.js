// The DEXes Nodal can route through (27 Dec 2026). Which of them are switched on is read from NodalRouter itself, so a
// source the multisig adds or turns off appears or disappears here without a site update.
import { Contract, ZeroAddress, encodeBytes32String } from "ethers";

const env = (typeof import.meta !== "undefined" && import.meta.env) || {};
// Each DEX's factory is where its pools, and so its tokens, are found. hide: pool numbers that aren't shown (Reef's is the
// BDAG/CTEST test pool; it still routes by address). lockers: contracts that hold locked LP.
export const DEXES = [
  { key: "reef", name: "Reef", factory: env.VITE_REEF_FACTORY || "0x9603042044b6B1A1637c508F731ba01219142239", hide: new Set([1]) },
  { key: "dagx", name: "DAGX", factory: env.VITE_DAGX_FACTORY || "0xb354FAC22A95D67B345F2Dd74b4acA23339434D6", hide: new Set(), lockers: ["0x5Fd8f82a1Fc1fA061471F31c7Afeb2e111Fd0a98"] },
];
const ROUTER_ABI = ["function allSourceIds() view returns (bytes32[])", "function sources(bytes32) view returns (address router, string name, bool active)"];
const FACTORY_ABI = ["function getPair(address,address) view returns (address)"];
const low = (a) => String(a).toLowerCase();

// ethers reports a node's own error ("busy", "rate limited") as CALL_EXCEPTION too, so look for a real revert.
export const isRevert = (e) => {
  if (!e || e.code !== "CALL_EXCEPTION") return false;
  const m = e.info && e.info.error && e.info.error.message;
  return m === undefined || m === null || /revert|invalid opcode/i.test(m);
};

/** The known DEXes that are active on the router: [{ key, name, factory, … }]. Always at least Reef. */
export async function activeDexes(ro, routerAddress) {
  const r = new Contract(routerAddress, ROUTER_ABI, ro);
  const ids = new Set((await r.allSourceIds()).map(low));
  const known = DEXES.map((d) => ({ d, id: encodeBytes32String(d.key) })).filter((x) => ids.has(low(x.id)));
  const on = await Promise.all(known.map((x) => r.sources(x.id).then((s) => s.active)));
  const list = known.filter((_, i) => on[i]).map((x) => x.d);
  return list.length ? list : [DEXES[0]];
}

/** Every path worth quoting: on each DEX the direct pool, or two pools through wrapped BDAG. [] = no route anywhere. */
export async function findPaths(ro, dexes, from, to, wbdag) {
  if (low(from) === low(to)) return [];
  const viaOk = low(from) !== low(wbdag) && low(to) !== low(wbdag);
  const found = await Promise.all(dexes.map(async (d) => {
    const f = new Contract(d.factory, FACTORY_ABI, ro);
    const [direct, a, b] = await Promise.all([f.getPair(from, to), viaOk ? f.getPair(from, wbdag) : ZeroAddress, viaOk ? f.getPair(wbdag, to) : ZeroAddress]);
    // Both are quoted when both exist: a small direct pool can pay less than two deep ones.
    return [direct !== ZeroAddress && [from, to], a !== ZeroAddress && b !== ZeroAddress && [from, wbdag, to]].filter(Boolean);
  }));
  const seen = new Set();
  return found.flat().filter((p) => !seen.has(p.length) && seen.add(p.length)).sort((x, y) => x.length - y.length);
}

/**
 * Asks the router to quote every source on every path. Returns each source's best route, best first:
 * [{ id, path, gross, fee, net }]. If quoting all at once fails (one DEX misbehaving can do that), they're asked one by one.
 */
export async function quoteRoutes(router, amountIn, paths) {
  const rows = (await Promise.all(paths.map(async (path) => {
    let r;
    try {
      r = await router.quoteAll(amountIn, path);
    } catch (e) {
      const ids = await router.allSourceIds();
      const one = await Promise.all(ids.map((id) => router.quote(id, amountIn, path).catch(() => null)));
      if (one.every((x) => !x)) throw e;
      r = [ids, one.map((x) => (x ? x[0] : 0n)), one.map((x) => (x ? x[1] : 0n)), one.map((x) => (x ? x[2] : 0n))];
    }
    return [...r[0]].map((id, i) => ({ id, path, gross: r[1][i], fee: r[2][i], net: r[3][i] }));
  }))).flat().filter((x) => x.net > 0n);
  const best = new Map();
  for (const x of rows) { const b = best.get(x.id); if (!b || x.net > b.net) best.set(x.id, x); }
  return [...best.values()].sort((x, y) => (y.net > x.net ? 1 : y.net < x.net ? -1 : 0));
}
