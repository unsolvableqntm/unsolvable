import { $, esc, api, short, coin, ago, rate, num, header, live, BRAND , hashesTxt, blockLoad, useNet, netBar, eitherNet } from '/js/ui.js';
header('/explorer');
useNet();
const view = $('#view');
netBar(view);
const p = location.pathname.split('/').filter(Boolean);
// well-known addresses get a name next to them
const NAMES = { '0x0000000000000000000000000000000000000f05': 'Bridge vault', '0x0000000000000000000000000000000000000f01': 'SLH-DSA verify', '0x0000000000000000000000000000000000000f04': 'Miner registry', '0x399f85321b2726daf9c5c3f8d91451246dd15aff': 'Bridge relayer (team)' };
const nameOf = (a) => NAMES[String(a ?? '').toLowerCase()];
const addrLink = (a) => (a ? `<a class="link mono" href="/address/${a}">${short(a, 8, 6)}</a>${nameOf(a) ? ` <span class="dimmer">${nameOf(a)}</span>` : ''}` : '<span class="dimmer">contract creation</span>');
const VAULT = '0x0000000000000000000000000000000000000f05';
const txType = (t) => t.kind === 'rotate' ? 'Key rotation (same address, new authorised key)' : t.kind === 'create' ? 'Contract creation'
  : String(t.to ?? '').toLowerCase() === VAULT ? (BigInt(t.value ?? 0) > 0n ? 'Bridge lock: coins locked in the vault, to be claimed on Robinhood Chain' : 'Bridge call: a release signed by 2 of 3 guardians, paid from the vault') : 'Transfer / call';
const txLink = (h, full) => `<a class="link mono" href="/tx/${h}">${full ? h : short(h, 10, 6)}</a>`;
const blkLink = (n) => `<a class="link mono" href="/block/${n}">${num(n)}</a>`;

if (p[0] === 'block') block(p[1]); else if (p[0] === 'tx') tx(p[1]); else if (p[0] === 'address') address(p[1]); else home();

async function home() {
  document.title = 'Explorer · ' + BRAND.name;
  view.innerHTML = `<h1>Explorer</h1>
  <p class="lede">Every block below was sealed by Keccak-256 proof of work, and every transaction was signed with SLH-DSA, a NIST standard built on hashes alone. This chain has no elliptic curve to break.</p>
  <div class="grid g4" id="stats"></div>
  <div class="grid g2" style="margin-top:16px">
    <div class="card"><div class="hd"><h2>Latest blocks</h2><span class="note" id="bt"></span></div><table><tbody id="blocks"></tbody></table></div>
    <div class="card"><div class="hd"><h2>Latest transactions</h2><span class="note">signed with hashes only</span></div><table><tbody id="txs"></tbody></table></div>
  </div>
  <div class="card" style="margin-top:16px"><div class="hd"><h2>Miners</h2><a class="link" href="/mine">Mine from this tab</a></div><table><thead><tr><th>Miner</th><th>Blocks</th><th class="hide-sm">Share</th></tr></thead><tbody id="miners"></tbody></table></div>`;
  const s = await api('/stats');
  const blocks = await api('/blocks?limit=12'); recent = blocks.slice();
  renderStats(s);
  $('#blocks').innerHTML = blocks.map(blockRow).join('');
  loadTxs();
  loadMiners();
  live(async (ev) => {
    if (ev.type !== 'head') return;
    const tb = $('#blocks'); tb.insertAdjacentHTML('afterbegin', blockRow(ev.block, true)); while (tb.children.length > 12) tb.lastElementChild.remove();
    recent.unshift(ev.block); recent.length = Math.min(recent.length, 12);
    renderStats(await api('/stats')); if (ev.block.txCount) loadTxs(); loadMiners();
  });
  setInterval(() => { $$t(); tickWork(); }, 1000);
}
let recent = [], last = null;
// work since genesis: the chain's total difficulty at the head, plus the network rate since that block (an estimate, labelled ≈)
function tickWork() { const e = document.getElementById('work'); if (!e || !last) return; const w = Number(last.work) + last.hashrate * Math.max(0, Date.now() / 1000 - last.timestamp); e.textContent = '≈ ' + hashesTxt(w); }
function $$t() { document.querySelectorAll('[data-ts]').forEach((e) => (e.textContent = ago(+e.dataset.ts))); }
function renderStats(s) {
  last = s;
  $('#stats').innerHTML = [
    ['Block height', num(s.height), `last one <span data-ts="${s.timestamp}">${ago(s.timestamp)}</span> · every ${s.blockTime ? s.blockTime.toFixed(1) : '–'} s`],
    ['Network hash rate', rate(s.hashrate), `difficulty ${num(s.difficulty)}`],
    ['Work since genesis', `<span id="work">≈ ${hashesTxt(s.work)}</span>`, 'Keccak-256 hashes, re-checked by every node'],
    ['Miners', num(s.miners), s.activeMiners ? `${num(s.activeMiners)} mining from a browser right now` : `${new Set(recent.map((b) => b.miner)).size} sealed the last ${recent.length} blocks`],
  ].map(([k, v, x]) => `<div class="card stat"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${x}</div></div>`).join('');
  $('#bt') && ($('#bt').textContent = 'target 10 s');
}
function blockRow(b, isNew) {
  return `<tr class="${isNew ? 'new' : ''}"><td>${blkLink(b.number)}<div class="note" data-ts="${b.timestamp}">${ago(b.timestamp)}</div></td>
    <td class="mono dim hide-sm">${short(b.hash, 10, 4)}</td><td>${addrLink(b.miner)}<div class="note">${blockLoad(b)}</div></td></tr>`;
}
async function loadTxs() {
  const txs = await api('/txs?limit=12');
  $('#txs').innerHTML = txs.length ? txs.map((t) => `<tr><td>${txLink(t.hash)}<div class="note" data-ts="${t.timestamp}">${ago(t.timestamp)}</div></td>
    <td>${addrLink(t.from)}<div class="note">→ ${t.to ? short(t.to, 8, 6) : 'new contract'}</div></td><td class="mono">${coin(t.value)} ${BRAND.coin}</td></tr>`).join('')
    : `<tr><td class="empty">No transaction in the last blocks. <a class="link" href="/wallet">Send the first one</a>.</td></tr>`;
}
let team = null; // the team's own keys, named so nobody mistakes them for outside miners
async function loadMiners() {
  if (!team) team = await api('/prize').then((p) => new Map(p.team.map((t) => [t.address.toLowerCase(), t.why]))).catch(() => new Map());
  const m = await api('/miners'); const total = m.reduce((n, x) => n + x.blocks, 0) || 1;
  $('#miners').innerHTML = m.slice(0, 10).map((x) => `<tr><td>${addrLink(x.address)} ${x.active ? '<span class="tag">mining now</span>' : ''}${team.has(x.address.toLowerCase()) ? `<div class="note">team · ${esc(team.get(x.address.toLowerCase()))}</div>` : ''}</td><td class="mono">${num(x.blocks)}</td><td class="mono hide-sm">${((100 * x.blocks) / total).toFixed(1)} %</td></tr>`).join('');
}

