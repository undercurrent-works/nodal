// Pre-sign token check, the same checks Reef runs before its swap button (reefdex.fyi, index.html):
// verified code or made by The Kitchen, admin powers, transfer tax, LP lock, and whether several
// independent BlockDAG nodes agree on the pool's state. Read live; nothing is stored.
// A "bad" finding makes Nodal's swap button ask for a second tap, the same way high price impact does.
import { Contract, Interface, ZeroAddress } from "ethers";
import { isRevert } from "./sources.js";

const REEF_PAIR_API = "https://reefdex.fyi/api/v1/pairs/"; // CORS open; 404 = no BDAG pool on Reef
const EXPLORER_API = "https://explorer.east.bdag-us.org/api/v2";
// The chain has two explorers, and a contract is often verified on only one of them.
const EXPLORER_2_API = "https://explorer.bdagexplorer.com/api/evm/address/";

const KITCHEN_FACTORIES = [
  { addr: "0xF30f5E4f46AcAE803815B82CfEC5CD8Fc77eF394", name: "The Kitchen v2" },
  { addr: "0x0E331686ee029EfafFC3a5cFda0ee3c7006F8A98", name: "The Kitchen v1" },
];
// Standard ERC-20 functions any holder can call on their own tokens, matched by full signature. A function that
// reuses a standard name with other inputs (say burn(address,uint256), which could burn anyone's tokens) counts as
// an admin power instead of being waved through by its name.
const STD_SIGS = new Set(["approve(address,uint256)", "transfer(address,uint256)", "transferFrom(address,address,uint256)",
  "increaseAllowance(address,uint256)", "decreaseAllowance(address,uint256)", "permit(address,address,uint256,uint256,uint8,bytes32,bytes32)",
  "burn(uint256)", "burnFrom(address,uint256)", "delegate(address)", "delegateBySig(address,uint256,uint256,uint8,bytes32,bytes32)"]);
const STD_NAMES = new Set([...STD_SIGS].map((s) => s.slice(0, s.indexOf("("))));
// Ownership plumbing (OpenZeppelin Ownable): moving or giving up ownership isn't a power over holders by itself.
const OWNERSHIP_SIGS = new Set(["transferOwnership(address)", "renounceOwnership()"]);
// Tokens whose extra functions were read by hand (Reef's own launches), with what was found.
const REVIEWED = { "0xd95c548b144682f4ef49728944505d8506861b1b": "COOKED: setPool and openPool can only be called by its launch curve, once each (checked by hand)" };
// Names that usually let someone change the rules. Broad on purpose: any setter, role, upgrade or freeze-type function.
const RISKY = /^_?(mint|pause|unpause|freeze|unfreeze|blacklist|blocklist|block|unblock|ban|bot|set|update|change|enable|disable|add|remove|exclude|include|grant|revoke|upgrade|diamondCut|rescue|withdraw|clawback|seize|confiscate|wipe|destroy|recover|sweep|transfer|airdrop|openTrading|lock|unlock|burn)/i;
// Signs of control that a renounced owner() doesn't remove: access roles, a pending owner, upgrade or diamond controls.
const ADMIN_CONTROL = /^(grantRole|revokeRole|getRoleAdmin|DEFAULT_ADMIN_ROLE|pendingOwner|acceptOwnership|upgradeTo|upgradeToAndCall|proxiableUUID|changeAdmin|setImplementation|diamondCut)$/;
const fnSig = (x) => `${x.name}(${(x.inputs || []).map((i) => i.type).join(",")})`;
// Where a proxy keeps the address of its real code: the standard slots (EIP-1967, its beacon and EIP-1822) and
// OpenZeppelin's older one, which Circle's own tokens still use. A value in any of them means an upgradeable proxy.
const PROXY_SLOTS = ["0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc", "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50",
  "0xc5f16f0fcc639fa48a6947836d9850f504798523bf8c9a3a87d5876cf622bcf7", "0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3"];
