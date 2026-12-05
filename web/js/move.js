// /move: Robinhood Chain → Unsolvable mainnet in one page. 1) the Unsolvable wallet (made here if needed),
// 2) the visitor's EVM wallet on Robinhood Chain, 3) approve + deposit, 4) live tracking until the vault pays out.
// Same contracts and guardians as /bridge, read from /bridge.json.
import { $, esc, short, coin, store } from '/js/ui.js';
import * as K from '/js/core.js';
const B = K.BRIDGE;
const cfg = await fetch('/bridge.json', { cache: 'no-store' }).then((r) => r.json()).catch(() => ({ open: false }));
const M = cfg.mainnet, R = cfg.robinhood, sym = R?.symbol ?? 'UNSOLVABLE';
const hex = (b) => K.toHex(b).toLowerCase(), lower = (a) => (a ?? '').toLowerCase();
const word = (a) => K.concat(new Uint8Array(12), K.fromHex(lower(a)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ls = { get: (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } }, set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch {} } };
const msg = (sel, t, bad) => { const e = $(sel); if (e) { e.className = 'msg' + (bad ? ' bad' : ''); e.textContent = t; } };
const mark = (n, st) => { const c = $('#c' + n); c.classList.toggle('done', st === 'done'); c.classList.toggle('wait', st === 'wait'); };
const rhRead = async (method, params) => { const j = await (await fetch(R.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json(); if (j.error) throw new Error(j.error.message); return j.result; };
const tokenBalance = async (who) => BigInt((await rhRead('eth_call', [{ to: R.token, data: hex(K.concat(B.selector('balanceOf(address)'), word(who))) }, 'latest'])) || '0x0');
let wallet = store.get(), acct = null, bal = 0n;

// ---------- 1. the Unsolvable wallet ----------
function step1() {
  if (wallet) {
    $('#v1').textContent = short(wallet.address);
    $('#b1').innerHTML = `<p class="dim" style="margin:0">This browser holds your Unsolvable wallet. Your coins will arrive at <span class="mono" style="overflow-wrap:anywhere">${esc(wallet.address)}</span>.</p>`;
    mark(1, 'done'); return true;
  }
  $('#b1').innerHTML = `<p class="dim" style="margin-top:0">Made right here, in your browser: a hash-based key (SLH-DSA, NIST FIPS 205). It never leaves this device.</p><button class="btn primary" id="mk">Create my wallet</button>`;
  $('#mk').onclick = () => {
    const k = K.keygen(), rec = K.seedToRecovery(k.seed), address = K.checksumAddress(K.deriveAddress(k.alg, k.publicKey));
    $('#b1').innerHTML = `<p style="margin-top:0"><b>Save this recovery key.</b> It is the only way back into the wallet, and anyone who has it controls it.</p><div class="rk">${rec}</div>
      <div class="row"><button class="btn" id="cp" type="button">Copy</button><button class="btn" id="dl" type="button">Save as a file</button></div>
      <label class="row" style="margin:14px 0"><input type="checkbox" id="ok"> I saved my recovery key</label>
      <div class="field"><label>Password for this browser (8 characters or more)</label><input type="password" id="pw" autocomplete="new-password"></div>
      <button class="btn primary" id="sv" disabled>Save my wallet</button><div class="msg" id="m1"></div>`;
    $('#cp').onclick = () => navigator.clipboard.writeText(rec).then(() => ($('#cp').textContent = 'Copied'));
    $('#dl').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([`Unsolvable recovery key\n${rec}\n\nAddress\n${address}\n`], { type: 'text/plain' })); a.download = 'unsolvable-recovery-key.txt'; a.click(); };
    $('#ok').onchange = (e) => ($('#sv').disabled = !e.target.checked);
    $('#sv').onclick = async () => {
      const pw = $('#pw').value; if (pw.length < 8) return msg('#m1', 'use at least 8 characters', true);
      $('#sv').disabled = true; msg('#m1', 'Encrypting…');
      wallet = { address, box: await K.encryptSeed(k.seed, pw) }; store.set(wallet);
      step1(); step2();
    };
  };
  return false;
}

