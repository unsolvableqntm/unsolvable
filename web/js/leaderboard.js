import { $, esc, api, short, num, header, live, store, useNet, netBar } from '/js/ui.js';
header('/leaderboard');
useNet();
netBar($('#view'));
const q = new URLSearchParams(location.search), asked = q.has('week') ? Number(q.get('week')) : null;
const me = store.get()?.address?.toLowerCase() ?? null;
let data = null;
const dt = (s) => new Date(s * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
function left() {
  if (!data) return '…'; if (data.closed) return 'closed';
  const s = Math.max(0, Math.floor(data.end - Date.now() / 1000));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return `${d}d ${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m ${String(x).padStart(2, '0')}s`;
}
function paint() {
  const w = data, n = w.miners.length, mine = me ? w.miners.find((m) => m.miner.toLowerCase() === me) : null, lead = w.miners[0];
  $('#pstats').innerHTML = [
    [w.closed ? 'Week closed' : 'This week ends in', `<span class="cd" id="cd">${left()}</span>`, `${dt(w.start)} to ${dt(w.end)}, Monday 00:00 UTC`],
    ['Blocks this week', w.eligibleBlocks ? num(w.eligibleBlocks) : 'Wide open', w.eligibleBlocks ? `sealed by browsers and community nodes · ${num(w.teamBlocks)} by the team` : 'the first block you seal puts you on top'],
    ['Miners this week', n ? num(n) : 'Be first', n ? 'addresses that sealed at least one block' : 'mine one block and you lead the table'],
    mine ? ['Your rank', `#${mine.rank}`, `${num(mine.blocks)} blocks, ${mine.pct.toFixed(1)} % of the week`] : ['Leader', lead ? short(lead.miner, 6, 4) : 'Open', lead ? `${num(lead.blocks)} blocks, ${lead.pct.toFixed(1)} % of the week` : 'nobody has sealed a block yet this week'],
  ].map(([k, v, s]) => `<div class="card stat"><div class="k">${k}</div><div class="v">${v}</div><div class="s">${s}</div></div>`).join('');
  $('#ttitle').textContent = w.closed ? `Week of ${dt(w.start)}: final table` : 'This week, live';
  $('#tnote').textContent = w.closed ? 'final' : 'updates with every block';
  $('#rows').innerHTML = n ? w.miners.map((m) => `<tr class="${me && m.miner.toLowerCase() === me ? 'new' : ''}"><td class="mono">${m.rank}</td><td><a class="link mono" href="/address/${m.miner}">${short(m.miner, 8, 6)}</a>${me && m.miner.toLowerCase() === me ? ' <span class="tag">you</span>' : ''}</td><td class="mono">${num(m.blocks)}</td><td class="mono hide-sm">${m.pct.toFixed(2)} %</td></tr>`).join('')
    : `<tr><td colspan="4" class="empty">No community block yet this week: <a class="link" href="/mine">open the miner</a> and the first block you seal puts you at the top of the table.</td></tr>`;
  $('#team').innerHTML = w.team.map((t) => `<div class="mono">${short(t.address, 10, 6)}</div><div>${esc(t.why)} · ${num(t.blocks)} blocks this week</div>`).join('');
  $('#weeks').innerHTML = w.weeks.map((k) => `<a class="link" href="/leaderboard?week=${k}">${dt(w.start - (w.week - k) * 604800)}</a>`).join('') || '<span class="dim">this is the first one</span>';
  if (me) { $('#mine').hidden = false; $('#mine').innerHTML = `<div class="hd"><h2>Your week</h2><a class="link note" href="/mine">mine more</a></div><div class="bd">${mine ? `<span class="mono">${num(mine.blocks)}</span> blocks, rank <span class="mono">${mine.rank}</span>, <span class="mono">${mine.pct.toFixed(2)} %</span> of this week's blocks.` : `Your wallet <span class="mono">${short(store.get().address, 8, 6)}</span> has not sealed a block this week. <a class="link" href="/mine">Start mining</a>: at today's difficulty a laptop graphics card finds blocks in seconds.`}</div>`; }
}
async function load() { try { data = await api('/prize' + (asked === null ? '' : `?week=${asked}`)); paint(); } catch {} }
await load();
setInterval(() => { const e = document.getElementById('cd'); if (e) e.textContent = left(); }, 1000);
if (asked === null) live((ev) => ev.type === 'head' && load());
