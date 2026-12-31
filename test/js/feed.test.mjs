// The free price feed and the swap box's reader, against a stand-in chain. The stand-in decodes and answers with ethers, so
// the hand-written encoding in src/feed.js is checked by something else. Run: npm test
import test from "node:test";
import assert from "node:assert/strict";
import { Interface, encodeBytes32String, parseUnits, ZeroAddress } from "ethers";
import { reader, bestQuote, listTokens, listSources, forget, BadRequest, ChainError, toUnits, fromUnits } from "../../src/feed.js";
import { ROUTER, WBDAG, DEXES } from "../../src/dexes.js";
import { onRequest } from "../../functions/api/v1/[[route]].js";

const R = new Interface(["function allSourceIds() view returns (bytes32[])", "function sources(bytes32) view returns (address router, string name, bool active)", "function paused() view returns (bool)", "function feeBps() view returns (uint16)",
  "function maxAmountIn(address) view returns (uint256)", "function quote(bytes32 sourceId, uint256 amountIn, address[] path) view returns (uint256 grossOut, uint256 fee, uint256 netOut)"]);
const T = new Interface(["function symbol() view returns (string)", "function name() view returns (string)", "function decimals() view returns (uint8)"]);
const F = new Interface(["function allPairsLength() view returns (uint256)", "function allPairs(uint256) view returns (address)", "function token0() view returns (address)", "function token1() view returns (address)"]);
const low = (a) => a.toLowerCase();
const A = "0x" + "a1".repeat(20), B = "0x" + "b2".repeat(20), BAD = "0x" + "c3".repeat(20);
const REEF = encodeBytes32String("reef"), DAGX = encodeBytes32String("dagx"), OFF = encodeBytes32String("off");
const tokens = { [low(A)]: ["AAA", "Token A", 18], [low(B)]: ["BBB", "Token B", 6], [low(WBDAG)]: ["WBDAG", "Wrapped BDAG", 18] };
// Pools as [x, y, reserve x, reserve y] in whole units; constant product, 0.30% fee, like the real ones.
const e18 = 10n ** 18n, e6 = 10n ** 6n;
const pools = { [REEF]: [[WBDAG, A, 1000000n * e18, 5000n * e18], [WBDAG, B, 2000000n * e18, 80000n * e6]], [DAGX]: [[WBDAG, A, 1000000n * e18, 4900n * e18], [A, B, e18, 90n * e6]] };
const hop = (id, x, y, n) => {
  const p = pools[id].find(([a, b]) => [low(a), low(b)].includes(low(x)) && [low(a), low(b)].includes(low(y)));
  if (!p) return null;
  const [rx, ry] = low(p[0]) === low(x) ? [p[2], p[3]] : [p[3], p[2]];
  const w = n * 997n; return (w * ry) / (rx * 1000n + w);
};
const world = { fee: 0n, paused: false, cap: 1000000n * e18 };
function answer(to, data) {
  const t = low(to);
  if (t === low(ROUTER)) {
    const c = R.parseTransaction({ data }), ok = (v) => R.encodeFunctionResult(c.name, v);
    if (c.name === "allSourceIds") return ok([[REEF, DAGX, OFF]]);
    if (c.name === "sources") return ok([A, { [REEF]: "Reef", [DAGX]: "DAGX", [OFF]: "Closed" }[c.args[0]], c.args[0] !== OFF]);
    if (c.name === "paused") return ok([world.paused]);
    if (c.name === "feeBps") return ok([world.fee]);
    if (c.name === "maxAmountIn") return ok([c.args[0] === ZeroAddress ? world.cap : 0n]);
    let n = c.args.amountIn; const path = [...c.args.path];
    assert.notEqual(c.args.sourceId, OFF, "a DEX that is switched off must not be asked");
    for (let i = 1; i < path.length; i++) { n = hop(c.args.sourceId, path[i - 1], path[i], n); if (n === null) return null; }
    const fee = (n * world.fee) / 10000n; return ok([n, fee, n - fee]);
  }
  if (tokens[t]) { const c = T.parseTransaction({ data }); return T.encodeFunctionResult(c.name, [tokens[t][{ symbol: 0, name: 1, decimals: 2 }[c.name]]]); }
  const d = DEXES.find((x) => low(x.factory) === t);
  const pair = (di, i) => "0x" + (di + 1).toString(16).padStart(2, "0") + i.toString(16).padStart(38, "0");
  if (d) { const di = DEXES.indexOf(d), c = F.parseTransaction({ data }); return F.encodeFunctionResult(c.name, [c.name === "allPairsLength" ? 2n + BigInt(di === 0) : pair(di, Number(c.args[0]))]); }
  for (const di of [0, 1]) for (let i = 0; i < 3; i++) if (t === pair(di, i)) {
    const c = F.parseTransaction({ data }), list = Object.values(pools)[di], p = di === 0 ? [list[0], [WBDAG, BAD], list[1]][i] : list[i];
    return F.encodeFunctionResult(c.name, [p[c.name === "token0" ? 0 : 1]]);
  }
  return "0x";
}
const good = async (url, o) => {
  const b = JSON.parse(o.body); assert.ok(b.length <= 20, "no batch above 20");
  return Response.json(b.map(({ id, params: [{ to, data }] }) => { const r = answer(to, data); return r === null ? { jsonrpc: "2.0", id, error: { code: 3, message: "execution reverted" } } : { jsonrpc: "2.0", id, result: r }; }));
};
const read = () => { forget(); return reader(["https://one", "https://two"], good); };

