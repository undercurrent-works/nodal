// Nodal's free price feed (31 Dec 2026). Cloudflare Pages Function, read-only, no key.
//   GET /api/v1/quote?from=BDAG&to=0x…&amount=1000[&slippage=0.5]   the best price for a swap, and what each DEX pays
//   GET /api/v1/tokens                                              every token Nodal can trade
//   GET /api/v1/dexes                                               the DEXes Nodal compares
// It never builds, signs or sends a transaction. Docs: https://nodaldex.fyi/developers
import { reader, bestQuote, listTokens, listSources, BadRequest } from "../../../src/feed.js";
import { FALLBACK_RPCS } from "../../../src/rpcRegistry.js";

const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, OPTIONS" };
const DOCS = "https://nodaldex.fyi/developers";
const json = (body, status = 200, cache = "no-store") => new Response(JSON.stringify(body), { status, headers: { ...CORS, "content-type": "application/json; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": cache } });

// The nodes /api/rpcs last found healthy, or the built-in list.
async function nodes(cache, origin) {
  try {
    const hit = cache && (await cache.match(new Request(origin + "/api/rpcs")));
    const urls = hit ? (await hit.json()).rpcs.filter((r) => r.usable).map((r) => r.url) : [];
    if (urls.length) return urls.slice(0, 6);
  } catch { /* the built-in list */ }
  return FALLBACK_RPCS;
}

export async function onRequest({ request, params, waitUntil }) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...CORS, "access-control-max-age": "86400" } });
  if (request.method !== "GET") return json({ error: "Only GET is supported.", docs: DOCS }, 405);
  const url = new URL(request.url), q = url.searchParams;
  const what = (params.route || []).join("/").toLowerCase();
  // One stored answer per question: anything else in the address is ignored, so it can't force a fresh read.
  let key, keep, work;
  if (what === "quote") {
    const ask = { from: (q.get("from") || "").trim().toLowerCase(), to: (q.get("to") || "").trim().toLowerCase(), amount: (q.get("amount") || "").trim(), slippagePct: (q.get("slippage") || "0.5").trim() };
    key = "quote?" + new URLSearchParams(ask); keep = 10;
    work = (read) => bestQuote(read, ask).then((r) => (r.best ? { ...r, swapUrl: `https://nodaldex.fyi/?${new URLSearchParams({ from: r.from.address || "BDAG", to: r.to.address || "BDAG", amount: r.amountIn })}` } : r));
  } else if (what === "tokens") { key = "tokens"; keep = 300; work = async (read) => ({ chainId: 1404, updated: new Date().toISOString(), tokens: await listTokens(read) }); }
  else if (what === "dexes") { key = "dexes"; keep = 300; work = async (read) => ({ chainId: 1404, updated: new Date().toISOString(), dexes: await listSources(read) }); }
  else return json({ error: "Not found.", endpoints: ["/api/v1/quote?from=BDAG&to=<token address>&amount=1000", "/api/v1/tokens", "/api/v1/dexes"], docs: DOCS }, 404);

  const cache = typeof caches !== "undefined" ? caches.default : null;
  const stored = new Request(url.origin + "/api/v1/" + key);
  if (cache) { const hit = await cache.match(stored); if (hit) return hit; }
  try {
    const res = json(await work(reader(await nodes(cache, url.origin))), 200, `public, max-age=${keep}`);
    if (cache) waitUntil(cache.put(stored, res.clone()));
    return res;
  } catch (e) {
    if (e instanceof BadRequest) return json({ error: e.message, docs: DOCS }, 400);
    return json({ error: "The chain couldn't be read just now. Please try again in a moment." }, 503);
  }
}
