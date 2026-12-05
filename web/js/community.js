// /community: public channels, live. Messages come over server-sent events; the team's messages are marked.
import { $, esc } from '/js/ui.js';

const ls = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
let channels = [], ch = (location.hash.slice(1) || 'general'), msgs = [], replyTo = null, name = ls.get('community.name');
const seen = JSON.parse(ls.get('community.seen') || '{}'); // channel -> last message time read
const OK_LINK = /^(https?:\/\/)?(www\.)?(unsolvablequantum\.com|github\.com\/unsolvableqntm|x\.com\/unsolvableqntm|robinhoodchain\.blockscout\.com)[^\s]*/i;

const when = (t) => { const d = new Date(t), now = new Date(), hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); return d.toDateString() === now.toDateString() ? hm : d.toLocaleDateString([], { day: 'numeric', month: 'short' }) + ' ' + hm; };
const linkify = (s) => esc(s).replace(/(https?:\/\/)?(www\.)?(unsolvablequantum\.com|github\.com\/unsolvableqntm|x\.com\/unsolvableqntm|robinhoodchain\.blockscout\.com)[^\s<]*/gi, (u) => OK_LINK.test(u) ? `<a class="link" href="${u.startsWith('http') ? u : 'https://' + u}" target="_blank" rel="noopener">${u}</a>` : u);

function paintChans() {
  $('#chans').querySelectorAll('button').forEach((b) => b.remove());
  const online = $('#online');
  for (const c of channels) {
    const b = document.createElement('button'); b.type = 'button';
    b.className = (c.id === ch ? 'on' : '') + (c.id !== ch && c.last && c.last > (seen[c.id] ?? 0) ? ' new' : '');
    b.innerHTML = `<span class="hash">#</span>${esc(c.id)}`;
    b.onclick = () => open(c.id);
    online.before(b);
  }
}
function row(m, prev) {
  const cont = prev && !m.reply && prev.name === m.name && !!prev.team === !!m.team && m.t - prev.t < 300_000;
  const head = cont ? '' : `<div><span class="who${m.team ? ' team' : ''}">${esc(m.name)}</span>${m.team ? '<span class="role">team</span>' : ''}<span class="tm">${when(m.t)}</span></div>`;
  const rp = m.reply ? `<div class="rp">↳ ${esc(m.reply.name)}: ${esc(m.reply.text)}</div>` : '';
  return `<div class="m${cont ? '' : ' head'}" data-id="${esc(m.id)}">${rp}${head}<div class="tx">${linkify(m.text)}</div><button class="act" type="button" data-reply="${esc(m.id)}">Reply</button></div>`;
}
function paint(stick = true) {
  const box = $('#msgs'), near = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
  box.innerHTML = msgs.length ? msgs.map((m, i) => row(m, msgs[i - 1])).join('') : `<div class="empty-room">This is the start of #${esc(ch)}. Say hi: the team reads every channel.</div>`;
  if (stick || near) box.scrollTop = box.scrollHeight;
  markRead();
}
function markRead() { const last = msgs.at(-1)?.t; if (last) { seen[ch] = Math.max(seen[ch] ?? 0, last); ls.set('community.seen', JSON.stringify(seen)); } }
async function open(id) {
  ch = channels.some((c) => c.id === id) ? id : 'general';
  history.replaceState(null, '', ch === 'general' ? location.pathname : '#' + ch);
  const c = channels.find((x) => x.id === ch);
  $('#rname').textContent = '# ' + ch; $('#rabout').textContent = c?.about ?? '';
  $('#text').placeholder = 'Message #' + ch; setReply(null);
  msgs = await fetch('/api/community/messages?channel=' + ch).then((r) => r.json()).catch(() => []);
  paint(true); paintChans();
}
function setReply(id) {
  replyTo = id; const m = id && msgs.find((x) => x.id === id), el = $('#rpl');
  el.style.display = m ? 'block' : 'none';
  el.innerHTML = m ? `Replying to <b>${esc(m.name)}</b> <button type="button" id="rpx">cancel</button>` : '';
  if (m) { $('#rpx').onclick = () => setReply(null); $('#text').focus(); }
}
function paintName() {
  $('#namerow').hidden = !!name; $('#sayrow').hidden = !name;
  $('#nm').innerHTML = name ? `Chatting as <b>${esc(name)}</b> · <button type="button" id="rename">change</button>` : '';
  if (name) $('#rename').onclick = () => { name = null; paintName(); $('#name').focus(); };
}
const err = (t) => ($('#err').textContent = t || '');

$('#msgs').addEventListener('click', (e) => { const id = e.target.dataset?.reply; if (id) setReply(id); });
$('#nameok').onclick = () => {
  const v = $('#name').value.trim().replace(/\s+/g, ' ');
  if (!/^[\p{L}\p{N}_. -]{2,20}$/u.test(v)) return err('Pick a name of 2 to 20 letters or numbers.');
  name = v; ls.set('community.name', v); err(''); paintName(); $('#text').focus();
};
$('#name').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#nameok').click(); } };
$('#form').onsubmit = async (e) => {
  e.preventDefault(); if (!name) return;
  const text = $('#text').value.trim(); if (!text) return;
  $('#send').disabled = true; err('');
  try {
    const r = await fetch('/api/community/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ channel: ch, name, text, replyTo }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { if (/name/.test(j.error ?? '')) { name = null; paintName(); } throw new Error(j.error || 'not sent, try again'); }
    $('#text').value = ''; setReply(null);
    if (!msgs.some((m) => m.id === j.id) && j.ch === ch) { msgs.push(j); paint(true); }
  } catch (x) { err(x.message); }
  $('#send').disabled = false; $('#text').focus();
};

function live() {
  const es = new EventSource('/api/community/events');
  es.onmessage = (m) => {
    const ev = JSON.parse(m.data);
    if (ev.type === 'online') $('#online').textContent = ev.n >= 2 ? `${ev.n} here now` : '';
    if (ev.type === 'msg') {
      const c = channels.find((x) => x.id === ev.msg.ch); if (c) c.last = ev.msg.t;
      if (ev.msg.ch === ch) { if (!msgs.some((x) => x.id === ev.msg.id)) { msgs.push(ev.msg); paint(false); } } else paintChans();
    }
    if (ev.type === 'del') { const n = msgs.length; msgs = msgs.filter((x) => x.id !== ev.id); if (msgs.length !== n) paint(false); }
  };
}

const info = await fetch('/api/community').then((r) => r.json()).catch(() => null);
if (!info) { $('#msgs').innerHTML = '<div class="empty-room">The chat is not reachable right now. Try again in a minute.</div>'; }
else {
  channels = info.channels;
  $('#online').textContent = info.online >= 2 ? `${info.online} here now` : '';
  paintName(); await open(ch); live();
  window.addEventListener('hashchange', () => { const id = location.hash.slice(1) || 'general'; if (id !== ch) open(id); });
}
