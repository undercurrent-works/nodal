// The swap box for other sites (embed/swap). It shows Nodal's live price and hands over to Nodal with the form filled in.
// There is no wallet in here on purpose: other sites can cover or dress up a frame, so signing only happens on nodaldex.fyi.
import { reader, bestQuote, AMOUNT_RE, isAddress, BadRequest } from "./feed.js";
import { getReadRpcs } from "./rpcRegistry.js";

const $ = (id) => document.getElementById(id), low = (a) => String(a || "").toLowerCase();
const REEF = "0xb7a1e198767bf0fd4c1c3805b9757369e1c3f416", REFRESH_MS = 30000, RETRY_MS = 10000, OLD_MS = 60000;
const q = new URLSearchParams(location.search);
const wanted = (k, d) => { const v = (q.get(k) || "").trim(); return isAddress(v) ? low(v) : /^(bdag|native)$/i.test(v) ? "BDAG" : d; };
let from = wanted("from", "BDAG"), to = wanted("to", from === "BDAG" ? REEF : "BDAG");
if (from === to) to = from === "BDAG" ? REEF : "BDAG";
const amount0 = (q.get("amount") || "").trim();
let tokens = [{ address: null, symbol: "BDAG", name: "BlockDAG" }], turn = 0, timer = 0, last = 0, pricedAt = 0, open = false; // pricedAt: when the price on screen was read; open: the button works

let _read = null;
const read = async (calls) => (_read ||= reader(await getReadRpcs()))(calls);
const keyOf = (t) => (t.address ? low(t.address) : "BDAG");
const short = (a) => a.slice(0, 6) + "…" + a.slice(-4);
const known = (k) => tokens.find((t) => keyOf(t) === k);
const nameOf = (k) => (known(k) ? known(k).symbol : short(k));
const fmt = (s) => { const n = Number(s); return n === 0 ? "0" : n.toLocaleString(undefined, n < 0.000001 ? { maximumSignificantDigits: 3 } : { maximumFractionDigits: n < 1 ? 6 : n < 1000 ? 4 : 2 }); };

function fill() {
  for (const [id, sel] of [["from", from], ["to", to]]) {
    const twice = (s) => tokens.filter((t) => low(t.symbol) === low(s)).length > 1;
    // Two tokens can share a name, so those also show their address.
    $(id).replaceChildren(...[...tokens, ...(known(sel) ? [] : [{ address: sel, symbol: short(sel) }])].map((t) => {
      const o = new Option(twice(t.symbol) ? `${t.symbol} ${short(t.address)}` : t.symbol, keyOf(t)); o.title = t.address ? `${t.name || t.symbol} · ${t.address}` : "BDAG"; return o;
    }));
    $(id).value = sel;
  }
}
function button(text, on) {
  const go = $("go"); go.textContent = text; go.setAttribute("aria-disabled", String(!on));
  if (on) { go.href = `${location.origin}/?${new URLSearchParams({ from, to, amount: $("amt").value })}`; go.removeAttribute("tabindex"); } else { go.removeAttribute("href"); go.tabIndex = -1; }
}
function info(...parts) { // [text, class] pairs; text only, never HTML: names come from the chain
  $("info").replaceChildren(...parts.map(([t, c]) => { const e = document.createElement(c === "b" ? "b" : "span"); if (c && c !== "b") e.className = c; e.textContent = t; return e; }));
}
/* A price that couldn't be refreshed, or is over a minute old, says so and is dimmed, and the button no longer offers to swap
   at it. The button may stay on: it only opens Nodal, which reads a new price of its own before anything can be signed. */
