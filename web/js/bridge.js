// /bridge: $UNSOLVABLE on Robinhood Chain ↔ native coin of the Unsolvable mainnet. Reads /bridge.json; while the
// bridge is not open the page only shows its readiness. Robinhood side goes through the visitor's EVM wallet,
// Unsolvable side through the hash-based key kept encrypted by /wallet.
import { $, esc, short, coin, store } from '/js/ui.js';
import * as K from '/js/core.js';
const B = K.BRIDGE;
const cfg = await fetch('/bridge.json', { cache: 'no-store' }).then((r) => r.json()).catch(() => ({ open: false }));
if (cfg.open) run();

function run() {
  $('#closed').hidden = true; $('#app').hidden = false;
  const M = cfg.mainnet, R = cfg.robinhood, sym = R.symbol ?? 'UNSOLVABLE', N = M.guardianCount ?? 3;
  const lower = (a) => (a ?? '').toLowerCase(), isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(a ?? '');
  const hex = (b) => K.toHex(b).toLowerCase(), word = (a) => K.concat(new Uint8Array(12), K.fromHex(lower(a)));
  const msg = (el, text, bad) => { el.className = 'msg' + (bad ? ' bad' : ''); el.textContent = text; };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  $('#b-rh').innerHTML = R.explorer ? `<a class="link" href="${esc(R.explorer)}/address/${esc(R.bridge)}" target="_blank" rel="noopener">${esc(short(R.bridge))}</a>` : esc(short(R.bridge));

  // ---------- mainnet (JSON-RPC over fetch) and guardians ----------
  const mrpc = async (method, params = []) => { const r = await (await fetch(M.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json(); if (r.error) throw new Error(r.error.message); return r.result; };
  let state = { deposits: [], locks: [], liquidity: null, threshold: 2 };
  // deposits already on Robinhood Chain but not finalized yet: the guardians only act on finalized blocks
  const DEPOSITED = '0x984a71c9d95fd4794aeba33ae72edfec22053fde75488d63abef9dc69ee795af';
  const rhRead = async (method, params) => { const r = await (await fetch(R.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json(); if (r.error) throw new Error(r.error.message); return r.result; };
  let pend = { at: 0, rows: [] };
  async function pending() {
    if (Date.now() - pend.at < 30_000) return pend.rows;
    const [latest, fin] = await Promise.all([rhRead('eth_blockNumber', []), rhRead('eth_getBlockByNumber', ['finalized', false])]);
    const f = parseInt(fin.number, 16), from = '0x' + Math.max(f - 1000, parseInt(latest, 16) - 60_000).toString(16);
    const logs = await rhRead('eth_getLogs', [{ address: R.bridge, topics: [DEPOSITED], fromBlock: from, toBlock: 'latest' }]);
    pend = { at: Date.now(), rows: logs.filter((l) => parseInt(l.blockNumber, 16) > f).map((l) => ({ amount: BigInt(l.data), to: '0x' + l.topics[3].slice(26), tx: l.transactionHash })) };
    return pend.rows;
  }
  // what the Robinhood Chain contract holds, read from the public RPC (no wallet needed)
  const held = async () => { const r = await (await fetch(R.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: R.token, data: hex(K.concat(B.selector('balanceOf(address)'), word(R.bridge))) }, 'latest'] }) })).json(); if (r.error) throw new Error(r.error.message); return BigInt(r.result || '0x0'); };
  async function refresh() {
    const all = (await Promise.all(M.guardians.map((u) => fetch(u.replace(/\/$/, '') + '/api/bridge', { cache: 'no-store' }).then((r) => r.json()).catch(() => null)))).filter((s) => s?.enabled);
    if (!all.length) { $('#b-guard').textContent = 'guardians not reachable, retrying'; return; }
    const merge = (key) => { const m = new Map(); for (const s of all) for (const x of s[key] ?? []) { const y = m.get(x.id); if (!y) m.set(x.id, { ...x, sigs: { ...x.sigs } }); else { if (x.to === y.to && x.amount === y.amount) Object.assign(y.sigs, x.sigs); y.released ||= x.released; y.claimed ||= x.claimed; } } return [...m.values()]; };
    state = { deposits: merge('deposits'), locks: merge('locks'), liquidity: all.map((s) => s.liquidity).filter((v) => v != null).map(BigInt).sort((a, b) => (a < b ? -1 : 1))[0] ?? null, threshold: all[0].threshold };
    $('#b-guard').textContent = `${state.threshold} of ${N} guardians sign each transfer · ${all.length} online`;
    $('#b-liq').textContent = state.liquidity == null ? '…' : state.liquidity > 0n ? `${coin(state.liquidity)} ${sym}` : 'opens with the first deposit';
    mrpc('eth_getBalance', [B.VAULT, 'latest']).then((v) => ($('#b-reserve').textContent = `${coin(v)} ${sym}`)).catch(() => {});
    pending().then((rows) => { $('#b-pend-row').hidden = !rows.length; if (rows.length) $('#b-pend').textContent = `${coin(rows.reduce((n, r) => n + r.amount, 0n))} ${sym} in ${rows.length} ${rows.length === 1 ? 'deposit' : 'deposits'}, released once Robinhood Chain finalizes ${rows.length === 1 ? 'it' : 'them'}`; }).catch(() => {});
    held().then((v) => ($('#b-held').textContent = v > 0n ? `${coin(v)} ${sym}, all deposited by users` : 'nothing yet: it only holds deposits')).catch(() => {});
    if (key) mrpc('eth_getBalance', [wallet.address, 'latest']).then((v) => { uBal = BigInt(v); $('#l-bal').textContent = `${coin(v)} ${sym}`; }).catch(() => {});
    if (acct) rhBalance().then((v) => ($('#d-bal').textContent = `${coin(v)} ${sym}`)).catch(() => {});
    list(); everyone();
  }
  // every transfer so far, newest first: the bridge working in public
  function everyone() {
    const rows = [
      ...state.deposits.map((d) => ({ k: 'd', n: Number(d.nonce ?? 0), html: `<div class="xfer"><div><div class="amt">${coin(d.amount)} ${esc(sym)} → Unsolvable</div><div class="dim">to ${esc(short(d.to))}${d.rhTx && R.explorer ? ` · <a class="link" href="${esc(R.explorer)}/tx/${esc(d.rhTx)}" target="_blank" rel="noopener">deposit</a>` : ''}</div></div><span class="note">${d.released ? 'released on Unsolvable' : `${signed(d)} of ${N} signed`}</span></div>` })),
      ...state.locks.map((l) => ({ k: 'l', n: Number(l.block ?? 0), html: `<div class="xfer"><div><div class="amt">${coin(l.amount)} ${esc(sym)} → Robinhood Chain</div><div class="dim">to ${esc(short(l.to))}${l.block ? ` · <a class="link" href="/block/${Number(l.block)}?net=mainnet">locked in block ${Number(l.block).toLocaleString('en-US')}</a>` : ''}</div></div><span class="note">${l.claimed ? 'claimed on Robinhood Chain' : signed(l) >= state.threshold ? 'signed, ready to claim' : `${signed(l)} of ${N} signed`}</span></div>` })),
    ].reverse().slice(0, 8);
    $('#all-card').hidden = !rows.length;
    if (rows.length) $('#all-x').innerHTML = rows.map((r) => r.html).join('');
  }

  // ---------- Robinhood Chain through the visitor's wallet ----------
  let acct = null; const eth = () => window.ethereum;
  const req = (method, params = []) => eth().request({ method, params });
  const rhCall = async (to, data) => BigInt((await req('eth_call', [{ to, data: hex(data) }, 'latest'])) || '0x0');
  const rhBalance = () => rhCall(R.token, K.concat(B.selector('balanceOf(address)'), word(acct)));
  async function connect() {
    if (!eth()) throw new Error('No Robinhood Chain wallet found in this browser. Install one (MetaMask, Rabby…) and reload.');
    [acct] = await req('eth_requestAccounts');
    const want = '0x' + Number(R.chainId).toString(16);
    if ((await req('eth_chainId')) !== want) {
      try { await req('wallet_switchEthereumChain', [{ chainId: want }]); }
      catch (e) { if (e.code !== 4902) throw e; await req('wallet_addEthereumChain', [{ chainId: want, chainName: R.name ?? 'Robinhood Chain', rpcUrls: [R.rpc], nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, blockExplorerUrls: R.explorer ? [R.explorer] : [] }]); }
    }
    $('#d-acct').textContent = short(acct); $('#d-connect').textContent = 'Connected'; $('#d-go').disabled = false;
    if (!$('#l-to').value) $('#l-to').value = acct;
    $('#d-bal').textContent = `${coin(await rhBalance())} ${sym}`;
  }
  async function rhSend(to, data, label, el) {
    msg(el, `${label}: confirm in your wallet…`);
    const h = await req('eth_sendTransaction', [{ from: acct, to, data: hex(data) }]);
    msg(el, `${label}: waiting for Robinhood Chain…`);
    for (let i = 0; i < 300; i++) { const r = await req('eth_getTransactionReceipt', [h]).catch(() => null); if (r) { if (r.status !== '0x1') throw new Error(label + ' failed on Robinhood Chain'); return h; } await sleep(1500); }
    throw new Error(label + ': no receipt yet, check your wallet');
  }
  $('#d-connect').onclick = () => connect().catch((e) => msg($('#d-msg'), e.message, true));
  $('#d-go').onclick = async () => {
    const el = $('#d-msg');
    try {
      const amount = K.parseUnits($('#d-amt').value), to = $('#d-to').value.trim();
      if (!isAddr(to)) throw new Error('enter your Unsolvable address (0x + 40 characters)');
      if (amount > (await rhBalance())) throw new Error('more than your token balance');
      $('#d-go').disabled = true;
      const allowance = await rhCall(R.token, K.concat(B.selector('allowance(address,address)'), word(acct), word(R.bridge)));
      if (allowance < amount) await rhSend(R.token, B.encodeApprove(R.bridge, amount), 'Approve', el);
      const h = await rhSend(R.bridge, B.encodeDeposit(amount, to), 'Deposit', el);
      mine.deposits.add(lower(h)); save();
      msg(el, `Deposited ${coin(amount)} ${sym}. Once Robinhood Chain finalizes it (usually about 15 minutes), the guardians sign and the coins arrive at ${short(to)}. Follow it below.`);
      refresh();
    } catch (e) { msg(el, e.message, true); } finally { $('#d-go').disabled = !acct; }
  };

  // ---------- Unsolvable side: the wallet kept by /wallet ----------
  const wallet = store.get(); let key = null, uBal = 0n;
  if (!wallet) { $('#l-why').textContent = 'Moving coins back is signed with an Unsolvable key. Create one first; it is made in this browser.'; $('#l-pwf').hidden = true; $('#l-unlock').hidden = true; $('#l-make').hidden = false; }
  else $('#d-to').value = wallet.address;
  $('#l-unlock').onclick = async () => {
    try { msg($('#l-umsg'), 'Unlocking…'); key = K.keygen(await K.decryptSeed(wallet.box, $('#l-pw').value)); $('#l-locked').hidden = true; $('#l-open').hidden = false; $('#l-acct').textContent = short(wallet.address); refresh(); }
    catch (e) { msg($('#l-umsg'), e.message, true); }
  };
  $('#l-pw').onkeydown = (e) => { if (e.key === 'Enter') $('#l-unlock').click(); };
  $('#l-go').onclick = async () => {
    const el = $('#l-msg');
    try {
      const amount = K.parseUnits($('#l-amt').value), to = $('#l-to').value.trim();
      if (!isAddr(to)) throw new Error('enter the Robinhood Chain address that receives the tokens');
      if (state.liquidity == null) throw new Error('the guardians have not reported what can be moved back yet, try again in a few seconds');
      if (amount > state.liquidity) throw new Error(state.liquidity > 0n ? `at most ${coin(state.liquidity)} ${sym} can go back to Robinhood Chain right now` : 'nothing has been deposited on Robinhood Chain yet, so there is nothing to pay back from');
      const gas = 200_000n * 2_000_000_000n; if (amount + gas > uBal) throw new Error('more than your balance (keep a little for the fee)');
      $('#l-go').disabled = true; msg(el, 'Signing with your hash-based key…'); await sleep(30);
      const nonce = BigInt(await mrpc('eth_getTransactionCount', [wallet.address, 'pending']));
      const { raw } = K.signTx({ chainId: BigInt(M.chainId), nonce, from: K.fromHex(lower(wallet.address)), to: K.fromHex(B.VAULT), value: amount, data: B.encodeLock(to), gasLimit: 200_000n, gasPrice: 2_000_000_000n }, key);
      const h = await mrpc('eth_sendRawTransaction', [hex(raw)]);
      msg(el, 'Lock sent, waiting for the next block…');
      for (let i = 0; i < 120; i++) { const r = await mrpc('eth_getTransactionReceipt', [h]).catch(() => null); if (r) { if (r.status !== '0x1') throw new Error('the lock failed on Unsolvable'); break; } await sleep(2000); }
      msg(el, `Locked ${coin(amount)} ${sym}. When 2 guardians have signed, a Claim button appears below.`);
      refresh();
    } catch (e) { msg(el, e.message, true); } finally { $('#l-go').disabled = false; }
  };

  // ---------- transfers that concern this visitor ----------
  const mine = (() => { try { const v = JSON.parse(localStorage.getItem('bridge.mine') || '{}'); return { deposits: new Set(v.deposits ?? []) }; } catch { return { deposits: new Set() }; } })();
  const save = () => { try { localStorage.setItem('bridge.mine', JSON.stringify({ deposits: [...mine.deposits] })); } catch {} };
  const signed = (x) => Object.keys(x.sigs ?? {}).length;
  function list() {
    const me = lower(wallet?.address), rh = lower(acct), rows = [];
    for (const h of mine.deposits) if (!state.deposits.some((d) => lower(d.rhTx) === h)) rows.push(`<div class="xfer"><div><div class="amt">Deposit on Robinhood Chain</div><div class="dim">waiting for Robinhood Chain to finalize it · <span class="mono">${esc(short(h))}</span></div></div><span class="note">pending</span></div>`);
    for (const d of state.deposits) if ((me && lower(d.to) === me) || (rh && lower(d.from) === rh) || mine.deposits.has(lower(d.rhTx)))
      rows.push(`<div class="xfer"><div><div class="amt">${coin(d.amount)} ${esc(sym)} → Unsolvable</div><div class="dim">to ${esc(short(d.to))}</div></div><span class="note">${d.released ? 'released' : `signed ${signed(d)} of ${N}`}</span></div>`);
    for (const k of state.locks) if ((me && lower(k.from) === me) || (rh && lower(k.to) === rh)) {
      const ready = !k.claimed && signed(k) >= state.threshold;
      rows.push(`<div class="xfer"><div><div class="amt">${coin(k.amount)} ${esc(sym)} → Robinhood Chain</div><div class="dim">to ${esc(short(k.to))}</div></div>${k.claimed ? '<span class="note">claimed</span>' : ready ? `<button class="btn primary" data-claim="${esc(k.id)}">Claim</button>` : `<span class="note">signed ${signed(k)} of ${N}</span>`}</div>`);
    }
    const box = $('#x-list'); if (!rows.length || claiming) return; // keep the list still while a claim is in flight
    box.innerHTML = rows.join('') + '<div class="msg" id="x-msg"></div>';
    box.querySelectorAll('[data-claim]').forEach((b) => (b.onclick = () => claim(b.dataset.claim, b)));
  }
  let claiming = false;
  async function claim(id, btn) {
    const el = $('#x-msg'), k = state.locks.find((x) => x.id === id);
    claiming = true;
    try {
      if (!acct) await connect();
      btn.disabled = true;
      const who = Object.keys(k.sigs).map(Number).sort((a, b) => a - b).slice(0, state.threshold);
      await rhSend(R.bridge, B.encodeReturn(K.fromHex(k.id), k.to, BigInt(k.amount), who.map((i) => K.fromHex(k.sigs[i]))), 'Claim', el);
      k.claimed = true; msg(el, `Claimed ${coin(k.amount)} ${sym} to ${short(k.to)} on Robinhood Chain.`);
    } catch (e) { msg(el, e.message, true); btn.disabled = false; } finally { claiming = false; }
  }

  refresh(); setInterval(refresh, 4000);
  if (eth()) req('eth_accounts').then((a) => { if (a?.length) connect().catch(() => {}); }).catch(() => {});
}
