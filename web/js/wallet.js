import { $, esc, api, short, coin, header, live, store, num, BRAND } from '/js/ui.js';
import * as K from '/js/core.js';
header('/wallet');
const view = $('#view');
let key = null, wallet = null; // key: { seed, publicKey, secretKey, alg }, wallet: { address, box }

async function rpc(method, params) {
  const r = await (await fetch('/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
  if (r.error) throw new Error(r.error.message); return r.result;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 30)));

function start() { wallet = store.get(); if (!wallet) intro(); else if (!key) unlock(); else dash(); }

function intro() {
  view.innerHTML = `<h1>Wallet</h1><p class="lede">Your keys are made in this browser and never leave it. They are hash-based (SLH-DSA, NIST FIPS 205): a 32-byte public key, a 17,088-byte signature, and no elliptic curve that an AI or a quantum computer could solve its way through.</p>
  <div class="grid g2"><div class="card"><div class="hd"><h2>New account</h2></div><div class="bd">
    <p class="dim" style="margin-top:0">Creates a key pair from 48 random bytes. Your address is derived from the public key with Keccak-256.</p>
    <button class="btn primary" id="new">Create an account</button></div></div>
  <div class="card"><div class="hd"><h2>Restore</h2></div><div class="bd">
    <div class="field"><label>Recovery key</label><input id="rk" placeholder="xxxxxxxxxx-xxxxxxxxxx-…" autocomplete="off"></div>
    <div class="field"><label>Address (only if the account's key was rotated)</label><input id="ra" placeholder="0x… (optional)"></div>
    <button class="btn" id="restore">Restore</button><div class="msg" id="rmsg"></div></div></div></div>`;
  $('#new').onclick = () => { const k = K.keygen(); created(k); };
  $('#restore').onclick = async () => {
    try {
      const seed = K.recoveryToSeed($('#rk').value), k = K.keygen(seed);
      let address = K.checksumAddress(K.deriveAddress(k.alg, k.publicKey));
      const given = $('#ra').value.trim();
      if (given) {
        if (!/^0x[0-9a-fA-F]{40}$/.test(given)) throw new Error('address must be 0x + 40 hex characters');
        const acc = await rpc('pq_getAccount', [given]);
        if (acc.keyCommit !== K.toHex(K.keyCommit(k.alg, k.publicKey)).toLowerCase()) throw new Error('this key is not the current key of that address');
        address = given;
      }
      setPassword(k, address);
    } catch (e) { $('#rmsg').className = 'msg bad'; $('#rmsg').textContent = e.message; }
  };
}

function created(k) {
  const rec = K.seedToRecovery(k.seed);
  view.innerHTML = `<h1>Save your recovery key</h1><p class="lede">This is the only way back into the account. Anyone who has it controls the account. Write it down or keep the file somewhere safe.</p>
  <div class="card"><div class="bd"><div class="big mono" style="font-size:20px;overflow-wrap:anywhere">${rec}</div>
  <div class="row" style="margin-top:16px"><button class="btn" id="copy">Copy</button><button class="btn" id="dl">Download as a file</button></div>
  <label class="row" style="margin-top:18px"><input type="checkbox" id="ok"> I saved my recovery key</label>
  <div style="margin-top:16px"><button class="btn primary" id="next" disabled>Continue</button></div></div></div>`;
  $('#copy').onclick = () => navigator.clipboard.writeText(rec);
  $('#dl').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([`Recovery key\n${rec}\n\nAddress\n${K.checksumAddress(K.deriveAddress(k.alg, k.publicKey))}\n`], { type: 'text/plain' })); a.download = 'recovery-key.txt'; a.click(); };
  $('#ok').onchange = (e) => ($('#next').disabled = !e.target.checked);
  $('#next').onclick = () => setPassword(k, K.checksumAddress(K.deriveAddress(k.alg, k.publicKey)));
}

function setPassword(k, address) {
  view.innerHTML = `<h1>Lock it on this device</h1><p class="lede">The key is stored encrypted in this browser (AES-256 with a key stretched from your password). You will type the password to sign.</p>
  <div class="card" style="max-width:520px"><div class="bd"><div class="field"><label>Password (8 characters or more)</label><input type="password" id="pw" autocomplete="new-password"></div>
  <button class="btn primary" id="save">Open the wallet</button><div class="msg" id="pmsg"></div></div></div>`;
  $('#save').onclick = async () => {
    const pw = $('#pw').value; if (pw.length < 8) { $('#pmsg').className = 'msg bad'; $('#pmsg').textContent = 'use at least 8 characters'; return; }
    $('#save').disabled = true; $('#pmsg').className = 'msg'; $('#pmsg').textContent = 'Encrypting…';
    wallet = { address, box: await K.encryptSeed(k.seed, pw) }; store.set(wallet); key = k; dash();
  };
}

