import { $, esc, short, coin, header, store, num, rate, ago, BRAND, blockLoad, every } from '/js/ui.js';
import { powHash, fromHex, toHex } from '/js/core.js';
import { GpuMiner } from '/js/gpu-miner.js';
header('/mine');
const view = $('#view');
const cores = navigator.hardwareConcurrency || 4;
const saved = store.get();
// Mainnet (real coins, bridgeable to $UNSOLVABLE on Robinhood Chain) or the public testnet (this site's own node).
const NETS = {
  mainnet: { bases: ['https://unsolvable-mainnet.fly.dev', 'https://unsolvable-mainnet-2.fly.dev'], coin: 'UNSOLVABLE', links: true },
  testnet: { bases: [''], coin: BRAND.coin, links: true },
};
let netKey = (() => { const q = new URLSearchParams(location.search).get('net'); if (NETS[q]) return q; try { const v = localStorage.getItem('mine.net'); return NETS[v] ? v : 'mainnet'; } catch { return 'mainnet'; } })();
let base = NETS[netKey].bases[0];
async function napi(path, opts) {
  const order = [base, ...NETS[netKey].bases.filter((b) => b !== base)];
  let err;
  for (const b of order) {
    try { const r = await fetch(b + '/api' + path, opts); const j = await r.json().catch(() => ({})); if (!r.ok && r.status >= 500) throw new Error(j.error || r.statusText); base = b; if (!r.ok) throw Object.assign(new Error(j.error || r.statusText), { soft: true }); return j; }
    catch (e) { err = e; if (e.soft) throw e; }
  }
  throw err;
}
const LEDE = {
  mainnet: `Mine the Unsolvable mainnet from this tab. Blocks are sealed by Keccak-256 proof of work, the same hash function that signs the transactions, and your browser runs the same search loop as the nodes. Every block you seal pays 2 UNSOLVABLE, the mainnet's native coin, which moves one for one to $UNSOLVABLE on Robinhood Chain through the <a class="link" href="/bridge">bridge</a>, up to what has been deposited there.`,
  testnet: `Mine the public testnet from this tab. Blocks are sealed by Keccak-256 proof of work, the same hash function that signs the transactions. When your browser finds a nonce, the block is yours and so is its reward, in test coins with no value.`,
};
view.innerHTML = `<h1>Mine from this tab</h1>
<p class="lede" id="lede"></p>
<div class="grid g2">
 <div class="card"><div class="bd">
  <div class="field" style="min-width:0"><label>Network</label><select id="net" style="width:100%;max-width:100%;min-width:0;text-overflow:ellipsis"><option value="mainnet">Mainnet (real coins)</option><option value="testnet">Testnet (test coins)</option></select></div>
  <div class="field"><label>Reward address</label><input id="addr" placeholder="0x…" value="${saved ? saved.address : ''}"></div>
  <p class="note" id="bal" style="margin:-6px 0 12px"></p>
  ${saved ? '' : `<p class="note" style="margin-top:-6px">No wallet in this browser yet. <a class="link" href="/wallet">Create one</a> or paste an address from your Unsolvable wallet or extension.</p>`}
  <p class="note" style="margin:-4px 0 12px">Not a MetaMask or Robinhood Chain address: coins mined to it could never move here, because this chain does not use its key.</p>
  <p class="note" id="lbnote" style="margin:-4px 0 14px">Every block you seal shows up in the weekly <a class="link" href="/leaderboard">mining leaderboard</a>.</p>
  <div class="field"><label>Threads: <span id="thv">${Math.max(1, cores - 1)}</span> of ${cores}</label><input type="range" id="th" min="1" max="${cores}" value="${Math.max(1, cores - 1)}"></div>
  <label class="row" id="gpurow" style="margin:-4px 0 16px;display:none"><input type="checkbox" id="gpu" checked> <span>Use the graphics card (WebGPU) <span class="note" id="gpuinfo"></span></span></label>
  <div class="row"><button class="btn primary" id="go">Start mining</button><span class="note" id="state">ready</span></div>
 </div></div>
 <div class="card"><div class="grid g2" style="gap:0">
  <div class="stat"><div class="k">Your hash rate</div><div class="v" id="hr">Ready</div><div class="s" id="share">measured live once you start</div></div>
  <div class="stat"><div class="k" id="oddk">Your odds</div><div class="v" id="found">…</div><div class="s" id="earned">at 10 MH/s, a laptop graphics card</div></div>
  <div class="stat"><div class="k">Next block</div><div class="v" id="wk">…</div><div class="s" id="diff">…</div></div>
  <div class="stat"><div class="k">Network</div><div class="v" id="nhr">–</div><div class="s" id="nbt">–</div></div>
 </div></div></div>
<div class="card" style="margin-top:16px"><div class="hd"><h2>Live blocks</h2><span class="note">yours are highlighted</span></div><table><tbody id="feed"></tbody></table></div>`;

