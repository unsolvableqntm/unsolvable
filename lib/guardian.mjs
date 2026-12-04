// Bridge guardian and relayer, run inside a mainnet node (enabled by environment, off by default).
//  Robinhood → Unsolvable: read Deposited events from UnsolvableBridgeRH up to the finalized block, sign each release
//  with this guardian's SLH-DSA key, gather the other guardians' signatures from their nodes, and, on the node that
//  holds a relayer key, send the release transaction to the vault once the threshold is met.
//  Unsolvable → Robinhood: read Locked events from the vault, sign each with this guardian's Robinhood key; the user
//  claims on Robinhood Chain with the gathered signatures (the bridge page does it from their wallet).
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { SLH, keygen, signTx, deriveAddress, toHex, fromHex, keccak, concat } from './pq.mjs';
import { VAULT, TOPIC_DEPOSITED, TOPIC_LOCKED, depositId, lockId, releaseDigest, returnDigest, encodeRelease, decodeDeposited, decodeLocked, selector, u256 } from './bridge.mjs';

const hexU = (b) => toHex(b).toLowerCase();
export const rhAddressOf = (sk) => toHex(keccak(secp256k1.getPublicKey(sk, false).slice(1)).slice(12));
export function signReturn(digest, sk) { // 65 bytes r ‖ s ‖ v, as UnsolvableBridgeRH.recover expects
  const sig = secp256k1.sign(digest, sk, { prehash: false, format: 'recovered' }); // [recovery, r, s]
  return concat(sig.slice(1, 33), sig.slice(33, 65), Uint8Array.of(27 + sig[0]));
}

