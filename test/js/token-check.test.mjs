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
const PLAIN = "0x63a9059cbb00", FORWARDS = "0x60806040f400", IMPL = "0x4444444444444444444444444444444444444444"; // its own transfer(); every call handed on
const OLD_SLOT = "0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3"; // OpenZeppelin's older proxies, e.g. Circle's EURC
const chain = ({ owner, down = false, proxy = false, slot, code = PLAIN, impl, tax = {} } = {}) => ({
  async call({ data }) {
    if (down) throw Object.assign(new Error("timeout"), { code: "TIMEOUT" });
    if (data === "0x8da5cb5b" && owner) return pad(owner);
    if (data === "0x5c60da1b" && impl) return pad(impl);
    if (tax[data] !== undefined) return pad(tax[data]);
    throw revert();
  },
  async getCode() { if (down) throw new Error("timeout"); return code; },
  async getStorage(a, at) { if (down) throw new Error("timeout"); return pad(proxy || at === slot ? 1 : 0); },
});
const run = (abi, ro, { explorerDown = false } = {}) => {
  globalThis.fetch = async (u) => String(u).includes("/smart-contracts/")
    ? new Response(JSON.stringify({ is_verified: true, abi }), { status: explorerDown ? 500 : 200 })
    : new Response("null", { status: 404 });
  return runTokenCheck({ token: { address: T }, ro, rpcUrls: [], dexes: [], wbdag: null });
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
test("every kind of proxy is found, and hidden code is a red flag", async () => {
  assert.ok(has(await run(STD, chain({ code: FORWARDS, slot: OLD_SLOT })), "warn", /Upgradeable/), "older slot");
  assert.ok(has(await run(STD, chain({ code: FORWARDS, impl: IMPL })), "warn", /Upgradeable/), "looks its code up somewhere");
  const fixed = await run(STD, chain({ code: "0x73" + IMPL.slice(2) + "f400", impl: IMPL }));
  assert.ok(!has(fixed, "warn", /Upgradeable/) && !has(fixed, "bad", /hidden/), "the address is part of its own code, so it can't change");
  const hidden = await run(STD, chain({ code: FORWARDS }));
  assert.ok(has(hidden, "bad", /hidden code/)); assert.equal(worstOf(hidden.items), "bad");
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
test("verified on either explorer counts; 'not verified' needs both to say so", async () => {
  const go = async (one, two) => {
    globalThis.fetch = async (u) => { const x = String(u); const a = x.includes("/smart-contracts/") ? one : x.includes("/api/evm/address/") ? two : null; return a === "down" ? new Response("", { status: 500 }) : a ? new Response(JSON.stringify(a)) : new Response("", { status: 404 }); };
    const r = await runTokenCheck({ token: { address: T }, ro: chain(), rpcUrls: [], dexes: [], wbdag: null });
    return r.items.find((x) => /ource code/.test(x[1]));
  };
  const no = { is_verified: false }, two = (v) => ({ contract: { verified: v } });
  assert.deepEqual(await go(no, two({ abi: STD })), ["ok", "Source code verified"]);
  assert.deepEqual(await go("down", two({ abi: JSON.stringify(STD) })), ["ok", "Source code verified"]);
  assert.equal((await go(no, two(null)))[0], "bad");
  assert.equal((await go(no, "down"))[0], "na"); assert.equal((await go("down", two(null)))[0], "na"); assert.equal((await go(no, two({ abi: "{broken" })))[0], "na");
});
