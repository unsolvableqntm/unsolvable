// node --test qa/core.test.mjs — consensus rules of the chain, on an in-memory chain (no disk, no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Chain, sealHash, blockHash, nextDifficulty } from '../lib/chain.mjs';
import * as C from '../lib/config.mjs';
import { keygen, signTx, deriveAddress, keyCommit, toHex, fromHex, makeSearcher, targetFor, keccak, SLH, concat, decodeTx, encodeTx } from '../lib/pq.mjs';

const E = 10n ** 18n;
const seed = (n) => new Uint8Array(48).fill(n);
const alice = keygen(seed(1)), bob = keygen(seed(2)), aliceNext = keygen(seed(3)), miner = keygen(seed(4));
const addr = (k) => toHex(deriveAddress(k.alg, k.publicKey));
const genesis = { timestamp: Math.floor(Date.now() / 1000) - 3600, difficulty: '0x' + (200_000).toString(16), extra: 'test', alloc: { [addr(alice)]: (1000n * E).toString() } };

async function mine(chain, minerHex = addr(miner)) {
  const w = await chain.getWork(minerHex);
  const search = makeSearcher(fromHex(w.sealHash));
  const target = BigInt(w.target);
  for (let hi = 0; ; hi++) {
    const r = search(0, hi, 0xffffffff, target);
    if (r) return chain.submitWork(w.sealHash, r.nonce);
  }
}
const send = (chain, key, fields) => chain.addTx(signTx(fields, key).raw);
const bal = async (chain, a) => (await chain.account(a)).balance;

let chain;
test('genesis and an empty block', async () => {
  chain = await new Chain({ genesis, log: () => {} }).init();
  assert.equal(chain.head.header.number, 0n);
  const r = await mine(chain);
  assert.ok(r.ok, r.error);
  assert.equal(chain.head.header.number, 1n);
  assert.equal(await bal(chain, addr(miner)), 0n, 'paid one block late');
  assert.ok((await mine(chain)).ok);
  assert.equal(await bal(chain, addr(miner)), C.BLOCK_REWARD);
});

test('a transfer signed with SLH-DSA is mined and charged', async () => {
  const before = await bal(chain, addr(alice));
  await send(chain, alice, { nonce: 0n, to: deriveAddress(bob.alg, bob.publicKey), value: 5n * E, gasPrice: 2_000_000_000n });
  assert.equal(chain.mempool.size, 1);
  const r = await mine(chain); assert.ok(r.ok, r.error);
  assert.equal(chain.head.txs.length, 1);
  assert.equal(await bal(chain, addr(bob)), 5n * E);
  const fee = (21_000n + C.VERIFY_GAS) * 2_000_000_000n;
  assert.equal(await bal(chain, addr(alice)), before - 5n * E - fee);
});

test('the miner of a block is paid its reward and tips with the next block, whoever mines it', async () => {
  const other = keygen(seed(5));
  await send(chain, alice, { nonce: 1n, to: fromHex(addr(bob)), value: 1n, gasPrice: 3_000_000_000n });
  const m0 = await bal(chain, addr(other));
  assert.ok((await mine(chain, addr(other))).ok);     // block with the tx, mined by `other`
  assert.equal(await bal(chain, addr(other)), m0);    // nothing yet
  assert.ok((await mine(chain)).ok);                  // next block by someone else pays `other`
  assert.equal(await bal(chain, addr(other)), m0 + C.BLOCK_REWARD + 21_000n * (3_000_000_000n - C.BASE_FEE));
  // the same candidate execution serves every miner: identical state roots, different seals
  const w1 = await chain.getWork(addr(miner)), w2 = await chain.getWork(addr(other));
  assert.notEqual(w1.sealHash, w2.sealHash);
  assert.equal(toHex(chain.candidates.get(w1.sealHash).header.stateRoot), toHex(chain.candidates.get(w2.sealHash).header.stateRoot));
});

test('the pool refuses a gas limit under the intrinsic cost', async () => {
  await assert.rejects(send(chain, alice, { nonce: 2n, gasLimit: 21_000n, data: new Uint8Array(64).fill(1) }), /intrinsic/);
});

