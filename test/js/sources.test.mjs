// Several DEXes: which are on, which paths are worth asking about, and which answer wins.
import { test } from "node:test";
import assert from "node:assert/strict";
import { quoteRoutes, isRevert } from "../../src/sources.js";

const W = "0xW", A = "0xA", B = "0xB", R = "0xreef", D = "0xdagx";
const router = (table, opts = {}) => ({
  allSourceIds: async () => [R, D],
  quoteAll: async (amt, path) => { if (opts.allFails) throw new Error("out of gas"); const g = table[path.length]; return [[R, D], g, [0n, 0n], g]; },
  quote: async (id, amt, path) => { const g = table[path.length][id === R ? 0 : 1]; if (!g) throw new Error("no pool"); return [g, 0n, g]; },
});
test("each DEX keeps its own best path, and the best DEX comes first", async () => {
  const r = await quoteRoutes(router({ 2: [100n, 0n], 3: [120n, 130n] }), 1n, [[A, B], [A, W, B]]);
  assert.deepEqual(r.map((x) => [x.id, x.net, x.path.length]), [[D, 130n, 3], [R, 120n, 3]]);
});
test("a DEX without a pool for the pair isn't listed", async () => {
  assert.deepEqual((await quoteRoutes(router({ 2: [100n, 0n] }), 1n, [[A, W]])).map((x) => x.id), [R]);
  assert.deepEqual(await quoteRoutes(router({ 2: [0n, 0n] }), 1n, [[A, W]]), []);
});
test("if one DEX breaks the shared question, each is asked on its own", async () => {
  assert.deepEqual((await quoteRoutes(router({ 2: [100n, 0n] }, { allFails: true }), 1n, [[A, W]])).map((x) => [x.id, x.net]), [[R, 100n]]);
  await assert.rejects(quoteRoutes(router({ 2: [0n, 0n] }, { allFails: true }), 1n, [[A, W]]));
});
test("a busy node isn't a revert", () => {
  assert.equal(isRevert({ code: "CALL_EXCEPTION", info: { error: { message: "too many requests" } } }), false);
  assert.equal(isRevert({ code: "CALL_EXCEPTION", info: { error: { message: "execution reverted" } } }), true);
  assert.equal(isRevert({ code: "CALL_EXCEPTION" }), true); assert.equal(isRevert({ code: "TIMEOUT" }), false); assert.equal(isRevert(null), false);
});
