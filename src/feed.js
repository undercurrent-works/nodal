// Nodal's prices without a wallet and without any library: used by the free price feed (functions/api/v1) and by the swap box
// other sites can add (embed/swap). It asks the same router, the same questions, as the Swap page. Read-only: nothing here
// can build, sign or send a transaction.
import { DEXES, ROUTER, WBDAG } from "./dexes.js";

const SEL = { allSourceIds: "0x4ed7da56", sources: "0x5f1d78ae", paused: "0x5c975abb", feeBps: "0x24a9d853", maxAmountIn: "0xaab10f21", quote: "0x624d8d47", symbol: "0x95d89b41", name: "0x06fdde03", decimals: "0x313ce567", allPairsLength: "0x574f2ba3", allPairs: "0x1e3dd18b", token0: "0x0dfe1681", token1: "0xd21220a7" };
const ZERO = "0x" + "0".repeat(40);
const MAX_DEC = 36, BATCH = 20; // the smallest batch a public node takes is 20
const low = (a) => String(a).toLowerCase();
const word = (n) => BigInt(n).toString(16).padStart(64, "0");
const addrWord = (a) => low(a).slice(2).padStart(64, "0");
const has = (h, words = 1) => typeof h === "string" && h.length >= 2 + words * 64;
const big = (h, i = 0) => BigInt("0x" + h.slice(2 + i * 64, 2 + (i + 1) * 64));
const toAddr = (h, i = 0) => "0x" + h.slice(2 + i * 64 + 24, 2 + (i + 1) * 64);
const bytesText = (hex) => new TextDecoder().decode(Uint8Array.from(hex.match(/../g) || [], (b) => parseInt(b, 16)));
// A token chooses its own name, at any length and with any characters: cut it short and drop control and direction marks.
const tidy = (s) => s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, "").trim().slice(0, 40);
function text(h, at = 0) { // the string whose offset sits in word `at`, or a bytes32
  if (!has(h)) return "";
  try {
    if (h.length >= 130) {
      const off = Number(big(h, at)) / 32, len = Math.min(Number(big(h, off)), 128), from = 2 + (off + 1) * 64;
      return tidy(bytesText(h.slice(from, from + len * 2)));
    }
    return tidy(bytesText(h.slice(2, 66)).replace(/\0+$/, ""));
  } catch { return ""; }
}
export const isAddress = (a) => /^0x[0-9a-fA-F]{40}$/.test(a || "");
export const AMOUNT_RE = /^\d{1,18}(\.\d{1,36})?$/;
export function toUnits(s, dec) { // "1.5" -> 1500000…n; null when it has more decimals than the token
  const [i, f = ""] = String(s).split(".");
  const cut = f.replace(/0+$/, "");
  return cut.length > dec ? null : BigInt(i + cut.padEnd(dec, "0"));
}
export function fromUnits(v, dec) {
  if (!dec) return v.toString();
  const s = v.toString().padStart(dec + 1, "0"), f = s.slice(-dec).replace(/0+$/, "");
  return s.slice(0, -dec) + (f ? "." + f : "");
}

/* ---- reading ---- */
export class ChainError extends Error {}
const refused = (e) => e.code === 429 || e.code === -32005 || e.code === -32029 || /rate limit|too many requests|request limit/i.test(e.message || "");
const reverted = (e) => e.code === 3 || /revert|invalid opcode|out of gas/i.test(e.message || "");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** A reader over a list of nodes. read(calls) → results in order; null where the contract said no. A node that is busy, broken
 *  or behind is not an answer: the next node is asked, and only when none answers does it throw ChainError. */
export function reader(urls, fetchImpl = (...a) => fetch(...a)) {
  let at = 0; // the node that answered last goes first next time
  const ask = async (url, part) => {
    const r = await fetchImpl(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(part.map((c, id) => ({ jsonrpc: "2.0", id, ...c }))), signal: AbortSignal.timeout(7000) });
    const j = await r.json();
    if (!Array.isArray(j)) throw new Error("not a batch answer");
    const out = new Array(part.length);
    for (const x of j) {
      if (!x || !(x.id in part)) continue;
      if (x.error) { if (refused(x.error) || !reverted(x.error)) throw new Error("node busy"); out[x.id] = null; }
      else out[x.id] = x.result === undefined ? null : x.result;
    }
    if (out.includes(undefined)) throw new Error("answers missing");
    return out;
  };
  return async (calls) => {
    const out = [];
    for (let k = 0; k < calls.length; k += BATCH) {
      const part = calls.slice(k, k + BATCH);
      let got = null;
      for (let i = 0; i < urls.length * 2 && !got; i++) {
        if (i === urls.length) await wait(400); // everyone refused once: a short breath, then once more round
        const n = (at + i) % urls.length;
        try { got = await ask(urls[n], part); at = n; break; } catch { /* the next node */ }
      }
      if (!got) throw new ChainError("no node answered");
      out.push(...got);
    }
    return out;
  };
}
const call = (to, data) => ({ method: "eth_call", params: [{ to, data }, "latest"] });