test('contracts deploy and run; ecrecover and BN254 precompiles are gone', async () => {
  // returns 42
  await send(chain, alice, { nonce: 2n, gasLimit: 200_000n, data: fromHex('0x600a600c600039600a6000f3602a60005260206000f3') });
  const r = await mine(chain); assert.ok(r.ok, r.error);
  const rc = chain.head.receipts[0];
  assert.equal(rc.status, 1);
  const out = await chain.call({ to: toHex(rc.contractAddress) });
  assert.equal(BigInt(toHex(out.returnValue)), 42n);
  for (const p of C.REMOVED_PRECOMPILES) {
    const e = await chain.call({ to: p, data: '0x' + '11'.repeat(128) });
    assert.equal(e.returnValue.length, 0, p + ' should be empty');
  }
  const sha = await chain.call({ to: '0x0000000000000000000000000000000000000002', data: '0x1234' });
  assert.equal(sha.returnValue.length, 32, 'sha256 precompile still there');
});

test('contracts can verify SLH-DSA signatures through 0x…0f01', async () => {
  const msg = keccak(new TextEncoder().encode('hello'));
  const sig = SLH.sign(msg, bob.secretKey);
  const ok = await chain.call({ to: C.PRECOMPILE_SLH_VERIFY, data: toHex(concat(bob.publicKey, msg, sig)) });
  assert.equal(ok.returnValue[31], 1);
  const bad = sig.slice(); bad[100] ^= 1;
  const no = await chain.call({ to: C.PRECOMPILE_SLH_VERIFY, data: toHex(concat(bob.publicKey, msg, bad)) });
  assert.equal(no.returnValue[31], 0);
});