function unlock() {
  view.innerHTML = `<h1>Wallet</h1><p class="lede mono">${wallet.address}</p>
  <div class="card" style="max-width:520px"><div class="bd"><div class="field"><label>Password</label><input type="password" id="pw" autocomplete="current-password"></div>
  <div class="row"><button class="btn primary" id="go">Unlock</button><button class="btn" id="forget">Forget this wallet</button></div><div class="msg" id="umsg"></div></div></div>`;
  const go = async () => { try { $('#umsg').textContent = 'Unlocking…'; const seed = await K.decryptSeed(wallet.box, $('#pw').value); key = K.keygen(seed); dash(); } catch (e) { $('#umsg').className = 'msg bad'; $('#umsg').textContent = e.message; } };
  $('#go').onclick = go; $('#pw').onkeydown = (e) => e.key === 'Enter' && go();
  $('#forget').onclick = () => { if (confirm('Remove the wallet from this browser? Without your recovery key the account is lost.')) { store.clear(); wallet = null; start(); } };
}

async function dash() {
  view.innerHTML = `<div class="row" style="justify-content:space-between"><div><h1>Wallet</h1><p class="lede mono" style="margin:0 0 24px;overflow-wrap:anywhere"><a class="link" href="/address/${wallet.address}">${wallet.address}</a></p></div>
  <div class="row"><button class="btn" id="lock">Lock</button></div></div>
  <div class="grid g3"><div class="card stat"><div class="k">Balance</div><div class="v" id="bal">…</div><div class="s" id="nonce"></div></div>
  <div class="card stat"><div class="k">Signing key</div><div class="v" style="font-size:16px;margin-top:8px">SLH-DSA-SHAKE-128f</div><div class="s" id="keyst"></div></div>
  <div class="card stat"><div class="k">Test coins</div><div style="margin-top:8px"><button class="btn primary" id="faucet">Get 25 ${BRAND.coin}</button></div><div class="s" id="fmsg"></div></div></div>
  <div class="grid g2" style="margin-top:16px">
   <div class="card"><div class="hd"><h2>Send</h2></div><div class="bd">
    <div class="field"><label>To</label><input id="to" placeholder="0x…"></div>
    <div class="field"><label>Amount (${BRAND.coin})</label><input id="amt" placeholder="1.0"></div>
    <button class="btn primary" id="send">Sign and send</button><div id="sflow"></div></div></div>
   <div class="card"><div class="hd"><h2>Create a token</h2><span class="note">ERC-20, owned by hashes</span></div><div class="bd">
    <div class="row"><div class="field" style="flex:2"><label>Name</label><input id="tn" placeholder="Hash Coin"></div><div class="field" style="flex:1"><label>Symbol</label><input id="ts" placeholder="HASH"></div></div>
    <div class="field"><label>Supply</label><input id="tq" placeholder="1000000"></div>
    <button class="btn" id="deploy">Deploy</button><div id="dflow"></div></div></div></div>
  <div class="card" id="prize" style="margin-top:16px"><div class="hd"><h2>Miner prize</h2><a class="link note" href="/prize">this week's table</a></div><div class="bd">
    <p class="dim" style="margin-top:0">Every week, half of the creator fees the Unsolvable token earns on Robinhood Chain go to the testnet's miners, pro rata to the blocks they seal. Link the Robinhood Chain address that gets paid: one transaction, signed by this account's hash-based key.</p>
    <div class="note" id="plink" style="margin-bottom:12px">Checking your link…</div>
    <div class="row"><div class="field" style="flex:1;margin:0"><input id="prh" placeholder="0x… your Robinhood Chain address" spellcheck="false"></div><button class="btn" id="pgo">Link this address</button></div><div id="pflow"></div></div></div>
  <div class="card" style="margin-top:16px"><div class="hd"><h2>Rotate your key</h2><span class="note">same address, new key</span></div><div class="bd">
    <p class="dim" style="margin-top:0">Replaces the key this account answers to. The network records the new key's commitment and refuses the old key from that block on. Use it if your recovery key may have leaked.</p>
    <button class="btn" id="rot">Rotate</button><div id="rflow"></div></div></div>`;
  $('#lock').onclick = () => { key = null; start(); };
  $('#faucet').onclick = async () => { const b = $('#faucet'); b.disabled = true; $('#fmsg').textContent = 'Asking the faucet…'; try { const r = await api('/faucet', { body: { address: wallet.address } }); $('#fmsg').innerHTML = `Sent · <a class="link" href="/tx/${r.hash}">${short(r.hash)}</a>`; } catch (e) { $('#fmsg').textContent = e.message; b.disabled = false; } };
  $('#send').onclick = () => flow('#sflow', async () => {
    const to = $('#to').value.trim(); if (!/^0x[0-9a-fA-F]{40}$/.test(to)) throw new Error('enter a 0x address');
    return { to: K.fromHex(to.toLowerCase()), value: K.parseUnits($('#amt').value), gasLimit: 21000n };
  });
  $('#deploy').onclick = () => flow('#dflow', async () => {
    const name = $('#tn').value.trim() || 'Hash Coin', sym = $('#ts').value.trim() || 'HASH', q = $('#tq').value.trim() || '1000000';
    const { bytecode } = await (await fetch('/js/token-bytecode.json')).json();
    const data = bytecode + K.encodeTokenArgs(name, sym, K.parseUnits(q));
    const est = BigInt(await rpc('eth_estimateGas', [{ from: wallet.address, data }]));
    return { to: null, value: 0n, data: K.fromHex(data), gasLimit: est };
  });
  $('#rot').onclick = rotate;
  $('#pgo').onclick = async () => {
    const rh = $('#prh').value.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(rh)) { $('#pflow').innerHTML = '<div class="msg bad">enter a 0x address of 40 hex characters</div>'; return; }
    const t = await flow('#pflow', async () => ({ to: K.fromHex(PRIZE_REGISTRY), data: K.fromHex(rh.toLowerCase()), gasLimit: 30000n, value: 0n }));
    if (t && t.status) prizeLink();
  };
  prizeLink();
  if (location.hash === '#prize') setTimeout(() => $('#prize').scrollIntoView({ behavior: 'smooth' }), 300);
  refresh(); live((ev) => ev.type === 'head' && refresh());
}
const PRIZE_REGISTRY = '0x0000000000000000000000000000000000000f04';
async function prizeLink() {
  const r = await api('/prize/miner/' + wallet.address).catch(() => null);
  if ($('#plink')) $('#plink').innerHTML = r && r.link ? `Paid to <span class="mono">${esc(r.link.payout)}</span> on Robinhood Chain, linked in block <a class="link" href="/block/${r.link.block}">${num(r.link.block)}</a>. Link another address to change it.` : 'Not linked yet: mine a block or two, then link the address that should receive your share.';
}
async function refresh() {
  const d = await api('/address/' + wallet.address);
  $('#bal') && ($('#bal').textContent = coin(d.balance) + ' ' + BRAND.coin);
  $('#nonce') && ($('#nonce').textContent = `${num(d.nonce)} transactions sent`);
  $('#keyst') && ($('#keyst').textContent = d.keyCommit ? 'rotated: the original key is refused' : 'original key');
}

