const X = globalThis.browser ?? globalThis.chrome;
// Unsolvable Wallet popup: create or restore, unlock, balance, send, faucet, settings, key rotation.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = (h, a = 6, b = 4) => (h && h.length > a + b + 2 ? h.slice(0, a + 2) + '…' + h.slice(-b) : h);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function fmt(v, max = 4) { v = BigInt(v); const i = v / 10n ** 18n, f = (v % 10n ** 18n).toString().padStart(18, '0').slice(0, max).replace(/0+$/, ''); return i.toLocaleString('en-US') + (f ? '.' + f : ''); }
async function call(op, data = {}) {
  const r = await X.runtime.sendMessage({ type: 'ui', op, ...data });
  if (!r) throw new Error('no answer from the wallet');
  if (r.error) throw new Error(r.error.message);
  return r.result;
}
const view = $('#view');
let state = null, tab = 'wallet';
// explorer links: the site's explorer on the wallet's network (a custom node serves its own explorer)
const link = (p) => (state.network.id === 'custom' ? state.network.rpc.replace(/\/$/, '') + p : `https://unsolvablequantum.com${p}?net=${state.network.id}`);
const coin = () => state.network.coin ?? 'TEST';
const msg = (sel, t, cls = '') => { const e = $(sel); if (e) { e.className = 'msg ' + cls; e.innerHTML = t; } };

async function start() {
  state = await call('state');
  $('#net').innerHTML = `<i></i>${esc(state.network.name)}`;
  if (!state.hasVault) return welcome();
  if (!state.unlocked) return unlockView();
  dash();
}

function welcome() {
  view.innerHTML = `<h1>A wallet with no curve</h1><p>Your key is made here and never leaves this browser. It signs with SLH-DSA (NIST FIPS 205), built on hashes alone: nothing for a quantum computer or an AI to solve.</p>
  <button class="primary" id="new" style="width:100%">Create a wallet</button>
  <button id="rest" style="width:100%;margin-top:8px">I have a recovery key</button>
  <div class="foot">Works with the Unsolvable mainnet (chain 1601) and testnet (chain 1600).</div>`;
  $('#new').onclick = async () => { const r = await call('create'); backup(r); };
  $('#rest').onclick = restoreView;
}
function backup(r) {
  view.innerHTML = `<h1>Save your recovery key</h1><p>It is the only way back into the account. Anyone who has it controls the account.</p>
  <div class="card"><div class="rec" id="rec">${esc(r.recovery)}</div></div>
  <div class="row"><button id="copy">Copy</button><button id="dl">Save as a file</button></div>
  <label class="check"><input type="checkbox" id="ok"> I saved my recovery key somewhere safe</label>
  <label>Password for this device (8 characters or more)</label><input type="password" id="pw" autocomplete="new-password">
  <button class="primary" id="go" style="width:100%" disabled>Open the wallet</button><div class="msg" id="m"></div>`;
  $('#copy').onclick = () => navigator.clipboard.writeText(r.recovery);
  $('#dl').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([`Unsolvable recovery key\n${r.recovery}\n\nAddress\n${r.address}\n`], { type: 'text/plain' })); a.download = 'unsolvable-recovery-key.txt'; a.click(); };
  $('#ok').onchange = (e) => ($('#go').disabled = !e.target.checked);
  $('#go').onclick = async () => { $('#go').disabled = true; msg('#m', 'Encrypting…'); try { await call('finishCreate', { password: $('#pw').value }); start(); } catch (e) { msg('#m', esc(e.message), 'bad'); $('#go').disabled = false; } };
}
function restoreView() {
  view.innerHTML = `<h1>Restore</h1><p>Paste the recovery key you saved when you created the account.</p>
  <label>Recovery key</label><textarea id="rk" spellcheck="false" placeholder="xxxxxxxxxx-xxxxxxxxxx-…"></textarea>
  <label>Address, only if the account's key was rotated</label><input id="ra" placeholder="0x… (optional)">
  <label>Password for this device (8 characters or more)</label><input type="password" id="pw" autocomplete="new-password">
  <div class="row"><button id="back">Back</button><button class="primary" id="go">Restore</button></div><div class="msg" id="m"></div>`;
  $('#back').onclick = welcome;
  $('#go').onclick = async () => { msg('#m', 'Checking…'); try { await call('restore', { recovery: $('#rk').value, address: $('#ra').value.trim() || null, password: $('#pw').value }); start(); } catch (e) { msg('#m', esc(e.message), 'bad'); } };
}
function unlockView() {
  view.innerHTML = `<h1>Unlock</h1><p class="mono">${esc(state.address)}</p>
  <label>Password</label><input type="password" id="pw" autocomplete="current-password">
  <button class="primary" id="go" style="width:100%">Unlock</button><div class="msg" id="m"></div>
  <div class="foot"><button class="link" id="forget">Remove this wallet from the browser</button></div>`;
  const go = async () => { msg('#m', 'Unlocking…'); try { await call('unlock', { password: $('#pw').value }); start(); } catch (e) { msg('#m', esc(e.message), 'bad'); } };
  $('#go').onclick = go; $('#pw').onkeydown = (e) => { if (e.key === 'Enter') go(); }; $('#pw').focus();
  $('#forget').onclick = forget;
}
async function forget() { if (confirm('Remove the wallet from this browser? Without your recovery key the account is lost.')) { await call('forget'); start(); } }

