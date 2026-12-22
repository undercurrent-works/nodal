import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, X } from "lucide-react";

/* Choosing a token (22 Dec 2026): logo, name, address and search. It replaced a plain drop-down that showed only the
 * ticker, where two tokens with the same name (Mauro and MAURO) couldn't be told apart. */
const LOGO_API = "https://logos.reefdex.fyi";
let logosPromise = null;
function loadLogos() {
  if (!logosPromise) {
    logosPromise = fetch(LOGO_API + "/logos/1404", { signal: AbortSignal.timeout(6000) })
      .then((r) => r.json())
      .then((j) => Object.fromEntries(Object.entries(j.tokens || {}).filter(([a, v]) => /^0x[0-9a-f]{40}$/.test(a) && /^[0-9a-f]{1,64}$/.test(v))))
      .catch(() => { logosPromise = null; return {}; });
  }
  return logosPromise;
}
function useLogos() {
  const [logos, setLogos] = useState({});
  useEffect(() => { let on = true; loadLogos().then((l) => on && setLogos(l)); return () => { on = false; }; }, []);
  return logos;
}
const lc = (a) => String(a || "").toLowerCase();
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");
export const sameName = (t, list) => !t.native && list.some((x) => lc(x.address) !== lc(t.address) && lc(x.symbol) === lc(t.symbol));

export function TokenIcon({ token, logos, size = 28 }) {
  const v = !token.native && logos[lc(token.address)];
  const s = { width: size, height: size, borderRadius: "50%", flex: "none" };
  if (v) return <img src={`${LOGO_API}/logo/1404/${lc(token.address)}?v=${v}`} alt="" style={{ ...s, objectFit: "cover" }} />;
  const h = token.native ? 275 : parseInt(lc(token.address).slice(2, 8), 16) % 360;
  return (
    <span aria-hidden="true" style={{ ...s, display: "grid", placeItems: "center", font: `800 ${Math.round(size * 0.42)}px/1 'Bricolage Grotesque',sans-serif`, color: "#fff", textShadow: "0 1px 2px rgba(0,0,0,.45)", background: `radial-gradient(circle at 50% 22%,hsl(${h} 85% 85%),hsl(${h} 62% 48%) 62%,hsl(${h} 70% 16%))` }}>
      {String(token.symbol || "?").slice(0, 1)}
    </span>
  );
}

export default function TokenPicker({ tokens, value, onPick, label, testid, loading }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const dlg = useRef(null);
  const logos = useLogos();
  useEffect(() => {
    const d = dlg.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  const hits = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return tokens;
    return tokens.filter((t) => lc(t.symbol).includes(s) || lc(t.name).includes(s) || (s.length > 3 && lc(t.address).includes(s)));
  }, [q, tokens]);
  const pick = (t) => { setOpen(false); onPick(t); };
  return (
    <>
      <button type="button" className="n-tp" data-testid={testid} aria-haspopup="dialog" aria-label={`${label}: ${value ? value.symbol : "none chosen"}`} onClick={() => { setQ(""); setOpen(true); }}>
        {value ? <><TokenIcon token={value} logos={logos} size={24} /><b>{value.symbol}</b></> : <b>Select</b>}
        <ChevronDown size={15} />
      </button>
      <dialog ref={dlg} className="n-tpd" aria-label={label} onClose={() => setOpen(false)} onClick={(e) => { if (e.target === dlg.current) setOpen(false); }}>
        {open && (
          <div className="n-tpbox">
            <div className="n-tphead"><h2>{label}</h2><button type="button" aria-label="Close" onClick={() => setOpen(false)}><X size={18} /></button></div>
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or address" aria-label="Search tokens" autoComplete="off" spellCheck="false"
              autoFocus={typeof matchMedia !== "undefined" && matchMedia("(hover:hover)").matches}
              onKeyDown={(e) => { if (e.key === "Enter" && hits.length) { e.preventDefault(); pick(hits[0]); } }} />
            <div className="n-tplist">
              {hits.map((t) => (
                <button type="button" key={t.native ? "native" : t.address} className={value && lc(value.address) === lc(t.address) ? "on" : ""} onClick={() => pick(t)}>
                  <TokenIcon token={t} logos={logos} size={32} />
                  <span className="n-tpn"><b>{t.symbol}</b><small>{t.native ? "The coin of chain 1404" : t.name}</small></span>
                  {!t.native && <span className={"n-tpa" + (sameName(t, tokens) ? " twin" : "")} title={t.address}>{short(t.address)}{sameName(t, tokens) && <small>name used twice</small>}</span>}
                </button>
              ))}
              {!hits.length && <p>No token with a pool matches “{q.trim()}”.</p>}
              {loading && <p>Loading tokens…</p>}
            </div>
            <p className="n-tpnote">These are tokens with a pool Nodal can route through. Anyone can create a token with any name, so check the address before you trade.</p>
          </div>
        )}
      </dialog>
    </>
  );
}

