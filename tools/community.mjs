// The team's side of /community, from a terminal.
//   node tools/community.mjs read [channel|all] [--since <ms>]   recent messages (not the team's own, unless --all)
//   node tools/community.mjs say <channel> "<text>" [--reply <id>] [--as <name>]
//   node tools/community.mjs del <id>
// Site: COMMUNITY_URL (default https://unsolvablequantum.com). Team key: COMMUNITY_ADMIN_KEY or .keys/community.key.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = process.env.COMMUNITY_URL ?? 'https://unsolvablequantum.com';
const KEY = process.env.COMMUNITY_ADMIN_KEY ?? fs.readFileSync(path.join(ROOT, '.keys/community.key'), 'utf8').trim();
const [cmd, ...rest] = process.argv.slice(2);
const opt = (n) => { const i = rest.indexOf('--' + n); return i >= 0 ? rest[i + 1] : null; };
const post = async (p, body) => { const r = await fetch(SITE + p, { method: 'POST', headers: { 'content-type': 'application/json', 'x-community-key': KEY }, body: JSON.stringify(body) }); const j = await r.json(); if (!r.ok) throw new Error(j.error); return j; };
const hm = (t) => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

if (cmd === 'read') {
  const want = rest[0] && !rest[0].startsWith('--') ? rest[0] : 'all', since = Number(opt('since') ?? 0), all = rest.includes('--all');
  const { channels } = await (await fetch(SITE + '/api/community')).json();
  for (const c of channels.filter((c) => want === 'all' || c.id === want)) {
    const ms = (await (await fetch(`${SITE}/api/community/messages?channel=${c.id}&limit=100`)).json()).filter((m) => m.t > since && (all || !m.team));
    for (const m of ms) console.log(`#${c.id} ${hm(m.t)} [${m.id}] ${m.team ? '(team) ' : ''}${m.name}: ${m.reply ? `(↳ ${m.reply.name}: ${m.reply.text}) ` : ''}${m.text.replace(/\n/g, ' / ')}`);
  }
} else if (cmd === 'say') {
  const [channel, text] = rest; if (!channel || !text) throw new Error('usage: say <channel> "<text>"');
  const m = await post('/api/community/messages', { channel, text, name: opt('as') ?? 'Unsolvable', replyTo: opt('reply') });
  console.log('posted', m.id, '#' + m.ch);
} else if (cmd === 'del') {
  await post('/api/community/delete', { id: rest[0] }); console.log('deleted', rest[0]);
} else console.log('usage: read [channel|all] [--since ms] [--all] | say <channel> "<text>" [--reply id] [--as name] | del <id>');
