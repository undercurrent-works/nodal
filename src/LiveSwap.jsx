import React, { useState, useEffect, useRef, useCallback } from "react";
import { BrowserProvider, Contract, Interface, JsonRpcProvider, ZeroAddress, decodeBytes32String, formatUnits, getAddress, parseUnits } from "ethers";
import "./approvals.js"; // sets window.UWApprovals: the shared "Your approvals" check used on Reef, Nodal and Handshake
import { getReadRpcs } from "./rpcRegistry.js";
import { tokenCheckFor, worstOf, taxCheck, isTaxed } from "./tokenCheck.js";
import { loadOffers, offersFor, betterBy, pickOffer, offerUrl } from "./handshake.js";
import TokenPicker from "./TokenPicker.jsx";
import { ArrowDownUp, AlertTriangle, Loader2, Wallet, Check, ExternalLink } from "lucide-react";

/* ---------------------------------------------------------------------------
 * Live swap: real quotes and real trades through NodalRouter on chain 1404.
 *
 * Flow: pick tokens → find a route in Reef's pools (direct pair, else via
 * WBDAG) → NodalRouter.quoteAll ranks every registered source by net output
 * (after Nodal's fee) → user signs approve (ERC20 in only) + swap.
 *
 * Safety rails mirrored from the contract so users see problems before they
 * sign: paused(), per-token maxAmountIn caps, balance check, slippage floor
 * (minNetAmountOut), deadline from chain time, price-impact warnings.
 *
 * Addresses can be overridden with VITE_* env vars (used for local testing
 * against a Hardhat node); the defaults are the live mainnet deployment.
 * ------------------------------------------------------------------------- */

const env = (typeof import.meta !== "undefined" && import.meta.env) || {};
const CFG = {
  chainId: Number(env.VITE_CHAIN_ID || 1404),
  rpc: env.VITE_RPC_URL || null, // local testing override; otherwise the live list (rpcRegistry.js)
  router: env.VITE_NODAL_ROUTER || "0x085f21378683Ca64425c39d751ce44DDe890137D",
  // Token discovery and path finding use Reef's factory, since Reef is the live source.
  // When a second DEX is registered, extend discovery to its factory too.
  factory: env.VITE_REEF_FACTORY || "0x9603042044b6B1A1637c508F731ba01219142239",
  wbdag: env.VITE_WBDAG || "0x62ba5c4F067989a7f6644488C875bEa69Bfa1FBA",
  explorer: env.VITE_EXPLORER || "https://explorer.east.bdag-us.org",
};

const NATIVE = { symbol: "BDAG", name: "BlockDAG", decimals: 18, address: null, native: true };
const REEF_TOKEN = "0xb7a1e198767bf0fd4c1c3805b9757369e1c3f416";
const GAS_KEEP = parseUnits("0.002", 18); // "Balance" leaves this much BDAG for the network fee
const DEADLINE_SECS = 1200;
const WARN_IMPACT = 3;
const HIGH_IMPACT = 10;
const MAX_IMPACT = 30;
const REFRESH_EVERY_S = 20;
const SLIPPAGE_PRESETS = [50, 100, 300]; // basis points

const ROUTER_ABI = [
  "function quoteAll(uint256 amountIn, address[] path) view returns (bytes32[] ids, uint256[] grossOuts, uint256[] fees, uint256[] netOuts)",
  "function sources(bytes32) view returns (address router, string name, bool active)",
  "function paused() view returns (bool)",
  "function maxAmountIn(address) view returns (uint256)",
  "function feeBps() view returns (uint16)",
  "function swapExactTokensForTokens(bytes32 sourceId, uint256 amountIn, uint256 minNetAmountOut, address[] path, uint256 deadline) returns (uint256)",
  "function swapExactBDAGForTokens(bytes32 sourceId, uint256 minNetAmountOut, address[] path, uint256 deadline) payable returns (uint256)",
  "function swapExactTokensForBDAG(bytes32 sourceId, uint256 amountIn, uint256 minNetAmountOut, address[] path, uint256 deadline) returns (uint256)",
];
const ERC20_ABI = [
  "function symbol() view returns (string)",
  "function name() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
];
const FACTORY_ABI = [
  "function getPair(address,address) view returns (address)",
  "function allPairsLength() view returns (uint256)",
  "function allPairs(uint256) view returns (address)",
];
const PAIR_ABI = ["function token0() view returns (address)", "function token1() view returns (address)"];

/* ---------------- read-only provider with RPC failover ---------------- */

let _ro = null;
async function readProvider() {
  if (_ro) return _ro;
  const urls = CFG.rpc ? [CFG.rpc] : await getReadRpcs();
  for (const url of urls) {
    const p = new JsonRpcProvider(url, CFG.chainId, { staticNetwork: true, batchMaxCount: 20 }); // public nodes refuse bigger batches (20 or 50)
    try {
      await Promise.race([p.getBlockNumber(), new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 6000))]);
      _ro = p;
      return p;
    } catch {
      p.destroy();
    }
  }
  throw new Error("Couldn't reach any BlockDAG RPC endpoint. Check your connection and try again.");
}
function resetReadProvider() {
  if (_ro) _ro.destroy();
  _ro = null;
}

/* ---------------- helpers ---------------- */

const lc = (a) => (a ? a.toLowerCase() : a);
const wrapped = (t) => (t.native ? CFG.wbdag : t.address);
const tokenKey = (t) => (t.native ? "native" : lc(t.address));

// ---- Shareable quote links -------------------------------------------------
// A link like /?from=BDAG&to=COOKED&amount=25 opens the swap with the pair and amount filled in.
// It only fills the form: nothing is quoted-and-signed on its own, and the user still confirms in their wallet.
const AMOUNT_RE = /^\d{1,18}(\.\d{1,18})?$/;
export function parseShareParams(search) {
  try {
    const q = new URLSearchParams(search || "");
    const from = (q.get("from") || "").trim().slice(0, 64);
    const to = (q.get("to") || "").trim().slice(0, 64);
    const rawAmount = (q.get("amount") || "").trim();
    return { from, to, amount: AMOUNT_RE.test(rawAmount) ? rawAmount : "", present: Boolean(from || to || rawAmount) };
  } catch {
    return { from: "", to: "", amount: "", present: false };
  }
}
// ref is a symbol ("BDAG", "COOKED") or an address; matching ignores case. "native" means BDAG.
export function resolveToken(tokens, ref) {
  if (!ref) return null;
  const r = ref.toLowerCase();
  if (r === "native") return tokens.find((t) => t.native) || null;
  const byAddr = tokens.find((t) => t.address && t.address.toLowerCase() === r);
  if (byAddr) return byAddr;
  const bySym = tokens.filter((t) => (t.symbol || "").toLowerCase() === r);
  return bySym.length === 1 ? bySym[0] : null; // an ambiguous symbol must be given as an address
}
export function buildShareUrl(base, tokens, fromToken, toToken, amount) {
  const ref = (t) => (t.native ? "BDAG" : tokens.filter((x) => (x.symbol || "").toLowerCase() === (t.symbol || "").toLowerCase()).length === 1 ? t.symbol : t.address);
  const q = new URLSearchParams();
  q.set("from", ref(fromToken));
  q.set("to", ref(toToken));
  if (amount && AMOUNT_RE.test(String(amount))) q.set("amount", String(amount));
  return `${base}?${q.toString()}`;
}
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");

function fmtUnits(v, decimals, maxFrac) {
  if (v === null || v === undefined) return "";
  const n = Number(formatUnits(v, decimals));
  if (!isFinite(n)) return "";
  if (n === 0) return "0";
  const d = maxFrac !== undefined ? maxFrac : n < 1 ? 6 : n < 1000 ? 4 : 2;
  return n.toLocaleString(undefined, { maximumFractionDigits: d });
}

function friendlyError(e) {
  const m = (e && (e.shortMessage || e.reason || (e.info && e.info.error && e.info.error.message) || e.message)) || "Something went wrong.";
  if (/user (rejected|denied)|ACTION_REJECTED/i.test(m) || (e && e.code === "ACTION_REJECTED")) return "Request cancelled in your wallet.";
  if (/slippage/i.test(m)) return "Price moved beyond your slippage setting, so the trade was cancelled. Nothing was spent except gas. Try again or raise slippage.";
  if (/exceeds per-tx cap/i.test(m)) return "This trade is above Nodal's beta limit. The BDAG limit counts BDAG going in, coming out or passing through the route.";
  if (/insufficient funds/i.test(m)) return "Not enough BDAG to cover this trade plus gas.";
  if (/EnforcedPause|paused/i.test(m)) return "Nodal is paused right now. No trades can be made.";
  if (/INSUFFICIENT_LIQUIDITY|INSUFFICIENT_OUTPUT/i.test(m)) return "Not enough liquidity for that amount.";
  return m.length > 180 ? m.slice(0, 180) + "…" : m;
}

