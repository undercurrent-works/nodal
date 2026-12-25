// GET /api/rpcs on Cloudflare Pages: the live BlockDAG RPC list, shared by nodaldex.fyi, handshakeotc.fyi,
// reefdex.fyi and cookedmeme.fyi. Same logic as the old Vercel function (api/rpcs.js; the domain moved to
// Cloudflare on 16 Dec 2026): proxies bdag.community's node board, puts the community gateway first when its status file says
// it is healthy, then checks each node the way a browser would (CORS) and marks failures unusable.
// Cached at Cloudflare's edge for 2 minutes. Every site keeps a built-in list to fall back on.
import { toRpcList, withGateway, withBrowserCheck, GATEWAY_STATUS_URL } from "../../api/_rpcList.js";

const SOURCE = "https://bdag.community/api/nodes";
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS" };
const TTL = 120;

export async function buildList(fetchImpl = fetch) {
  const [boardRes, gwRes] = await Promise.allSettled([
    fetchImpl(SOURCE, { headers: { accept: "application/json", "user-agent": "nodaldex.fyi rpc-list" }, signal: AbortSignal.timeout(8000) })
      .then(async (r) => { if (!r.ok) throw new Error("node board returned " + r.status); return toRpcList(await r.json()); }),
    fetchImpl(GATEWAY_STATUS_URL, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(4000) })
      .then((r) => (r.ok ? r.json() : null)),
  ]);
  const board = boardRes.status === "fulfilled" ? boardRes.value : null;
  const gwStatus = gwRes.status === "fulfilled" ? gwRes.value : null;
  const list = await withBrowserCheck(withGateway(board, gwStatus));
  if (!list.rpcs.some((r) => r.usable)) {
    throw new Error(boardRes.status === "rejected" ? String((boardRes.reason && boardRes.reason.message) || boardRes.reason) : "node board lists no usable RPCs");
  }
  return list;
}

export async function onRequest({ request, waitUntil }) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: CORS });
  // Edge cache: one fresh build every 2 minutes per Cloudflare location, not one per visitor.
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const key = new Request(new URL("/api/rpcs", request.url).toString(), { method: "GET" });
  if (cache) { const hit = await cache.match(key); if (hit) return hit; }
  try {
    const list = await buildList();
    const res = new Response(JSON.stringify(list), {
      headers: { ...CORS, "content-type": "application/json", "Cache-Control": `public, max-age=60, s-maxage=${TTL}, stale-while-revalidate=600` },
    });
    if (cache) waitUntil(cache.put(key, res.clone()));
    return res;
  } catch (e) {
    return new Response(JSON.stringify({ error: String((e && e.message) || e) }), {
      status: 502, headers: { ...CORS, "content-type": "application/json", "Cache-Control": "no-store" },
    });
  }
}
