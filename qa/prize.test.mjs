// node --test qa/prize.test.mjs — the weekly miner prize table, on an in-memory chain.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Chain } from '../lib/chain.mjs';
import { Prize, PRIZE_REGISTRY, weekOf } from '../lib/prize.mjs';
import { keygen, signTx, deriveAddress, toHex, fromHex, makeSearcher } from '../lib/pq.mjs';

const E = 10n ** 18n, seed = (n) => new Uint8Array(48).fill(n);
const alice = keygen(seed(21)), bob = keygen(seed(22)), team = keygen(seed(23)), carol = keygen(seed(24));
const addr = (k) => toHex(deriveAddress(k.alg, k.publicKey));
const genesis = { timestamp: Math.floor(Date.now() / 1000) - 3600, difficulty: '0x' + (200_000).toString(16), extra: 'prize test', alloc: { [addr(alice)]: (100n * E).toString(), [addr(carol)]: (100n * E).toString() } };
async function mine(chain, who) {
  const w = await chain.getWork(addr(who)), search = makeSearcher(fromHex(w.sealHash)), target = BigInt(w.target);
  for (let hi = 0; ; hi++) { const r = search(0, hi, 0xffffffff, target); if (r) { const s = await chain.submitWork(w.sealHash, r.nonce); assert.ok(s.ok, s.error); return; } }
}

test('weekly prize: blocks pro rata, team miners excluded, payout address linked by a hash-signed transaction', async () => {
  const chain = await new Chain({ genesis, log: () => {} }).init();
  for (let i = 0; i < 3; i++) await mine(chain, alice);
  await mine(chain, bob);
  for (let i = 0; i < 2; i++) await mine(chain, team);
  const rh = '0x' + 'ab'.repeat(20);
  await chain.addTx(signTx({ nonce: 0n, to: fromHex(PRIZE_REGISTRY), data: fromHex(rh), gasLimit: 30_000n }, alice).raw);
  // a malformed link (data is not 20 bytes) is ignored
  await chain.addTx(signTx({ nonce: 0n, to: fromHex(PRIZE_REGISTRY), data: fromHex('0x1234'), gasLimit: 30_000n }, carol).raw);
  await mine(chain, bob);

  const prize = new Prize(chain, { exclude: [addr(team)] });
  const w = prize.week(weekOf(Number(chain.head.header.timestamp)));
  assert.equal(w.eligibleBlocks, 5, 'alice 3 + bob 2');
  assert.equal(w.teamBlocks, 2);
  const a = w.miners.find((m) => m.miner.toLowerCase() === addr(alice).toLowerCase());
  const b = w.miners.find((m) => m.miner.toLowerCase() === addr(bob).toLowerCase());
  assert.equal(a.blocks, 3); assert.equal(Math.round(a.pct), 60); assert.equal(a.payout.toLowerCase(), rh);
  assert.equal(b.blocks, 2); assert.equal(b.payout, null, 'bob has not linked an address');
  assert.equal(prize.link(addr(carol)), null, 'a link must carry exactly a 20-byte address');
  assert.equal(w.miners[0].rank, 1); assert.equal(w.miners[0].blocks, 3);
});