export const pickerCss = `
.n-tp{flex:none;display:inline-flex;align-items:center;gap:7px;max-width:170px;min-height:40px;padding:6px 11px 6px 8px;border-radius:999px;border:1px solid color-mix(in srgb,var(--n-white-ov) 12%,transparent);background:var(--n-raised);color:var(--n-ink);font:700 14.5px/1 'Instrument Sans',sans-serif;cursor:pointer}
:root[data-theme="light"] .n-tp{border-color:var(--n-line-strong)}
.n-tp:hover{border-color:var(--n-cyan)}
.n-tp b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;line-height:1.3}
.n-tp svg{flex:none;color:var(--n-muted)}
dialog.n-tpd{width:min(430px,calc(100vw - 28px));max-height:min(620px,84vh);padding:0;border:1px solid var(--n-line-strong);border-radius:18px;background:var(--n-surface);color:var(--n-ink);box-shadow:0 30px 70px -20px rgba(0,0,0,.6);overflow:hidden}
dialog.n-tpd::backdrop{background:color-mix(in srgb,var(--n-bg) 72%,transparent);backdrop-filter:blur(4px)}
.n-tpbox{display:flex;flex-direction:column;max-height:min(620px,84vh);padding:18px}
.n-tpbox *{box-sizing:border-box}
.n-tphead{display:flex;align-items:center;justify-content:space-between;margin-bottom:12px}
.n-tphead h2{margin:0;font:800 18px/1.2 'Bricolage Grotesque','Instrument Sans',sans-serif}
.n-tphead button{display:grid;place-items:center;width:34px;height:34px;border:0;border-radius:9px;background:var(--n-raised);color:var(--n-muted);cursor:pointer}
.n-tpbox input{width:100%;padding:11px 13px;border:1px solid var(--n-line-strong);border-radius:11px;background:var(--n-surface0);color:var(--n-ink);font:500 15px 'Instrument Sans',sans-serif}
.n-tpbox input:focus{outline:2px solid var(--n-cyan);outline-offset:-1px}
.n-tplist{flex:1;min-height:0;overflow-y:auto;margin:10px -8px 0;padding:0 8px}
.n-tplist button{display:flex;align-items:center;gap:11px;width:100%;min-height:54px;padding:8px;border:0;border-radius:11px;background:none;color:var(--n-ink);text-align:left;cursor:pointer}
.n-tplist button:hover,.n-tplist button:focus-visible,.n-tplist button.on{background:var(--n-raised)}
.n-tpn{flex:1;min-width:0}
.n-tpn b{display:block;font:700 15px/1.3 'Instrument Sans',sans-serif}
.n-tpn small{display:block;font:500 12.5px/1.35 'Instrument Sans',sans-serif;color:var(--n-dim2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.n-tpa{font:400 12px/1.35 'Space Mono',monospace;color:var(--n-dim2);text-align:right}
.n-tpa small{display:block;font:500 11.5px/1.35 'Instrument Sans',sans-serif}
.n-tpa.twin{color:var(--n-amber)}
:root[data-theme="light"] .n-tpa.twin{color:#8a5a12}
.n-tplist p{margin:14px 8px;font-size:14px;color:var(--n-muted)}
.n-tpnote{margin:12px 0 0;font-size:12.5px;line-height:1.5;color:var(--n-dim2)}
`;
