// Shared by the app pages: header, API calls, formatting, live events.
export const BRAND = { name: 'Unsolvable', coin: 'TEST' };
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Networks. Pages that call useNet() talk to the mainnet or the testnet (choice shared with /mine, ?net= overrides);
// the others keep talking to this site's own node (the testnet). Mainnet calls fail over between its two nodes.
export const NETWORKS = {
  mainnet: { key: 'mainnet', label: 'Mainnet', chainId: 1601n, coin: 'UNSOLVABLE', faucet: false, bases: ['https://unsolvable-mainnet.fly.dev', 'https://unsolvable-mainnet-2.fly.dev'], note: 'real coins · chain 1601' },
  testnet: { key: 'testnet', label: 'Testnet', chainId: 1600n, coin: 'TEST', faucet: true, bases: [''], note: 'test coins with no value · chain 1600' },
};
export let NET = null;
let bases = [''], cur = 0;
export function useNet() {
  const q = new URLSearchParams(location.search).get('net');
  let k = NETWORKS[q] ? q : null;
  if (k) { try { localStorage.setItem('mine.net', k); } catch {} }
  else { try { k = localStorage.getItem('mine.net'); } catch {} if (!NETWORKS[k]) k = 'mainnet'; }
  NET = NETWORKS[k]; bases = NET.bases; cur = 0; BRAND.coin = NET.coin;
  return NET;
}
// a small "Network" bar above a page's view: switching reloads the page on the other network
export function netBar(view) {
  if (!NET) return;
  view.insertAdjacentHTML('beforebegin', `<div class="wrap netbar"><label>Network <select id="netsel">${Object.values(NETWORKS).map((n) => `<option value="${n.key}">${n.label}</option>`).join('')}</select></label><span class="dim" id="netnote"></span></div>`);
  paintBar();
  // take over the view's top padding (it clears the site's fixed header), so the bar sits just under the header
  const bar = view.previousElementSibling, pt = parseFloat(getComputedStyle(view).paddingTop) || 0;
  if (pt > 40) { bar.style.paddingTop = pt + 'px'; view.style.paddingTop = '20px'; }
  const vs = getComputedStyle(view); for (const k of ['paddingLeft', 'paddingRight', 'maxWidth', 'marginLeft', 'marginRight', 'boxSizing']) bar.style[k] = vs[k];
  document.head.insertAdjacentHTML('beforeend', '<style>.netbar{display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-size:13px;padding-top:24px}.netbar label{display:flex;align-items:center;gap:8px;font-weight:500}.netbar select{font:inherit;padding:5px 8px;border-radius:8px;border:1px solid var(--line,rgba(0,0,0,.15));background:transparent;color:inherit;min-width:0}</style>');
  $('#netsel').onchange = (e) => { try { localStorage.setItem('mine.net', e.target.value); } catch {} const u = new URL(location.href); u.searchParams.delete('net'); location.href = u.href; };
}
function paintBar() { const s = document.getElementById('netsel'), n = document.getElementById('netnote'); if (s) s.value = NET.key; if (n) n.textContent = NET.note; }
// look something up on the other network for this page only (old links to testnet blocks and transactions keep working)
export async function eitherNet(fn) {
  try { return await fn(); } catch (e) {
    if (!NET) throw e;
    const back = NET, other = NET.key === 'mainnet' ? NETWORKS.testnet : NETWORKS.mainnet;
    NET = other; bases = other.bases; cur = 0; BRAND.coin = other.coin;
    try { const r = await fn(); paintBar(); return r; } catch { NET = back; bases = back.bases; cur = 0; BRAND.coin = back.coin; throw e; }
  }
}
async function hop(path, init) {
  let err;
  for (let i = 0; i < bases.length; i++) {
    const at = (cur + i) % bases.length;
    try { const r = await fetch(bases[at] + path, init); if (r.status >= 500 && bases.length > 1 && i < bases.length - 1) { err = new Error(r.statusText); continue; } cur = at; return r; }
    catch (e) { err = e; }
  }
  throw err;
}
export async function api(path, opts) {
  const r = await hop('/api' + path, opts && opts.body ? { method: 'POST', headers: { 'content-type': 'application/json' }, ...opts, body: JSON.stringify(opts.body) } : opts);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
export async function nrpc(method, params = []) {
  const r = await (await hop('/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
  if (r.error) throw new Error(r.error.message); return r.result;
}
export const short = (h, a = 6, b = 4) => (h && h.length > a + b + 2 ? h.slice(0, a + 2) + '…' + h.slice(-b) : h);
export function coin(wei, max = 4) {
  const v = BigInt(wei), i = v / 10n ** 18n, f = (v % 10n ** 18n).toString().padStart(18, '0').slice(0, max).replace(/0+$/, '');
  return i.toLocaleString('en-US') + (f ? '.' + f : '');
}
export function ago(ts) {
  const s = Math.max(0, Math.floor(Date.now() / 1000 - ts));
  if (s < 60) return s + 's ago'; if (s < 3600) return Math.floor(s / 60) + 'm ago'; if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  return Math.floor(s / 86400) + 'd ago';
}
export function rate(h) {
  if (h >= 1e9) return (h / 1e9).toFixed(2) + ' GH/s'; if (h >= 1e6) return (h / 1e6).toFixed(2) + ' MH/s'; if (h >= 1e3) return (h / 1e3).toFixed(1) + ' kH/s';
  return Math.round(h) + ' H/s';
}
export const num = (n) => Number(n).toLocaleString('en-US');

export function header(active) {
  // inside the site frame (template header and footer already there): only keep the live block height for pages that use it
  if (document.getElementById('nav-wrapper')) return;
  const links = [['Explorer', '/explorer'], ['Wallet', '/wallet'], ['Mine', '/mine'], ['Run a node', '/node'], ['Docs', '/docs']];
  const el = document.createElement('header'); el.className = 'top';
  el.innerHTML = `<div class="wrap">
    <a class="brand" href="/"><span class="mark"></span><span>${esc(BRAND.name)}</span></a>
    <nav class="main">${links.map(([t, h]) => `<a href="${h}" class="${active === h ? 'on' : ''}">${t}</a>`).join('')}</nav>
    <form class="search" onsubmit="return false"><input placeholder="Search block, transaction, address" aria-label="Search"></form>
    <div class="netpill"><i></i><span id="net-h">…</span></div></div>`;
  document.body.prepend(el);
  $('.search input', el).addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const q = e.target.value.trim();
    if (/^0x[0-9a-fA-F]{64}$/.test(q)) location.href = '/tx/' + q;
    else if (/^0x[0-9a-fA-F]{40}$/.test(q)) location.href = '/address/' + q;
    else if (/^\d+$/.test(q)) location.href = '/block/' + q;
  });
  const f = document.createElement('footer'); f.className = 'bot';
  f.innerHTML = `<div class="wrap"><span>Chain 1600 · testnet · coins have no value</span><span>Signatures: SLH-DSA-SHAKE-128f (FIPS 205)</span><span>Proof of work: Keccak-256</span><a class="link" href="/rpc" onclick="return false">RPC: ${location.origin}/rpc</a></div>`;
  document.body.append(f);
  live((ev) => { const n = $('#net-h'); if (ev.block && n) n.textContent = 'block ' + num(ev.block.number); });
}

const listeners = new Set();
let es;
export function live(fn) {
  listeners.add(fn);
  if (!es) open();
}
function open() {
  es = new EventSource(bases[cur] + '/api/events');
  es.onmessage = (m) => { const ev = JSON.parse(m.data); listeners.forEach((l) => l(ev)); };
  // a node that went away: move the stream to the other one
  let fails = 0;
  es.onopen = () => (fails = 0);
  es.onerror = () => { if (bases.length < 2) return; if (es.readyState === EventSource.CLOSED || ++fails >= 3) { es.close(); cur = (cur + 1) % bases.length; setTimeout(open, 2000); } };
}

// Wallet persistence (encrypted seed) shared by wallet and miner pages
export const store = {
  get() { try { return JSON.parse(localStorage.getItem('pq.wallet') || 'null'); } catch { return null; } },
  set(v) { try { localStorage.setItem('pq.wallet', JSON.stringify(v)); } catch {} },
  clear() { try { localStorage.removeItem('pq.wallet'); } catch {} },
};

// expected hashes, compact: 1.2 M, 4.5 B, 1.1 T
export const hashesTxt = (h) => { h = Number(h); return h >= 1e12 ? (h / 1e12).toFixed(2) + ' T' : h >= 1e9 ? (h / 1e9).toFixed(2) + ' B' : h >= 1e6 ? (h / 1e6).toFixed(1) + ' M' : h >= 1e3 ? (h / 1e3).toFixed(0) + ' k' : String(Math.round(h)); };
export const blockLoad = (b) => (b.txCount ? `${b.txCount} tx` : `≈${hashesTxt(b.difficulty)} hashes`);
export const every = (sec) => (sec < 60 ? `${Math.max(1, Math.round(sec))} s` : sec < 3600 ? `${Math.round(sec / 60)} min` : sec < 172800 ? `${(sec / 3600).toFixed(1)} h` : `${Math.round(sec / 86400)} days`);