test("amounts go to whole units and back", () => {
  assert.equal(toUnits("1.5", 18), 15n * 10n ** 17n); assert.equal(toUnits("0.0000001", 6), null); assert.equal(toUnits("1.5000000000", 6), 1500000n);
  assert.equal(fromUnits(1500000n, 6), "1.5"); assert.equal(fromUnits(1n, 18), "0.000000000000000001"); assert.equal(fromUnits(0n, 6), "0"); assert.equal(fromUnits(5n, 0), "5");
});

test("BDAG to a token: both DEXes, the better one first, exactly what the pools pay", async () => {
  const q = await bestQuote(read(), { from: "BDAG", to: A, amount: "1000" });
  const reef = hop(REEF, WBDAG, A, 1000n * e18), dagx = hop(DAGX, WBDAG, A, 1000n * e18);
  assert.equal(q.best.dex, "Reef"); assert.equal(q.best.amountOutWei, reef.toString()); assert.equal(q.routes.length, 2);
  assert.equal(q.routes[1].amountOutWei, dagx.toString()); assert.equal(q.routes[1].lessThanBestPct, 2);
  assert.equal(q.best.minReceivedWei, (reef - (reef * 50n) / 10000n).toString()); assert.equal(q.best.priceImpactPct, 0.1); assert.equal(q.withinBetaLimit, true);
  assert.equal(parseUnits(q.best.amountOut, 18), reef);
});

test("token to token: direct and through BDAG are both tried on each DEX", async () => {
  const small = await bestQuote(read(), { from: A, to: B, amount: "0.01" });
  assert.equal(small.best.dex, "DAGX"); assert.deepEqual(small.best.path, [low(A), low(B)]); // the small direct pool is better for a small trade
  const large = await bestQuote(read(), { from: A, to: B, amount: "100" });
  assert.equal(large.best.dex, "Reef"); assert.equal(large.best.path.length, 3); // two deep pools beat one shallow one
  assert.equal(large.best.amountOutWei, hop(REEF, WBDAG, B, hop(REEF, A, WBDAG, 100n * e18)).toString());
});

test("the beta limit counts BDAG going in, coming out and passing through", async () => {
  world.cap = 1000n * e18;
  assert.equal((await bestQuote(read(), { from: "BDAG", to: A, amount: "1001" })).withinBetaLimit, false);
  assert.equal((await bestQuote(read(), { from: A, to: "BDAG", amount: "10" })).withinBetaLimit, false);
  assert.equal((await bestQuote(read(), { from: A, to: B, amount: "100" })).withinBetaLimit, false);
  assert.equal((await bestQuote(read(), { from: "BDAG", to: A, amount: "1000" })).withinBetaLimit, true);
  world.cap = 1000000n * e18;
});

test("Nodal's fee, when there is one, comes off what you get", async () => {
  world.fee = 30n; const q = await bestQuote(read(), { from: "BDAG", to: A, amount: "1000" }); world.fee = 0n;
  const g = hop(REEF, WBDAG, A, 1000n * e18); assert.equal(q.best.amountOutWei, (g - (g * 30n) / 10000n).toString()); assert.equal(q.routerFeePct, 0.3);
});

