const X = globalThis.browser ?? globalThis.chrome;
// Approval window for a dapp request: connect, send a transaction, or sign a message.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function fmt(v, max = 6) { v = BigInt(v); const i = v / 10n ** 18n, f = (v % 10n ** 18n).toString().padStart(18, '0').slice(0, max).replace(/0+$/, ''); return i.toLocaleString('en-US') + (f ? '.' + f : ''); }
async function call(op, data = {}) { const r = await X.runtime.sendMessage({ type: 'ui', op, ...data }); if (r?.error) throw new Error(r.error.message); return r?.result; }
const id = location.hash.slice(1), view = $('#view');

function text(hex) { try { if (!/^0x([0-9a-fA-F]{2})*$/.test(hex)) return hex; const b = new Uint8Array(hex.slice(2).match(/../g)?.map((x) => parseInt(x, 16)) ?? []); const s = new TextDecoder('utf-8', { fatal: true }).decode(b); return /[\x00-\x08\x0e-\x1f]/.test(s) ? hex : s; } catch { return hex; } }

async function main() {
  let a;
  try { a = await call('approval', { id }); } catch (e) { view.innerHTML = `<h1>Request expired</h1><p>${esc(e.message)}</p>`; return; }
  $('#net').innerHTML = `<i></i>${esc(a.network.name)}`;
  const p = a.payload, pw = a.unlocked || a.kind === 'connect' ? '' : '<label>Password (the wallet is locked)</label><input type="password" id="pw" autocomplete="current-password">';
  let body = '';
  if (a.kind === 'connect') body = `<h1>Connect to this site?</h1><div class="card"><div class="origin">${esc(a.origin)}</div></div><p>The site will see your address and can ask you to approve transactions. It never gets your key.</p><div class="card"><label>Account</label><div class="mono">${esc(p.address)}</div></div>`;
  if (a.kind === 'send') body = `<h1>Approve a transaction</h1><div class="card"><div class="origin">${esc(a.origin)}</div></div>
    <div class="card kv"><div>To</div><div class="mono">${p.to ? esc(p.to) : 'new contract'}</div><div>Amount</div><div>${fmt(p.value)} ${esc(a.network.coin ?? 'TEST')}</div>
    <div>Data</div><div>${p.data && p.data !== '0x' ? ((p.data.length - 2) / 2).toLocaleString('en-US') + ' bytes' : 'none'}</div><div>Gas limit</div><div>${Number(p.gasLimit).toLocaleString('en-US')}</div>
    <div>Max fee</div><div>${fmt(p.maxFee)} ${esc(a.network.coin ?? 'TEST')}</div><div>Signature</div><div>SLH-DSA, 17,088 bytes</div></div>`;
  if (a.kind === 'sign') body = `<h1>Sign a message?</h1><div class="card"><div class="origin">${esc(a.origin)}</div></div><div class="card"><div class="mono" style="max-height:140px;overflow:auto;white-space:pre-wrap">${esc(text(p.message))}</div></div><p>The signature is SLH-DSA (17,088 bytes). Contracts verify it through the precompile at 0x…0f01, not with ecrecover.</p>`;
  view.innerHTML = body + pw + `<div class="row"><button id="no">Reject</button><button class="primary" id="yes">${a.kind === 'connect' ? 'Connect' : a.kind === 'send' ? 'Sign and send' : 'Sign'}</button></div><div class="msg" id="m"></div>`;
  $('#no').onclick = async () => { await call('decide', { id, ok: false }).catch(() => {}); window.close(); };
  $('#yes').onclick = async () => {
    $('#yes').disabled = true; $('#no').disabled = true; $('#m').className = 'msg'; $('#m').textContent = a.kind === 'connect' ? 'Connecting…' : 'Signing with SLH-DSA…';
    try { await call('decide', { id, ok: true, password: $('#pw')?.value }); $('#m').className = 'msg ok'; $('#m').textContent = 'Done.'; setTimeout(() => window.close(), 500); }
    catch (e) { $('#m').className = 'msg bad'; $('#m').textContent = e.message; $('#yes').disabled = false; $('#no').disabled = false; }
  };
}
main();