function markOld() {
  if (!pricedAt || $("out").classList.contains("old")) return;
  $("out").classList.add("old");
  info([`This price is from ${new Date(pricedAt).toLocaleTimeString()} and couldn't be updated. Trying again. `, "w"], ...(open ? ["Nodal reads a new price before you swap."] : []).map((t) => [t]));
  if (open) button("Get a new price on Nodal ↗", true);
}
function fresh(at) { pricedAt = at; open = false; $("out").classList.remove("old"); }
function show(r) {
  fresh(r.best ? Date.now() : 0);
  if (!r.best) { $("out").textContent = "–"; info(["No DEX can fill this trade right now. Try a smaller amount or another token."]); return button("No route", false); }
  $("out").textContent = fmt(r.best.amountOut); $("out").title = `${r.best.amountOut} ${r.to.symbol}`;
  const parts = [["Best price: "], [r.best.dex, "b"], [r.best.path.length > 2 ? " (through BDAG). " : ". "]];
  for (const x of r.routes.slice(1, 3)) parts.push([x.lessThanBestPct < 0.01 ? `${x.dex} pays about the same. ` : x.lessThanBestPct >= 99.5 ? `${x.dex} pays almost nothing. ` : `${x.dex} pays ${x.lessThanBestPct.toFixed(x.lessThanBestPct < 1 ? 2 : 1)}% less. `]);
  const i = r.best.priceImpactPct;
  if (i !== null && i >= 3) parts.push([`This size moves the price by ${i.toFixed(1)}%: a smaller amount gets a better rate. `, "w"]);
  if (r.paused) { info(["Nodal is paused right now, so no trades can be made.", "w"]); return button("Paused", false); }
  if (!r.withinBetaLimit) { info(...parts, [`Over the beta limit of ${fmt(r.betaLimitBDAG)} BDAG per trade.`, "w"]); return button("Over the beta limit", false); }
  open = true; info(...parts); button("Swap on Nodal ↗", true);
}
async function quote(quiet) {
  const my = ++turn, amount = $("amt").value; clearTimeout(timer);
  if (!quiet) { fresh(0); $("out").textContent = "–"; $("out").title = ""; info(); }
  if (!AMOUNT_RE.test(amount) || !(Number(amount) > 0)) return button("Enter an amount", false);
  if (!quiet) { $("out").textContent = "…"; button("Getting the price…", false); }
  timer = setTimeout(async () => {
    try {
      const r = await bestQuote(read, { from, to, amount });
      if (my === turn) { last = Date.now(); show(r); }
    } catch (e) {
      if (my !== turn) return;
      if (quiet) { _read = null; last = Date.now() - REFRESH_MS + RETRY_MS; return markOld(); } // the last price stays, marked as old, and the next try comes sooner
      $("out").textContent = "–"; last = Date.now();
      if (e instanceof BadRequest) { info([/isn't a token/.test(e.message) ? "That address isn't a token on chain 1404." : e.message.charAt(0).toUpperCase() + e.message.slice(1) + "."]); return button("Check the trade", false); }
      _read = null; // start from a fresh list of nodes next time
      info(["The price couldn't be read just now. Nodal can still open with this trade filled in."]); button("Open Nodal ↗", true);
    }
  }, quiet ? 0 : 350);
}
$("amt").addEventListener("input", (e) => { const v = e.target.value.replace(",", ".").replace(/[^\d.]/g, "").replace(/(\..*)\./g, "$1"); if (v !== e.target.value) e.target.value = v; quote(); });
$("from").addEventListener("change", (e) => { const v = e.target.value; if (v === to) to = from; from = v; fill(); quote(); });
$("to").addEventListener("change", (e) => { const v = e.target.value; if (v === from) from = to; to = v; fill(); quote(); });
$("flip").addEventListener("click", () => { [from, to] = [to, from]; $("amt").value = ""; fill(); quote(); $("amt").focus(); });
$("home").href = location.origin + "/";
$("amt").value = AMOUNT_RE.test(amount0) ? amount0 : from === "BDAG" ? "1000" : "";
fill(); quote();
fetch("/api/v1/tokens").then((r) => (r.ok ? r.json() : null)).then((j) => { if (j && Array.isArray(j.tokens) && j.tokens.length > 1) { tokens = j.tokens; fill(); } }).catch(() => { /* the two chosen tokens still work */ });
// A new price every 30 seconds, only while someone can see the box.
let seen = true;
function tick() {
  if (pricedAt && Date.now() - pricedAt > OLD_MS) markOld(); // also when a refresh is still waiting, or the tab was asleep
  if (seen && !document.hidden && last && Date.now() - last > REFRESH_MS) { last = Date.now(); quote(true); }
}
if (typeof IntersectionObserver !== "undefined") new IntersectionObserver((e) => { seen = e[0].isIntersecting; tick(); }).observe(document.body);
document.addEventListener("visibilitychange", tick);
setInterval(tick, 5000);
