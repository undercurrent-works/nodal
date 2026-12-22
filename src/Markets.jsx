// Markets: every Reef pool with its price, change, volume, buys/sells, liquidity and LP lock, from Reef Terminal's
// data (data.reefdex.fyi/api/terminal: worked out from each pool's own swaps on chain 1404; prices in BDAG, no
// dollar values). Nodal routes through Reef today, so these are the markets Nodal can trade. "Swap" fills Nodal's
// swap form with BDAG -> that token; "Chart" opens the token's page on reefdex.fyi (candles and recent trades).
import { useEffect, useMemo, useState } from "react";
import { sameName } from "./TokenPicker.jsx";
import { fmtTickPrice } from "./Ticker.jsx";

const DATA = "https://data.reefdex.fyi";
const LOGO_API = "https://logos.reefdex.fyi";
const WINS = [["m5", "5m"], ["h1", "1h"], ["h4", "4h"], ["d1", "24h"]];
const VIEWS = [["trending", "Trending"], ["new", "New"], ["gainers", "Gainers"]];
const hue = (addr) => parseInt(String(addr).slice(2, 8), 16) % 360;

const compact = (v) => {
  if (v === null || v === undefined || !isFinite(v)) return "–";
  if (v >= 1e9) return (v / 1e9).toFixed(2).replace(/\.?0+$/, "") + "B";
  if (v >= 1e6) return (v / 1e6).toFixed(2).replace(/\.?0+$/, "") + "M";
  if (v >= 1e3) return (v / 1e3).toFixed(1).replace(/\.0$/, "") + "K";
  return v >= 1 ? v.toFixed(v >= 100 ? 0 : 1) : v > 0 ? v.toPrecision(2) : "0";
};
const age = (ts) => {
  if (!ts) return "–";
  const s = Date.now() / 1000 - ts;
  return s < 3600 ? Math.max(1, Math.round(s / 60)) + "m" : s < 86400 ? Math.round(s / 3600) + "h" : s < 86400 * 60 ? Math.round(s / 86400) + "d" : Math.round(s / (86400 * 30)) + "mo";
};

function Price({ v }) {
  const p = fmtTickPrice(v);
  return <span className="n-mk-mono">{typeof p === "string" ? p : <>0.0<sub>{p.zeros}</sub>{p.digits}</>}</span>;
}
function Chg({ v }) {
  if (v === null || v === undefined) return <span className="n-mk-chg flat">–</span>;
  const cls = v > 0.05 ? "up" : v < -0.05 ? "down" : "flat";
  return <span className={`n-mk-chg ${cls}`}>{(v > 0 ? "+" : "") + v.toFixed(Math.abs(v) >= 100 ? 0 : 2)}%</span>;
}

function load(key, dflt) {
  try { return JSON.parse(localStorage.getItem("nodalMarkets") || "{}")[key] || dflt; } catch (e) { return dflt; }
}