async function block(id) {
  let b; try { b = await eitherNet(() => api('/block/' + id)); } catch (e) { view.innerHTML = `<h1>Block not found</h1><p class="lede">${esc(e.message)}</p>`; return; }
  document.title = `Block ${b.number} · ${BRAND.name}`;
  view.innerHTML = `<h1>Block ${num(b.number)}</h1><p class="lede">${b.canonical ? 'On the canonical chain.' : 'Not on the canonical chain (a heavier branch won).'}</p>
  <div class="card"><div class="kv">
    <div>Hash</div><div class="mono">${b.hash}</div>
    <div>Parent</div><div class="mono"><a class="link" href="/block/${b.header.parentHash}">${b.header.parentHash}</a></div>
    <div>Mined</div><div><span data-ts="${b.timestamp}">${ago(b.timestamp)}</span> <span class="dimmer">· ${new Date(b.timestamp * 1000).toUTCString()}</span></div>
    <div>Miner</div><div>${addrLink(b.miner)}</div>
    <div>Proof of work</div><div class="mono">keccak256(seal ‖ nonce ${b.nonce}) ≤ 2²⁵⁶ / ${num(b.difficulty)}</div>
    <div>State root</div><div class="mono">${b.header.stateRoot}</div>
    <div>Transactions</div><div>${b.txs.length}</div>
    <div>Gas used</div><div class="mono">${num(b.gasUsed)} / 30,000,000</div>
    <div>Extra data</div><div class="mono">${esc(b.extra)}</div>
  </div></div>
  ${b.txs.length ? `<div class="card" style="margin-top:16px"><div class="hd"><h2>Transactions</h2></div><table><tbody>${b.txs.map((t) => `<tr><td>${txLink(t.hash)}</td><td>${addrLink(t.from)}</td><td>${t.to ? addrLink(t.to) : '<span class="dimmer">new contract</span>'}</td><td class="mono">${coin(t.value)} ${BRAND.coin}</td></tr>`).join('')}</tbody></table></div>` : ''}`;
}