// What a contract's own code says about the code it runs. null: it has its own transfer(), or never hands its calls to
// other code. Otherwise it's a proxy: { to } when the address is written into its code and nothing is looked up, so it can
// never change (every shape of minimal clone too), or {} when it has to look the address up somewhere.
function proxyOf(code) {
  let h = (code || "0x").slice(2).toLowerCase();
  if (h.includes("a9059cbb")) return null; // transfer(address,uint256)
  const clone = h.length < 1000 && /73([0-9a-f]{40})5af4/.exec(h); // PUSH20 address, GAS, DELEGATECALL
  if (clone) return { to: "0x" + clone[1] };
  const tail = parseInt(h.slice(-4), 16) * 2 + 4; // the compiler's note at the end is data, not code
  if (tail < h.length && /^a[1-4]/.test(h.slice(-tail))) h = h.slice(0, -tail);
  let hands = false, looks = false;
  const at = new Set();
  for (let i = 0; i < h.length;) {
    const op = parseInt(h.substr(i, 2), 16), n = op >= 0x60 && op <= 0x7f ? (op - 0x5f) * 2 : 0, v = h.substr(i + 2, n);
    i += 2 + n;
    if (op === 0xf4) hands = true; // DELEGATECALL
    if ([0x54, 0x5c, 0xf1, 0xf2, 0xfa].includes(op)) looks = true; // reads storage, or asks another contract
    if (/^(0{24})?[0-9a-f]{40}$/.test(v) && !/f{40}$/.test(v) && BigInt("0x" + v) > 2n ** 80n) at.add(v.slice(-40));
  }
  return !hands ? null : !looks && at.size === 1 ? { to: "0x" + [...at][0] } : {};
}
// true = its code can be replaced, false = it can't, "hidden" = a proxy whose real code we can't find, null = a node didn't
// answer. implementation(addr) returns the address the token says it runs, or null.
export async function proxyState(a, getCode, getSlot, implementation) {
  const [code, ...vals] = await Promise.all([getCode(a), ...PROXY_SLOTS.map((sl) => getSlot(a, sl))]);
  if (!code || vals.some((v) => !v)) return null;
  const own = proxyOf(code);
  if (own && own.to) return false;
  if (vals.some((v) => BigInt(v) !== 0n)) return true;
  if (!own) return false;
  const to = await implementation(a).catch(() => null);
  return to && BigInt(to) !== 0n ? true : "hidden";
}
// abi: verified ABI; owner / pendingOwner: addresses read from the chain or null; proxy: true, false, or null (couldn't read);
// token: the token's address, for the hand-reviewed list.
// Returns [state, text] lines. Wording says only what was checked: a clean result is "none found", not "none exist".
export function adminLines(abi, owner, pendingOwner, proxy, burnSet, token) {
  const lines = [];
  const fns = (abi || []).filter((x) => x.type === "function");
  if (proxy === true) lines.push(["warn", "Upgradeable contract: whoever controls the upgrade can change its code"]);
  else if (proxy === null) lines.push(["na", "Upgradeable or not: couldn't check"]);
  else if (proxy === "hidden") lines.push(["bad", "Proxy with hidden code: it runs another contract's code that can't be found, so nobody can check what it does"]);
  if (!fns.length) { lines.push(["na", "Admin powers: the verified code lists no functions, so they couldn't be checked"]); return lines; }
  const extra = fns.filter((x) => x.stateMutability !== "view" && x.stateMutability !== "pure" && !STD_SIGS.has(fnSig(x)) && !OWNERSHIP_SIGS.has(fnSig(x)));
  const risky = [...new Set(extra.filter((x) => (STD_NAMES.has(x.name) || RISKY.test(x.name)) && !/^renounce/i.test(x.name)).map((x) => x.name))];
  const control = [...new Set(fns.filter((x) => ADMIN_CONTROL.test(x.name)).map((x) => x.name))];
  const isBurn = (a) => !!a && burnSet.has(a.toLowerCase());
  const renounced = isBurn(owner) && !(pendingOwner && !isBurn(pendingOwner));
  const list = (a, n) => a.slice(0, n).join(", ") + (a.length > n ? "…" : "");
  const reviewed = token && REVIEWED[String(token).toLowerCase()];
  if (reviewed && !control.length && proxy === false) lines.push(["ok", reviewed]);
  else if (!risky.length) lines.push(["ok", extra.length ? "No mint, pause, blocklist, fee or other admin functions found" : "Plain token: only standard ERC-20 functions found"]);
  else if (renounced && !control.length) lines.push(["ok", `Owner renounced: owner-only functions (${list(risky, 3)}) can't be used. Functions anyone can call aren't covered by this check`]);
  else if (control.length) lines.push(["warn", `Admin roles or upgrade controls (${list(control, 3)}): someone may still change the rules${renounced ? ", even with owner renounced" : ""}`]);
  else lines.push(["warn", `${owner ? "Owner can call" : "Admin functions, check who can call them"}: ${list(risky, 4)}`]);
  return lines;
}
const BURN_ADDRS = new Set(["0x0000000000000000000000000000000000000000", "0x000000000000000000000000000000000000dead"]);
const TAX_GETTERS = ["taxFee", "_taxFee", "buyTax", "sellTax", "_buyTax", "_sellTax", "buyFee", "sellFee", "transferTax",
  "transferFee", "totalFees", "buyTotalFees", "sellTotalFees", "_liquidityFee", "liquidityFee", "marketingFee", "taxRate", "feePercent",
  "buyFeeBps", "sellFeeBps", "feeBps", "taxBps", "buyTaxBps", "sellTaxBps", "transferFeeBps", "transferTaxBps"];