export class Guardian {
  constructor(chain, api, env, log = console.log) {
    this.chain = chain; this.api = api; this.log = log;
    this.rpc = env.BRIDGE_RH_RPC; this.bridge = env.BRIDGE_RH_CONTRACT?.toLowerCase(); this.rhChainId = BigInt(env.BRIDGE_RH_CHAIN_ID ?? 4663);
    this.from = BigInt(env.BRIDGE_RH_FROM_BLOCK ?? 0); this.confirm = env.BRIDGE_RH_CONFIRM ?? 'finalized';
    this.threshold = Number(env.BRIDGE_THRESHOLD ?? 2);
    this.index = env.GUARDIAN_INDEX != null ? Number(env.GUARDIAN_INDEX) : null;
    this.slh = env.GUARDIAN_SEED ? keygen(fromHex(env.GUARDIAN_SEED)) : null;
    this.rhKey = env.GUARDIAN_RH_KEY ? fromHex(env.GUARDIAN_RH_KEY) : null;
    this.relayer = env.RELAYER_SEED ? keygen(fromHex(env.RELAYER_SEED)) : null;
    this.peers = (env.BRIDGE_PEERS ?? '').split(',').filter(Boolean);
    this.deposits = new Map(); // id → { id, nonce, from, to, amount, rhTx, sigs: { index: hex }, released, sent }
    this.locks = new Map();    // id → { id, nonce, from, to, amount, block, sigs: { index: hex }, claimed }
    this.cursor = this.from; this.lockCursor = 0;
    this.tickMs = Number(env.BRIDGE_TICK_MS ?? 15_000);
    this.enabled = !!(this.rpc && this.bridge);
  }
  start() { if (!this.enabled) return; this.log(`bridge guardian ${this.index ?? '-'} · Robinhood ${this.bridge} · relayer ${this.relayer ? 'on' : 'off'}`); const tick = () => this.tick().catch((e) => this.log('bridge', e.message)).finally(() => setTimeout(tick, this.tickMs)); tick(); }
  async rh(method, params) {
    const r = await (await fetch(this.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
    if (r.error) throw new Error('robinhood rpc: ' + r.error.message); return r.result;
  }
  async rhSafeBlock() {
    if (this.confirm === 'finalized' || this.confirm === 'safe') return BigInt((await this.rh('eth_getBlockByNumber', [this.confirm, false])).number);
    return BigInt(await this.rh('eth_blockNumber', [])) - BigInt(this.confirm);
  }
  async vaultReleased(id) { const r = await this.chain.call({ to: VAULT, data: hexU(concat(selector('released(bytes32)'), id)) }); return r.returnValue?.[31] === 1; }
  async tick() {
    await this.scanDeposits(); await this.scanLocks();
    await this.gather(); await this.relay(); await this.scanClaims();
  }
  // which locks were already claimed on Robinhood, and how many tokens the Robinhood contract can still pay back
  async scanClaims() {
    const call = async (data) => this.rh('eth_call', [{ to: this.bridge, data: hexU(data) }, 'latest']);
    this.rhToken ??= '0x' + (await call(selector('token()'))).slice(-40);
    for (const k of this.locks.values()) if (!k.claimed) k.claimed = BigInt(await call(concat(selector('released(bytes32)'), fromHex(k.id)))) === 1n;
    const held = BigInt(await this.rh('eth_call', [{ to: this.rhToken, data: hexU(concat(selector('balanceOf(address)'), new Uint8Array(12), fromHex(this.bridge))) }, 'latest']));
    const owed = [...this.locks.values()].filter((k) => !k.claimed).reduce((a, k) => a + BigInt(k.amount), 0n);
    this.liquidity = held > owed ? held - owed : 0n;
  }
  async scanDeposits() {
    const safe = await this.rhSafeBlock(); if (safe < this.cursor) return;
    const logs = await this.rh('eth_getLogs', [{ address: this.bridge, topics: [TOPIC_DEPOSITED], fromBlock: '0x' + this.cursor.toString(16), toBlock: '0x' + safe.toString(16) }]);
    for (const l of logs) {
      const e = decodeDeposited(l), id = depositId(this.rhChainId, this.bridge, e.nonce), key = hexU(id);
      if (this.deposits.has(key)) continue;
      this.deposits.set(key, { id: key, nonce: e.nonce.toString(), from: e.from, to: e.to, amount: e.amount.toString(), rhTx: l.transactionHash, sigs: {}, released: await this.vaultReleased(id), sent: false });
    }
    this.cursor = safe + 1n;
    for (const d of this.deposits.values()) {
      if (d.released || this.index == null || !this.slh || d.sigs[this.index]) continue;
      d.sigs[this.index] = hexU(SLH.sign(releaseDigest(this.chain.chainId, VAULT, fromHex(d.id), d.to, BigInt(d.amount)), this.slh.secretKey));
    }
  }
  async scanLocks() {
    const head = Number(this.chain.head.header.number);
    for (let n = this.lockCursor + 1; n <= head; n++) {
      const b = this.chain.blockByNumber(n);
      b.receipts.forEach((rc) => (rc.logs ?? []).forEach((lg) => {
        if (hexU(lg.address) !== VAULT || hexU(lg.topics[0]) !== TOPIC_LOCKED) return;
        const e = decodeLocked({ topics: lg.topics.map(hexU), data: hexU(lg.data) }), id = lockId(this.chain.chainId, VAULT, e.nonce), key = hexU(id);
        if (!this.locks.has(key)) this.locks.set(key, { id: key, nonce: e.nonce.toString(), from: e.from, to: e.to, amount: e.amount.toString(), block: n, sigs: {}, claimed: false });
      }));
    }
    this.lockCursor = head;
    for (const k of this.locks.values()) {
      if (this.index == null || !this.rhKey || k.sigs[this.index]) continue;
      k.sigs[this.index] = hexU(signReturn(returnDigest(this.rhChainId, this.bridge, fromHex(k.id), k.to, BigInt(k.amount)), this.rhKey));
    }
  }
  // merge the signatures other guardians published for the same deposits and locks
  async gather() {
    for (const peer of this.peers) {
      const s = await fetch(peer.replace(/\/$/, '') + '/api/bridge').then((r) => r.json()).catch(() => null); if (!s) continue;
      for (const d of s.deposits ?? []) { const mine = this.deposits.get(d.id); if (mine && mine.to === d.to && mine.amount === d.amount) Object.assign(mine.sigs, { ...d.sigs, ...mine.sigs }); }
      for (const k of s.locks ?? []) { const mine = this.locks.get(k.id); if (mine && mine.to === k.to && mine.amount === k.amount) Object.assign(mine.sigs, { ...k.sigs, ...mine.sigs }); }
    }
  }
  async relay() {
    if (!this.relayer) return;
    const me = deriveAddress(this.relayer.alg, this.relayer.publicKey);
    for (const d of this.deposits.values()) {
      if (d.released) continue;
      if (await this.vaultReleased(fromHex(d.id))) { d.released = true; continue; }
      if (d.sent) { const r = this.chain.receipt(d.sent); if (!r || r.receipt.status === 1) continue; d.sent = false; } // reverted: try again
      const who = Object.keys(d.sigs).map(Number).sort().slice(0, Math.max(this.threshold, 0)); if (who.length < this.threshold) continue;
      const data = encodeRelease(fromHex(d.id), d.to, BigInt(d.amount), who, who.map((i) => fromHex(d.sigs[i])));
      const nonce = BigInt(await this.api.rpc('eth_getTransactionCount', [hexU(me), 'pending']));
      const { raw } = signTx({ chainId: this.chain.chainId, nonce, to: fromHex(VAULT), data, gasLimit: 3_000_000n, gasPrice: 2_000_000_000n }, this.relayer);
      const r = await this.chain.addTx(raw); d.sent = r.hash; this.log(`bridge release sent for deposit ${d.nonce}: ${d.amount} to ${d.to}`);
    }
  }
  state() {
    return {
      enabled: this.enabled, guardian: this.index, threshold: this.threshold, robinhood: { chainId: Number(this.rhChainId), bridge: this.bridge, token: this.rhToken ?? null, scannedTo: this.cursor.toString() }, vault: VAULT,
      liquidity: this.liquidity?.toString() ?? null,
      guardianRobinhoodAddress: this.rhKey ? rhAddressOf(this.rhKey) : null,
      deposits: [...this.deposits.values()].slice(-200).map((d) => (d.released ? { ...d, sigs: {} } : d)), locks: [...this.locks.values()].slice(-200),
    };
  }
}