/** "BDAG" (or "native") or a token's address. Never a symbol: anyone can copy one. */
export function parseSide(s) {
  const v = String(s || "").trim();
  if (/^(bdag|native)$/i.test(v)) return { native: true, address: null, path: low(WBDAG) };
  return isAddress(v) ? { native: false, address: low(v), path: low(v) } : null;
}
const BDAG = { address: null, symbol: "BDAG", name: "BlockDAG", decimals: 18 };
const metaCalls = (a) => [call(a, SEL.symbol), call(a, SEL.name), call(a, SEL.decimals)];
function meta(a, [s, n, d]) {
  const dec = has(d) ? big(d) : null;
  if (dec === null || dec > BigInt(MAX_DEC)) return null; // without its decimals every amount would be wrong
  return { address: a, symbol: text(s) || "???", name: text(n) || "Unknown token", decimals: Number(dec) };
}
const quoteData = (id, amount, path) => SEL.quote + id.slice(2) + word(amount) + word(96) + word(path.length) + path.map(addrWord).join("");

/** The DEXes switched on in the router: [{ id, key, name }]. */
function readSources(ids, rows) {
  return ids.map((id, i) => {
    if (!has(rows[i], 3) || big(rows[i], 2) !== 1n) return null;
    const key = bytesText(id.slice(2)).replace(/\0+$/, "");
    return { id, key, name: (DEXES.find((d) => d.key === key) || {}).name || text(rows[i], 1) || key };
  }).filter(Boolean);
}
const idList = (h) => (has(h, 2) ? Array.from({ length: Math.min(Number(big(h, 1)), 32) }, (_, i) => "0x" + h.slice(2 + (2 + i) * 64, 2 + (3 + i) * 64)) : []);
let known = null; // router ids and names barely change: read once a minute
async function sourcesOf(read) {
  if (known && Date.now() - known.at < 60000) return known.list;
  const ids = idList((await read([call(ROUTER, SEL.allSourceIds)]))[0]);
  if (!ids.length) throw new ChainError("the router didn't list its DEXes");
  const list = readSources(ids, await read(ids.map((id) => call(ROUTER, SEL.sources + id.slice(2)))));
  known = { at: Date.now(), list };
  return list;
}
export const forget = () => { known = null; }; // for tests

export class BadRequest extends Error {}
/**
 * The best way to swap `amount` (a plain decimal) of one side into the other, asked of every DEX on the router:
 * directly, and through BDAG. Amounts are decimal strings; …Wei are whole units for contracts.
 */