function dash() {
  view.innerHTML = `<div class="tabs"><button data-t="wallet">Wallet</button><button data-t="send">Send</button><button data-t="settings">Settings</button></div><div id="pane"></div>`;
  view.querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => { tab = b.dataset.t; dash(); }));
  view.querySelector(`[data-t="${tab}"]`).classList.add('on');
  ({ wallet, send, settings })[tab]();
}
async function wallet() {
  $('#pane').innerHTML = `<div class="card"><label>Balance</label><div class="bal" id="bal">…</div><div class="foot" id="sub" style="margin-top:6px"></div></div>
  <div class="card"><label>Your address</label><div class="mono" id="addr">${esc(state.address)}</div>
  <div class="row" style="margin-top:10px"><button id="copy">Copy address</button>${state.network.faucet ? '<button id="fct">Get 25 test coins</button>' : `<a class="btn" target="_blank" href="https://unsolvablequantum.com/mine?net=${state.network.id === 'custom' ? 'mainnet' : state.network.id}">Mine coins</a>`}</div><div class="msg" id="m"></div></div>
  ${state.network.id === 'mainnet' ? '<div class="foot"><a href="https://unsolvablequantum.com/bridge" target="_blank">Bridge from Robinhood Chain, 1 for 1</a></div>' : ''}
  <div class="foot"><a href="${link('/address/' + state.address)}" target="_blank">See your activity on the explorer</a></div>`;
  $('#copy').onclick = async () => { await navigator.clipboard.writeText(state.address); $('#copy').textContent = 'Copied'; setTimeout(() => $('#copy') && ($('#copy').textContent = 'Copy address'), 1400); };
  if ($('#fct')) $('#fct').onclick = async () => { $('#fct').disabled = true; msg('#m', 'Asking the faucet…'); try { const r = await call('faucet'); msg('#m', `Sent: <a target="_blank" href="${link('/tx/' + r.hash)}">${short(r.hash)}</a>. It lands with the next block.`, 'ok'); poll(); } catch (e) { msg('#m', esc(e.message), 'bad'); $('#fct').disabled = false; } };
  refresh();
}
async function refresh() {
  try {
    const a = await call('account');
    if ($('#bal')) $('#bal').innerHTML = `${fmt(a.balance)} <small>${esc(coin())}</small>`;
    if ($('#sub')) $('#sub').textContent = `${Number(a.nonce)} sent · ${a.keyCommit ? 'key rotated, the original key is refused' : 'original key'}${state.rotating ? ' · rotation waiting for a block' : ''}`;
  } catch (e) { if ($('#bal')) $('#bal').innerHTML = `<span class="msg bad">${esc(e.message)}</span>`; }
}
async function poll() { for (let i = 0; i < 12 && $('#bal'); i++) { await sleep(3000); await refresh(); } }