async function tx(hash) {
  let t; try { t = await eitherNet(() => api('/tx/' + hash)); } catch (e) { view.innerHTML = `<h1>Transaction not found</h1><p class="lede">${esc(e.message)}. It may still be travelling to this node.</p>`; return; }
  document.title = 'Transaction · ' + BRAND.name;
  const st = t.pending ? '<span class="tag">pending</span>' : t.status ? '<span class="status-ok">Success</span>' : `<span class="status-bad">Reverted</span>`;
  view.innerHTML = `<h1>Transaction</h1><p class="lede mono" style="overflow-wrap:anywhere">${t.hash}</p>
  <div class="card"><div class="kv">
    <div>Status</div><div>${st}${t.pending ? '' : ` · block ${blkLink(t.block)} · ${num(t.confirmations)} confirmations`}</div>
    <div>Type</div><div>${txType(t)}</div>
    <div>From</div><div>${addrLink(t.from)}</div>
    <div>To</div><div>${t.to ? addrLink(t.to) : t.contractAddress ? 'created ' + addrLink(t.contractAddress) : '–'}</div>
    <div>Value</div><div class="mono">${coin(t.value, 18)} ${BRAND.coin}</div>
    ${t.pending ? '' : `<div>Fee</div><div class="mono">${coin(BigInt(t.gasUsed) * BigInt(t.gasPrice), 8)} ${BRAND.coin} <span class="dimmer">(${num(t.gasUsed)} gas, of which 150,000 pay for the signature check)</span></div>`}
    <div>Nonce</div><div class="mono">${t.nonce}</div>
    ${t.newKey ? `<div>New key commitment</div><div class="mono">${t.newKey}</div>` : ''}
    <div>Signature</div><div>${esc(t.algorithm)} · <span class="mono">${num(t.signatureBytes)} bytes</span> <span class="dimmer">· verified by every node, before execution</span></div>
    <div>Public key</div><div class="mono">${t.publicKey}</div>
    <div>Size</div><div class="mono">${num(t.size)} bytes</div>
  </div></div>
  <div class="card" style="margin-top:16px"><div class="hd"><h2>The signature</h2><span class="note">first 48 of ${num(t.signatureBytes)} bytes</span></div><div class="bd"><div class="sigbox">${t.signatureHead}${'·'.repeat(400)}</div>
  <p class="note" style="margin:12px 0 0">An Ethereum signature is 65 bytes and rests on the secp256k1 curve. This one is ${Math.round(t.signatureBytes / 65)}× larger and rests on SHAKE256 (Keccak) alone: forging it means breaking the hash function itself.</p></div></div>`;
}

async function address(a) {
  let d; try { d = await eitherNet(() => api('/address/' + a)); } catch (e) { view.innerHTML = `<h1>Unknown address</h1><p class="lede">${esc(e.message)}</p>`; return; }
  document.title = short(d.address) + ' · ' + BRAND.name;
  const rows = [...d.pending, ...d.txs];
  view.innerHTML = `<h1>${nameOf(d.address) ?? (d.isContract ? 'Contract' : 'Account')}</h1><p class="lede mono" style="overflow-wrap:anywhere">${d.address}</p>
  <div class="grid g3"><div class="card stat"><div class="k">Balance</div><div class="v">${coin(d.balance)} ${BRAND.coin}</div></div>
  <div class="card stat"><div class="k">Transactions sent</div><div class="v">${num(d.nonce)}</div></div>
  <div class="card stat"><div class="k">Blocks mined</div><div class="v">${num(d.blocksMined)}</div></div></div>
  ${d.isContract ? '' : `<div class="card" style="margin-top:16px"><div class="kv"><div>Authorised key</div><div>${d.keyCommit ? `rotated · commitment <span class="mono">${d.keyCommit}</span>` : 'the key this address was derived from (never rotated)'}</div></div></div>`}
  <div class="card" style="margin-top:16px"><div class="hd"><h2>Transactions</h2></div><table><tbody>${rows.length ? rows.map((t) => `<tr><td>${txLink(t.hash)}${t.pending ? ' <span class="tag">pending</span>' : ''}</td>
   <td class="dim">${t.from.toLowerCase() === d.address.toLowerCase() ? 'out' : 'in'}</td><td>${t.from.toLowerCase() === d.address.toLowerCase() ? (t.to ? addrLink(t.to) : '<span class="dimmer">' + t.kind + '</span>') : addrLink(t.from)}</td><td class="mono">${coin(t.value)} ${BRAND.coin}</td></tr>`).join('') : '<tr><td class="empty">No transaction yet.</td></tr>'}</tbody></table></div>`;
}