// Reef's own token and its launches, checked by hand (same list as Reef).
const TAX_IFACE = new Interface(TAX_GETTERS.map((n) => `function ${n}() view returns (uint256)`));
const NO_TAX = new Set(["0xb7a1e198767bf0fd4c1c3805b9757369e1c3f416", "0x17aee3eeda0d12e3a6a9a6078d028b88f9c91752", "0xd95c548b144682f4ef49728944505d8506861b1b"]);

const getJsonT = (u, ms = 8000) =>
  fetch(u, { signal: AbortSignal.timeout(ms) }).then((r) => (r.ok ? r.json() : r.status === 404 ? null : Promise.reject(new Error("HTTP " + r.status))));

async function nodeCall(url, method, params) {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(6000) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message || "rpc error");
  return j.result;
}

// Each node reports the hash of the same recent block and the pool's reserves at it. Up to three that answer are compared.
export async function nodesAgree(pair, urls) {
  const heads = await Promise.all(urls.map((u) => nodeCall(u, "eth_blockNumber", []).then((h) => ({ u, h: parseInt(h, 16) })).catch(() => null)));
  const live = heads.filter(Boolean);
  if (live.length < 2) return null;
  const target = Math.max(...live.map((x) => x.h)) - 5;
  const at = "0x" + target.toString(16);
  const views = await Promise.all(
    live.filter((x) => x.h >= target).map(async ({ u }) => {
      try {
        const [b, r] = await Promise.all([nodeCall(u, "eth_getBlockByNumber", [at, false]), nodeCall(u, "eth_call", [{ to: pair, data: "0x0902f1ac" }, at])]);
        return b && b.hash && r ? b.hash + ":" + r.slice(0, 130) : null;
      } catch {
        return null;
      }
    })
  );
  const got = views.filter(Boolean).slice(0, 3);
  if (got.length < 2) return null;
  const counts = {};
  for (const v of got) counts[v] = (counts[v] || 0) + 1;
  return { agree: Math.max(...Object.values(counts)), of: got.length };
}

// A token with a clear transfer tax isn't traded here (ReefGuard, 22 Dec 2026): the router now holds the
// minimum against what reaches the trader's wallet, but the quotes don't know the tax, so such a trade would only fail.
export const isTaxed = (tax) => !!tax && !tax.scaled;

// null = no fee setting found. Throws when a node didn't answer: that's "couldn't check", never "no tax".
export async function taxCheck(ro, a) {
  if (NO_TAX.has(a)) return null;
  let failed = 0;
  const hits = await Promise.all(
    TAX_GETTERS.map(async (n) => {
      try {
        const r = await ro.call({ to: a, data: TAX_IFACE.encodeFunctionData(n) });
        if (!r || r === "0x" || r.length !== 66) return null;
        const v = BigInt(r);
        // Fee settings are usually small numbers. A large one may be a tax on another scale, so it's reported, not dropped.
        return v > 0n ? { name: n, value: v, scaled: v >= 10n ** 6n } : null;
      } catch (e) {
        if (!isRevert(e)) failed++; // a revert = the token has no such function; a node that's busy isn't a "no"
        return null;
      }
    })
  );
  const found = hits.filter(Boolean);
  const hit = found.find((h) => !h.scaled) || found[0] || null;
  if (!hit && failed) throw new Error("tax check incomplete");
  return hit;
}

