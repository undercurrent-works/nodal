// The Cloudflare Pages version of /api/rpcs, with the node board, the gateway status file and the
// browser (CORS) checks all stood in for. Run: npm test
import test from "node:test";
import assert from "node:assert/strict";
import { onRequest } from "../../functions/api/rpcs.js";

const board = {
  definitions: [
    { id: "a", host: "rpc.alpha.example", name: "Alpha", role: "community" },
    { id: "b", host: "rpc.beta.example", name: "Beta", role: "community" },
    { id: "c", host: "rpc.fork.example", name: "Fork", role: "flagged" },
  ],
  nodes: [
    { id: "a", verdict: "canonical", chainId: 1404, headDelta: 0, latencyMs: 80 },
    { id: "b", verdict: "canonical", chainId: 1404, headDelta: 1, latencyMs: 120 },
  ],
};
const json = (o, status = 200, h = {}) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", ...h } });
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type" };

function stub({ boardOk = true, betaCors = true } = {}) {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.startsWith("https://bdag.community/")) return boardOk ? json(board) : new Response("down", { status: 503 });
    if (u.endsWith("/status.json")) return new Response("no", { status: 404 });
    if (u.includes("rpc.beta.example") && !betaCors) return new Response("", { status: 200 });
    return json({ jsonrpc: "2.0", id: 1, result: "0x57c" }, 200, cors);
  };
}
const call = (method = "GET") => onRequest({ request: new Request("https://nodal.pages.dev/api/rpcs", { method }), waitUntil() {} });

test("GET returns the list with CORS and an edge cache header", async () => {
  stub();
  const r = await call();
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("access-control-allow-origin"), "*");
  assert.match(r.headers.get("cache-control"), /s-maxage=120/);
  const j = await r.json();
  assert.ok(Array.isArray(j.rpcs) && j.rpcs.length >= 2);
  assert.ok(j.rpcs.some((x) => x.usable));
  assert.deepEqual(j.excluded.map((x) => x.reason), ["fork"]);
});

test("a node browsers can't reach is marked unusable and moved last", async () => {
  stub({ betaCors: false });
  const j = await (await call()).json();
  const beta = j.rpcs.find((x) => x.url.includes("rpc.beta.example"));
  assert.equal(beta.usable, false);
  assert.equal(j.rpcs.at(-1).url, beta.url);
});

test("board down: 502 with no-store, so sites fall back to their built-in list", async () => {
  stub({ boardOk: false });
  const r = await call();
  assert.equal(r.status, 502);
  assert.equal(r.headers.get("cache-control"), "no-store");
});

test("OPTIONS preflight and other methods", async () => {
  assert.equal((await call("OPTIONS")).status, 204);
  assert.equal((await call("POST")).status, 405);
});