export async function bestQuote(read, { from, to, amount, slippagePct = 0.5 }) {
  const a = parseSide(from), b = parseSide(to);
  if (!a || !b) throw new BadRequest("from and to must each be BDAG or a token's contract address");
  if (a.path === b.path) throw new BadRequest("from and to are the same token");
  if (!AMOUNT_RE.test(amount || "")) throw new BadRequest("amount must be a plain number, for example 1000 or 0.5");
  const slip = Math.round(Number(slippagePct) * 100);
  if (!(slip >= 1 && slip <= 5000)) throw new BadRequest("slippage is a percentage from 0.01 to 50");

  const sides = [a, b].filter((x) => !x.native);
  const [sources, base] = await Promise.all([sourcesOf(read), read([
    call(ROUTER, SEL.paused), call(ROUTER, SEL.feeBps), call(ROUTER, SEL.maxAmountIn + addrWord(ZERO)),
    call(ROUTER, SEL.maxAmountIn + addrWord(a.path === low(WBDAG) ? ZERO : a.path)), ...sides.flatMap((x) => metaCalls(x.address))])]);
  if (!has(base[0]) || !has(base[1]) || !has(base[2]) || !has(base[3])) throw new ChainError("the router didn't answer");
  const metas = sides.map((x, i) => meta(x.address, base.slice(4 + i * 3, 7 + i * 3)));
  const infoOf = (x) => (x.native ? BDAG : metas[sides.indexOf(x)]);
  const A = infoOf(a), B = infoOf(b);
  if (!A || !B) throw new BadRequest(`${!A ? "from" : "to"} isn't a token on chain 1404`);
  const amountIn = toUnits(amount, A.decimals);
  if (amountIn === null) throw new BadRequest(`${A.symbol} has ${A.decimals} decimals: the amount has more`);
  if (amountIn === 0n) throw new BadRequest("amount must be more than 0");
  if (amountIn >= 1n << 200n) throw new BadRequest("that amount is too large");

  // Price impact: this trade's rate against a much smaller one on the same route, as on the Swap page.
  const div = [10000n, 1000n, 100n].find((d) => amountIn / d >= 1000n), ref = div ? amountIn / div : 0n;
  const viaBdag = a.path !== low(WBDAG) && b.path !== low(WBDAG);
  const paths = [[a.path, b.path], ...(viaBdag ? [[a.path, low(WBDAG), b.path]] : [])];
  const jobs = sources.flatMap((s) => paths.map((path) => ({ s, path })));
  const per = jobs.map((j) => [
    call(ROUTER, quoteData(j.s.id, amountIn, j.path)),
    ...(ref ? [call(ROUTER, quoteData(j.s.id, ref, j.path))] : []),
    ...(j.path.length > 2 ? [call(ROUTER, quoteData(j.s.id, amountIn, j.path.slice(0, 2)))] : []), // the BDAG passing through counts towards the limit
  ]);
  const flat = await read(per.flat());
  let k = 0;
  const rows = jobs.map((j, i) => {
    const got = flat.slice(k, (k += per[i].length));
    if (!has(got[0], 3)) return null;
    const small = ref && has(got[1], 3) ? big(got[1]) : 0n, mid = j.path.length > 2 && has(got.at(-1), 3) ? big(got.at(-1)) : 0n;
    return { ...j, gross: big(got[0], 0), fee: big(got[0], 1), net: big(got[0], 2), small, mid };
  }).filter((r) => r && r.net > 0n);
  const top = new Map();
  for (const r of rows) { const t = top.get(r.s.id); if (!t || r.net > t.net) top.set(r.s.id, r); }
  const routes = [...top.values()].sort((x, y) => (y.net > x.net ? 1 : y.net < x.net ? -1 : 0));

  const cap = big(base[2]), capIn = big(base[3]), paused = big(base[0]) === 1n, best = routes[0] || null;
  const out = { chainId: 1404, from: A, to: B, amountIn: fromUnits(amountIn, A.decimals), amountInWei: amountIn.toString(), updated: new Date().toISOString(),
    router: ROUTER, routerFeePct: Number(big(base[1])) / 100, paused };
  if (!best) return { ...out, best: null, routes: [], note: "No DEX on Nodal can fill this trade right now: there is no pool for it, or not enough in it." };
  const show = (r) => ({ dex: r.s.name, sourceId: r.s.id, path: r.path, amountOut: fromUnits(r.net, B.decimals), amountOutWei: r.net.toString(),
    lessThanBestPct: Number(((best.net - r.net) * 1000000n) / best.net) / 10000 });
  let impact = ref ? null : 0;
  if (best.small > 0n) impact = Math.max(0, Number(1000000000n - (best.gross * ref * 1000000000n) / (best.small * amountIn)) / 10000000);
  const minWei = best.net - (best.net * BigInt(slip)) / 10000n;
  const bdag = [a.path === low(WBDAG) ? amountIn : 0n, b.path === low(WBDAG) ? best.gross : 0n, best.mid].reduce((m, x) => (x > m ? x : m), 0n);
  const over = (cap > 0n && bdag > cap) || (capIn > 0n && amountIn > capIn);
  return { ...out, best: { ...show(best), priceImpactPct: impact === null ? null : Math.round(impact * 100) / 100, slippagePct: slip / 100, minReceived: fromUnits(minWei, B.decimals), minReceivedWei: minWei.toString() },
    routes: routes.map(show), withinBetaLimit: !over, betaLimitBDAG: cap > 0n ? fromUnits(cap, 18) : null };
}

/** Every token with a pool on a DEX that is switched on: [{ address, symbol, name, decimals, dexes }], BDAG first. */
export async function listTokens(read) {
  const on = new Set((await sourcesOf(read)).map((s) => s.key));
  const found = new Map();
  for (const d of DEXES.filter((x) => on.has(x.key))) {
    const [n] = await read([call(d.factory, SEL.allPairsLength)]);
    if (!has(n)) throw new ChainError(d.name + " didn't answer");
    const idx = Array.from({ length: Math.min(Number(big(n)), 200) }, (_, i) => i).filter((i) => !d.hide.has(i));
    const pairs = (await read(idx.map((i) => call(d.factory, SEL.allPairs + word(i))))).filter((h) => has(h)).map((h) => toAddr(h));
    for (const h of await read(pairs.flatMap((p) => [call(p, SEL.token0), call(p, SEL.token1)]))) {
      if (!has(h)) continue;
      const t = low(toAddr(h));
      if (t === low(WBDAG)) continue;
      if (!found.has(t)) found.set(t, new Set());
      found.get(t).add(d.name);
    }
  }
  const all = [...found.keys()], rows = await read(all.flatMap(metaCalls));
  const tokens = all.map((t, i) => { const m = meta(t, rows.slice(i * 3, i * 3 + 3)); return m && { ...m, dexes: [...found.get(t)] }; }).filter(Boolean)
    .sort((x, y) => x.symbol.localeCompare(y.symbol));
  return [{ ...BDAG, dexes: [...new Set([...found.values()].flatMap((s) => [...s]))] }, ...tokens];
}
export const listSources = async (read) => (await sourcesOf(read)).map(({ id, name }) => ({ name, sourceId: id }));