// ---------- 2. the Robinhood Chain wallet ----------
function step2() {
  mark(2, 'active');
  $('#b2').innerHTML = `<p class="dim" style="margin-top:0">The wallet that holds your $UNSOLVABLE: MetaMask, Rabby or any EVM wallet.</p><button class="btn primary" id="cn">Connect wallet</button><div class="msg" id="m2"></div>`;
  $('#cn').onclick = () => connect().catch((e) => msg('#m2', e.message, true));
}
async function connect() {
  const eth = window.ethereum;
  if (!eth || eth.isUnsolvable) throw new Error('No Robinhood Chain wallet in this browser. Install MetaMask or Rabby, then reload this page.');
  [acct] = await eth.request({ method: 'eth_requestAccounts' });
  const want = '0x' + Number(R.chainId).toString(16);
  if ((await eth.request({ method: 'eth_chainId' })) !== want) {
    try { await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: want }] }); }
    catch (e) { if (e.code !== 4902) throw e; await eth.request({ method: 'wallet_addEthereumChain', params: [{ chainId: want, chainName: R.name ?? 'Robinhood Chain', rpcUrls: [R.rpc], nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, blockExplorerUrls: R.explorer ? [R.explorer] : [] }] }); }
  }
  bal = await tokenBalance(acct);
  $('#v2').textContent = short(acct);
  $('#b2').innerHTML = `<p class="dim" style="margin:0">Connected ${esc(short(acct))}, holding ${coin(bal)} ${esc(sym)} on Robinhood Chain.</p>`;
  mark(2, 'done'); step3();
}

// ---------- 3. amount, approve, deposit ----------
function step3() {
  mark(3, 'active');
  $('#b3').innerHTML = `<div class="amt"><input id="am" inputmode="decimal" placeholder="Amount of ${esc(sym)}"><button class="btn" id="mx" type="button">Max</button></div>
    <p class="dim" style="font-size:13px;margin:10px 0 14px">You confirm one or two transactions in your wallet (an approval the first time, then the deposit), and pay a few cents of ETH in fees on Robinhood Chain.</p>
    <button class="btn primary" id="mv">Move to Unsolvable</button><div class="msg" id="m3"></div>`;
  $('#mx').onclick = () => ($('#am').value = (Number(bal / 10n ** 14n) / 1e4).toString());
  $('#mv').onclick = async () => {
    try {
      const amount = K.parseUnits($('#am').value.trim());
      if (amount <= 0n) throw new Error('enter an amount');
      bal = await tokenBalance(acct); if (amount > bal) throw new Error(`more than your balance (${coin(bal)} ${sym})`);
      $('#mv').disabled = true;
      const allowance = BigInt((await rhRead('eth_call', [{ to: R.token, data: hex(K.concat(B.selector('allowance(address,address)'), word(acct), word(R.bridge))) }, 'latest'])) || '0x0');
      if (allowance < amount) await send(R.token, B.encodeApprove(R.bridge, amount), 'Approval');
      const { h, block } = await send(R.bridge, B.encodeDeposit(amount, wallet.address), 'Deposit');
      const p = { hash: h, block, amount: amount.toString(), to: wallet.address, at: Date.now() };
      ls.set('move.pending', p); $('#v3').textContent = `${coin(amount)} ${sym}`; mark(3, 'done');
      $('#b3').innerHTML = `<p class="dim" style="margin:0">Deposited ${coin(amount)} ${esc(sym)} from ${esc(short(acct))}.</p>`; track(p);
    } catch (e) { msg('#m3', e.message, true); $('#mv').disabled = false; }
  };
}
async function send(to, data, label) {
  msg('#m3', `${label}: confirm it in your wallet…`);
  const h = await window.ethereum.request({ method: 'eth_sendTransaction', params: [{ from: acct, to, data: hex(data) }] });
  msg('#m3', `${label}: waiting for Robinhood Chain…`);
  for (let i = 0; i < 300; i++) {
    const r = await rhRead('eth_getTransactionReceipt', [h]).catch(() => null);
    if (r) { if (r.status !== '0x1') throw new Error(`${label} failed on Robinhood Chain`); return { h, block: parseInt(r.blockNumber, 16) }; }
    await sleep(1500);
  }
  throw new Error(`${label}: no receipt yet, check your wallet`);
}

