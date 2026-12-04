// Bridge between $UNSOLVABLE on Robinhood Chain and the native coin of the Unsolvable mainnet.
// Robinhood → Unsolvable: a deposit into UnsolvableBridgeRH is released from the reserve held by UnsolvableVault
// (placed at genesis) once `threshold` guardians have signed it with SLH-DSA. Unsolvable → Robinhood: a lock into
// the vault is paid out by UnsolvableBridgeRH once `threshold` guardians have signed it with their Robinhood keys.
// Nothing is minted on either side. This module holds the encodings both the guardians and the pages use.
import { keccak, concat, toHex, fromHex } from './pq.mjs';

export const VAULT = '0x0000000000000000000000000000000000000f05';
const utf8 = (s) => new TextEncoder().encode(s);
export const u256 = (v) => { const b = new Uint8Array(32); let x = BigInt(v); for (let i = 31; i >= 0; i--) { b[i] = Number(x & 0xffn); x >>= 8n; } return b; };
const addr20 = (a) => fromHex(a.toLowerCase());
const word = (b) => { const w = new Uint8Array(32); w.set(b, 32 - b.length); return w; };
const pad32 = (b) => { const n = Math.ceil(b.length / 32) * 32, w = new Uint8Array(n); w.set(b); return w; };
export const selector = (sig) => keccak(utf8(sig)).slice(0, 4);

// ---------- ids and digests (must match the contracts byte for byte) ----------
// deposit on Robinhood → id used by the vault: keccak256(abi.encode(rhChainId, rhBridge, nonce))
export const depositId = (rhChainId, rhBridge, nonce) => keccak(concat(u256(rhChainId), word(addr20(rhBridge)), u256(nonce)));
// lock on Unsolvable → id used by the Robinhood contract: keccak256(abi.encode(unsolvableChainId, vault, nonce))
export const lockId = (chainId, vault, nonce) => keccak(concat(u256(chainId), word(addr20(vault)), u256(nonce)));
// what the guardians sign with SLH-DSA for a release on Unsolvable (UnsolvableVault.releaseDigest)
export const releaseDigest = (chainId, vault, id, to, amount) =>
  keccak(concat(utf8('UNSOLVABLE_BRIDGE_RELEASE_V1'), u256(chainId), addr20(vault), id, addr20(to), u256(amount)));
// what the guardians sign with their Robinhood keys for a release on Robinhood (UnsolvableBridgeRH.releaseDigest)
export const returnDigest = (rhChainId, rhBridge, id, to, amount) =>
  keccak(concat(utf8('UNSOLVABLE_BRIDGE_RETURN_V1'), u256(rhChainId), addr20(rhBridge), id, addr20(to), u256(amount)));

// ---------- calldata ----------
// release(bytes32 depositId, address to, uint256 amount, uint8[] who, bytes[] sigs)
export function encodeRelease(id, to, amount, who, sigs) {
  const whoOff = 5 * 32, sigsOff = whoOff + 32 + 32 * who.length;
  const whoPart = concat(u256(who.length), ...who.map((g) => u256(g)));
  const elems = sigs.map((s) => concat(u256(s.length), pad32(s)));
  let off = 32 * sigs.length; const offs = elems.map((e) => { const o = off; off += e.length; return u256(o); });
  const sigsPart = concat(u256(sigs.length), ...offs, ...elems);
  return concat(selector('release(bytes32,address,uint256,uint8[],bytes[])'), id, word(addr20(to)), u256(amount), u256(whoOff), u256(sigsOff), whoPart, sigsPart);
}
export const encodeLock = (rhRecipient) => concat(selector('lock(address)'), word(addr20(rhRecipient)));
// Robinhood side: deposit(uint256 amount, address unsolvableRecipient), approve(address,uint256), release(bytes32,address,uint256,bytes[])
export const encodeDeposit = (amount, recipient) => concat(selector('deposit(uint256,address)'), u256(amount), word(addr20(recipient)));
export const encodeApprove = (spender, amount) => concat(selector('approve(address,uint256)'), word(addr20(spender)), u256(amount));
export function encodeReturn(id, to, amount, sigs) {
  const elems = sigs.map((s) => concat(u256(s.length), pad32(s)));
  let off = 32 * sigs.length; const offs = elems.map((e) => { const o = off; off += e.length; return u256(o); });
  return concat(selector('release(bytes32,address,uint256,bytes[])'), id, word(addr20(to)), u256(amount), u256(4 * 32), u256(sigs.length), ...offs, ...elems);
}

// ---------- events ----------
export const TOPIC_DEPOSITED = toHex(keccak(utf8('Deposited(uint256,address,address,uint256)')));
export const TOPIC_LOCKED = toHex(keccak(utf8('Locked(uint256,address,address,uint256)')));
export const TOPIC_RELEASED = toHex(keccak(utf8('Released(bytes32,address,uint256)')));
const topicAddr = (t) => '0x' + t.slice(-40);
// Deposited(uint256 indexed nonce, address indexed from, address indexed unsolvableRecipient, uint256 amount)
export const decodeDeposited = (log) => ({ nonce: BigInt(log.topics[1]), from: topicAddr(log.topics[2]), to: topicAddr(log.topics[3]), amount: BigInt(log.data) });
// Locked(uint256 indexed nonce, address indexed from, address indexed rhRecipient, uint256 amount)
export const decodeLocked = decodeDeposited;

// genesis entry for the vault: runtime code, reserve as balance, threshold and guardian keys in storage
export function vaultGenesis(runtimeHex, reserveWei, threshold, guardianKeys) {
  const storage = { '0x00': toHex(u256(threshold)) };
  guardianKeys.forEach((pk, i) => { storage['0x0' + (i + 1)] = toHex(pk); });
  return { balance: reserveWei.toString(), code: runtimeHex, storage };
}
