// /exposed: is a wallet's elliptic-curve public key already public? Everything is read from the visitor's browser
// against public nodes (EVM chains: number of transactions the address has signed; Bitcoin: spends; Solana and
// Taproot: the address is the key). Nothing goes through our servers.
import { $, esc } from '/js/ui.js';
import { keccak, toHex, fromHex, concat } from '/js/core.js';

const EVM = [
  ['Ethereum', 'https://ethereum-rpc.publicnode.com', 'https://eth.blockscout.com/address/'],
  ['Base', 'https://base-rpc.publicnode.com', 'https://base.blockscout.com/address/'],
  ['Arbitrum', 'https://arbitrum-one-rpc.publicnode.com', 'https://arbitrum.blockscout.com/address/'],
  ['BNB Chain', 'https://bsc-rpc.publicnode.com', 'https://bscscan.com/address/'],
  ['Robinhood Chain', 'https://rpc.mainnet.chain.robinhood.com', 'https://robinhoodchain.blockscout.com/address/'],
];
const UNSOLVABLE = ['https://unsolvable-mainnet.fly.dev', 'https://unsolvable-mainnet-2.fly.dev'];
const num = (n) => Number(n).toLocaleString('en-US');
const rpc = async (url, method, params) => { const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }); const j = await r.json(); if (j.error) throw new Error(j.error.message); return j.result; };
const withTimeout = (p, ms = 9000) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('no answer')), ms))]);

// name.eth → address, through the ENS registry on Ethereum (resolver(node), then addr(node))
const ENS = '0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e';
function namehash(name) {
  let node = new Uint8Array(32);
  for (const label of name.toLowerCase().split('.').reverse()) node = keccak(concat(node, keccak(new TextEncoder().encode(label))));
  return toHex(node).slice(2);
}
async function resolveEns(name) {
  try { return await resolveOnChain(name); } catch (e) {
    // names moved off the mainnet registry: ask the public ENS gateways
    for (const u of ['https://api.ensideas.com/ens/resolve/', 'https://api.ensdata.net/']) {
      try { const j = await withTimeout(fetch(u + encodeURIComponent(name.toLowerCase())).then((r) => r.json())); if (/^0x[0-9a-fA-F]{40}$/.test(j.address ?? '')) return j.address; } catch {}
    }
    throw e;
  }
}
async function resolveOnChain(name) {
  const url = EVM[0][1], node = namehash(name);
  const res = await withTimeout(rpc(url, 'eth_call', [{ to: ENS, data: '0x0178b8bf' + node }, 'latest']));
  const resolver = '0x' + (res ?? '').slice(-40);
  if (!res || /^0x0+$/.test(resolver)) throw new Error(`${name} has no ENS record.`);
  const a = await withTimeout(rpc(url, 'eth_call', [{ to: resolver, data: '0x3b3b57de' + node }, 'latest']));
  const addr = '0x' + (a ?? '').slice(-40);
  if (!a || /^0x0+$/.test(addr)) throw new Error(`${name} does not point to an address.`);
  return addr;
}
function kind(a) {
  if (/^0x[0-9a-fA-F]{40}$/.test(a)) return 'evm';
  if (/^bc1p[02-9ac-hj-np-z]{58}$/i.test(a)) return 'taproot';
  if (/^(bc1q[02-9ac-hj-np-z]{38,58}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/.test(a)) return 'btc';
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)) return 'solana';
  return null;
}