// ---------- 4. live tracking ----------
async function track(p) {
  mark(4, 'active'); $('#v4').textContent = `${coin(BigInt(p.amount))} ${sym}`;
  const link = R.explorer ? `<a class="link" href="${esc(R.explorer)}/tx/${esc(p.hash)}" target="_blank" rel="noopener">${esc(short(p.hash, 10, 6))}</a>` : esc(short(p.hash, 10, 6));
  const N = M.guardianCount ?? 3;
  for (;;) {
    const mins = Math.max(0, Math.round((Date.now() - p.at) / 60000));
    let fin = 0, sigs = 0, released = false, thr = 2;
    try { fin = parseInt((await rhRead('eth_getBlockByNumber', ['finalized', false])).number, 16); } catch {}
    const states = (await Promise.all(M.guardians.map((u) => fetch(u.replace(/\/$/, '') + '/api/bridge', { cache: 'no-store' }).then((r) => r.json()).catch(() => null)))).filter((s) => s?.enabled);
    const signers = new Set();
    for (const s of states) { thr = s.threshold ?? thr; const d = (s.deposits ?? []).find((x) => lower(x.rhTx) === lower(p.hash)); if (d) { Object.keys(d.sigs ?? {}).forEach((g) => signers.add(g)); released ||= !!d.released; } }
    sigs = signers.size;
    const finalized = released || sigs > 0 || (fin && fin >= p.block);
    const row = (st, title, sub) => `<li class="${st}"><i></i><div><b>${title}</b><span>${sub}</span></div></li>`;
    $('#b4').innerHTML = `<ul class="trk">
      ${row('ok', 'Sent on Robinhood Chain', `deposit ${link}`)}
      ${row(finalized ? 'ok' : 'on', 'Robinhood Chain finalizes it', finalized ? 'final' : `its blocks finalize in batches, usually 15 to 30 minutes · ${mins} min so far`)}
      ${row(released || sigs >= thr ? 'ok' : finalized ? 'on' : '', 'The guardians sign', `${Math.min(sigs, N)} of ${N} signed, ${thr} needed`)}
      ${row(released ? 'ok' : sigs >= thr ? 'on' : '', 'Coins arrive on the mainnet', released ? `paid from the vault to ${esc(short(p.to))}` : 'the vault checks every signature on chain and pays you, once')}
    </ul>`;
    if (released) return landed(p, mins);
    await sleep(10_000);
  }
}
function landed(p, mins) {
  ls.set('move.pending', null); mark(4, 'done');
  const amt = coin(BigInt(p.amount));
  const text = `just moved ${amt} unsolvable tokens off the curve: robinhood chain to the unsolvable mainnet, 1 for 1, released by hash-based signatures${mins ? ` in ${mins} minutes` : ''}.\n\nunsolvablequantum.com/move`;
  $('#b4').insertAdjacentHTML('beforeend', `<div class="landed">Landed.</div><p class="dim" style="margin:0 0 14px">${amt} coins at <span class="mono">${esc(short(p.to))}</span> on the Unsolvable mainnet. They answer to your hash-based key now.</p>
    <div class="row" style="flex-wrap:wrap"><a class="btn primary" target="_blank" rel="noopener" href="https://x.com/intent/post?text=${encodeURIComponent(text)}">Post it on X</a><a class="btn" href="/wallet?net=mainnet">Open my wallet</a><a class="btn" href="/mine?net=mainnet">Mine more</a></div>`);
}

// ---------- start ----------
if (!cfg.open || !M || !R) { $('#b1').innerHTML = '<p class="msg bad" style="margin:0">The bridge is not open right now. Check back soon.</p>'; }
else {
  const pending = ls.get('move.pending');
  if (step1()) {
    if (pending && lower(pending.to) === lower(wallet.address)) { mark(2, 'done'); mark(3, 'done'); $('#v3').textContent = `${coin(BigInt(pending.amount))} ${sym}`; $('#b2').innerHTML = '<p class="dim" style="margin:0">Connected earlier.</p>'; $('#b3').innerHTML = '<p class="dim" style="margin:0">Deposit sent.</p>'; track(pending); }
    else step2();
  }
}