async function findPath(ro, a, b) {
  const factory = new Contract(CFG.factory, FACTORY_ABI, ro);
  const wa = wrapped(a);
  const wb = wrapped(b);
  if (lc(wa) === lc(wb)) return null;
  const direct = await factory.getPair(wa, wb);
  if (direct !== ZeroAddress) return [wa, wb];
  if (lc(wa) === lc(CFG.wbdag) || lc(wb) === lc(CFG.wbdag)) return null;
  const [p1, p2] = await Promise.all([factory.getPair(wa, CFG.wbdag), factory.getPair(CFG.wbdag, wb)]);
  if (p1 !== ZeroAddress && p2 !== ZeroAddress) return [wa, CFG.wbdag, wb];
  return null;
}

// Reef pools that Reef's own site hides (pair index 1 is the BDAG/CTEST test pool), so their
// tokens aren't listed here either. Display-only: the pool still exists and routes by address.
const HIDDEN_PAIR_INDEXES = new Set([1]);

async function discoverTokens(ro) {
  const factory = new Contract(CFG.factory, FACTORY_ABI, ro);
  const n = Number(await factory.allPairsLength());
  const pairs = await Promise.all(Array.from({ length: Math.min(n, 200) }, (_, i) => factory.allPairs(i)));
  const addrs = new Set();
  await Promise.all(
    pairs.map(async (p, idx) => {
      if (HIDDEN_PAIR_INDEXES.has(idx)) return;
      const c = new Contract(p, PAIR_ABI, ro);
      const [t0, t1] = await Promise.all([c.token0(), c.token1()]);
      addrs.add(lc(t0));
      addrs.add(lc(t1));
    })
  );
  addrs.delete(lc(CFG.wbdag)); // shown as native BDAG instead
  // A token without a name or decimals gets a stand-in. A node that doesn't answer is asked once more, and then the token
  // is left out: guessing 18 decimals would show, and trade, the wrong amount.
  const read = async (fn, standIn, again = true) => {
    try {
      return await fn();
    } catch (e) {
      // ethers reports a node's own error ("busy", "rate limited") as CALL_EXCEPTION too, so look for a real revert.
      if (e && (e.code === "BAD_DATA" || (e.code === "CALL_EXCEPTION" && /revert/i.test(e.info?.error?.message || "")))) return standIn;
      if (!again) throw e;
      await new Promise((r) => setTimeout(r, 600));
      return read(fn, standIn, false);
    }
  };
  const infos = (await Promise.all(
    [...addrs].map(async (a) => {
      const c = new Contract(a, ERC20_ABI, ro);
      try {
        const [symbol, name, decimals] = await Promise.all([read(() => c.symbol(), "???"), read(() => c.name(), "Unknown token"), read(() => c.decimals(), 18)]);
        return { symbol, name, decimals: Number(decimals), address: getAddress(a), native: false };
      } catch {
        return null;
      }
    })
  )).filter(Boolean);
  if (addrs.size && !infos.length) throw new Error("Couldn't read the tokens from the chain just now. Please try again in a moment.");
  infos.sort((x, y) => x.symbol.localeCompare(y.symbol));
  return [{ ...NATIVE }, ...infos];
}

// Nodal's routing fee in basis points, read from NodalRouter (the multisig can change it, so it's never hard-coded).
let _feeBps = null;
export function loadFeeBps() {
  if (!_feeBps) {
    _feeBps = readProvider()
      .then((ro) => new Contract(CFG.router, ROUTER_ABI, ro).feeBps())
      .then(Number)
      .catch((e) => {
        _feeBps = null;
        throw e;
      });
  }
  return _feeBps;
}
export const fmtFeeBps = (bps) => (bps % 100 === 0 ? `${bps / 100}%` : `${(bps / 100).toFixed(2)}%`);

// Shared, cached token discovery (also used by the stats bar on the home page).
let _liveTokens = null;
export function loadLiveTokens() {
  if (!_liveTokens) {
    _liveTokens = readProvider()
      .then(discoverTokens)
      .catch((e) => {
        _liveTokens = null;
        resetReadProvider();
        throw e;
      });
  }
  return _liveTokens;
}

// Recent swaps through NodalRouter, newest first, read from the chain's SwapExecuted events. Includes the first
// router (retired 22 Dec 2026), so the history carries over.
const OLD_ROUTERS = ["0xA06f8a856896aA1836f04F758C1E5Ac5dbe24672"];
const SWAP_EVENT = new Interface([
  "event SwapExecuted(address indexed user, bytes32 indexed sourceId, address tokenIn, address tokenOut, uint256 amountIn, uint256 grossAmountOut, uint256 fee, uint256 netAmountOut)",
]);
const ROUTER_FROM_BLOCK = Number(env.VITE_ROUTER_FROM_BLOCK || 21000000); // safely before NodalRouter's deployment (Sep 18, 2026)
async function loadRecentTrades(tokens, want = 5) {
  const ro = await readProvider();
  const head = await ro.getBlockNumber();
  const topic = SWAP_EVENT.getEvent("SwapExecuted").topicHash;
  const found = [];
  let span = 500000;
  for (let to = head; to > ROUTER_FROM_BLOCK && found.length < want; ) {
    const from = Math.max(ROUTER_FROM_BLOCK, to - span + 1);
    let logs;
    try {
      logs = await ro.getLogs({ address: [CFG.router, ...OLD_ROUTERS], topics: [topic], fromBlock: from, toBlock: to });
    } catch (e) {
      if (span > 20000) { span = Math.floor(span / 4); continue; } // RPC range limit: retry smaller
      throw e;
    }
    found.unshift(...logs);
    to = from - 1;
  }
  const latest = found.slice(-want).reverse();
  const bySym = (a) => {
    if (!a || lc(a) === lc(ZeroAddress) || lc(a) === lc(CFG.wbdag)) return NATIVE;
    return tokens.find((t) => t.address && lc(t.address) === lc(a)) || { symbol: short(a), decimals: 18 };
  };
  return Promise.all(
    latest.map(async (log) => {
      const ev = SWAP_EVENT.parseLog(log);
      const blk = await ro.getBlock(log.blockNumber).catch(() => null);
      let source;
      try { source = decodeBytes32String(ev.args.sourceId); } catch { source = "source"; }
      const tin = bySym(ev.args.tokenIn);
      const tout = bySym(ev.args.tokenOut);
      return {
        hash: log.transactionHash,
        time: blk ? Number(blk.timestamp) : null,
        source: source.charAt(0).toUpperCase() + source.slice(1),
        text: `${fmtUnits(ev.args.amountIn, tin.decimals)} ${tin.symbol} → ${fmtUnits(ev.args.netAmountOut, tout.decimals)} ${tout.symbol}`,
      };
    })
  );
}

