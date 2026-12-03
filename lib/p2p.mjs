// Node-to-node layer over plain HTTPS. Each node polls its peers' heads, downloads the blocks it is
// missing and validates every one of them itself (seal, signatures, execution, state root); new blocks
// and transactions are pushed to peers as soon as they are accepted. Fork choice: most total work.
import { headerToJSON, headerFromJSON } from './chain.mjs';
import { toHex, fromHex } from './pq.mjs';

export class P2P {
  constructor(chain, { peers = [], self = null, log = console.log } = {}) {
    this.chain = chain; this.log = log; this.self = self;
    this.peers = peers.map((u) => ({ url: u.replace(/\/$/, ''), head: null, td: null, ok: false, last: 0 }));
    this.inbound = new Map(); // nodes that announced themselves: url → last seen
    chain.on('block-accepted', (b, { fromPeer } = {}) => this.broadcast('/p2p/block', { header: headerToJSON(b.header), txs: b.txs.map(toHex) }, fromPeer));
    chain.on('tx', (h, raw) => this.broadcast('/p2p/tx', { raw: toHex(raw) }));
  }
  peerInfo() {
    return this.peers.map((p) => ({ url: p.url, ok: p.ok, height: p.head ?? null }))
      .concat([...this.inbound.entries()].filter(([, t]) => Date.now() - t < 120_000).map(([url]) => ({ url, ok: true, inbound: true })));
  }
  async post(url, path, body) {
    const r = await fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(this.self ? { 'x-node-url': this.self } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
    return r.json();
  }
  broadcast(path, body, except) {
    const targets = this.peers.map((p) => p.url).concat([...this.inbound.keys()]);
    for (const u of targets) if (u !== except) this.post(u, path, body).catch(() => {});
  }
  start() {
    const tick = async () => {
      for (const p of this.peers) {
        if (p.syncing) continue;
        p.syncing = true;
        await this.syncWith(p).catch(() => { p.ok = false; }).finally(() => { p.syncing = false; });
      }
    };
    tick(); this.timer = setInterval(tick, 3000);
  }
  async syncWith(p) {
    const h = await (await fetch(p.url + '/p2p/head', { signal: AbortSignal.timeout(8000) })).json();
    p.ok = true; p.head = h.number; p.td = BigInt(h.td); p.last = Date.now();
    if (h.genesis !== this.chain.genesisHash) { p.ok = false; throw new Error('peer on another genesis'); }
    if (BigInt(h.td) <= this.chain.head.td) return;
    // walk back from a little under our head until the peer's blocks connect to what we know
    let from = Math.max(1, Number(this.chain.head.header.number) - 8);
    for (let attempt = 0; attempt < 12; attempt++) {
      const blocks = await (await fetch(`${p.url}/p2p/blocks?from=${from}&count=200`, { signal: AbortSignal.timeout(30000) })).json();
      if (!blocks.length) return;
      const first = headerFromJSON(blocks[0].header);
      if (!this.chain.blocks.has(toHex(first.parentHash).toLowerCase())) { if (from === 1) return; from = Math.max(1, from - 64 * (attempt + 1)); continue; }
      for (const o of blocks) {
        const r = await this.chain.importBlock({ header: headerFromJSON(o.header), txs: o.txs.map(fromHex) }, { fromPeer: p.url });
        if (!r.ok) { this.log(`peer ${p.url} block ${o.header.number} rejected: ${r.error}`); return; }
      }
      if (BigInt(h.td) <= this.chain.head.td) return;
      from = Number(this.chain.head.header.number) + 1;
      attempt = -1;
    }
  }
  // A node that announces a public URL is pushed our blocks only after we checked it answers as a node
  // of this chain. Private, loopback and link-local hosts are refused (no requests into internal networks).
  async verifyAnnounce(u) {
    if (this.inbound.has(u) || this.peers.some((x) => x.url === u) || (this.checking ??= new Set()).has(u) || this.checking.size > 16) return;
    let host;
    try { const x = new URL(u); if (!/^https?:$/.test(x.protocol) || x.username || x.password) return; host = x.hostname; } catch { return; }
    const local = /^(localhost|.*\.local|.*\.internal)$/i.test(host) || /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[?::1\]?$|\[?f[cd][0-9a-f]{2}:|\[?fe80:)/i.test(host);
    if (local && process.env.ALLOW_LOCAL_PEERS !== '1') return;
    this.checking.add(u);
    try {
      const h = await (await fetch(u + '/p2p/head', { signal: AbortSignal.timeout(5000), redirect: 'error' })).json();
      if (h.genesis === this.chain.genesisHash) {
        this.inbound.set(u, Date.now());
        if (this.inbound.size > 64) this.inbound.delete(this.inbound.keys().next().value);
      }
    } catch {} finally { this.checking.delete(u); }
  }
  async handle(req, res, url, body, json) {
    const c = this.chain, p = url.pathname;
    let announced = req.headers['x-node-url'];
    if (typeof announced === 'string' && announced.length < 200) {
      announced = announced.replace(/\/$/, '');
      if (this.inbound.has(announced)) this.inbound.set(announced, Date.now()); else this.verifyAnnounce(announced);
    } else announced = null;
    if (p === '/p2p/head') return json(200, { number: Number(c.head.header.number), hash: c.head.hash, td: c.head.td.toString(), genesis: c.genesisHash });
    if (p === '/p2p/blocks') {
      const from = Math.max(0, Number(url.searchParams.get('from') ?? 0)), count = Math.min(Number(url.searchParams.get('count') ?? 100), 500);
      const out = [];
      for (let n = from; n < from + count; n++) { const b = c.blockByNumber(n); if (!b) break; out.push({ header: headerToJSON(b.header), txs: b.txs.map(toHex) }); }
      return json(200, out);
    }
    if (p === '/p2p/block' && req.method === 'POST') {
      const o = JSON.parse(body);
      const r = await c.importBlock({ header: headerFromJSON(o.header), txs: o.txs.map(fromHex) }, { fromPeer: announced ?? 'unknown' });
      if (!r.ok && r.error === 'unknown parent' && announced && (this.inbound.has(announced) || this.peers.some((x) => x.url === announced))) {
        const peer = this.peers.find((x) => x.url === announced) ?? { url: announced };
        if (!peer.syncing) { peer.syncing = true; this.syncWith(peer).catch(() => {}).finally(() => { peer.syncing = false; }); }
      }
      return json(r.ok ? 200 : 409, r);
    }
    if (p === '/p2p/tx' && req.method === 'POST') {
      const o = JSON.parse(body);
      try { return json(200, await c.addTx(fromHex(o.raw))); } catch (e) { return json(409, { error: e.message }); }
    }
    return json(404, { error: 'unknown p2p route' });
  }
}
