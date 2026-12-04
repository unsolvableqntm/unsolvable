// Miner prize. Each week (Monday 00:00 UTC to the next Monday) a share of the creator fees the Unsolvable token
// earns on Robinhood Chain goes to that week's miners, pro rata to the canonical blocks they sealed. Team miners
// (the public nodes, the faucet, test and demo keys) are excluded. A miner links the Robinhood Chain address that
// receives its share by sending a transaction to PRIZE_REGISTRY whose data is that 20-byte address: the link is
// signed by the miner's own SLH-DSA key and recorded on chain, so every node computes the same table.
// Shares of miners that have not linked an address roll into the next week.
import { decodeTx, toHex, fromHex, checksumAddress } from './pq.mjs';

export const PRIZE_REGISTRY = '0x0000000000000000000000000000000000000f04';
export const WEEK = 7 * 86400;
export const ANCHOR = Date.UTC(2026, 10, 30) / 1000; // Monday 30 November 2026, 00:00 UTC: week 0
export const TEAM = [
  ['0x6216624372ed6091646c3ff9557c84c35802A9e8', 'bootnode (Paris)'],
  ['0xFF507b004d450710a62aF1081051b34d355D0d7a', 'node 2 (Virginia)'],
  ['0x3c356C0c3991634828b328676cb664CC30404213', 'faucet'],
  ['0xb5619480c15ed468206E53c8DbB2e76CcF1199D0', 'demo videos'],
  ['0x2e928BefF28966d4941f773D7BE3a583bf0DcbA6', 'launch tests'],
];
export const weekOf = (ts) => Math.floor((Number(ts) - ANCHOR) / WEEK);
export const weekStart = (w) => ANCHOR + w * WEEK;

export class Prize {
  constructor(chain, { share = 0.5, exclude = [] } = {}) {
    this.chain = chain; this.share = share;
    this.team = new Map([...TEAM, ...exclude.map((a) => [a, 'team'])].map(([a, why]) => [a.toLowerCase(), why]));
    this.reset();
  }
  reset() { this.height = -1; this.hashAt = null; this.weeks = new Map(); this.links = new Map(); }
  // incremental scan of the canonical chain; a reorg below the scanned height restarts it from genesis
  sync() {
    const c = this.chain;
    if (this.height >= 0 && c.canonical[this.height] !== this.hashAt) this.reset();
    for (let n = this.height + 1; n < c.canonical.length; n++) {
      const b = c.blocks.get(c.canonical[n]), h = b.header;
      if (n > 0) {
        const w = weekOf(h.timestamp), m = toHex(h.miner).toLowerCase();
        let t = this.weeks.get(w); if (!t) this.weeks.set(w, (t = new Map()));
        t.set(m, (t.get(m) ?? 0) + 1);
      }
      b.txs.forEach((raw, i) => {
        let tx; try { tx = decodeTx(raw); } catch { return; }
        if (!tx.to || toHex(tx.to).toLowerCase() !== PRIZE_REGISTRY || tx.data.length !== 20 || b.receipts[i]?.status !== 1) return;
        this.links.set(toHex(tx.from).toLowerCase(), { payout: checksumAddress(tx.data), block: n, time: Number(h.timestamp) });
      });
    }
    this.height = c.canonical.length - 1; this.hashAt = c.canonical[this.height];
  }
  link(addr) { this.sync(); return this.links.get(String(addr).toLowerCase()) ?? null; }
  week(w) {
    this.sync();
    const t = this.weeks.get(w) ?? new Map();
    let eligible = 0, team = 0; const rows = [];
    for (const [m, blocks] of t) { if (this.team.has(m)) team += blocks; else { eligible += blocks; rows.push([m, blocks]); } }
    rows.sort((a, b) => b[1] - a[1]);
    const now = Date.now() / 1000, start = weekStart(w), end = start + WEEK;
    return {
      week: w, start, end, closed: now >= end, share: this.share, eligibleBlocks: eligible, teamBlocks: team, registry: PRIZE_REGISTRY,
      miners: rows.map(([m, blocks], i) => ({ rank: i + 1, miner: checksumAddress(fromHex(m)), blocks, pct: eligible ? (100 * blocks) / eligible : 0, payout: this.links.get(m)?.payout ?? null })),
      team: TEAM.map(([a, why]) => ({ address: a, why, blocks: t.get(a.toLowerCase()) ?? 0 })),
      weeks: [...this.weeks.keys()].sort((a, b) => b - a),
    };
  }
}
