// Community chat served by the site's node: public channels, live over server-sent events, kept in one JSON-lines
// file on the node's volume. Anyone can post under a name; the team posts with a key and is marked as the team.
// Links to other sites are refused (no scam links), and nobody can take a team-sounding name.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const CHANNELS = [
  ['general', 'Everything Unsolvable'],
  ['mining', 'Mining the mainnet from a tab, a GPU or a node'],
  ['bridge', 'Moving $UNSOLVABLE between Robinhood Chain and the mainnet'],
  ['builders', 'Wallets, nodes, contracts and the code'],
];
const CH = new Set(CHANNELS.map(([c]) => c));
const RESERVED = /^(team|unsolvable|admin|administrator|mod|moderator|support|official|dev|developer|staff|helpdesk)\b|unsolvable/i;
const ALLOWED_HOSTS = /^(www\.)?(unsolvablequantum\.com|github\.com\/unsolvableqntm|x\.com\/unsolvableqntm|robinhoodchain\.blockscout\.com)/i;
const URLISH = /\b((?:https?:\/\/)?(?:[a-z0-9-]+\.)+(?:com|io|xyz|net|org|app|gg|me|co|fun|site|link|ly|to|finance|exchange|xyz|online|live|info|pro|ai|dev|tech|so|sh)(?:\/[^\s]*)?)/gi;
const KEEP = 5000;

export class Community {
  constructor({ dataDir, adminKey, log = () => {} }) {
    this.file = path.join(dataDir, 'community.jsonl');
    this.adminKey = adminKey || null;
    this.log = log;
    this.msgs = [];
    this.clients = new Set();
    this.last = new Map(); // ip -> [timestamps]
    if (fs.existsSync(this.file)) {
      const gone = new Set();
      const rows = fs.readFileSync(this.file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
      for (const r of rows) if (r.del) gone.add(r.del);
      this.msgs = rows.filter((r) => r.id && !gone.has(r.id)).slice(-KEEP);
    }
    setInterval(() => this.broadcast({ type: 'online', n: this.clients.size }), 20_000).unref();
  }

  isTeam(req) {
    const k = req.headers['x-community-key'];
    return !!(this.adminKey && typeof k === 'string' && k.length === this.adminKey.length && crypto.timingSafeEqual(Buffer.from(k), Buffer.from(this.adminKey)));
  }
  ipOf(req) { return String(req.headers['fly-client-ip'] ?? req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0].trim(); }
  append(row) { fs.appendFileSync(this.file, JSON.stringify(row) + '\n'); }
  broadcast(ev) { const line = `data: ${JSON.stringify(ev)}\n\n`; for (const c of this.clients) c.write(line); }
  json(res, code, o) { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); }

  // checks a message; returns an error string or null
  check(text) {
    if (!text) return 'write something first';
    if (text.length > 400) return 'keep it under 400 characters';
    for (const m of text.matchAll(URLISH)) {
      const u = m[1].replace(/^https?:\/\//i, '');
      if (!ALLOWED_HOSTS.test(u)) return 'links to other sites are off here, to keep scams out';
    }
    if (/\b(seed phrase|recovery key|private key)\b.*\b(send|share|dm|give)\b|\b(send|share|dm|give)\b.*\b(seed phrase|recovery key|private key)\b/i.test(text)) return 'never share a recovery key or seed phrase, with anyone';
    return null;
  }

  async handle(req, res, url, body) {
    const p = url.pathname;
    if (!p.startsWith('/api/community')) return false;
    if (p === '/api/community' && req.method === 'GET') return this.json(res, 200, { channels: CHANNELS.map(([id, about]) => ({ id, about, last: this.msgs.findLast((m) => m.ch === id)?.t ?? null })), online: this.clients.size });
    if (p === '/api/community/messages' && req.method === 'GET') {
      const ch = CH.has(url.searchParams.get('channel')) ? url.searchParams.get('channel') : 'general';
      const before = Number(url.searchParams.get('before') || Infinity), limit = Math.min(100, Number(url.searchParams.get('limit') || 60));
      return this.json(res, 200, this.msgs.filter((m) => m.ch === ch && m.t < before).slice(-limit));
    }
    if (p === '/api/community/events' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      res.write(`data: ${JSON.stringify({ type: 'online', n: this.clients.size + 1 })}\n\n`);
      this.clients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
      res.on('close', () => { clearInterval(ping); this.clients.delete(res); }); // req 'close' fires as soon as the request is read
      return true;
    }
    if (p === '/api/community/messages' && req.method === 'POST') {
      let b; try { b = JSON.parse(body || '{}'); } catch { return this.json(res, 400, { error: 'bad request' }); }
      const team = this.isTeam(req);
      const ch = CH.has(b.channel) ? b.channel : 'general';
      const text = String(b.text ?? '').replace(/\s+\n/g, '\n').trim();
      let name = String(b.name ?? '').trim().replace(/\s+/g, ' ');
      if (team) name = name || 'Unsolvable';
      else {
        if (!/^[\p{L}\p{N}_. -]{2,20}$/u.test(name)) return this.json(res, 400, { error: 'pick a name of 2 to 20 letters or numbers' });
        if (RESERVED.test(name)) return this.json(res, 400, { error: 'that name is kept for the team, pick another' });
        const ip = this.ipOf(req), now = Date.now(), seen = (this.last.get(ip) ?? []).filter((t) => now - t < 600_000);
        if (seen.length && now - seen[seen.length - 1] < 4000) return this.json(res, 429, { error: 'slow down a little' });
        if (seen.length >= 20) return this.json(res, 429, { error: 'that is a lot of messages, take a short break' });
        seen.push(now); this.last.set(ip, seen);
        const bad = this.check(text); if (bad) return this.json(res, 400, { error: bad });
      }
      if (!text) return this.json(res, 400, { error: 'write something first' });
      const reply = b.replyTo ? this.msgs.find((m) => m.id === b.replyTo) : null;
      const msg = { id: Date.now().toString(36) + crypto.randomBytes(3).toString('hex'), t: Date.now(), ch, name, text: text.slice(0, team ? 2000 : 400), ...(team ? { team: true } : {}), ...(reply ? { reply: { id: reply.id, name: reply.name, text: reply.text.slice(0, 80) } } : {}) };
      this.msgs.push(msg); if (this.msgs.length > KEEP) this.msgs.splice(0, this.msgs.length - KEEP);
      this.append(msg); this.broadcast({ type: 'msg', msg });
      return this.json(res, 200, msg);
    }
    if (p === '/api/community/delete' && req.method === 'POST') {
      if (!this.isTeam(req)) return this.json(res, 403, { error: 'team only' });
      let b; try { b = JSON.parse(body || '{}'); } catch { return this.json(res, 400, { error: 'bad request' }); }
      const i = this.msgs.findIndex((m) => m.id === b.id); if (i < 0) return this.json(res, 404, { error: 'no such message' });
      this.msgs.splice(i, 1); this.append({ del: b.id, t: Date.now() }); this.broadcast({ type: 'del', id: b.id });
      return this.json(res, 200, { ok: true });
    }
    return this.json(res, 404, { error: 'not found' });
  }
}
