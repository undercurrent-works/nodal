// Handshake offers next to Reef's price: who can fill what, and which one is worth showing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { offersFor, betterBy, pickOffer, offerUrl } from "../../src/handshake.js";

const T = "0x1111111111111111111111111111111111111111", U = "0x2222222222222222222222222222222222222222", Z = "0x0000000000000000000000000000000000000000";
const MAKER = "0xAAaAaAaaAaAaAaaAaAAAAAAAAaaaAaAaAaaAaaAa", ME = "0xBbbBBbBBbBBbbbBbBbBbbBBBBBBbBBBbbbBbBbbB";
const e = (n) => BigInt(n) * 10n ** 18n;
const o = (id, x = {}) => ({ id, maker: MAKER, taker: Z, token: T, makerGivesNative: true, amountNative: e(10400), amountToken: e(7000000), expiresAt: 0, feeBps: 25, ...x });

test("selling a token: offers that pay BDAG for it, after the fee", () => {
  const r = offersFor([o(1), o(2, { makerGivesNative: false }), o(3, { token: U })], { from: T, to: null });
  assert.deepEqual(r, [{ id: 1, pay: e(7000000), get: e(10374) }]);
});
test("buying a token: offers that sell it, the BDAG you pay is the full amount", () => {
  assert.deepEqual(offersFor([o(1), o(2, { makerGivesNative: false })], { from: null, to: T }), [{ id: 2, pay: e(10400), get: e(7000000) }]);
});
test("not your own, not someone else's private one, not ended, not token for token", () => {
  const list = [o(1, { maker: ME }), o(2, { taker: MAKER }), o(3, { taker: ME.toLowerCase() }), o(4, { expiresAt: 100 }), o(5, { expiresAt: 300 })];
  assert.deepEqual(offersFor(list, { from: T, to: null, me: ME, now: 200 }).map((r) => r.id), [3, 5]);
  assert.deepEqual(offersFor(list, { from: T, to: null, now: 200 }).map((r) => r.id), [1, 5]);
  assert.deepEqual(offersFor(list, { from: T, to: U }), []);
});
test("better or worse than Reef for the same amount", () => {
  assert.equal(betterBy(e(101), e(100)), 1); assert.equal(betterBy(e(998), e(1000)), -0.2); assert.equal(betterBy(e(1), 0n), null);
});
test("which one is shown", () => {
  const a = { id: 1, pay: e(100), better: 1 }, big = { id: 2, pay: e(100000), better: 9 }, worse = { id: 3, pay: e(100), better: -0.2 }, bad = { id: 4, pay: e(100), better: -20 };
  assert.equal(pickOffer([a, big]).id, 2, "no amount yet: the best one");
  assert.equal(pickOffer([a, big], { amountIn: e(100) }).id, 1, "a much bigger one isn't an answer to this amount");
  assert.equal(pickOffer([a, big], { amountIn: e(100), balance: e(200000) }).id, 2, "unless the wallet can pay for it");
  assert.equal(pickOffer([worse]), null); assert.equal(pickOffer([worse], { amountIn: e(100) }).id, 3); assert.equal(pickOffer([bad], { amountIn: e(100) }), null);
  assert.equal(pickOffer([a, { id: 5, pay: e(100), better: null }], { amountIn: e(100) }).id, 5, "Reef can't fill it at all");
  assert.match(offerUrl(5), /#c=4\.1&offer=5$/);
});
