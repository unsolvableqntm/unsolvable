// One CPU thread searching nonces for the node's own miner.
import { parentPort } from 'node:worker_threads';
import { makeSearcher, fromHex } from './pq.mjs';
let job = null;
parentPort.on('message', (m) => { job = m; });
async function loop() {
  for (;;) {
    if (!job) { await new Promise((r) => setTimeout(r, 200)); continue; }
    const j = job, search = makeSearcher(fromHex(j.sealHash)), target = BigInt(j.target);
    let lo = Math.floor(Math.random() * 0xffffffff) >>> 0; const hi = j.hi;
    while (job === j) {
      const t = Date.now();
      const r = search(lo, hi, 20000, target);
      parentPort.postMessage({ type: 'rate', n: 20000, ms: Date.now() - t });
      if (r) { parentPort.postMessage({ type: 'found', sealHash: j.sealHash, nonce: r.nonce.toString() }); break; }
      lo = (lo + 20000) >>> 0;
      await new Promise((r) => setImmediate(r));
    }
    if (job === j) job = null;
  }
}
loop();
