// node --test qa/bridge.test.mjs — the Unsolvable side of the bridge on an in-memory mainnet-style chain:
// vault placed at genesis with the reserve, 2-of-3 SLH-DSA guardian releases, replay and forgery refused, locks.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Chain } from '../lib/chain.mjs';
import { keygen, signTx, deriveAddress, toHex, fromHex, makeSearcher, SLH, concat, keccak } from '../lib/pq.mjs';
import { VAULT, vaultGenesis, releaseDigest, encodeRelease, encodeLock, depositId, selector, u256, TOPIC_LOCKED, decodeLocked } from '../lib/bridge.mjs';

const ART = JSON.parse(fs.readFileSync(new URL('../lib/bridge-artifacts.json', import.meta.url), 'utf8'));
const E = 10n ** 18n, CHAIN = 1601n, seed = (n) => new Uint8Array(48).fill(n);
const g = [keygen(seed(31)), keygen(seed(32)), keygen(seed(33))], relayer = keygen(seed(34)), user = keygen(seed(35)), miner = keygen(seed(36));
const addr = (k) => toHex(deriveAddress(k.alg, k.publicKey));
const genesis = {
  chainId: Number(CHAIN), network: 'mainnet-test', reward: { initial: (2n * E).toString(), halvingInterval: 10 },
  timestamp: Math.floor(Date.now() / 1000) - 3600, difficulty: '0x' + (200_000).toString(16), extra: 'bridge test',
  alloc: { [VAULT]: vaultGenesis(ART.UnsolvableVault.runtime, 1_000_000n * E, 2, g.map((k) => k.publicKey)), [addr(relayer)]: (100n * E).toString(), [addr(user)]: (10n * E).toString() },
};
let chain;
async function mine() {
  const w = await chain.getWork(addr(miner)), s = makeSearcher(fromHex(w.sealHash)), t = BigInt(w.target);
  for (let hi = 0; ; hi++) { const r = s(0, hi, 0xffffffff, t); if (r) { const x = await chain.submitWork(w.sealHash, r.nonce); assert.ok(x.ok, x.error); return; } }
}
const bal = async (a) => (await chain.account(a)).balance;
let nonceRelayer = 0n;
async function relay(data) { await chain.addTx(signTx({ chainId: CHAIN, nonce: nonceRelayer++, to: fromHex(VAULT), data, gasLimit: 3_000_000n }, relayer).raw); await mine(); return chain.head.receipts.at(-1); }
const RH = { chainId: 4663n, bridge: '0x' + '11'.repeat(20) };

test('mainnet genesis: own chain id, vault holds the reserve, reward halves on schedule', async () => {
  chain = await new Chain({ genesis, log: () => {} }).init();
  assert.equal(chain.chainId, CHAIN);
  assert.equal(await bal(VAULT), 1_000_000n * E);
  assert.equal(chain.blockReward(9n), 2n * E); assert.equal(chain.blockReward(10n), E); assert.equal(chain.blockReward(25n), E / 2n);
  // a testnet-signed transaction (chain 1600) is refused here
  await assert.rejects(chain.addTx(signTx({ nonce: 0n, to: fromHex(VAULT), value: 1n }, user).raw), /wrong chain/);
  await mine();
});

test('the vault computes the same digest the guardians sign', async () => {
  const id = depositId(RH.chainId, RH.bridge, 7n), to = addr(user), amount = 123n * E;
  const r = await chain.call({ to: VAULT, data: toHex(concat(selector('releaseDigest(bytes32,address,uint256)'), id, u256(BigInt(to)), u256(amount))) });
  assert.equal(toHex(r.returnValue), toHex(releaseDigest(CHAIN, VAULT, id, to, amount)));
});

test('2 of 3 guardian SLH-DSA signatures release coins from the reserve, once', async () => {
  const id = depositId(RH.chainId, RH.bridge, 0n), to = addr(user), amount = 250n * E;
  const d = releaseDigest(CHAIN, VAULT, id, to, amount);
  const sigs = [SLH.sign(d, g[0].secretKey), SLH.sign(d, g[2].secretKey)];
  const before = await bal(to), vaultBefore = await bal(VAULT);
  const rc = await relay(encodeRelease(id, to, amount, [0, 2], sigs));
  assert.equal(rc.status, 1, 'release succeeds');
  assert.equal(await bal(to), before + amount);
  assert.equal(await bal(VAULT), vaultBefore - amount);
  const again = await relay(encodeRelease(id, to, amount, [0, 2], sigs));
  assert.equal(again.status, 0, 'a deposit is released once');
  assert.equal(await bal(to), before + amount);
});

test('a forged amount, a single guardian signing twice, or one signature are refused', async () => {
  const id = depositId(RH.chainId, RH.bridge, 1n), to = addr(user), amount = 5n * E;
  const d = releaseDigest(CHAIN, VAULT, id, to, amount), dBig = releaseDigest(CHAIN, VAULT, id, to, 500n * E);
  const s0 = SLH.sign(d, g[0].secretKey), s1 = SLH.sign(d, g[1].secretKey), s1big = SLH.sign(dBig, g[1].secretKey);
  const before = await bal(to);
  assert.equal((await relay(encodeRelease(id, to, 500n * E, [0, 1], [s0, s1big]))).status, 0, 'guardian 0 did not sign 500');
  assert.equal((await relay(encodeRelease(id, to, amount, [0, 0], [s0, s0]))).status, 0, 'same guardian twice');
  assert.equal((await relay(encodeRelease(id, to, amount, [0], [s0]))).status, 0, 'below threshold');
  assert.equal(await bal(to), before);
  assert.equal((await relay(encodeRelease(id, to, amount, [1, 0], [s1, s0]))).status, 1, 'the honest pair still works');
});

test('lock takes coins back into the reserve and emits Locked for the way back', async () => {
  const rh = '0x' + '22'.repeat(20), vaultBefore = await bal(VAULT);
  await chain.addTx(signTx({ chainId: CHAIN, nonce: 0n, to: fromHex(VAULT), value: 3n * E, data: encodeLock(rh), gasLimit: 100_000n }, user).raw);
  await mine();
  const rc = chain.head.receipts.at(-1);
  assert.equal(rc.status, 1);
  assert.equal(await bal(VAULT), vaultBefore + 3n * E);
  const log = rc.logs.find((l) => toHex(l.topics[0]) === TOPIC_LOCKED);
  const ev = decodeLocked({ topics: log.topics.map(toHex), data: toHex(log.data) });
  assert.equal(ev.nonce, 0n); assert.equal(ev.to, rh); assert.equal(ev.amount, 3n * E); assert.equal(ev.from, addr(user).toLowerCase());
});