async function flow(sel, build, extra = {}) {
  const box = $(sel);
  const step = (t, cls = '') => { box.insertAdjacentHTML('beforeend', `<div class="msg ${cls}">${t}</div>`); };
  box.innerHTML = '';
  try {
    const fields = await build();
    const nonce = BigInt(await rpc('eth_getTransactionCount', [wallet.address, 'pending']));
    step('Signing with SLH-DSA…'); await frame();
    const t0 = performance.now();
    const { raw, hash } = K.signTx({ ...fields, nonce, from: K.fromHex(wallet.address.toLowerCase()), gasPrice: 2_000_000_000n, ...extra }, key);
    box.lastElementChild.textContent = `Signed in ${((performance.now() - t0) / 1000).toFixed(2)} s · ${num(raw.length)} bytes, ${num(17088)} of them signature`;
    const r = await api('/tx', { body: { raw: K.toHex(raw) } });
    step(`Submitted · <a class="link" href="/tx/${r.hash}">${short(r.hash, 10, 6)}</a> · waiting for a block…`);
    for (let i = 0; i < 120; i++) {
      await sleep(2000);
      const t = await api('/tx/' + r.hash).catch(() => null);
      if (t && !t.pending) { step(t.status ? `Included in block <a class="link" href="/block/${t.block}">${num(t.block)}</a>${t.contractAddress ? ` · contract <a class="link" href="/address/${t.contractAddress}">${short(t.contractAddress, 8, 6)}</a>` : ''}` : 'Included, but execution reverted', t.status ? 'ok' : 'bad'); refresh(); return t; }
    }
    step('Not included yet. It stays in the pool; check the explorer.', 'bad');
  } catch (e) { step(esc(e.message), 'bad'); }
}

async function rotate() {
  const box = $('#rflow');
  const next = K.keygen(), rec = K.seedToRecovery(next.seed);
  box.innerHTML = `<div class="card" style="margin-top:14px;background:var(--bg)"><div class="bd"><div class="note">New recovery key: save it before you continue. The current one stops working once the rotation is in a block.</div>
   <div class="mono" style="margin:10px 0;overflow-wrap:anywhere">${rec}</div><label class="row"><input type="checkbox" id="rok"> I saved the new recovery key</label>
   <div class="field" style="margin-top:12px"><label>Wallet password</label><input type="password" id="rpw"></div><button class="btn primary" id="rgo" disabled>Sign the rotation</button><div id="rsteps"></div></div></div>`;
  $('#rok').onchange = (e) => ($('#rgo').disabled = !e.target.checked);
  $('#rgo').onclick = async () => {
    const pw = $('#rpw').value;
    try { await K.decryptSeed(wallet.box, pw); } catch (e) { $('#rsteps').innerHTML = `<div class="msg bad">${e.message}</div>`; return; }
    const t = await flow('#rsteps', async () => ({ kind: 1, newKey: K.keyCommit(next.alg, next.publicKey), gasLimit: 50000n, value: 0n }));
    if (t && t.status) { wallet = { address: wallet.address, box: await K.encryptSeed(next.seed, pw) }; store.set(wallet); key = next; $('#rsteps').insertAdjacentHTML('beforeend', '<div class="msg ok">Done. This wallet now signs with the new key.</div>'); refresh(); }
  };
}
start();