async function check(a) {
  const k = kind(a), rows = [];
  if (!k) throw new Error('That does not look like an Ethereum, Bitcoin or Solana address.');
  if (k === 'solana') rows.push({ chain: 'Solana', st: 'bad', label: 'Exposed by design', what: 'A Solana address is its public key, published from the very first day.' });
  if (k === 'taproot') rows.push({ chain: 'Bitcoin', st: 'bad', label: 'Exposed by design', what: 'A Taproot address carries its public key inside it.' });
  if (k === 'btc') {
    const d = await withTimeout(fetch('https://mempool.space/api/address/' + a).then((r) => { if (!r.ok) throw new Error('Bitcoin lookup failed'); return r.json(); }));
    const spent = (d.chain_stats?.spent_txo_count ?? 0) + (d.mempool_stats?.spent_txo_count ?? 0);
    rows.push(spent > 0
      ? { chain: 'Bitcoin', st: 'bad', label: 'Exposed', n: spent, what: `It has spent ${num(spent)} ${spent === 1 ? 'time' : 'times'}, and every spend revealed its public key. Whatever it still holds, or receives next, sits behind a public key.`, link: 'https://mempool.space/address/' + a }
      : { chain: 'Bitcoin', st: 'ok', label: 'Not exposed yet', what: 'It has never spent. Its public key stays hidden behind a hash until the first spend.', link: 'https://mempool.space/address/' + a });
  }
  if (k === 'evm') {
    const res = await Promise.all(EVM.map(async ([chain, url, ex]) => { try { return { chain, ex, n: parseInt(await withTimeout(rpc(url, 'eth_getTransactionCount', [a, 'latest'])), 16) }; } catch { return { chain, ex, n: null }; } }));
    for (const r of res) {
      if (r.n == null) rows.push({ chain: r.chain, st: '', label: 'No answer', what: 'This network did not answer in time. Try again in a minute.' });
      else if (r.n > 0) rows.push({ chain: r.chain, st: 'bad', label: 'Exposed', n: r.n, what: `${num(r.n)} ${r.n === 1 ? 'transaction' : 'transactions'} signed from this address. Each signature carries its public key.`, link: r.ex + a });
      else rows.push({ chain: r.chain, st: 'ok', label: 'Not exposed yet', what: 'No transaction signed here yet. Signing one, or signing a message (a login, a permit), publishes the key.' });
    }
    if (!rows.some((r) => r.st === 'bad')) {
      // maybe it is an Unsolvable account: hash-based keys, nothing to solve
      for (const u of UNSOLVABLE) {
        try { const [n, b] = await Promise.all([rpc(u + '/rpc', 'eth_getTransactionCount', [a, 'latest']), rpc(u + '/rpc', 'eth_getBalance', [a, 'latest'])]); if (parseInt(n, 16) > 0 || BigInt(b) > 0n) rows.unshift({ chain: 'Unsolvable', st: 'ok', label: 'Nothing to solve', what: 'This address is in use on Unsolvable, where accounts sign with SLH-DSA: hashes only, no curve.' }); break; } catch {}
      }
    }
  }
  return { k, rows, bad: rows.filter((r) => r.st === 'bad') };
}

function verdict(r) {
  if (r.bad.length) {
    const top = r.bad.slice().sort((x, y) => (y.n ?? 1e9) - (x.n ?? 1e9))[0];
    return { bad: true, big: 'Exposed.', text: `The public key of this wallet is on chain${r.bad.length > 1 ? `, on ${r.bad.length} networks` : ''}, for good. On an elliptic curve, a large enough quantum computer turns a public key into its private key. No such machine exists yet. The key stays public until one does.`, top };
  }
  if (r.rows.some((x) => x.chain === 'Unsolvable')) return { bad: false, big: 'Nothing to solve.', text: 'This is an Unsolvable account. Its key is hash-based, so even a public key gives a quantum computer nothing to work on.' };
  return { bad: false, big: 'Not exposed. Yet.', text: 'No public key on chain for this address so far. The first transaction it sends, or the first message it signs, publishes the key for good.' };
}

function shareText(v) {
  if (v.bad && v.top) {
    const t = v.top;
    const line = t.label === 'Exposed by design' ? `my ${t.chain.toLowerCase()} address is its own public key.` : `my ${t.chain.toLowerCase()} wallet has ${t.chain === 'Bitcoin' ? 'spent' : 'signed'} ${num(t.n)} ${t.chain === 'Bitcoin' ? (t.n === 1 ? 'time' : 'times') : t.n === 1 ? 'transaction' : 'transactions'}. its public key is on chain forever.`;
    return `${line} a big enough quantum computer turns that into the private key.\n\nchecked mine on unsolvablequantum.com/exposed`;
  }
  return `my wallet isn't quantum-exposed. yet. the first transaction changes that.\n\ncheck yours on unsolvablequantum.com/exposed`;
}