function timeAgo(ts) {
  if (!ts) return "";
  const s = Math.max(0, Math.floor(Date.now() / 1000) - ts);
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

/* ---------------- component ---------------- */

/* "Your approvals": lists allowances left open to Reef, Nodal or Handshake and revokes them. Shared vanilla module. */
function ApprovalsPanel({ address }) {
  const el = useRef(null);
  const addr = useRef(address);
  addr.current = address;
  useEffect(() => {
    window.UWApprovals?.mount(el.current, {
      ethers: { Contract, formatUnits },
      getReadProvider: () => readProvider(),
      getSigner: () => (window.ethereum ? new BrowserProvider(window.ethereum).getSigner() : null),
      getAccount: () => addr.current,
      app: "Nodal",
    });
  }, []);
  return <div ref={el} />;
}

export default function LiveSwap({ wallet }) {
  const { address, connect, isWrongChain, switchToBlockDAG } = wallet;

  const [tokens, setTokens] = useState([{ ...NATIVE }]);
  const [loadErr, setLoadErr] = useState("");
  const initialShare = useRef(parseShareParams(typeof window !== "undefined" ? window.location.search : ""));
  const [shareNote, setShareNote] = useState("");
  const [fromKey, setFromKey] = useState("native");
  const [toKey, setToKey] = useState(null);
  const [amount, setAmount] = useState(initialShare.current.amount);
  const [slipBp, setSlipBp] = useState(50);
  const [customSlip, setCustomSlip] = useState("");

  const [status, setStatus] = useState({ paused: false, feeBps: 0 });
  const [balance, setBalance] = useState(null);
  const [quote, setQuote] = useState(null); // { path, amountIn, best, all, impactPct, cap }
  const [quoting, setQuoting] = useState(false);
  const [quoteErr, setQuoteErr] = useState("");
  const [refreshTick, setRefreshTick] = useState(0); // bump to re-quote with the same inputs
  const [nowMs, setNowMs] = useState(() => Date.now()); // ticks once a second while a quote is shown

  const [stage, setStage] = useState("idle"); // idle | approving | swapping | done
  const [txErr, setTxErr] = useState("");
  const [lastTx, setLastTx] = useState(null); // { hash, summary }
  const [impactArmed, setImpactArmed] = useState(false);
  const [tokCheck, setTokCheck] = useState(null); // { key, sym, buying, address, state: loading|ok|error, items }
  const [riskArmed, setRiskArmed] = useState(false);
  const [capNow, setCapNow] = useState(null); // beta limit for the token being paid
  const [recent, setRecent] = useState({ state: "loading", items: [] });

  const quoteSeq = useRef(0);
  const sourceNames = useRef({});

  const fromToken = tokens.find((t) => tokenKey(t) === fromKey) || tokens[0];
  const toToken = toKey ? tokens.find((t) => tokenKey(t) === toKey) : null;

  // Pre-sign token check for the token being bought (or sold, when the other side is BDAG). Same checks as Reef.
  const checkSubject = toToken && !toToken.native ? { t: toToken, buying: true } : toToken && fromToken && !fromToken.native ? { t: fromToken, buying: false } : null;
  const checkKey = checkSubject ? lc(checkSubject.t.address) + (checkSubject.buying ? ":buy" : ":sell") : "";
  useEffect(() => {
    setRiskArmed(false);
    if (!checkSubject) { setTokCheck(null); return; }
    const { t, buying } = checkSubject;
    let live = true;
    setTokCheck({ key: checkKey, sym: t.symbol, buying, address: t.address, state: "loading", items: [] });
    (async () => {
      const ro = await readProvider();
      const rpcUrls = CFG.rpc ? [CFG.rpc] : await getReadRpcs();
      return tokenCheckFor({ token: t, ro, rpcUrls, factory: CFG.factory, wbdag: CFG.wbdag, loadPairs: loadReefPairs });
    })()
      .then((r) => live && setTokCheck({ key: checkKey, sym: t.symbol, buying, address: t.address, state: "ok", items: r.items, taxed: r.taxed }))
      .catch(() => live && setTokCheck({ key: checkKey, sym: t.symbol, buying, address: t.address, state: "error", items: [] }));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkKey]);

  // A chip in the "Trading now" strip asks for BDAG -> that token.
  useEffect(() => {
    const onPick = (e) => {
      const t = resolveToken(tokens, e.detail && e.detail.to);
      if (!t) return;
      setFromKey("native");
      setToKey(tokenKey(t));
      setStage("idle");
      setShareNote("");
    };
    window.addEventListener("nodal-pick", onPick);
    return () => window.removeEventListener("nodal-pick", onPick);
  }, [tokens]);

  // Load tokens + router status once.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const ro = await readProvider();
        const router = new Contract(CFG.router, ROUTER_ABI, ro);
        const [list, paused, feeBps] = await Promise.all([loadLiveTokens(), router.paused(), router.feeBps()]);
        if (!alive) return;
        setTokens(list);
        setStatus({ paused, feeBps: Number(feeBps) });
        const sh = initialShare.current;
        const sf = sh.from ? resolveToken(list, sh.from) : null;
        const st = sh.to ? resolveToken(list, sh.to) : null;
        const fKey = sf ? tokenKey(sf) : "native";
        if (sf) setFromKey(fKey);
        if (st && tokenKey(st) !== fKey) setToKey(tokenKey(st));
        else if (!toKey && list.length > 1) {
          // Start on REEF, the deepest pool, not on whichever token comes first in the alphabet.
          const first = list.find((t) => lc(t.address) === REEF_TOKEN && tokenKey(t) !== fKey);
          setToKey(tokenKey(first || list.find((t) => tokenKey(t) !== fKey) || list[1]));
        }
        if (sh.present) {
          const bad = (sh.from && !sf) || (sh.to && !st);
          setShareNote(
            bad
              ? "This link names a token Nodal doesn't support, so part of it was ignored. Check the pair below."
              : "Opened from a shared link. It only fills in the form: check the pair and amount, and nothing is sent until you confirm in your wallet."
          );
        }
      } catch (e) {
        if (alive) setLoadErr(friendlyError(e));
        resetReadProvider();
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refreshBalance = useCallback(async () => {
    if (!address || !fromToken) return setBalance(null);
    try {
      const ro = await readProvider();
      const bal = fromToken.native
        ? await ro.getBalance(address)
        : await new Contract(fromToken.address, ERC20_ABI, ro).balanceOf(address);
      setBalance(bal);
    } catch {
      setBalance(null);
    }
  }, [address, fromToken]);

  useEffect(() => {
    refreshBalance();
  }, [refreshBalance]);

  // Beta limit for the token being paid (shown in Route details before any quote).
  useEffect(() => {
    let alive = true;
    setCapNow(null);
    (async () => {
      try {
        const ro = await readProvider();
        const cap = await new Contract(CFG.router, ROUTER_ABI, ro).maxAmountIn(fromToken.native || lc(fromToken.address) === lc(CFG.wbdag) ? ZeroAddress : fromToken.address);
        if (alive) setCapNow(cap);
      } catch {
        /* shown as unknown */
      }
    })();
    return () => { alive = false; };
  }, [fromKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Recent trades through Nodal: on load, and again after your own swap.
  const refreshRecent = useCallback(async () => {
    try {
      const items = await loadRecentTrades(tokens);
      setRecent({ state: "ok", items });
    } catch {
      setRecent((r) => ({ state: r.items.length ? "ok" : "error", items: r.items }));
    }
  }, [tokens]);
  useEffect(() => {
    if (tokens.length > 1) refreshRecent();
  }, [tokens, refreshRecent]);

  // Quote (debounced) whenever inputs change.
  // A quiet run is the timer's: the inputs are the same, so the old quote stays on screen until the new one is in.
  const quiet = useRef(false);
  const lastInputs = useRef("");
  useEffect(() => {
    const inputs = `${fromKey}|${toKey}|${amount}`;
    const q = (quiet.current = quiet.current && lastInputs.current === inputs);
    lastInputs.current = inputs;
    if (!q) {
      setQuote(null);
      setQuoteErr("");
      setImpactArmed(false);
    }
    if (!toToken || !amount || !(Number(amount) > 0)) return;
    if (tokenKey(fromToken) === tokenKey(toToken)) {
      setQuoteErr("Choose two different tokens.");
      return;
    }
    let amountIn;
    try {
      amountIn = parseUnits(amount, fromToken.decimals);
    } catch {
      setQuoteErr("That amount has too many decimal places.");
      return;
    }
    const my = ++quoteSeq.current;
    const t = setTimeout(async () => {
      if (!q) setQuoting(true);
      const quoteStarted = Date.now();
      try {
        const ro = await readProvider();
        const router = new Contract(CFG.router, ROUTER_ABI, ro);
        const path = await findPath(ro, fromToken, toToken);
        if (my !== quoteSeq.current) return;
        if (!path) {
          setQuote(null);
          setQuoteErr(`No pool exists for ${fromToken.symbol} → ${toToken.symbol} yet.`);
          return;
        }
        // Wrapped BDAG counts as BDAG for the beta limit (ReefGuard, 22 Dec 2026).
        const capKey = fromToken.native || lc(fromToken.address) === lc(CFG.wbdag) ? ZeroAddress : fromToken.address;
        const [res, cap, paused, bdagCap] = await Promise.all([router.quoteAll(amountIn, path), router.maxAmountIn(capKey), router.paused(), router.maxAmountIn(ZeroAddress)]);
        if (my !== quoteSeq.current) return;
        const [ids, grossOuts, fees, netOuts] = res;
        const all = [];
        for (let i = 0; i < ids.length; i++) {
          if (netOuts[i] > 0n) {
            if (!sourceNames.current[ids[i]]) {
              try {
                const s = await router.sources(ids[i]);
                sourceNames.current[ids[i]] = s.name || decodeBytes32String(ids[i]);
              } catch {
                sourceNames.current[ids[i]] = ids[i].slice(0, 10);
              }
            }
            all.push({ id: ids[i], name: sourceNames.current[ids[i]], gross: grossOuts[i], fee: fees[i], net: netOuts[i] });
          }
        }
        all.sort((x, y) => (y.net > x.net ? 1 : y.net < x.net ? -1 : 0));
        if (!all.length) {
          setQuote(null);
          setQuoteErr("No active source can fill this trade right now (not enough liquidity for that size).");
          return;
        }
        const best = all[0];
        // Price impact: this trade's rate vs a much smaller trade on the same source and path.
        let impactPct = null;
        let ref = 0n;
        for (const d of [10000n, 1000n, 100n]) {
          if (amountIn / d >= 1000n) {
            ref = amountIn / d;
            break;
          }
        }
        if (ref === 0n) impactPct = 0;
        else {
          const r = await router.quoteAll(ref, path);
          const idx = r[0].findIndex((x) => x === best.id);
          const refGross = idx >= 0 ? r[1][idx] : 0n;
          if (refGross > 0n) {
            const ratio = (best.gross * ref * 1000000000n) / (refGross * amountIn);
            const diff = 1000000000n - ratio;
            impactPct = diff > 0n ? Number(diff) / 10000000 : 0;
          }
        }
        if (my !== quoteSeq.current) return;
        setStatus((s) => ({ ...s, paused }));
        // BDAG paid out also counts against the BDAG limit.
        const bdagOut = toToken.native || lc(toToken.address) === lc(CFG.wbdag) ? best.gross : 0n;
        setQuote({ path, amountIn, best, all, impactPct, cap, bdagCap, bdagOut, quotedAt: Date.now(), tookMs: Date.now() - quoteStarted });
      } catch (e) {
        if (my === quoteSeq.current && !q) setQuoteErr(friendlyError(e)); // a quiet run keeps the old quote, whose age shows
        resetReadProvider();
      } finally {
        if (my === quoteSeq.current) setQuoting(false);
      }
    }, q ? 0 : 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromKey, toKey, amount, tokens, refreshTick]);

  // Open Handshake offers for this pair, each compared with Reef at the offer's own size. Extra information only: if it
  // can't be read, nothing is shown and the swap works as before.
  const [hsRows, setHsRows] = useState([]);
  useEffect(() => {
    if (!quiet.current) setHsRows([]);
    quiet.current = false;
    if (!toToken || fromToken.native === toToken.native) return undefined;
    let live = true, timer = 0;
    const read = async () => {
      const ro = await readProvider();
      const list = offersFor(await loadOffers(ro), { from: fromToken.native ? null : fromToken.address, to: toToken.native ? null : toToken.address, me: address });
      if (!live) return;
      if (!list.length) { setHsRows([]); return; } // the offer that was here is filled or gone
      const router = new Contract(CFG.router, ROUTER_ABI, ro);
      const path = await findPath(ro, fromToken, toToken);
      const rows = await Promise.all(list.slice(0, 12).map(async (o) => {
        const nets = path ? (await router.quoteAll(o.pay, path))[3] : [];
        const reef = [...nets].reduce((m, n) => (n > m ? n : m), 0n);
        return { ...o, reef, better: betterBy(o.get, reef) };
      }));
      if (live) setHsRows(rows);
    };
    const go = (left) => read().catch(() => { if (live && left) timer = setTimeout(() => go(left - 1), 4000); });
    go(2);
    return () => { live = false; clearTimeout(timer); };
  }, [fromKey, toKey, tokens, address, refreshTick]); // eslint-disable-line react-hooks/exhaustive-deps
  let typedIn = 0n;
  try { typedIn = amount ? parseUnits(amount, fromToken.decimals) : 0n; } catch { /* the quote says what's wrong */ }
  const hsOffer = pickOffer(hsRows, { amountIn: typedIn, balance });

  // Once a second while a quote is on screen: its age, and a new quote every REFRESH_EVERY_S. Not in a hidden tab, not
  // while the wallet is open, and not between the two taps of "swap anyway", so the numbers you confirm stay put.
  const hold = useRef(false);
  const lastTry = useRef(0);
  hold.current = stage === "approving" || stage === "swapping" || impactArmed || riskArmed;
  useEffect(() => {
    if (!quote) return undefined;
    setNowMs(Date.now());
    const id = setInterval(() => {
      const t = Date.now();
      setNowMs(t);
      if (document.hidden || hold.current || t - quote.quotedAt < REFRESH_EVERY_S * 1000 || t - lastTry.current < REFRESH_EVERY_S * 1000) return;
      lastTry.current = t;
      quiet.current = true;
      setRefreshTick((n) => n + 1);
    }, 1000);
    return () => clearInterval(id);
  }, [quote]);

  const flip = () => {
    if (!toToken) return;
    setFromKey(toKey);
    setToKey(fromKey);
    setAmount("");
    setLastTx(null);
    setTxErr("");
  };

  const minNet = quote ? quote.best.net - (quote.best.net * BigInt(slipBp)) / 10000n : 0n;
  const overCap = quote && quote.cap > 0n && quote.amountIn > quote.cap;
  const overBdagOut = quote && quote.bdagCap > 0n && quote.bdagOut > quote.bdagCap;
  const overBalance = quote && balance !== null && quote.amountIn > balance;
  const impact = quote ? quote.impactPct : null;
  const impactLevel = impact === null ? "unknown" : impact >= MAX_IMPACT ? "blocked" : impact >= HIGH_IMPACT ? "high" : impact >= WARN_IMPACT ? "warn" : "ok";
  const busy = stage === "approving" || stage === "swapping";
  const checkWorst = tokCheck && tokCheck.state === "ok" ? worstOf(tokCheck.items) : null;
  const checkSerious = checkWorst === "bad";

  let blocker = "";
  if (loadErr) blocker = loadErr;
  else if (status.paused) blocker = "Nodal is paused right now";
  else if (!toToken) blocker = "Choose a token to receive";
  else if (tokCheck && tokCheck.state === "ok" && tokCheck.taxed) blocker = `${tokCheck.sym} has a transfer tax, so Nodal can't trade it`;
  else if (!amount || !(Number(amount) > 0)) blocker = "Enter an amount";
  else if (quoteErr) blocker = quoteErr;
  else if (quoting || !quote) blocker = "Getting quote…";
  else if (overCap) blocker = `Beta limit is ${fmtUnits(quote.cap, fromToken.decimals)} ${fromToken.symbol} per trade`;
  else if (overBdagOut) blocker = `Beta limit is ${fmtUnits(quote.bdagCap, 18)} BDAG per trade, and this would pay out ${fmtUnits(quote.bdagOut, 18)} BDAG`;
  else if (address && !isWrongChain && overBalance) blocker = `Not enough ${fromToken.symbol}`;
  else if (impactLevel === "blocked") blocker = `Price impact too high (${impact.toFixed(1)}%). Try a smaller amount`;

  const execute = async () => {
    setTxErr("");
    setLastTx(null);
    if (!quote) return;
    // One extra tap covers both a high price impact and a serious token-check finding.
    if ((impactLevel === "high" || checkSerious) && !(impactArmed || riskArmed)) {
      setImpactArmed(impactLevel === "high");
      setRiskArmed(checkSerious);
      return;
    }
    try {
      const bp = new BrowserProvider(window.ethereum);
      const signer = await bp.getSigner();
      const net = await bp.getNetwork();
      if (Number(net.chainId) !== CFG.chainId) {
        setTxErr("Your wallet is on the wrong network. Switch to BlockDAG and try again.");
        return;
      }
      const router = new Contract(CFG.router, ROUTER_ABI, signer);
      const ro = await readProvider();
      const latest = await ro.getBlock("latest");
      const deadline = BigInt(latest.timestamp) + BigInt(DEADLINE_SECS);
      const { path, amountIn, best } = quote;
      // Read the tax again right before signing, in case the token check was still loading or the token changed it.
      // A read that fails isn't a yes: the token check box already shows it as "couldn't check".
      for (const t of [fromToken, toToken]) {
        if (!t.native && isTaxed(await taxCheck(ro, lc(t.address)).catch(() => null))) {
          setTxErr(`${t.symbol} takes a cut of every transfer, so you could get less than your minimum. Nodal can't trade it. Nothing was sent.`);
          return;
        }
      }

      if (!fromToken.native) {
        const erc = new Contract(fromToken.address, ERC20_ABI, signer);
        const allowance = await erc.allowance(address, CFG.router);
        if (allowance < amountIn) {
          setStage("approving");
          const atx = await erc.approve(CFG.router, amountIn); // exact amount, not unlimited
          await atx.wait();
        }
      }

      setStage("swapping");
      let tx;
      if (fromToken.native) tx = await router.swapExactBDAGForTokens(best.id, minNet, path, deadline, { value: amountIn });
      else if (toToken.native) tx = await router.swapExactTokensForBDAG(best.id, amountIn, minNet, path, deadline);
      else tx = await router.swapExactTokensForTokens(best.id, amountIn, minNet, path, deadline);
      const rc = await tx.wait();

      let received = null;
      const iface = new Interface([
        "event SwapExecuted(address indexed user, bytes32 indexed sourceId, address tokenIn, address tokenOut, uint256 amountIn, uint256 grossAmountOut, uint256 fee, uint256 netAmountOut)",
      ]);
      for (const log of rc.logs) {
        if (lc(log.address) !== lc(CFG.router)) continue;
        try {
          const ev = iface.parseLog(log);
          if (ev && ev.name === "SwapExecuted") received = ev.args.netAmountOut;
        } catch {
          /* not ours */
        }
      }
      setLastTx({
        hash: rc.hash,
        summary: `Swapped ${amount} ${fromToken.symbol} for ${received !== null ? fmtUnits(received, toToken.decimals) : "≈" + fmtUnits(best.net, toToken.decimals)} ${toToken.symbol} via ${best.name}`,
      });
      setStage("done");
      setAmount("");
      refreshBalance();
      setTimeout(refreshRecent, 4000);
    } catch (e) {
      setTxErr(friendlyError(e));
      setStage("idle");
    } finally {
      setImpactArmed(false);
      setRiskArmed(false);
    }
  };

  const onMainClick = () => {
    if (!address) return connect();
    if (isWrongChain) return switchToBlockDAG();
    if (blocker || busy) return;
    execute();
  };

  let label;
  if (!address) label = (<><Wallet size={15} /> Connect wallet to trade</>);
  else if (isWrongChain) label = "Switch to BlockDAG";
  else if (stage === "approving") label = (<><Loader2 size={16} className="nodal-spin" /> Approve {fromToken.symbol} in your wallet…</>);
  else if (stage === "swapping") label = (<><Loader2 size={16} className="nodal-spin" /> Confirm the swap in your wallet…</>);
  else if (blocker) label = blocker;
  else if (impactLevel === "high" && impactArmed) label = `Tap again to swap anyway (${impact.toFixed(1)}% impact)`;
  else if (checkSerious && riskArmed) label = "Tap again to swap anyway (see the token check)";
  else if (checkSerious) label = "Swap anyway";
  else if (!fromToken.native) label = `Approve & swap ${fromToken.symbol}`;
  else label = "Swap";

  const mainDisabled = !!address && !isWrongChain && (busy || !!blocker);
  const danger = (impactLevel === "high" || checkSerious) && !blocker;

  const boxStyle = { border: "1px solid color-mix(in srgb, var(--n-white-ov) 8%, transparent)", borderRadius: 12, background: "var(--n-surface0)", padding: "12px 14px" };

  return (
    <div className="nodal-swap-grid">
    <style>{`.nodal-swap-grid{display:grid;grid-template-columns:minmax(0,480px) minmax(0,1fr);gap:20px;align-items:stretch}.nodal-swap-grid>*{box-sizing:border-box}@media (max-width:900px){.nodal-swap-grid{grid-template-columns:minmax(0,1fr)}}`}</style>
    <div className="nodal-scope nodal-panel" data-testid="live-swap" style={{ maxWidth: 480, width: "100%", display: "flex", flexDirection: "column", background: "var(--n-shell)", backdropFilter: "blur(14px)", WebkitBackdropFilter: "blur(14px)", border: "1px solid color-mix(in srgb, var(--n-white-ov) 8%, transparent)", borderRadius: 16, padding: "24px 24px 22px", boxShadow: "0 30px 60px -30px color-mix(in srgb, var(--n-black) 56%, transparent)" }}>
      <style>{`@keyframes nodal-spin-k { to { transform: rotate(360deg); } } .nodal-spin { animation: nodal-spin-k 1s linear infinite; }`}</style>

      {status.paused && (
        <div style={{ display: "flex", gap: 10, alignItems: "flex-start", border: "1px solid color-mix(in srgb, var(--n-coral) 33%, transparent)", background: "color-mix(in srgb, var(--n-coral) 7%, transparent)", borderRadius: 12, padding: "10px 12px", marginBottom: 14 }}>
          <AlertTriangle size={16} color="var(--n-coral)" style={{ flexShrink: 0, marginTop: 2 }} />
          <p style={{ margin: 0, fontSize: 13, color: "var(--n-warm)" }}>Nodal is paused by its multisig. Trading is switched off until it's resumed.</p>
        </div>
      )}

      {shareNote && (
        <p data-testid="share-note" style={{ margin: "0 0 12px", fontSize: 12.5, color: "var(--n-muted)" }}>{shareNote}</p>
      )}

      {/* You pay */}
      <div style={boxStyle}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 6 }}>
          <span style={{ fontSize: 13, color: "var(--n-muted)" }}>You pay</span>
          {balance !== null && (
            <button
              onClick={() => setAmount(formatUnits(fromToken.native ? (balance > GAS_KEEP ? balance - GAS_KEEP : 0n) : balance, fromToken.decimals))}
              title={fromToken.native ? "Use your balance, keeping a little for the network fee" : "Use full balance"}
              style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: "'Space Mono', monospace", fontSize: 11, color: "var(--n-faint)" }}
            >
              Balance: {fmtUnits(balance, fromToken.decimals)}
            </button>
          )}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <input
            data-testid="amount-in"
            inputMode="decimal"
            value={amount}
            onChange={(e) => {
              const v = e.target.value.replace(",", ".");
              if (/^\d*\.?\d*$/.test(v)) {
                setAmount(v);
                setStage("idle");
                setTxErr("");
              }
            }}
            placeholder="0.00"
            style={{ flex: 1, fontFamily: "'Space Mono', monospace", fontSize: 19, background: "transparent", border: "none", color: "var(--n-ink)", minWidth: 0, outline: "none" }}
          />
          <TokenPicker testid="token-in" label="Token to pay" tokens={tokens} value={fromToken} loading={tokens.length < 2 && !loadErr}
            onPick={(t) => { if (toKey === tokenKey(t)) setToKey(fromKey); setFromKey(tokenKey(t)); setStage("idle"); }} />
        </div>
      </div>

      <div style={{ display: "flex", justifyContent: "center", margin: "8px 0" }}>
        <button onClick={flip} aria-label="Reverse the direction of the trade" style={{ background: "var(--n-raised)", border: "1px solid color-mix(in srgb, var(--n-white-ov) 10%, transparent)", borderRadius: "50%", width: 34, height: 34, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: "var(--n-cyan)" }}>
          <ArrowDownUp size={16} strokeWidth={1.75} />
        </button>
      </div>

      {/* You receive */}
      <div style={boxStyle}>
        <div style={{ marginBottom: 6 }}>
          <span style={{ fontSize: 13, color: "var(--n-muted)" }}>You receive (after Nodal's fee)</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span data-testid="amount-out" style={{ flex: 1, fontFamily: "'Space Mono', monospace", fontSize: 19, color: quote ? "var(--n-ink)" : "var(--n-faint)", overflow: "hidden", textOverflow: "ellipsis" }}>
            {quoting ? "…" : quote && toToken ? fmtUnits(quote.best.net, toToken.decimals) : "—"}
          </span>
          <TokenPicker testid="token-out" label="Token to receive" tokens={tokens} value={toToken} loading={tokens.length < 2 && !loadErr}
            onPick={(t) => { if (fromKey === tokenKey(t) && toKey) setFromKey(toKey); setToKey(tokenKey(t)); setStage("idle"); }} />
        </div>
      </div>

      {/* Slippage */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginTop: 14, flexWrap: "wrap" }}>
        <span style={{ fontSize: 13, color: "var(--n-muted)" }}>Max slippage</span>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          {SLIPPAGE_PRESETS.map((bp) => (
            <button
              key={bp}
              onClick={() => { setSlipBp(bp); setCustomSlip(""); }}
              style={{ fontFamily: "'Space Mono', monospace", fontSize: 12, padding: "5px 10px", borderRadius: 999, cursor: "pointer", border: slipBp === bp && !customSlip ? "1px solid var(--n-cyan)" : "1px solid color-mix(in srgb, var(--n-white-ov) 10%, transparent)", background: slipBp === bp && !customSlip ? "color-mix(in srgb, var(--n-cyan) 10%, transparent)" : "var(--n-raised)", color: slipBp === bp && !customSlip ? "var(--n-cyan)" : "var(--n-muted)" }}
            >
              {bp / 100}%
            </button>
          ))}
          <input
            value={customSlip}
            placeholder="custom"
            inputMode="decimal"
            aria-label="Custom slippage percent"
            onChange={(e) => {
              const v = e.target.value;
              setCustomSlip(v);
              const n = parseFloat(v);
              if (isFinite(n) && n > 0 && n <= 50) setSlipBp(Math.round(n * 100));
            }}
            style={{ width: 62, fontFamily: "'Space Mono', monospace", fontSize: 12, padding: "5px 8px", borderRadius: 999, border: customSlip ? "1px solid var(--n-cyan)" : "1px solid color-mix(in srgb, var(--n-white-ov) 10%, transparent)", background: "var(--n-raised)", color: "var(--n-ink)", outline: "none" }}
          />
        </div>
      </div>

      {/* Breakdown */}
      {quote && toToken && (
        <div data-testid="breakdown" style={{ marginTop: 14, border: "1px solid color-mix(in srgb, var(--n-white-ov) 8%, transparent)", borderRadius: 12, background: "var(--n-surface0)", padding: "14px 16px", display: "flex", flexDirection: "column", gap: 8 }}>
          <Row label="Route" value={`${quote.best.name}${quote.path.length > 2 ? " (via BDAG)" : ""}`} />
          <Row label={`${quote.best.name} output`} value={`${fmtUnits(quote.best.gross, toToken.decimals)} ${toToken.symbol}`} />
          <Row label={`Nodal fee (${fmtFeeBps(status.feeBps)})`} value={`− ${fmtUnits(quote.best.fee, toToken.decimals)} ${toToken.symbol}`} muted />
          <div style={{ height: 1, background: "color-mix(in srgb, var(--n-white-ov) 8%, transparent)", margin: "2px 0" }} />
          <Row label="You receive" value={`${fmtUnits(quote.best.net, toToken.decimals)} ${toToken.symbol}`} bold />
          <Row label={`Minimum after ${slipBp / 100}% slippage`} value={`${fmtUnits(minNet, toToken.decimals)} ${toToken.symbol}`} />
          <Row
            label="Price impact"
            value={impact === null ? "n/a" : impact < 0.01 ? "< 0.01%" : `${impact.toFixed(2)}%`}
            color={impactLevel === "ok" ? "var(--n-cyan)" : impactLevel === "warn" ? "var(--n-amber)" : "var(--n-red)"}
          />
          {!(hsOffer && quote.all.length < 2) && <SourceComparison quote={quote} toToken={toToken} />}
          <QuoteAge quote={quote} nowMs={nowMs} onRefresh={() => setRefreshTick((n) => n + 1)} />
          <ShareLink tokens={tokens} fromToken={fromToken} toToken={toToken} amount={amount} />
        </div>
      )}

      {hsOffer && toToken && <HandshakeOffer offer={hsOffer} fromToken={fromToken} toToken={toToken} typedIn={typedIn} />}

      {(impactLevel === "warn" || impactLevel === "high") && !blocker && (
        <p style={{ margin: "10px 0 0", fontSize: 12.5, color: impactLevel === "high" ? "var(--n-red)" : "var(--n-amber)", display: "flex", gap: 6 }}>
          <AlertTriangle size={14} style={{ flexShrink: 0, marginTop: 2 }} />
          {impactLevel === "high"
            ? "High price impact: this trade moves the pool price a lot, so you'll get noticeably less. A smaller amount gets a better rate."
            : "Moderate price impact for this size of trade."}
        </p>
      )}

      {tokCheck && <TokenCheckBox check={tokCheck} />}

      <button
        data-testid="swap-btn"
        onClick={onMainClick}
        disabled={mainDisabled}
        style={{
          width: "100%",
          marginTop: 18,
          padding: "13px 18px",
          borderRadius: 10,
          border: "none",
          background: mainDisabled ? "var(--n-line-strong)" : danger ? "linear-gradient(90deg, var(--n-red), var(--n-coral))" : "linear-gradient(90deg, var(--n-purple), var(--n-coral))",
          color: mainDisabled ? "var(--n-muted)" : "var(--n-bg)",
          fontFamily: "'Instrument Sans', sans-serif",
          fontWeight: 700,
          fontSize: 15.5,
          cursor: mainDisabled ? "default" : "pointer",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 8,
        }}
      >
        {label}
      </button>

      {txErr && (
        <p data-testid="tx-error" style={{ margin: "12px 0 0", fontSize: 13, color: "var(--n-red)", lineHeight: 1.5 }}>{txErr}</p>
      )}
      {lastTx && (
        <div data-testid="tx-done" style={{ marginTop: 12, fontSize: 13, color: "var(--n-green-soft)", display: "flex", gap: 8, alignItems: "flex-start", lineHeight: 1.5 }}>
          <Check size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <span>
            {lastTx.summary}.{" "}
            <a href={`${CFG.explorer}/tx/${lastTx.hash}`} target="_blank" rel="noopener noreferrer" style={{ color: "var(--n-cyan)" }}>
              View transaction <ExternalLink size={11} style={{ verticalAlign: -1 }} />
            </a>
          </span>
        </div>
      )}

      <p style={{ margin: "auto 0 0", paddingTop: 14, fontSize: 11.5, lineHeight: 1.55, color: "var(--n-faint)" }}>
        Trades go through NodalRouter ({short(CFG.router)}) in a single transaction: your tokens reach the DEX and the proceeds come straight back to your wallet, or the whole trade reverts. For ERC-20s you first approve exactly the amount you're swapping, never an unlimited allowance.
      </p>
      <ApprovalsPanel address={address} />
    </div>
    <RouteDetails
      quote={quote}
      quoting={quoting}
      fromToken={fromToken}
      toToken={toToken}
      tokens={tokens}
      feeBps={status.feeBps}
      capNow={capNow}
      recent={recent}
    />
    </div>
  );
}