// { is_verified, abi } from the first explorer that has the source. "Not verified" only when both were read and neither has
// it; undefined when that couldn't be established.
async function sourceOf(a) {
  const url = `${EXPLORER_API}/smart-contracts/${a}`;
  const one = await getJsonT(url, 10000).catch(() => getJsonT(url, 15000)).catch(() => undefined);
  if (one && one.is_verified) return one;
  const two = await getJsonT(EXPLORER_2_API + a.toLowerCase(), 10000).catch(() => undefined);
  const v = two && two.contract && two.contract.verified;
  if (v) {
    try {
      const abi = typeof v.abi === "string" ? JSON.parse(v.abi) : v.abi;
      if (Array.isArray(abi)) return { is_verified: true, abi };
    } catch {
      /* unreadable: treated as "couldn't check" */
    }
    return undefined;
  }
  return one === undefined || two === undefined ? undefined : { is_verified: false };
}

/** Returns { items: [[status, text]], partial } where status is ok | warn | bad | na (couldn't check) | info. */
// Pool data: Reef's full pairs list first (fast, cached, same fields), then the single-pool endpoint
// (slow on a cold start). null = no BDAG pool on Reef; undefined = couldn't check.
async function reefPool(al, loadPairs) {
  if (loadPairs) {
    try {
      const byToken = await loadPairs();
      if (byToken) return byToken[al] || null;
    } catch {
      /* fall through */
    }
  }
  return getJsonT(REEF_PAIR_API + al, 15000).catch(() => getJsonT(REEF_PAIR_API + al, 15000)).catch(() => undefined);
}