test("questions that can't be answered are refused with a reason", async () => {
  for (const bad of [{ from: "REEF", to: A, amount: "1" }, { from: A, to: A, amount: "1" }, { from: "BDAG", to: A, amount: "0" }, { from: "BDAG", to: A, amount: "1e9" }, { from: "BDAG", to: A, amount: "-1" }, { from: B, to: A, amount: "0.0000001" }, { from: "BDAG", to: A, amount: "1", slippagePct: "80" }, { from: "BDAG", to: "0x" + "d4".repeat(20), amount: "1" }])
    await assert.rejects(bestQuote(read(), bad), BadRequest, JSON.stringify(bad));
});

test("a busy, broken or half-answering node is skipped; with none left it is an error, never 'no pool'", async () => {
  const kinds = [async () => { throw new Error("down"); }, async () => new Response("<html>", { status: 502 }), async (u, o) => Response.json(JSON.parse(o.body).map(({ id }) => ({ id, error: { code: -32005, message: "rate limit exceeded" } }))),
    async (u, o) => { const r = await (await good(u, o)).json(); return Response.json(r.slice(1)); }, async (u, o) => Response.json(JSON.parse(o.body).map(({ id }) => ({ id, error: { code: -32000, message: "header not found" } })))];
  for (const bad of kinds) {
    forget(); const q = await bestQuote(reader(["https://bad", "https://good"], (u, o) => (u === "https://bad" ? bad(u, o) : good(u, o))), { from: "BDAG", to: A, amount: "1000" });
    assert.equal(q.routes.length, 2);
    forget(); await assert.rejects(bestQuote(reader(["https://bad"], bad), { from: "BDAG", to: A, amount: "1000" }), ChainError);
  }
});

test("tokens: every pool on both DEXes, without the hidden test pool or anything unreadable; names are cleaned", async () => {
  tokens[low(B)][0] = "BB\u202eB\u0000"; const list = await listTokens(read()); tokens[low(B)][0] = "BBB";
  assert.deepEqual(list.map((t) => t.symbol), ["BDAG", "AAA", "BBB"]); assert.deepEqual(list[1].dexes, ["Reef", "DAGX"]); assert.equal(list[2].decimals, 6);
  assert.deepEqual((await listSources(read())).map((s) => s.name), ["Reef", "DAGX"]);
});

test("the feed over HTTP: open to any site, stored for a few seconds, and errors aren't stored", async () => {
  const kept = new Map(); globalThis.caches = { default: { match: async (r) => kept.get(r.url)?.clone(), put: async (r, v) => void kept.set(r.url, v) } };
  const old = globalThis.fetch; let reads = 0; globalThis.fetch = (u, o) => { reads++; return good(u, o); };
  const get = (path, method = "GET") => { const u = new URL("https://nodaldex.fyi/api/v1/" + path); return onRequest({ request: new Request(u, { method }), params: { route: u.pathname.split("/").slice(3) }, waitUntil() {} }); };
  try {
    forget(); let r = await get(`quote?from=bdag&to=${A}&amount=1000`), j = await r.json();
    assert.equal(r.status, 200); assert.equal(r.headers.get("access-control-allow-origin"), "*"); assert.equal(r.headers.get("cache-control"), "public, max-age=10");
    assert.equal(j.best.dex, "Reef"); assert.equal(j.swapUrl, `https://nodaldex.fyi/?from=BDAG&to=${low(A)}&amount=1000`);
    const n = reads; await get(`quote?amount=1000&to=${A.toUpperCase().replace("0X", "0x")}&from=BDAG&x=${Math.random()}`); assert.equal(reads, n, "the same question comes from the store");
    r = await get(`quote?from=REEF&to=${A}&amount=1`); assert.equal(r.status, 400); assert.equal(r.headers.get("cache-control"), "no-store"); assert.match((await r.json()).error, /contract address/);
    assert.equal((await get("tokens")).status, 200); assert.equal((await (await get("dexes")).json()).dexes.length, 2); assert.equal((await get("nope")).status, 404); assert.equal((await get("quote", "POST")).status, 405); assert.equal((await get("quote", "OPTIONS")).status, 204);
    globalThis.fetch = async () => { throw new Error("down"); }; forget(); const size = kept.size; r = await get(`quote?from=BDAG&to=${B}&amount=7`); assert.equal(r.status, 503); assert.equal(kept.size, size);
  } finally { globalThis.fetch = old; delete globalThis.caches; }
});
