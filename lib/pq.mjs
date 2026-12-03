// Accounts, keys and transactions. Shared by the node and the browser (wallet, miner), so it only
// depends on @noble (hashes, post-quantum) and RLP. No elliptic curve is involved anywhere.
import { slh_dsa_shake_128f } from '@noble/post-quantum/slh-dsa.js';
import { keccak_256, keccakP } from '@noble/hashes/sha3.js';
import { RLP } from '@ethereumjs/rlp';
import {
  CHAIN_ID, ALG_SLH_SHAKE_128F, ALGS, DOMAIN_TX, DOMAIN_ADDR, DOMAIN_KEY, TX_KIND_CALL, TX_KIND_ROTATE, MAX_TX_BYTES,
} from './config.mjs';

const enc = new TextEncoder();
export const SLH = slh_dsa_shake_128f;
export const SEED_BYTES = 48; // 3 × n for the 128f parameter set: keygen is deterministic from it

// ---------- bytes helpers ----------
export const concat = (...arrs) => {
  const out = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0));
  let o = 0; for (const a of arrs) { out.set(a, o); o += a.length; }
  return out;
};
export const toHex = (b) => '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export function fromHex(h) {
  if (typeof h !== 'string' || !/^0x([0-9a-fA-F]{2})*$/.test(h)) throw new Error('bad hex');
  const s = h.slice(2), out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
  return out;
}
export function bigToBytes(v) { // minimal big-endian, 0 → empty (RLP canonical integer)
  if (v < 0n) throw new Error('negative');
  if (v === 0n) return new Uint8Array(0);
  let h = v.toString(16); if (h.length % 2) h = '0' + h;
  return fromHex('0x' + h);
}
export function bytesToBig(b) {
  if (b.length && b[0] === 0) throw new Error('non-canonical integer');
  return b.length ? BigInt(toHex(b)) : 0n;
}
export const keccak = (b) => keccak_256(b);
export const eqBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// ---------- keys and addresses ----------
export function keygen(seed) {
  if (!seed) { seed = new Uint8Array(SEED_BYTES); crypto.getRandomValues(seed); }
  if (seed.length !== SEED_BYTES) throw new Error('seed must be 48 bytes');
  const k = SLH.keygen(seed);
  return { seed, publicKey: k.publicKey, secretKey: k.secretKey, alg: ALG_SLH_SHAKE_128F };
}
export const keyCommit = (alg, pk) => keccak(concat(enc.encode(DOMAIN_KEY), Uint8Array.of(alg), pk));
export const deriveAddress = (alg, pk) => keccak(concat(enc.encode(DOMAIN_ADDR), Uint8Array.of(alg), pk)).slice(12);
export function checksumAddress(addrBytes) { // EIP-55 casing, so wallets and explorers show the familiar form
  const hex = toHex(addrBytes).slice(2), h = toHex(keccak(enc.encode(hex))).slice(2);
  return '0x' + [...hex].map((c, i) => (parseInt(h[i], 16) >= 8 ? c.toUpperCase() : c)).join('');
}

// ---------- transactions ----------
// RLP list: [chainId, nonce, gasPrice, gasLimit, to, value, data, kind, newKey, from, alg, publicKey, signature]
// The signature covers keccak256(DOMAIN_TX || rlp(first ten fields)).
function unsignedList(tx) {
  return [
    bigToBytes(tx.chainId), bigToBytes(tx.nonce), bigToBytes(tx.gasPrice), bigToBytes(tx.gasLimit),
    tx.to ?? new Uint8Array(0), bigToBytes(tx.value), tx.data, bigToBytes(BigInt(tx.kind)),
    tx.newKey ?? new Uint8Array(0), tx.from,
  ];
}
export const txDigest = (tx) => keccak(concat(enc.encode(DOMAIN_TX), RLP.encode(unsignedList(tx))));
export function encodeTx(tx) {
  return RLP.encode([...unsignedList(tx), bigToBytes(BigInt(tx.alg)), tx.publicKey, tx.signature]);
}
export const txHash = (raw) => keccak(raw);