let workers = [], running = false, work = null, hashes = 0, t0 = 0, found = 0, lastRate = 0, me = '';
$('#th').oninput = (e) => ($('#thv').textContent = e.target.value);
$('#go').onclick = () => (running ? stop() : startMining());

let gpu = null, useGpu = false;
if (navigator.gpu) { $('#gpurow').style.display = 'flex'; }
// a MetaMask / Robinhood Chain address has an ECDSA key this chain never accepts: coins mined to it are stuck
async function evmAddress(a) {
  a = a.toLowerCase();
  try { const e = window.ethereum; if (e && !e.isUnsolvable) { const accs = await e.request({ method: 'eth_accounts' }); if ((accs ?? []).some((x) => x.toLowerCase() === a)) return true; } } catch {}
  try {
    const call = (method, params) => fetch('https://rpc.mainnet.chain.robinhood.com', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }).then((r) => r.json()).then((j) => j.result);
    const [n, bal] = await Promise.all([call('eth_getTransactionCount', [a, 'latest']), call('eth_call', [{ to: '0xBc434abB8b52C7573E19601Bf088dC63FE13Ae4d', data: '0x70a08231' + a.slice(2).padStart(64, '0') }, 'latest'])]);
    if (parseInt(n || '0x0', 16) > 0 || BigInt(bal || '0x0') > 0n) return true;
  } catch {}
  return false;
}
async function startMining() {
  me = $('#addr').value.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(me)) { $('#state').textContent = 'enter a 0x address first'; return; }
  if (!(saved && saved.address.toLowerCase() === me.toLowerCase())) {
    $('#state').textContent = 'checking the address…';
    if (await evmAddress(me)) { $('#state').innerHTML = 'that is a MetaMask / Robinhood Chain address: coins mined to it could never move here. Use the address of your <a class="link" href="/wallet">Unsolvable wallet</a>.'; return; }
  }
  running = true; $('#go').textContent = 'Stop'; $('#go').classList.remove('primary');
  useGpu = !!(navigator.gpu && $('#gpu').checked);
  if (useGpu) {
    try { gpu = gpu ?? await GpuMiner.create(); $('#gpuinfo').textContent = gpu.adapter.info?.vendor ? `(${gpu.adapter.info.vendor})` : ''; }
    catch (e) { useGpu = false; $('#gpuinfo').textContent = `(unavailable: ${e.message})`; }
  }
  const n = useGpu ? 0 : +$('#th').value;
  workers = Array.from({ length: n }, () => { const w = new Worker('/js/mine-worker.js', { type: 'module' }); w.onmessage = onMsg; return w; });
  hashes = 0; t0 = performance.now();
  await fetchWork();
  if (useGpu) gpuLoop();
}
// GPU search: dispatches of a few million nonces; the first dispatch of each job is checked against
// the JavaScript Keccak so a faulty driver can never submit wrong work.
async function gpuLoop() {
  let checked = false;
  while (running && useGpu) {
    const w = work; if (!w) { await new Promise((r) => setTimeout(r, 100)); continue; }
    const seal = fromHex(w.sealHash), seal32 = new Uint32Array(seal.buffer.slice(0)), target = BigInt(w.target), tTop = Number(target >> 224n);
    const hi = (Math.random() * 0xffffffff) >>> 0; let base = (Math.random() * 0xffffffff) >>> 0;
    while (running && work === w) {
      const t = performance.now();
      const r = await gpu.run(seal32, hi, base, tTop);
      const ms = performance.now() - t;
      if (!checked) {
        const ref = powHash(seal, (BigInt(hi) << 32n) | BigInt(base));
        const top = ((ref[0] << 24) | (ref[1] << 16) | (ref[2] << 8) | ref[3]) >>> 0;
        if (top !== r.dbg) { useGpu = false; $('#gpuinfo').textContent = '(GPU result did not match, switched to CPU)'; stop(); return; }
        checked = true;
      }
      hashes += r.count;
      if (ms < 40 && gpu.groups < 65535) gpu.groups = Math.min(65535, gpu.groups * 2); else if (ms > 150 && gpu.groups > 64) gpu.groups = gpu.groups >> 1;
      base = (base + r.count) >>> 0;
      if (r.nonce !== null) {
        const h = powHash(seal, r.nonce);
        if (BigInt(toHex(h)) <= target) { await onMsg({ data: { type: 'found', sealHash: w.sealHash, nonce: r.nonce.toString() } }); break; }
      }
    }
  }
}
function stop() {
  running = false; workers.forEach((w) => w.terminate()); workers = []; work = null;
  $('#go').textContent = 'Start mining'; $('#go').classList.add('primary'); $('#state').textContent = 'stopped';
}
async function fetchWork() {
  if (!running) return;
  try {
    const w = await napi(`/work?miner=${me}&hashrate=${Math.round(lastRate)}`);
    if (work && work.sealHash === w.sealHash) return;
    work = w;
    workers.forEach((x) => x.postMessage({ sealHash: w.sealHash, target: w.target }));
    $('#wk').textContent = 'block ' + num(w.number); $('#diff').textContent = `difficulty ${num(w.difficulty)}${w.txCount ? ` · ${w.txCount} tx` : ''} · yours if you find it`;
    $('#state').textContent = 'searching…';
  } catch (e) { $('#state').textContent = e.message; setTimeout(fetchWork, 3000); }
}
async function onMsg(e) {
  const m = e.data;
  if (m.type === 'rate') { hashes += m.n; return; }
  if (m.type === 'found' && running) {
    $('#state').textContent = 'found a nonce, submitting…';
    const r = await fetch(base + '/api/work', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sealHash: m.sealHash, nonce: m.nonce }) }).then((x) => x.json()).catch((e) => ({ ok: false, error: e.message }));
    if (r.ok) { found++; $('#oddk').textContent = 'Blocks you found'; $('#found').textContent = num(found); $('#earned').textContent = num(found * 2) + ' ' + NETS[netKey].coin + ' + fees, paid by the next block'; $('#state').textContent = 'block accepted'; balance(); }
    else $('#state').textContent = 'too late: ' + (r.error || 'someone else sealed this block first');
    work = null; fetchWork();
  }
}
setInterval(() => {
  if (!running) return;
  const s = (performance.now() - t0) / 1000; lastRate = hashes / s;
  $('#hr').textContent = rate(lastRate);
  if (s > 30) { hashes = 0; t0 = performance.now(); }
}, 1000);
setInterval(fetchWork, 10000);

