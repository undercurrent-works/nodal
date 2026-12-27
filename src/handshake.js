// Open Handshake offers for the pair on the swap form, compared with what Reef pays for the same amount (27 Dec 2026).
// Read-only: Nodal's router isn't involved. An offer is filled in full, on Handshake, by the person who opens it there.
import { Contract, ZeroAddress } from "ethers";

export const HANDSHAKE = "0xDf55Ac60F6436CD06b221b4Fd7252990EFC5C040"; // HandshakeV4_1
export const offerUrl = (id) => `https://handshakeotc.fyi/desk/#c=4.1&offer=${id}`;
const ABI = [
  "function totalOffers() view returns (uint256)",
  "function paused() view returns (bool)",
  "function offerReady(uint256 id) view returns (bool)",
  "function getOffer(uint256 id) view returns (tuple(address maker, address taker, address token, uint256 amountNative, uint256 amountToken, bool makerGivesNative, uint8 status, uint64 createdAt, uint64 expiresAt, uint16 feeBpsAtCreation))",
];
const LOOK = 80; // the newest offers
const KEEP_MS = 45000;
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

let cache = null; // { at, list: Promise }
export function loadOffers(ro) {
  if (!cache || Date.now() - cache.at > KEEP_MS) {
    // Right after the page opens a node can be slow or refuse a read: give up after 9 s, and don't keep a failed answer.
    const list = Promise.race([readOffers(ro), new Promise((_, no) => setTimeout(() => no(new Error("timeout")), 9000))]).catch((e) => { cache = null; throw e; });
    cache = { at: Date.now(), list };
  }
  return cache.list;
}
// One more try, then it counts as failed: a missing offer mustn't look like there isn't one.
const twice = (fn) => fn().catch(() => new Promise((r) => setTimeout(r, 900)).then(fn));
async function readOffers(ro) {
  const c = new Contract(HANDSHAKE, ABI, ro);
  const [total, paused] = await Promise.all([twice(() => c.totalOffers()).then(Number), twice(() => c.paused())]);
  if (paused) return [];
  const ids = Array.from({ length: Math.min(LOOK, total) }, (_, i) => total - i);
  const rows = await Promise.all(ids.map((id) => twice(() => c.getOffer(id)).then((o) => ({ id, o }))));
  const open = rows.filter((r) => Number(r.o.status) === 1);
  const ready = await Promise.all(open.map((r) => twice(() => c.offerReady(r.id)))); // backed by the maker, not ended
  return open.filter((_, i) => ready[i]).map(({ id, o }) => ({
    id, maker: o.maker, taker: o.taker, token: o.token, makerGivesNative: o.makerGivesNative,
    amountNative: o.amountNative, amountToken: o.amountToken, expiresAt: Number(o.expiresAt), feeBps: Number(o.feeBpsAtCreation),
  }));
}

// The offers this person could fill to go from one side to the other. from / to: a token's address, or null for BDAG.
// pay and get are what leaves and reaches their wallet; Handshake's fee always comes out of the BDAG side.
export function offersFor(list, { from, to, me, now = Date.now() / 1000 }) {
  if (!!from === !!to) return []; // every offer is a token against BDAG
  const token = from || to;
  return list
    .filter((o) => same(o.token, token) && o.makerGivesNative === !!from)
    .filter((o) => (same(o.taker, ZeroAddress) || (me && same(o.taker, me))) && !(me && same(o.maker, me)) && !(o.expiresAt && o.expiresAt <= now))
    .map((o) => {
      const net = o.amountNative - (o.amountNative * BigInt(o.feeBps)) / 10000n;
      return { id: o.id, pay: from ? o.amountToken : o.amountNative, get: from ? net : o.amountToken };
    })
    .filter((o) => o.pay > 0n && o.get > 0n);
}

// How the offer compares with Reef at the offer's own size, in percent. null: Reef can't fill that size.
export const betterBy = (get, reefNet) => (reefNet > 0n ? Number((get * 1000000n) / reefNet - 1000000n) / 10000 : null);

// Which one to show. rows: offersFor() with `better` added. An offer can't be part-filled, so once an amount is typed only
// the ones near it, or that the wallet can pay for, count. One that's worse than Reef is only worth a word if it's close.
export function pickOffer(rows, { amountIn = 0n, balance = null } = {}) {
  const fits = (r) => !(amountIn > 0n) || r.pay <= amountIn * 2n || (balance !== null && balance >= r.pay);
  const worth = (r) => r.better === null || r.better >= 0.1 || (amountIn > 0n && r.better > -5);
  const score = (r) => (r.better === null ? Infinity : r.better);
  return rows.filter((r) => fits(r) && worth(r)).sort((a, b) => (score(b) === score(a) ? b.id - a.id : score(b) - score(a)))[0] || null;
}