export function signTx(fields, key) {
  const tx = {
    chainId: CHAIN_ID, nonce: 0n, gasPrice: 2_000_000_000n, gasLimit: 21_000n, to: null, value: 0n,
    data: new Uint8Array(0), kind: TX_KIND_CALL, newKey: null, ...fields,
    from: fields.from ?? deriveAddress(key.alg, key.publicKey), alg: key.alg, publicKey: key.publicKey,
  };
  tx.signature = SLH.sign(txDigest(tx), key.secretKey);
  const raw = encodeTx(tx);
  return { tx, raw, hash: txHash(raw) };
}

// Strict decoder: exact field count and lengths, canonical integers, and the bytes must re-encode to
// themselves so one transaction has exactly one hash.
export function decodeTx(raw) {
  if (!(raw instanceof Uint8Array) || raw.length > MAX_TX_BYTES) throw new Error('transaction too large');
  const l = RLP.decode(raw);
  if (!Array.isArray(l) || l.length !== 13 || l.some((x) => !(x instanceof Uint8Array))) throw new Error('malformed transaction');
  const [chainId, nonce, gasPrice, gasLimit, to, value, data, kind, newKey, from, alg, publicKey, signature] = l;
  const tx = {
    chainId: bytesToBig(chainId), nonce: bytesToBig(nonce), gasPrice: bytesToBig(gasPrice), gasLimit: bytesToBig(gasLimit),
    to: to.length ? to : null, value: bytesToBig(value), data, kind: Number(bytesToBig(kind)), newKey: newKey.length ? newKey : null,
    from, alg: Number(bytesToBig(alg)), publicKey, signature,
  };
  if (tx.to && tx.to.length !== 20) throw new Error('bad to');
  if (from.length !== 20) throw new Error('bad from');
  const a = ALGS[tx.alg]; if (!a) throw new Error('unknown signature algorithm');
  if (publicKey.length !== a.pk || signature.length !== a.sig) throw new Error('bad key or signature length');
  if (tx.kind !== TX_KIND_CALL && tx.kind !== TX_KIND_ROTATE) throw new Error('unknown transaction kind');
  if (tx.kind === TX_KIND_ROTATE && (!tx.newKey || tx.newKey.length !== 32)) throw new Error('rotation needs a 32-byte key commitment');
  if (tx.kind === TX_KIND_CALL && tx.newKey) throw new Error('unexpected key commitment');
  if (!eqBytes(encodeTx(tx), raw)) throw new Error('non-canonical encoding');
  return tx;
}

export const verifyTxSignature = (tx) => SLH.verify(tx.signature, txDigest(tx), tx.publicKey);

// ---------- proof of work ----------
// powHash = keccak256(sealHash || nonce as 8 bytes little-endian), valid when ≤ 2^256 / difficulty.
const MAX256 = (1n << 256n) - 1n;
export const targetFor = (difficulty) => MAX256 / BigInt(difficulty);
export function powHash(sealHash, nonce) {
  const m = new Uint8Array(40); m.set(sealHash);
  const dv = new DataView(m.buffer); dv.setUint32(32, Number(nonce & 0xffffffffn), true); dv.setUint32(36, Number(nonce >> 32n), true);
  return keccak(m);
}
// Allocation-free search loop for miners (node worker and browser worker). Same result as powHash.
export function makeSearcher(sealHash) {
  const s = new Uint32Array(50), s8 = new Uint8Array(s.buffer), seal = new Uint32Array(8);
  new Uint8Array(seal.buffer).set(sealHash);
  return function search(startLo, hi, count, target) {
    // quick reject on the top 32 bits of the hash (big-endian), exact BigInt check only for candidates
    const tTop = Number(target >> 224n);
    for (let i = 0; i < count; i++) {
      const lo = (startLo + i) >>> 0;
      s.fill(0); s.set(seal, 0); s[8] = lo; s[9] = hi; s8[40] ^= 0x01; s8[135] ^= 0x80;
      keccakP(s, 24);
      // first byte of the hash is the most significant: quick reject when its top 32 bits exceed target's
      const top = ((s8[0] << 24) | (s8[1] << 16) | (s8[2] << 8) | s8[3]) >>> 0;
      if (top > tTop) continue;
      const h = s8.slice(0, 32);
      if (BigInt(toHex(h)) <= target) return { nonce: (BigInt(hi) << 32n) | BigInt(lo), hash: h };
    }
    return null;
  };
}