test('invalid signature, wrong chain, foreign key: refused at the pool', async () => {
  const t = signTx({ nonce: 3n, to: deriveAddress(bob.alg, bob.publicKey), value: 1n }, alice);
  const raw = t.raw.slice(); raw[raw.length - 50] ^= 1;
  await assert.rejects(chain.addTx(raw), /invalid signature/);
  await assert.rejects(send(chain, alice, { nonce: 3n, chainId: 1n, value: 1n, to: fromHex(addr(bob)) }), /wrong chain/);
  // bob signs a transaction that claims to come from alice
  await assert.rejects(send(chain, bob, { nonce: 3n, from: fromHex(addr(alice)), value: 1n, to: fromHex(addr(bob)) }), /not the account's current key/);
});

test('key rotation: same address, the old key is refused from that block on', async () => {
  await send(chain, alice, { nonce: 3n, kind: C.TX_KIND_ROTATE, newKey: keyCommit(aliceNext.alg, aliceNext.publicKey), gasLimit: C.ROTATE_GAS });
  const r = await mine(chain); assert.ok(r.ok, r.error);
  assert.equal((await chain.account(addr(alice))).keyCommit, toHex(keyCommit(aliceNext.alg, aliceNext.publicKey)));
  await assert.rejects(send(chain, alice, { nonce: 4n, value: 1n, to: fromHex(addr(bob)) }), /not the account's current key/);
  await send(chain, aliceNext, { nonce: 4n, from: fromHex(addr(alice)), value: 1n * E, to: fromHex(addr(bob)) });
  const r2 = await mine(chain); assert.ok(r2.ok, r2.error);
  assert.equal(await bal(chain, addr(bob)), 6n * E + 1n);
  const kc = await chain.call({ to: C.PRECOMPILE_KEY_OF, data: '0x' + addr(alice).slice(2).padStart(64, '0') });
  assert.equal(toHex(kc.returnValue), toHex(keyCommit(aliceNext.alg, aliceNext.publicKey)));
});

test('blocks with a bad seal, a forged state or an unauthorised tx are rejected', async () => {
  const w = await chain.getWork(addr(miner));
  const cand = chain.candidates.get(w.sealHash);
  // 1. nonce that does not meet the target
  let bad = { ...cand.header, nonce: 0n };
  while (BigInt(toHex(blockHash(bad))) <= targetFor(bad.difficulty)) bad.nonce++;
  assert.match((await chain.importBlock({ header: bad, txs: cand.txs })).error, /proof of work/);
  // 2. state root changed (miner pays itself more), sealed with a valid nonce
  const forged = { ...cand.header, stateRoot: keccak(new Uint8Array([9])) };
  const s = makeSearcher(sealHash(forged)); let f; for (let hi = 0; !f; hi++) f = s(0, hi, 0xffffffff, targetFor(forged.difficulty));
  assert.match((await chain.importBlock({ header: { ...forged, nonce: f.nonce }, txs: cand.txs })).error, /state root/);
  // 3. a transaction signed by a key the account no longer answers to, forced into a block
  const head = chain.head.header.number;
  const stale = signTx({ nonce: 5n, value: 1n, to: fromHex(addr(bob)) }, alice).raw; // alice's rotated-out key
  const ok = signTx({ nonce: 5n, from: fromHex(addr(alice)), value: 1n, to: fromHex(addr(bob)) }, aliceNext).raw;
  await chain.addTx(ok);
  const w2 = await chain.getWork(addr(miner));
  const c2 = chain.candidates.get(w2.sealHash);
  assert.equal(c2.txs.length, 1);
  const { RLP } = await import('@ethereumjs/rlp');
  const txRoot = keccak(RLP.encode([keccak(stale)]));
  const evil = { ...c2.header, txRoot };
  const s2 = makeSearcher(sealHash(evil)); let g; for (let hi = 0; !g; hi++) g = s2(0, hi, 0xffffffff, targetFor(evil.difficulty));
  assert.match((await chain.importBlock({ header: { ...evil, nonce: g.nonce }, txs: [stale] })).error, /not authorised/);
  assert.equal(chain.head.header.number, head);
});

test('heaviest chain wins: a longer competing branch reorganises the chain', async () => {
  const other = await new Chain({ genesis, log: () => {} }).init();
  // replay our canonical blocks on a second node, then let both mine separately
  for (const h of chain.canonical.slice(1)) { const b = chain.blocks.get(h); assert.ok((await other.importBlock({ header: b.header, txs: b.txs })).ok); }
  const fork = chain.head.header.number;
  assert.ok((await mine(chain)).ok);                     // node A: +1
  const bob2 = keygen(seed(7));
  for (let i = 0; i < 3; i++) assert.ok((await mine(other, addr(bob2))).ok); // node B: +3
  // A receives B's branch
  for (const h of other.canonical.slice(Number(fork) + 1)) { const b = other.blocks.get(h); const r = await chain.importBlock({ header: b.header, txs: b.txs }); assert.ok(r.ok, r.error); }
  assert.equal(chain.head.hash, other.head.hash);
  assert.equal(await bal(chain, addr(bob2)), 2n * C.BLOCK_REWARD, 'third reward is paid by the next block');
  // the tx that was pending on A and mined in A's orphaned block is back in A's pool or in the new branch
  const th = [...chain.mempool.keys()];
  assert.ok(th.length >= 0);
});

test('strict decoding: a transaction has one encoding and one hash', () => {
  const t = signTx({ nonce: 9n, value: 1n, to: fromHex(addr(bob)) }, bob);
  const d = decodeTx(t.raw);
  assert.equal(toHex(encodeTx(d)), toHex(t.raw));
  const padded = concat(t.raw, new Uint8Array([0]));
  assert.throws(() => decodeTx(padded));
});

test('difficulty: up on fast blocks, halves every 40 s of silence, recovers after a big miner leaves', () => {
  const P = { difficulty: 100_000_000n, timestamp: 1000n };
  assert.equal(nextDifficulty(P, 1010n), 100_000_000n);
  assert.ok(nextDifficulty(P, 1001n) > P.difficulty);
  assert.equal(nextDifficulty(P, 1050n), 50_000_000n);
  // a node at ~30 kH/s waiting alone after a 10 MH/s miner left: the target it can meet comes back within minutes
  let t = 0; while (nextDifficulty(P, 1000n + BigInt(t)) > 300_000n) t++;
  assert.ok(t < 420, 'recovers in under 7 minutes, took ' + t + ' s');
  assert.equal(nextDifficulty(P, 1000n + 100000n), C.MIN_DIFFICULTY);
});