export async function runTokenCheck({ token, ro, rpcUrls, dexes = [], wbdag, loadPairs }) {
  const a = token.address;
  const al = a.toLowerCase();
  const [pool, sc, tax] = await Promise.all([
    reefPool(al, loadPairs),
    sourceOf(a),
    taxCheck(ro, al).catch(() => undefined),
  ]);
  let kitchen = null;
  for (const k of KITCHEN_FACTORIES) {
    try {
      const r = await ro.call({ to: k.addr, data: "0x5819ad16" + al.slice(2).padStart(64, "0") });
      if (r && r !== "0x" && BigInt(r) === 1n) {
        kitchen = k;
        break;
      }
    } catch {
      /* not a Kitchen factory answer */
    }
  }
  const items = [];

  // Code and admin powers
  const verified = sc === undefined ? null : !!(sc && sc.is_verified);
  if (kitchen) {
    items.push(["ok", `Made by ${kitchen.name}: standard verified token code`]);
    items.push(["ok", "No mint, pause, blocklist or fee functions"]);
  } else if (verified === null) {
    items.push(["na", "Source code: couldn't check just now"]);
  } else if (!verified) {
    items.push(["bad", "Source code not verified: nobody can check what it does"]);
  } else {
    const abi = sc.abi || [];
    const has = (n) => abi.some((x) => x.name === n && x.type === "function");
    const readAddr = async (data) => {
      try {
        const r = await ro.call({ to: a, data });
        return r && r.length === 66 ? "0x" + r.slice(26) : null;
      } catch {
        return null;
      }
    };
    const owner = has("owner") ? await readAddr("0x8da5cb5b") : null;
    const pending = has("pendingOwner") ? await readAddr("0xe30c3978") : null;
    let proxy = null;
    try {
      proxy = await proxyState(a, (x) => ro.getCode(x), (x, sl) => ro.getStorage(x, sl),
        async (x) => { const r = await ro.call({ to: x, data: "0x5c60da1b" }); return r && r.length === 66 && BigInt(r) !== 0n ? "0x" + r.slice(26) : null; });
    } catch {
      /* stays null: couldn't check */
    }
    items.push(["ok", "Source code verified"], ...adminLines(abi, owner, pending, proxy, BURN_ADDRS, a));
  }

  // Transfer tax
  if (tax === undefined) items.push(["na", "Transfer tax: couldn't check"]);
  else if (tax && tax.scaled) items.push(["warn", `Fee setting with an unusual value (${tax.name}): it may be a transfer tax, so test with a small amount`]);
  else if (tax) items.push(["bad", `Transfer tax setting found (${tax.name}): Nodal can't trade this token. It takes a cut of every transfer, so you could get less than your minimum`]);
  else items.push(["ok", "Transfer tax 0% (no fee settings found)"]);

  // LP lock on the token's BDAG pool on Reef
  let pair = pool && pool.pair;
  if (pool && pool.token) {
    const pctL = Number(pool.lpLockedOrBurnedPct || 0);
    const lockers = (pool.lpHolders || []).filter((h) => !BURN_ADDRS.has(String(h.address).toLowerCase()) && h.pct > 0.01);
    const dates = await Promise.all(
      lockers.map(async (h) => {
        if (h.until) return Number(h.until);
        try {
          const r = await ro.call({ to: h.address, data: "0x251c1aa3" }); // unlockTime()
          return r && r.length === 66 ? Number(BigInt(r)) : null;
        } catch {
          return null;
        }
      })
    );
    const until = dates.filter((d) => d && d > Date.now() / 1000).sort((x, y) => x - y)[0];
    const day = until ? new Date(until * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "";
    const pctTxt = pctL >= 10 ? pctL.toFixed(0) : pctL.toFixed(1);
    if (pctL >= 50) items.push(["ok", `LP ${pctTxt}% locked or burned${day ? `, first unlock ${day}` : ""}`]);
    else if (pctL > 0) items.push(["warn", `Only ${pctTxt}% of the LP locked or burned: the rest can be pulled`]);
    else items.push(["bad", "LP not locked: the liquidity can be removed at any time"]);
  } else if (pool === null) {
    // No pool on Reef: look on the other DEXes, and read how much of that pool's LP is locked or burned.
    let other = null;
    for (const d of dexes) {
      if (other || !d.lockers) continue;
      try {
        const pa = await new Contract(d.factory, ["function getPair(address,address) view returns (address)"], ro).getPair(a, wbdag);
        if (pa && pa !== ZeroAddress) other = { name: d.name, pair: pa, lockers: d.lockers };
      } catch {
        /* said below as "couldn't check" or "no pool" */
      }
    }
    if (!other) items.push(["info", "No BDAG pool on Reef, so no LP lock to check"]);
    else {
      pair = other.pair;
      try {
        const lp = new Contract(other.pair, ["function totalSupply() view returns (uint256)", "function balanceOf(address) view returns (uint256)"], ro);
        const [sum, ...held] = await Promise.all([lp.totalSupply(), ...[...other.lockers, ...BURN_ADDRS].map((x) => lp.balanceOf(x))]);
        const pct = sum > 0n ? Number((held.reduce((x, y) => x + y, 0n) * 1000n) / sum) / 10 : 0;
        if (pct >= 50) items.push(["ok", `Its pool is on ${other.name}: ${pct.toFixed(0)}% of the LP locked or burned`]);
        else items.push([pct > 0 ? "warn" : "bad", `Its pool is on ${other.name}: ${pct > 0 ? `only ${pct.toFixed(0)}%` : "none"} of the LP is locked or burned, so the liquidity can be pulled`]);
      } catch {
        items.push(["na", `Its pool is on ${other.name}: couldn't check the LP lock just now`]);
      }
    }
  } else {
    items.push(["na", "LP lock: couldn't check just now (full report has it)"]);
  }

  // Several nodes agree on the pool
  if (!pair && dexes[0]) {
    try {
      const f = new Contract(dexes[0].factory, ["function getPair(address,address) view returns (address)"], ro);
      const pa = await f.getPair(a, wbdag);
      if (pa && pa !== ZeroAddress) pair = pa;
    } catch {
      /* no pool */
    }
  }
  if (pair) {
    const n = await nodesAgree(pair, rpcUrls).catch(() => null);
    if (!n) items.push(["na", "Couldn't reach enough nodes to compare the pool"]);
    else if (n.agree === n.of) items.push(["ok", `${n.agree} of ${n.of} nodes agree on this pool`]);
    else items.push(["bad", `Nodes disagree on this pool (${n.agree} of ${n.of} match): wait before trading`]);
  }
  return { items, partial: items.some((x) => x[0] === "na"), taxed: isTaxed(tax) };
}

// Partial results are kept 15 s (so a retry happens soon), full results 2 minutes.
const cache = new Map();
export function tokenCheckFor(args) {
  const k = args.token.address.toLowerCase();
  const c = cache.get(k);
  if (c && Date.now() - c.at < (c.partial ? 15000 : 120000)) return c.v;
  const v = runTokenCheck(args);
  const entry = { at: Date.now(), v, partial: false };
  cache.set(k, entry);
  v.then((r) => { entry.partial = !!r.partial; }, () => cache.delete(k));
  return v;
}

// A check that couldn't run is never shown as a pass: the box turns amber.
export const worstOf = (items) => (items.some((x) => x[0] === "bad") ? "bad" : items.some((x) => x[0] === "warn" || x[0] === "na") ? "warn" : "ok");
