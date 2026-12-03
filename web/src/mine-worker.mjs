// Browser mining thread: Keccak-256 proof of work, same code the node uses.
import { makeSearcher, fromHex } from '../../lib/pq.mjs';
let job = null;
self.onmessage = (e) => { job = e.data; };
(async function loop() {
  for (;;) {
    if (!job || job.stop) { await new Promise((r) => setTimeout(r, 150)); continue; }
    const j = job, search = makeSearcher(fromHex(j.sealHash)), target = BigInt(j.target);
    let lo = (Math.random() * 0xffffffff) >>> 0; const hi = (Math.random() * 0xffffffff) >>> 0;
    while (job === j) {
      const t = performance.now();
      const r = search(lo, hi, 4096, target);
      self.postMessage({ type: 'rate', n: 4096, ms: performance.now() - t });
      if (r) { self.postMessage({ type: 'found', sealHash: j.sealHash, nonce: r.nonce.toString() }); job = null; break; }
      lo = (lo + 4096) >>> 0;
      await new Promise((r) => setTimeout(r, 0));
    }
  }
})();
