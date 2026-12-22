// Token check (ReefGuard, 21 Dec 2026): a check that couldn't run is never a pass, and admin powers are matched by
// full signature. The chain, the explorer and Reef's API are mocked, so this runs offline.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runTokenCheck, worstOf, taxCheck, isTaxed } from "../../src/tokenCheck.js";

const T = "0x2222222222222222222222222222222222222222", OWNER = "0x1111111111111111111111111111111111111111";
const DEAD = "0x000000000000000000000000000000000000dEaD";
const pad = (v) => "0x" + BigInt(v).toString(16).padStart(64, "0");
const fn = (sig, mut = "nonpayable") => {
  const name = sig.slice(0, sig.indexOf("(")), args = sig.slice(sig.indexOf("(") + 1, -1);
  return { type: "function", name, stateMutability: mut, inputs: args ? args.split(",").map((type) => ({ type })) : [] };
};
const STD = ["transfer(address,uint256)", "approve(address,uint256)", "transferFrom(address,address,uint256)", "burn(uint256)"].map((s) => fn(s));
const revert = () => Object.assign(new Error("revert"), { code: "CALL_EXCEPTION" });
const chain = ({ owner, down = false, proxy = false, tax = {} } = {}) => ({
  async call({ data }) {
    if (down) throw Object.assign(new Error("timeout"), { code: "TIMEOUT" });
    if (data === "0x8da5cb5b" && owner) return pad(owner);
    if (tax[data] !== undefined) return pad(tax[data]);
    throw revert();
  },
  async getStorage() { if (down) throw new Error("timeout"); return pad(proxy ? 1 : 0); },
});
const run = (abi, ro, { explorerDown = false } = {}) => {
  globalThis.fetch = async (u) => String(u).includes("/smart-contracts/")
    ? new Response(JSON.stringify({ is_verified: true, abi }), { status: explorerDown ? 500 : 200 })
    : new Response("null", { status: 404 });
  return runTokenCheck({ token: { address: T }, ro, rpcUrls: [], factory: null, wbdag: null });
};
const has = (r, st, re) => r.items.some((x) => x[0] === st && re.test(x[1]));

test("plain token passes", async () => {
  const r = await run(STD, chain());
  assert.equal(worstOf(r.items), "ok"); assert.ok(has(r, "ok", /Plain token/));
});
test("nodes and explorer down is never a pass", async () => {
  const r = await run(STD, chain({ down: true }), { explorerDown: true });
  assert.equal(worstOf(r.items), "warn"); assert.ok(has(r, "na", /Transfer tax/)); assert.ok(!has(r, "ok", /tax/i));
});
test("burn(address,uint256) and setSellFee are flagged", async () => {
  for (const f of ["burn(address,uint256)", "setSellFee(uint256)"]) assert.ok(has(await run([...STD, fn("owner()", "view"), fn(f)], chain({ owner: OWNER })), "warn", /Owner can call/), f);
});
test("a renounced owner doesn't clear access roles or an upgradeable proxy", async () => {
  const abi = [...STD, fn("owner()", "view"), fn("mint(address,uint256)"), fn("grantRole(bytes32,address)")];
  assert.ok(has(await run(abi, chain({ owner: DEAD })), "warn", /roles/));
  assert.ok(has(await run(STD, chain({ proxy: true })), "warn", /Upgradeable/));
});
test("a verified contract with an empty ABI isn't called a plain token", async () => {
  const r = await run([], chain()); assert.ok(!has(r, "ok", /Plain token/)); assert.equal(worstOf(r.items), "warn");
});
test("a failed tax read throws instead of meaning 0%", async () => {
  await assert.rejects(taxCheck(chain({ down: true }), T)); assert.equal(await taxCheck(chain(), T), null);
});
test("a transfer tax is marked, an odd-scale value isn't blocked", async () => {
  const { Interface } = await import("ethers");
  const sel = (n) => new Interface([`function ${n}() view returns (uint256)`]).encodeFunctionData(n);
  const T2 = "0x3333333333333333333333333333333333333333";
  assert.ok(isTaxed(await taxCheck(chain({ tax: { [sel("sellTax")]: 5 } }), T2)));
  assert.ok(!isTaxed(await taxCheck(chain({ tax: { [sel("feeBps")]: 10n ** 18n } }), T2)));
  assert.ok(!isTaxed(null));
  const r = await run(STD, chain({ tax: { [sel("buyTax")]: 10 } }));
  assert.equal(r.taxed, true); assert.equal(worstOf(r.items), "bad"); assert.ok(has(r, "bad", /can't trade/));
  assert.equal((await run(STD, chain())).taxed, false);
});