// the share card, drawn in the page so anyone can save it and post it with the text
const mark = new Image(); mark.src = '/img/brand/icon-1000.png';
async function drawCard(v, a) {
  const c = $('#card'), x = c.getContext('2d'), W = 1200, H = 675;
  c.width = W; c.height = H;
  await Promise.all([document.fonts.load('600 96px "STIX Two Text"'), document.fonts.load('500 26px "Geist Mono"')]).catch(() => {});
  x.fillStyle = '#f9f7f3'; x.fillRect(0, 0, W, H);
  if (mark.complete && mark.naturalWidth) x.drawImage(mark, 70, 56, 110, 110);
  x.fillStyle = v.bad ? '#d6235f' : '#232323'; x.font = '600 120px "STIX Two Text", Georgia, serif'; x.fillText(v.big, 78, 330);
  x.fillStyle = '#3a3936'; x.font = '500 34px Geist, system-ui, sans-serif';
  const sub = v.bad && v.top ? (v.top.label === 'Exposed by design' ? `My ${v.top.chain} address is its own public key.` : `My ${v.top.chain} wallet’s public key is on chain, for good.`) : v.big === 'Nothing to solve.' ? 'My wallet signs with hashes only.' : 'My wallet’s public key is still hidden.';
  x.fillText(sub, 80, 400);
  x.fillStyle = '#77726c'; x.font = '500 26px "Geist Mono", ui-monospace, monospace';
  x.fillText(a.length > 20 ? a.slice(0, 10) + '…' + a.slice(-8) : a, 80, 452);
  x.fillStyle = '#8a857e'; x.fillText('unsolvablequantum.com/exposed', 80, 610);
  x.fillStyle = '#232323'; x.font = '600 26px Geist, system-ui, sans-serif'; x.textAlign = 'right'; x.fillText('Unsolvable: nothing to solve.', W - 80, 610); x.textAlign = 'left';
}

async function run(a) {
  a = a.trim(); const out = $('#out');
  if (!a) return;
  history.replaceState(null, '', '?a=' + encodeURIComponent(a));
  out.innerHTML = '<p class="dim" style="margin:18px 0 0">Asking the networks…</p>'; $('#go').disabled = true;
  try {
    let shown = a;
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.eth$/i.test(a)) { a = await resolveEns(a); shown = `${shown} → ${a}`; }
    const r = await check(a), v = verdict(r);
    out.innerHTML = `<p class="dim mono" style="margin:18px 0 0;overflow-wrap:anywhere">${esc(shown)}</p><div class="verdict"><div class="big${v.bad ? ' bad' : ''}">${esc(v.big)}</div><p>${esc(v.text)}</p></div>
      <div class="chains">${r.rows.map((x) => `<div class="chain"><b>${esc(x.chain)}</b><span class="what dim">${esc(x.what)}${x.link ? ` <a class="link" href="${esc(x.link)}" target="_blank" rel="noopener">See it</a>` : ''}</span><span class="st ${x.st}">${esc(x.label)}</span></div>`).join('')}</div>
      <canvas id="card" aria-label="Share card"></canvas>
      <div class="share"><a class="btn primary" id="post" target="_blank" rel="noopener">Post it on X</a><button class="btn" id="save" type="button">Save the card</button><a class="btn" href="/start">Get a wallet with nothing to solve</a></div>`;
    $('#post').href = 'https://x.com/intent/post?text=' + encodeURIComponent(shareText(v));
    await drawCard(v, a);
    $('#save').onclick = () => { const l = document.createElement('a'); l.download = 'quantum-exposed.png'; l.href = $('#card').toDataURL('image/png'); l.click(); };
  } catch (e) { out.innerHTML = `<p class="msg bad" style="margin-top:18px">${esc(e.message)}</p>`; }
  $('#go').disabled = false;
}

$('#f').onsubmit = (e) => { e.preventDefault(); run($('#a').value); };
document.querySelectorAll('[data-eg]').forEach((b) => (b.onclick = () => { $('#a').value = b.textContent; run(b.textContent); }));
const q = new URLSearchParams(location.search).get('a'); if (q) { $('#a').value = q; run(q); }