function send() {
  $('#pane').innerHTML = `<label>To</label><input id="to" placeholder="0x…" spellcheck="false"><label>Amount (${esc(coin())})</label><input id="amt" placeholder="1.0">
  <button class="primary" id="go" style="width:100%">Sign and send</button><div id="steps"></div>
  <div class="foot">Every transaction carries a 17,088-byte SLH-DSA signature. Signing takes about a second.</div>`;
  $('#go').onclick = async () => {
    const steps = $('#steps'), step = (t, c = '') => steps.insertAdjacentHTML('beforeend', `<div class="msg ${c}">${t}</div>`);
    steps.innerHTML = ''; $('#go').disabled = true; step('Signing with SLH-DSA…');
    try {
      const r = await call('send', { to: $('#to').value.trim(), amount: $('#amt').value.trim() });
      step(`Signed and submitted in ${(r.ms / 1000).toFixed(1)} s: <a target="_blank" href="${link('/tx/' + r.hash)}">${short(r.hash, 10, 6)}</a>`);
      for (let i = 0; i < 40; i++) { await sleep(2500); const t = await call('tx', { hash: r.hash }); if (t && !t.pending) { step(t.status ? `Included in block ${Number(t.block).toLocaleString('en-US')}` : 'Included, but it reverted', t.status ? 'ok' : 'bad'); break; } }
    } catch (e) { step(esc(e.message), 'bad'); }
    $('#go') && ($('#go').disabled = false);
  };
}
async function settings() {
  const sites = await call('connected');
  $('#pane').innerHTML = `<div class="card"><label>Network</label><div class="row">${state.nets.map((n) => `<button data-net="${n.id}" class="${n.id === state.network.id ? 'primary' : ''}">${n.id === 'mainnet' ? 'Mainnet' : 'Testnet'}</button>`).join('')}</div><div class="foot" style="margin-top:8px">${esc(state.network.name)} · chain ${state.network.chainId} · ${esc(coin())}</div>
  <label style="margin-top:12px">Custom node</label><input id="rpc" value="${esc(state.network.rpc)}" spellcheck="false"><div class="row"><button id="save">Use this node</button></div><div class="msg" id="nm"></div></div>
  <div class="card"><label>Connected sites</label><div class="list">${Object.keys(sites).length ? Object.keys(sites).map((o) => `<div class="item"><span>${esc(o)}</span><button class="link" data-o="${esc(o)}">Disconnect</button></div>`).join('') : '<div class="foot" style="margin:0">None yet.</div>'}</div></div>
  <div class="card"><label>Rotate your key</label><p style="font-size:13px">Same address, new key. The network refuses the old key from the block that records the change. Use it if your recovery key may have leaked.</p><button id="rot">Rotate the key</button><div id="rbox"></div></div>
  <div class="row"><button id="lock">Lock</button><button id="forget">Remove wallet</button></div>`;
  const net = async (rpc) => { msg('#nm', 'Checking the node…'); try { if (!/^https:\/\/(unsolvablequantum\.com|pqai-testnet\.fly\.dev|unsolvable-node-2\.fly\.dev|unsolvable-mainnet(-2)?\.fly\.dev)(\/|$)/.test(rpc)) { const ok = await X.permissions.request({ origins: [new URL(rpc).origin + '/*'] }); if (!ok) throw new Error('permission refused'); } state.network = await call('setNetwork', { rpc }); $('#net').innerHTML = `<i></i>${esc(state.network.name)}`; settings(); } catch (e) { msg('#nm', esc(e.message), 'bad'); } };
  $('#save').onclick = () => net($('#rpc').value.trim());
  $('#pane').querySelectorAll('[data-net]').forEach((b) => (b.onclick = async () => { state.network = await call('setNetwork', { id: b.dataset.net }); $('#net').innerHTML = `<i></i>${esc(state.network.name)}`; settings(); }));
  $('#pane').querySelectorAll('[data-o]').forEach((b) => (b.onclick = async () => { await call('disconnect', { origin: b.dataset.o }); settings(); }));
  $('#lock').onclick = async () => { await call('lock'); start(); };
  $('#forget').onclick = forget;
  $('#rot').onclick = async () => {
    const r = await call('rotateStart');
    $('#rbox').innerHTML = `<p style="font-size:13px;margin-top:12px">New recovery key. Save it now: the current one stops working once the rotation is in a block.</p><div class="card"><div class="rec">${esc(r.recovery)}</div></div>
    <label class="check"><input type="checkbox" id="rok"> I saved the new recovery key</label><label>Wallet password</label><input type="password" id="rpw"><button class="primary" id="rgo" disabled style="width:100%">Sign the rotation</button><div class="msg" id="rm"></div>`;
    $('#rok').onchange = (e) => ($('#rgo').disabled = !e.target.checked);
    $('#rgo').onclick = async () => { $('#rgo').disabled = true; msg('#rm', 'Signing…'); try { const t = await call('rotateConfirm', { password: $('#rpw').value }); msg('#rm', `Submitted: <a target="_blank" href="${link('/tx/' + t.hash)}">${short(t.hash)}</a>. The wallet switches to the new key once it is in a block.`, 'ok'); } catch (e) { msg('#rm', esc(e.message), 'bad'); $('#rgo').disabled = false; } };
  };
}
start().catch((e) => (view.innerHTML = `<div class="msg bad">${esc(e.message)}</div>`));