export default function Markets({ active }) {
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState(false);
  const [updated, setUpdated] = useState(0);
  const [block, setBlock] = useState(0);
  const [logos, setLogos] = useState({});
  const [win, setWin] = useState(() => load("win", "d1"));
  const [view, setView] = useState(() => load("view", "trending"));

  useEffect(() => {
    try { localStorage.setItem("nodalMarkets", JSON.stringify({ win, view })); } catch (e) {}
  }, [win, view]);

  // Only fetch while the Markets view is open (and once it has been opened), every 60 seconds.
  useEffect(() => {
    if (!active) return;
    let alive = true;
    const get = async () => {
      try {
        const r = await fetch(DATA + "/api/terminal", { signal: AbortSignal.timeout(10000) });
        const j = r.ok ? await r.json() : null;
        if (!alive) return;
        if (!j || !Array.isArray(j.pools)) throw new Error("no data");
        setRows(j.pools); setUpdated(j.updated || 0); setBlock(j.block || 0); setErr(false);
      } catch (e) { if (alive) setErr(true); }
    };
    get();
    const id = setInterval(get, 60000);
    return () => { alive = false; clearInterval(id); };
  }, [active]);

  useEffect(() => {
    if (!active) return;
    fetch(LOGO_API + "/logos/1404", { signal: AbortSignal.timeout(6000) }).then((r) => r.json()).then((j) => setLogos(j.tokens || {})).catch(() => {});
  }, [active]);

  const list = useMemo(() => {
    if (!rows) return [];
    const n = (p) => p.txns[win][0] + p.txns[win][1];
    const l = [...rows];
    if (view === "new") return l.sort((a, b) => (b.created || 0) - (a.created || 0));
    if (view === "gainers") return l.filter((p) => p.change[win] != null).sort((a, b) => b.change[win] - a.change[win]);
    return l.sort((a, b) => n(b) - n(a) || b.vol[win] - a.vol[win] || b.liquidityBDAG - a.liquidityBDAG);
  }, [rows, win, view]);

  const swap = (p) => (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
    e.preventDefault();
    window.location.hash = "#swap";
    // The swap view mounts with the page, so the form is listening already.
    window.dispatchEvent(new CustomEvent("nodal-pick", { detail: { from: "BDAG", to: p.token } }));
  };
  const twins = useMemo(() => (rows || []).map((p) => ({ address: p.token, symbol: p.symbol })), [rows]);
  const winLabel = WINS.find((w) => w[0] === win)[1];

  return (
    <section className="n-mk" aria-labelledby="n-mk-title">
      <div className="n-mk-head">
        <div>
          <h1 id="n-mk-title">Markets</h1>
          <p>Every pool Nodal can route through today, from Reef Terminal. Prices in BDAG, worked out from each pool's own trades on chain 1404.</p>
        </div>
        <a className="n-mk-ext" href="https://reefdex.fyi/#terminal" target="_blank" rel="noopener">Full terminal on Reef →</a>
      </div>

      <div className="n-mk-bar">
        <div className="n-mk-seg" role="group" aria-label="List">
          {VIEWS.map(([k, l]) => <button key={k} type="button" className={view === k ? "on" : ""} aria-pressed={view === k} onClick={() => setView(k)}>{l}</button>)}
        </div>
        <div className="n-mk-seg" role="group" aria-label="Time window">
          {WINS.map(([k, l]) => <button key={k} type="button" className={win === k ? "on" : ""} aria-pressed={win === k} onClick={() => setWin(k)}>{l}</button>)}
        </div>
        <span className="n-mk-upd" title={updated ? new Date(updated * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + " your time. Every Reef swap is indexed about once a minute." : ""}>
          {updated ? `Updated ${new Date(updated * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC${block ? " · block " + Number(block).toLocaleString("en-US") : ""}` : ""}
        </span>
      </div>

      <div className="n-mk-box">
        <table className="n-mk-table">
          <thead>
            <tr>
              <th>Token</th><th className="n-mk-sm">Age</th><th>Price</th>
              <th>{winLabel}</th><th className="n-mk-sm">{win === "d1" ? "1h" : "24h"}</th>
              <th>Vol {winLabel}</th><th className="n-mk-md">Buys / sells {winLabel}</th>
              <th className="n-mk-md">Liquidity</th><th className="n-mk-md">LP locked</th><th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {list.map((p) => {
              const [b, s] = p.txns[win], lp = p.lpLockedPct, h = hue(p.token);
              return (
                <tr key={p.pair || p.token}>
                  <td>
                    <div className="n-mk-tok">
                      {logos[p.token]
                        ? <img src={`${LOGO_API}/logo/1404/${p.token}?v=${encodeURIComponent(logos[p.token])}`} alt="" loading="lazy" />
                        : <span className="n-mk-dot" style={{ background: `radial-gradient(circle at 50% 22%,hsl(${h} 85% 85%),hsl(${h} 62% 48%) 62%,hsl(${h} 70% 16%))` }}>{(p.symbol || "?").slice(0, 1)}</span>}
                      <a href={`https://reefdex.fyi/token/?a=${p.token}`} target="_blank" rel="noopener" title={`${p.symbol} chart and trades on Reef`}><b>{p.symbol}</b>{p.warning && <span className="n-mk-warn" title={`${p.warning.text}${p.warning.at ? " on " + new Date(p.warning.at * 1000).toUTCString().slice(5, 22) + " UTC" : ""}. Treat any price move here with care.`}>⚠ {p.warning.kind === "drained" ? "Drained" : "Crashed"}</span>}<small>{p.name || ""}{sameName({ address: p.token, symbol: p.symbol }, twins) && <em title="Another token here has the same name. Check the address.">{p.token.slice(0, 6)}…{p.token.slice(-4)}</em>}</small></a>
                    </div>
                  </td>
                  <td className="n-mk-sm n-mk-dim">{age(p.created)}</td>
                  <td><Price v={p.price} /></td>
                  <td><Chg v={p.change[win]} /></td>
                  <td className="n-mk-sm"><Chg v={win === "d1" ? p.change.h1 : p.change.d1} /></td>
                  <td className="n-mk-mono">{p.vol[win] ? compact(p.vol[win]) : "–"}</td>
                  <td className="n-mk-md">{b + s ? <><span className="n-mk-chg up">{b}</span> / <span className="n-mk-chg down">{s}</span></> : <span className="n-mk-dim">–</span>}</td>
                  <td className="n-mk-md n-mk-mono">{compact(p.liquidityBDAG)}</td>
                  <td className="n-mk-md">{lp == null ? <span className="n-mk-dim">–</span> : <span className={`n-mk-lp ${lp >= 90 ? "ok" : "warn"}`}>{lp >= 99.95 ? "100" : lp.toFixed(lp >= 10 ? 0 : 1)}%</span>}</td>
                  <td className="n-mk-act">
                    <a className="n-mk-swap" href={`/?from=BDAG&to=${encodeURIComponent(p.token)}#swap`} onClick={swap(p)}>Swap</a>
                    <a className="n-mk-chart" href={`https://reefdex.fyi/token/?a=${p.token}`} target="_blank" rel="noopener" aria-label={`${p.symbol} chart on Reef`}>Chart</a>
                  </td>
                </tr>
              );
            })}
            {rows && !list.length && <tr><td colSpan={10} className="n-mk-empty">{view === "gainers" ? "No trades in this window yet." : "No pools yet."}</td></tr>}
            {!rows && <tr><td colSpan={10} className="n-mk-empty">{err ? "Couldn't load markets just now. It tries again every minute." : "Loading markets…"}</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="n-mk-note">Volume and liquidity in BDAG. Change compares the latest pool price with the price at the start of the window. Data: Reef Terminal (reefdex.fyi, Terminal tab).</p>
    </section>
  );
}

export const marketsCss = `
.n-mk{box-sizing:border-box;max-width:1080px;margin:20px auto 0;padding:0 24px;position:relative;z-index:1}
.n-mk-head{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:14px}
.n-mk-head h1{font:800 clamp(26px,5vw,36px)/1.1 'Bricolage Grotesque','Instrument Sans',sans-serif;margin:0 0 6px;color:var(--n-ink)}
.n-mk-head p{margin:0;color:var(--n-muted);font-size:14px;max-width:560px;line-height:1.5}
.n-mk-ext{font-size:13px;color:var(--n-cyan);text-decoration:none;white-space:nowrap}
.n-mk-ext:hover{text-decoration:underline}
.n-mk-bar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px}
.n-mk-seg{display:flex;gap:2px;background:var(--n-surface0);border:1px solid var(--n-border2);border-radius:10px;padding:3px}
.n-mk-seg button{font:600 13px/1 'Instrument Sans',sans-serif;color:var(--n-muted);background:none;border:0;border-radius:7px;padding:7px 11px;cursor:pointer}
.n-mk-seg button:hover{color:var(--n-ink)}
.n-mk-seg button.on{background:var(--n-raised2);color:var(--n-ink)}
.n-mk-upd{margin-left:auto;font-size:12px;color:var(--n-dim2)}
.n-mk-box{background:var(--n-shell);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);border:1px solid var(--n-line-strong);border-radius:18px;overflow:hidden}
.n-mk-table{width:100%;border-collapse:collapse;font-size:13.5px}
.n-mk-table th{text-align:left;font-weight:600;font-size:11.5px;letter-spacing:.02em;color:var(--n-dim2);padding:11px 10px;border-bottom:1px solid var(--n-line-strong);white-space:nowrap}
.n-mk-table td{padding:10px;border-bottom:1px solid color-mix(in srgb,var(--n-white-ov) 6%,transparent);color:var(--n-ink);white-space:nowrap;vertical-align:middle}
.n-mk-table tr:last-child td{border-bottom:0}
.n-mk-table tbody tr:hover td{background:color-mix(in srgb,var(--n-white-ov) 3%,transparent)}
.n-mk-table th:first-child,.n-mk-table td:first-child{padding-left:16px}
.n-mk-tok{display:flex;align-items:center;gap:10px;min-width:0}
.n-mk-tok img,.n-mk-dot{width:28px;height:28px;border-radius:50%;flex:none;object-fit:cover}
.n-mk-dot{display:grid;place-items:center;font:800 12px/1 'Bricolage Grotesque',sans-serif;color:#fff;text-shadow:0 1px 2px rgba(0,0,0,.45)}
.n-mk-warn{display:inline-block;margin-left:6px;padding:1px 7px;border-radius:999px;font-size:11px;font-weight:700;color:#ffb4a8;background:rgba(255,99,71,.14);border:1px solid rgba(255,99,71,.35);vertical-align:2px;white-space:nowrap}
.n-mk-tok a{color:inherit;text-decoration:none}
.n-mk-tok a:hover b{color:var(--n-cyan)}
.n-mk-tok b{display:block;font-weight:700}
.n-mk-tok small{display:block;font-size:11.5px;color:var(--n-dim2);max-width:150px;overflow:hidden;text-overflow:ellipsis}
.n-mk-tok small em{font-style:normal;margin-left:5px;color:var(--n-amber)}
:root[data-theme="light"] .n-mk-tok small em{color:#8a5a12}
.n-mk-mono{font-family:'Space Mono',monospace;font-size:12.5px}
.n-mk-mono sub{font-size:.75em}
.n-mk-dim{color:var(--n-dim2)}
.n-mk-chg{font-weight:600;font-variant-numeric:tabular-nums}
.n-mk-chg.up{color:var(--n-dot-ok)}.n-mk-chg.down{color:var(--n-red)}.n-mk-chg.flat{color:var(--n-dim2)}
.n-mk-lp{font-size:12px;font-weight:600;padding:2px 7px;border-radius:999px}
.n-mk-lp.ok{color:var(--n-dot-ok);background:color-mix(in srgb,var(--n-dot-ok) 14%,transparent)}
.n-mk-lp.warn{color:var(--n-coral);background:color-mix(in srgb,var(--n-coral) 14%,transparent)}
.n-mk-act{text-align:right;padding-right:14px !important}
.n-mk-act a{font-size:12.5px;font-weight:600;text-decoration:none;border-radius:8px;padding:6px 10px;display:inline-block}
.n-mk-swap{background:var(--n-cyan);color:var(--n-bg)}
.n-mk-swap:hover{filter:brightness(1.1)}
.n-mk-chart{color:var(--n-muted);margin-left:4px}
.n-mk-chart:hover{color:var(--n-ink)}
.n-mk-empty{text-align:center;color:var(--n-muted);padding:28px 10px !important}
.n-mk-note{font-size:12px;color:var(--n-dim2);line-height:1.5;margin:10px 2px 0}
@media (max-width:820px){.n-mk-md{display:none}}
@media (max-width:560px){
  .n-mk{padding:0 12px}
  .n-mk-sm{display:none}
  .n-mk-upd{flex-basis:100%;margin-left:0;font-size:11.5px}
  .n-mk-box{overflow-x:auto}
  .n-mk-table{font-size:12.5px}
  .n-mk-table td,.n-mk-table th{padding:9px 5px}
  .n-mk-table th:first-child,.n-mk-table td:first-child{padding-left:10px}
  .n-mk-tok{gap:7px}
  .n-mk-tok img,.n-mk-dot{width:22px;height:22px}
  .n-mk-tok small{display:none}
  .n-mk-tok small:has(em){display:block;font-size:0}
  .n-mk-tok small em{margin:0;font-size:11px}
  .n-mk-mono{font-size:11.5px}
  .n-mk-act a{padding:5px 8px;font-size:12px}
  .n-mk-chart{display:none !important}
}
`;