/* ---------------- A Handshake offer for this pair ---------------- */
function HandshakeOffer({ offer, fromToken, toToken, typedIn }) {
  const { better } = offer;
  const good = better === null || better >= 0.1;
  const pct = better === null ? "" : `${Math.abs(better).toFixed(1)}%`;
  const title = better === null ? "A Handshake offer can fill this" : good ? `A Handshake offer gives you ${pct} more` : better > -0.1 ? "A Handshake offer gives you about the same" : `A Handshake offer gives you ${pct} less`;
  const pay = `${fmtUnits(offer.pay, fromToken.decimals)} ${fromToken.symbol}`, get = `${fmtUnits(offer.get, toToken.decimals)} ${toToken.symbol}`;
  return (
    <div data-testid="hs-offer" data-good={good} style={{ marginTop: 12, border: `1px solid ${good ? "color-mix(in srgb, var(--n-cyan) 45%, transparent)" : "color-mix(in srgb, var(--n-white-ov) 10%, transparent)"}`, background: good ? "color-mix(in srgb, var(--n-cyan) 7%, transparent)" : "var(--n-surface0)", borderRadius: 12, padding: "12px 14px", fontSize: 13, lineHeight: 1.55, color: "var(--n-muted)" }}>
      <b style={{ display: "block", fontSize: 14, color: good ? "var(--n-cyan)" : "var(--n-ink)" }}>{title}</b>
      <span>
        You pay <b style={{ color: "var(--n-ink)" }}>{pay}</b> and get <b style={{ color: "var(--n-ink)" }}>{get}</b> after fees.{" "}
        {better === null ? "Reef can't fill that size." : `Reef gives ${fmtUnits(offer.reef, toToken.decimals)} for the same amount.`}{" "}
        An offer is filled in full, not in part{typedIn > offer.pay ? ", so you'd swap the rest here" : ""}.
      </span>
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px 12px", marginTop: 8 }}>
        <a href={offerUrl(offer.id)} target="_blank" rel="noopener" style={{ color: "var(--n-cyan)", fontWeight: 700, textDecoration: "none" }}>See offer #{offer.id} on Handshake ↗</a>
        <span style={{ fontSize: 12, color: "var(--n-dim2)" }}>Built by the same team as Nodal.</span>
      </div>
    </div>
  );
}

