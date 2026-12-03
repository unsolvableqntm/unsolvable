// The node's own miner: N worker threads on the current candidate block, paid to MINER_ADDRESS.
import { Worker } from 'node:worker_threads';
export class Miner {
  constructor(chain, { address, threads = 1, extra = 'node', log = console.log }) {
    this.chain = chain; this.address = address; this.extra = extra; this.log = log;
    this.workers = Array.from({ length: threads }, (_, i) => {
      const w = new Worker(new URL('./miner-worker.mjs', import.meta.url));
      w.on('message', (m) => this.onMessage(m));
      w.on('error', (e) => log('miner worker error', e.message));
      return w;
    });
    this.hashes = 0; this.since = Date.now();
    chain.on('head', () => this.refresh());
    chain.on('tx', () => setTimeout(() => this.refresh(), 500));
    this.refresh();
    setInterval(() => this.refresh(), 15_000);
  }
  get hashrate() { const s = (Date.now() - this.since) / 1000; return s > 0 ? this.hashes / s : 0; }
  async refresh() {
    try {
      const w = await this.chain.getWork(this.address, this.extra);
      if (this.current === w.sealHash) return;
      this.current = w.sealHash;
      this.workers.forEach((wk, i) => wk.postMessage({ sealHash: w.sealHash, target: w.target, hi: (Math.random() * 0x7fffffff) | (i << 24) }));
    } catch (e) { this.log('miner refresh', e.message); }
  }
  async onMessage(m) {
    if (m.type === 'rate') { this.hashes += m.n; if (Date.now() - this.since > 60_000) { this.hashes = 0; this.since = Date.now(); } return; }
    if (m.type === 'found') {
      const r = await this.chain.submitWork(m.sealHash, m.nonce);
      if (!r.ok && !/stale|unknown/.test(r.error ?? '')) this.log('mined block rejected', r.error);
      this.current = null; this.refresh();
    }
  }
}
