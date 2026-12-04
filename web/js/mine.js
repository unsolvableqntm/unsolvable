import { $, esc, api, short, coin, header, live, store, num, rate, ago, BRAND, blockLoad, every } from '/js/ui.js';
import { powHash, fromHex, toHex } from '/js/core.js';
import { GpuMiner } from '/js/gpu-miner.js';
header('/mine');
const view = $('#view');
const cores = navigator.hardwareConcurrency || 4;
const saved = store.get();
view.innerHTML = `<h1>Mine from this tab</h1>
<p class="lede">Blocks are sealed by Keccak-256 proof of work, the same hash function that signs the transactions. Your browser runs the same search loop as the nodes. When it finds a nonce, the block is yours and so is its reward.</p>
<div class="grid g2">
 <div class="card"><div class="bd">
  <div class="field"><label>Reward address</label><input id="addr" placeholder="0x…" value="${saved ? saved.address : ''}"></div>
  ${saved ? '' : `<p class="note" style="margin-top:-6px">No wallet in this browser yet. <a class="link" href="/wallet">Create one</a> or paste any address.</p>`}
  <p class="note" style="margin:-4px 0 14px">Every block you seal this week counts for the <a class="link" href="/prize">miner prize</a>: half of the token's creator fees on Robinhood Chain, shared between the week's miners.</p>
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
async function startMining() {
  me = $('#addr').value.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(me)) { $('#state').textContent = 'enter a 0x address first'; return; }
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
    const w = await api(`/work?miner=${me}&hashrate=${Math.round(lastRate)}`);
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
    const r = await fetch('/api/work', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sealHash: m.sealHash, nonce: m.nonce }) }).then((x) => x.json());
    if (r.ok) { found++; $('#oddk').textContent = 'Blocks you found'; $('#found').textContent = num(found); $('#earned').textContent = num(found * 2) + ' ' + BRAND.coin + ' + fees'; $('#state').textContent = 'block accepted'; }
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
  const s = await api('/stats'); net = s; nextBlock(); odds();
  $('#nhr').textContent = rate(s.hashrate); $('#nbt').textContent = `a block every ${s.blockTime ? s.blockTime.toFixed(1) : '–'} s`;
  if (running && s.hashrate) { const pct = (100 * lastRate) / Math.max(s.hashrate, lastRate); $('#share').textContent = pct > 90 ? 'more than the rest of the network right now' : `≈ ${pct.toFixed(1)} % of the network`; }
}
function row(b, isNew) {
  const mine = me && b.miner.toLowerCase() === me.toLowerCase();
  return `<tr class="${isNew ? 'new' : ''}" style="${mine ? 'background:color-mix(in oklab, var(--color-accent) 22%, transparent)' : ''}"><td><a class="link mono" href="/block/${b.number}">${num(b.number)}</a></td><td class="mono dim hide-sm">${short(b.hash, 12, 4)}</td><td><a class="link mono" href="/address/${b.miner}">${short(b.miner, 8, 6)}</a>${mine ? ' <span class="tag">you</span>' : ''}</td><td class="note">${blockLoad(b)}</td></tr>`;
}
(async () => {
  const bs = await api('/blocks?limit=10'); $('#feed').innerHTML = bs.map((b) => row(b)).join(''); stats();
  live((ev) => {
    if (ev.type !== 'head') return;
    const f = $('#feed'); f.insertAdjacentHTML('afterbegin', row(ev.block, true)); while (f.children.length > 10) f.lastElementChild.remove();
    stats(); if (running) { work = null; fetchWork(); }
  });
})();