let net = null;
// the odds are real: a block needs `difficulty` hashes on average, so at R hashes per second one comes every difficulty / R seconds
function odds() {
  if (!net || found) return;
  const mineNow = running && lastRate > 0, r = mineNow ? lastRate : 10e6, who = mineNow ? `at your speed, ${rate(lastRate)}` : 'at 10 MH/s, a laptop graphics card';
  if (r > net.hashrate) { $('#found').textContent = 'Most blocks'; $('#earned').textContent = `${who}: more than the whole network (${rate(net.hashrate)}) until the difficulty catches up`; return; }
  $('#found').textContent = '1 block / ' + every(Number(net.difficulty) / r);
  $('#earned').textContent = `${who}, at today's difficulty`;
}
function nextBlock() {
  if (!net) return;
  const age = Math.max(0, Math.floor(Date.now() / 1000 - net.timestamp));
  if (!running || !work) { $('#wk').textContent = 'block ' + num(net.height + 1); $('#diff').textContent = `difficulty ${num(net.difficulty)} · previous ${age} s ago`; }
}
setInterval(() => { nextBlock(); odds(); }, 1000);
async function stats() {
  const s = await napi('/stats'); net = s; nextBlock(); odds();
  $('#nhr').textContent = rate(s.hashrate); $('#nbt').textContent = `a block every ${s.blockTime ? s.blockTime.toFixed(1) : '–'} s`;
  if (running && s.hashrate) { const pct = (100 * lastRate) / Math.max(s.hashrate, lastRate); $('#share').textContent = pct > 90 ? 'more than the rest of the network right now' : `≈ ${pct.toFixed(1)} % of the network`; }
}
function row(b, isNew) {
  const mine = me && b.miner.toLowerCase() === me.toLowerCase(), L = NETS[netKey].links;
  const n = L ? `<a class="link mono" href="/block/${b.number}">${num(b.number)}</a>` : `<span class="mono">${num(b.number)}</span>`;
  const m = L ? `<a class="link mono" href="/address/${b.miner}">${short(b.miner, 8, 6)}</a>` : `<span class="mono">${short(b.miner, 8, 6)}</span>`;
  return `<tr class="${isNew ? 'new' : ''}" style="${mine ? 'background:color-mix(in oklab, var(--color-accent) 22%, transparent)' : ''}"><td>${n}</td><td class="mono dim hide-sm">${short(b.hash, 12, 4)}</td><td>${m}${mine ? ' <span class="tag">you</span>' : ''}</td><td class="note">${blockLoad(b)}</td></tr>`;
}
// balance of the reward address on the selected network (rewards are paid by the block after yours)
async function balance() {
  const a = $('#addr').value.trim(), el = $('#bal');
  if (!/^0x[0-9a-fA-F]{40}$/.test(a)) { el.textContent = ''; return; }
  try {
    const r = await fetch(base + '/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [a, 'latest'] }) }).then((x) => x.json());
    const v = BigInt(r.result ?? '0x0'), label = netKey === 'mainnet' ? 'Mainnet balance' : 'Testnet balance';
    el.textContent = v > 0n ? `${label} of this address: ${coin(v)} ${NETS[netKey].coin}` : 'Rewards land on this address, paid by the block after yours.';
  } catch { el.textContent = ''; }
}
let es = null;
async function connect() {
  $('#lede').innerHTML = LEDE[netKey]; $('#net').value = netKey; $('#lbnote').style.display = netKey === 'testnet' ? '' : 'none';
  $('#nhr').textContent = '–'; $('#nbt').textContent = '–'; $('#feed').innerHTML = ''; net = null;
  try { const bs = await napi('/blocks?limit=10'); $('#feed').innerHTML = bs.map((b) => row(b)).join(''); } catch {}
  stats().catch(() => {}); balance();
  if (es) es.close();
  es = new EventSource(base + '/api/events');
  es.onmessage = (m) => {
    const ev = JSON.parse(m.data); if (ev.type !== 'head') return;
    const f = $('#feed'); f.insertAdjacentHTML('afterbegin', row(ev.block, true)); while (f.children.length > 10) f.lastElementChild.remove();
    stats().catch(() => {}); if (running) { work = null; fetchWork(); }
  };
}
$('#net').onchange = (e) => {
  if (running) stop();
  netKey = e.target.value; base = NETS[netKey].bases[0]; found = 0;
  $('#oddk').textContent = 'Your odds'; try { localStorage.setItem('mine.net', netKey); } catch {}
  connect();
};
$('#addr').addEventListener('change', balance);
setInterval(balance, 20000);
setInterval(() => stats().catch(() => {}), 15000); // in case the event stream is cut
connect();