/* ---------------- Route details (right-hand panel) ---------------- */

const POOL_FEE_PCT = 0.3; // Reef: 0.30% per pool hop, already reflected in its quote

/* ---------------- Pre-sign token check (display) ---------------- */
const CHECK_ICON = { ok: "✓", warn: "!", bad: "✕", na: "–", info: "i" };
const CHECK_COLOR = { ok: "var(--n-cyan)", warn: "var(--n-amber)", bad: "var(--n-red)", na: "var(--n-muted)", info: "var(--n-muted)" };
function TokenCheckBox({ check }) {
  const worst = check.state === "ok" ? worstOf(check.items) : null;
  const border = worst === "bad" ? "var(--n-red)" : worst === "warn" ? "var(--n-amber)" : "color-mix(in srgb, var(--n-white-ov) 10%, transparent)";
  return (
    <div data-testid="token-check" data-worst={worst || check.state} style={{ marginTop: 12, border: `1px solid ${border}`, borderRadius: 12, background: "var(--n-surface0)", padding: "10px 14px", fontSize: 12.5, lineHeight: 1.5 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, color: "var(--n-muted)", marginBottom: check.items.length ? 4 : 0 }}>
        <span>
          <b style={{ color: "var(--n-ink)" }}>Token check</b> · {check.sym} {check.buying ? "(buying)" : "(selling)"}
        </span>
        {check.state === "loading" ? (
          <span>reading the chain…</span>
        ) : check.state === "error" ? (
          <span>couldn't read the chain just now</span>
        ) : (
          <a href={`https://reefdex.fyi/token/?a=${check.address}`} target="_blank" rel="noopener noreferrer" style={{ color: "var(--n-cyan)", textDecoration: "none" }}>
            Full report →
          </a>
        )}
      </div>
      {check.items.length > 0 && (
        <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
          {check.items.map(([st, txt], i) => (
            <li key={i} style={{ display: "flex", gap: 7, padding: "2px 0", color: st === "na" || st === "info" ? "var(--n-muted)" : "var(--n-ink)" }}>
              <i style={{ fontStyle: "normal", flex: "none", width: 14, textAlign: "center", fontWeight: 700, color: CHECK_COLOR[st] }}>{CHECK_ICON[st]}</i>
              <span>{txt}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ---------------- Token facts (from Reef's public API) ---------------- */
// FDV, liquidity and LP-lock share come from reefdex.fyi/api/v1/pairs, so Nodal and Reef always show the
// same numbers and the maths lives in one place. Display only: nothing here affects routing or quotes.
const REEF_PAIRS_API = "https://reefdex.fyi/api/v1/pairs";
// Also used by the token check (LP lock), so one fetch serves both; concurrent callers share it.
let reefPairsCache = null; // { at, byToken }
let reefPairsInFlight = null;
function loadReefPairs() {
  if (reefPairsCache && Date.now() - reefPairsCache.at < 60000) return Promise.resolve(reefPairsCache.byToken);
  if (!reefPairsInFlight) {
    reefPairsInFlight = (async () => {
      const r = await fetch(REEF_PAIRS_API, { signal: AbortSignal.timeout(12000) });
      const j = await r.json();
      const byToken = {};
      for (const p of j.pairs || j || []) if (p && p.token) byToken[lc(p.token)] = p;
      reefPairsCache = { at: Date.now(), byToken };
      return byToken;
    })().finally(() => { reefPairsInFlight = null; });
  }
  return reefPairsInFlight;
}
export function fmtCompact(n) {
  const v = Number(n);
  if (!isFinite(v)) return "–";
  const a = Math.abs(v);
  const [d, s] = a >= 1e12 ? [1e12, "T"] : a >= 1e9 ? [1e9, "B"] : a >= 1e6 ? [1e6, "M"] : a >= 1e3 ? [1e3, "K"] : [1, ""];
  const x = v / d;
  return (x >= 100 || !s ? x.toLocaleString("en-US", { maximumFractionDigits: s ? 0 : 2 }) : x.toFixed(x >= 10 ? 1 : 2).replace(/\.?0+$/, "")) + s;
}
function TokenFacts({ fromToken, toToken, card, h, note }) {
  const list = [toToken, fromToken].filter((t) => t && !t.native && t.address);
  const [state, setState] = useState({ status: "idle", byToken: null });
  const keys = list.map((t) => lc(t.address)).join(",");
  useEffect(() => {
    if (!keys) return;
    let live = true;
    setState((s) => ({ ...s, status: s.byToken ? "ok" : "loading" }));
    loadReefPairs().then((byToken) => live && setState({ status: "ok", byToken })).catch(() => live && setState({ status: "error", byToken: null }));
    return () => { live = false; };
  }, [keys]);
  if (!list.length) return null;
  return (
    <div style={card} data-testid="token-facts">
      <h3 style={h}>Token facts</h3>
      {state.status === "loading" && <p style={{ ...note, marginTop: 0 }}>Reading Reef's pool data…</p>}
      {state.status === "error" && <p style={{ ...note, marginTop: 0 }}>Couldn't load pool data from Reef just now.</p>}
      {state.status === "ok" && list.map((t, i) => {
        const p = state.byToken[lc(t.address)];
        const liq = p && Number(p.liquidityBDAG);
        const fdv = p && p.fdvBDAG != null ? Number(p.fdvBDAG) : null;
        const thin = fdv !== null && liq > 0 && fdv > liq * 100;
        return (
          <div key={t.address} style={{ marginTop: i ? 12 : 0 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "var(--n-ink)", marginBottom: 6 }}>{t.symbol}</div>
            {p ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
                <Row label="FDV" value={fdv !== null ? `${fmtCompact(fdv)} BDAG${thin ? " · thin" : ""}` : "–"} color={thin ? "var(--n-coral)" : undefined} />
                <Row label="Pool liquidity (both sides)" value={`${fmtCompact(liq)} BDAG`} />
                <Row label="LP locked or burned" value={`${fmtCompact(p.lpLockedOrBurnedPct)}%`} color={p.lpLockedOrBurnedPct >= 50 ? "var(--n-green-soft)" : "var(--n-coral)"} />
              </div>
            ) : (
              <p style={{ ...note, marginTop: 0 }}>No BDAG pool on Reef for this token yet.</p>
            )}
          </div>
        );
      })}
      {state.status === "ok" && (
        <p style={note}>FDV is the supply after burns × the token's price in its Reef BDAG pool{list.some((t) => { const p = state.byToken[lc(t.address)]; return p && Number(p.fdvBDAG) > Number(p.liquidityBDAG) * 100; }) ? "; \"thin\" means FDV is over 100× the pool's liquidity, so treat it as a rough guide" : ""}. Data from <a href="https://reefdex.fyi/developers/" target="_blank" rel="noopener" style={{ color: "var(--n-cyan)" }}>Reef's public API</a>, quoted in BDAG.</p>
      )}
    </div>
  );
}

function RouteDetails({ quote, quoting, fromToken, toToken, tokens, feeBps, capNow, recent }) {
  const card = { background: "var(--n-surface)", border: "1px solid color-mix(in srgb, var(--n-white-ov) 8%, transparent)", borderRadius: 16, padding: "20px 22px" };
  const h = { margin: "0 0 10px", fontFamily: "'Instrument Sans', sans-serif", fontWeight: 700, fontSize: 13, letterSpacing: 0.4, color: "var(--n-muted)", textTransform: "uppercase" };
  const note = { margin: "8px 0 0", fontSize: 12, lineHeight: 1.55, color: "var(--n-dim2)" };
  const sym = (a) => {
    if (lc(a) === lc(CFG.wbdag)) return "BDAG";
    const t = tokens.find((x) => x.address && lc(x.address) === lc(a));
    return t ? t.symbol : short(a);
  };
  const hops = quote ? quote.path.length - 1 : 1;
  const cap = quote ? quote.cap : capNow;

  return (
    <div className="nodal-scope" data-testid="route-details" style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }}>
      <div style={card}>
        <h3 style={h}>Sources checked</h3>
        {quote && toToken ? (
          <>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {quote.all.map((q, i) => (
                <div key={q.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 10px", borderRadius: 10, background: i === 0 ? "color-mix(in srgb, var(--n-cyan) 7%, transparent)" : "var(--n-surface0)", border: i === 0 ? "1px solid color-mix(in srgb, var(--n-cyan) 33%, transparent)" : "1px solid color-mix(in srgb, var(--n-white-ov) 6%, transparent)" }}>
                  <span style={{ flex: 1, fontSize: 13, color: "var(--n-ink)", fontWeight: 600 }}>{q.name}</span>
                  {i === 0 && <span style={{ fontSize: 10.5, fontFamily: "'Space Mono', monospace", color: "var(--n-cyan)", border: "1px solid color-mix(in srgb, var(--n-cyan) 33%, transparent)", borderRadius: 999, padding: "1px 7px" }}>BEST</span>}
                  <span style={{ fontFamily: "'Space Mono', monospace", fontSize: 12.5, color: "var(--n-ink)" }}>{fmtUnits(q.net, toToken.decimals)} {toToken.symbol}</span>
                </div>
              ))}
            </div>
            {quote.all.length === 1 && (
              <p style={note}>Only one DEX is live today ({quote.all[0].name}, built by the same team as Nodal). Nodal also looks for open Handshake offers for your pair and shows one when it's worth a look. Every new DEX that is added appears here automatically.</p>
            )}
          </>
        ) : (
          <p style={{ ...note, marginTop: 0 }}>
            {quoting ? "Asking every source for a quote…" : "Enter an amount and Nodal asks every registered source for a quote, then routes your trade through the one that pays you the most. Today that's one DEX, Reef, plus any open Handshake offer for the pair."}
          </p>
        )}
      </div>

      <div style={card}>
        <h3 style={h}>Route and fees</h3>
        {quote && toToken ? (
          <>
            <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6, marginBottom: 12 }}>
              {quote.path.map((a, i) => (
                <React.Fragment key={a + i}>
                  {i > 0 && <span style={{ color: "var(--n-faint)" }}>→</span>}
                  <span style={{ fontFamily: "'Space Mono', monospace", fontSize: 12, fontWeight: 700, color: "var(--n-cyan)", background: "var(--n-raised)", border: "1px solid color-mix(in srgb, var(--n-white-ov) 10%, transparent)", borderRadius: 999, padding: "4px 10px" }}>{sym(a)}</span>
                </React.Fragment>
              ))}
              <span style={{ fontSize: 12, color: "var(--n-dim2)", marginLeft: 4 }}>{hops === 1 ? "direct pool" : `via BDAG, ${hops} pools`}</span>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
              <Row label={`${quote.best.name} pool fee (${POOL_FEE_PCT.toFixed(2)}%${hops > 1 ? ` × ${hops}` : ""})`} value="included in quote" />
              <Row label={`Nodal fee (${fmtFeeBps(feeBps)})`} value={`${fmtUnits(quote.best.fee, toToken.decimals)} ${toToken.symbol}`} />
            </div>
          </>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
            <Row label="Pool fee (Reef)" value={`${POOL_FEE_PCT.toFixed(2)}% per pool`} />
            <Row label="Nodal routing fee" value={feeBps === 0 ? "0% (no fee while Reef is the only source)" : `${fmtFeeBps(feeBps)} of output`} />
            <p style={{ ...note, marginTop: 2 }}>Pairs without a direct pool route through BDAG, which means two pools and two pool fees. Both fees are shown before you confirm.</p>
          </div>
        )}
        <div style={{ height: 1, background: "color-mix(in srgb, var(--n-white-ov) 6%, transparent)", margin: "12px 0" }} />
        <div style={{ display: "flex", flexDirection: "column", gap: 7 }}>
        <Row
          label={`Beta limit per trade (${fromToken.symbol})`}
          value={cap === null || cap === undefined ? "…" : cap === 0n ? "no limit" : `${fmtUnits(cap, fromToken.decimals)} ${fromToken.symbol}`}
        />
        {quote && cap > 0n && (
          <Row label="This trade uses" value={(() => { const pct = Math.min(100, Number((quote.amountIn * 10000n) / cap) / 100); return `${pct < 10 ? pct.toFixed(1) : pct.toFixed(0)}% of the limit`; })()} />
        )}
        </div>
      </div>

      <TokenFacts fromToken={fromToken} toToken={toToken} card={card} h={h} note={note} />

      <div style={{ ...card, flex: 1 }}>
        <h3 style={h}>Recent trades through Nodal</h3>
        {recent.state === "loading" && <p style={{ ...note, marginTop: 0 }}>Reading the chain…</p>}
        {recent.state === "error" && <p style={{ ...note, marginTop: 0 }}>Couldn't load recent trades from the RPC just now.</p>}
        {recent.state === "ok" && recent.items.length === 0 && <p style={{ ...note, marginTop: 0 }}>No trades yet.</p>}
        {recent.state === "ok" && recent.items.length > 0 && (
          <div data-testid="recent-trades" style={{ display: "flex", flexDirection: "column" }}>
            {recent.items.map((t, i) => (
              <a key={t.hash + i} href={`${CFG.explorer}/tx/${t.hash}`} target="_blank" rel="noopener noreferrer" style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 0", borderTop: i ? "1px solid color-mix(in srgb, var(--n-white-ov) 5%, transparent)" : "none", textDecoration: "none" }}>
                <span style={{ flex: 1, fontFamily: "'Space Mono', monospace", fontSize: 12, color: "var(--n-ink)", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.text}</span>
                <span style={{ fontSize: 11.5, color: "var(--n-dim2)", whiteSpace: "nowrap" }}>via {t.source} · {timeAgo(t.time)}</span>
                <ExternalLink size={12} color="var(--n-faint)" style={{ flexShrink: 0 }} />
              </a>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// Every source that could fill the trade, best first, with how far each one trails the best (after fees).
export function SourceComparison({ quote, toToken }) {
  const { all, best } = quote;
  if (all.length < 2) {
    return (
      <p data-testid="source-compare" style={{ margin: "4px 0 0", fontSize: 12, color: "var(--n-dim2)" }}>
        Only {best.name} could fill this trade right now, so there was nothing to compare.
      </p>
    );
  }
  return (
    <div data-testid="source-compare" style={{ marginTop: 6, paddingTop: 10, borderTop: "1px solid color-mix(in srgb, var(--n-white-ov) 8%, transparent)", display: "flex", flexDirection: "column", gap: 6 }}>
      <span style={{ fontSize: 12, color: "var(--n-dim2)" }}>Compared {all.length} sources, net of fees, best first</span>
      {all.map((s, i) => {
        const trailBp = best.net > 0n ? Number(((best.net - s.net) * 10000n) / best.net) : 0;
        return (
          <div key={s.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, fontSize: 12.5 }}>
            <span style={{ color: i === 0 ? "var(--n-ink)" : "var(--n-muted)", display: "flex", alignItems: "center", gap: 6 }}>
              {s.name}
              {i === 0 && <span style={{ fontSize: 10.5, letterSpacing: 0.4, padding: "1px 6px", borderRadius: 999, border: "1px solid var(--n-dot-ok)", color: "var(--n-dot-ok)" }}>BEST</span>}
            </span>
            <span style={{ fontFamily: "'Space Mono', monospace", color: i === 0 ? "var(--n-ink)" : "var(--n-muted)", textAlign: "right" }}>
              {fmtUnits(s.net, toToken.decimals)} {toToken.symbol}
              {i > 0 && <span style={{ color: "var(--n-dim2)" }}> (−{(trailBp / 100).toFixed(2)}%)</span>}
            </span>
          </div>
        );
      })}
    </div>
  );
}

// How old the quote is, and a Refresh button. Quotes update by themselves every REFRESH_EVERY_S; if that fails, say so
// plainly once one gets old; the minimum-received setting still protects the trade either way.
const STALE_AFTER_S = 45;
const SLOW_QUOTE_MS = 4000;
export function QuoteAge({ quote, nowMs, onRefresh }) {
  const ageS = Math.max(0, Math.round((nowMs - quote.quotedAt) / 1000));
  const stale = ageS >= STALE_AFTER_S;
  const slow = quote.tookMs >= SLOW_QUOTE_MS;
  const color = stale ? "var(--n-dot-warn)" : "var(--n-dim2)";
  return (
    <div data-testid="quote-age" style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 2 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, fontSize: 12, color }}>
        <span>
          {stale ? `This quote is ${ageS} s old. Refresh it before you confirm.` : ageS < 2 ? "Quote just updated" : `Updated ${ageS} s ago, refreshes by itself`}
        </span>
        <button
          type="button"
          onClick={onRefresh}
          style={{ fontSize: 12, padding: "3px 10px", borderRadius: 999, border: `1px solid ${stale ? "var(--n-dot-warn)" : "color-mix(in srgb, var(--n-white-ov) 14%, transparent)"}`, background: "transparent", color: stale ? "var(--n-dot-warn)" : "var(--n-muted)", cursor: "pointer" }}
        >
          Refresh
        </button>
      </div>
      {slow && (
        <span style={{ fontSize: 12, color: "var(--n-dot-warn)" }}>
          The network was slow answering this quote ({(quote.tookMs / 1000).toFixed(1)} s), so the price may already have moved.
        </span>
      )}
    </div>
  );
}

function Row({ label, value, muted, bold, color }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
      <span style={{ fontSize: 13, color: muted ? "var(--n-dim2)" : "var(--n-muted)" }}>{label}</span>
      <span style={{ fontFamily: "'Space Mono', monospace", fontSize: bold ? 15 : 13, fontWeight: bold ? 700 : 400, color: color || (bold ? "var(--n-ink)" : muted ? "var(--n-coral)" : "var(--n-ink)"), textAlign: "right" }}>
        {value}
      </span>
    </div>
  );
}

export function ShareLink({ tokens, fromToken, toToken, amount }) {
  const [state, setState] = useState("idle"); // idle | copied | failed
  const url = buildShareUrl(`${window.location.origin}${window.location.pathname}`, tokens, fromToken, toToken, amount);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setState("copied");
    } catch {
      try {
        const ta = document.createElement("textarea");
        ta.value = url;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(ta);
        setState(ok ? "copied" : "failed");
      } catch {
        setState("failed");
      }
    }
    setTimeout(() => setState("idle"), 2500);
  };
  return (
    <div data-testid="share-link" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, fontSize: 12, color: "var(--n-dim2)" }}>
      <span>{state === "failed" ? "Couldn't copy. Select the address bar link instead." : "Share this pair and amount (prices are not included)."}</span>
      <button
        type="button"
        onClick={copy}
        style={{ fontSize: 12, padding: "3px 10px", borderRadius: 999, border: "1px solid color-mix(in srgb, var(--n-white-ov) 14%, transparent)", background: "transparent", color: "var(--n-muted)", cursor: "pointer" }}
      >
        {state === "copied" ? "Copied" : "Copy link"}
      </button>
    </div>
  );
}
