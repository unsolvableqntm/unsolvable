// Browser bundle: keys, signing, encoding (shared with the node) + wallet helpers.
export * from '../../lib/pq.mjs';
export * as CONFIG from '../../lib/config.mjs';
export * as BRIDGE from '../../lib/bridge.mjs';
import { toHex, fromHex, keccak } from '../../lib/pq.mjs';

export function formatUnits(v, dec = 18, max = 4) {
  v = BigInt(v); const neg = v < 0n; if (neg) v = -v;
  const base = 10n ** BigInt(dec), i = v / base, f = (v % base).toString().padStart(dec, '0').slice(0, max).replace(/0+$/, '');
  return (neg ? '-' : '') + i.toLocaleString('en-US') + (f ? '.' + f : '');
}
export function parseUnits(s, dec = 18) {
  s = String(s).trim(); if (!/^\d+(\.\d+)?$/.test(s)) throw new Error('enter an amount like 1.5');
  const [i, f = ''] = s.split('.'); if (f.length > dec) throw new Error('too many decimals');
  return BigInt(i) * 10n ** BigInt(dec) + BigInt((f + '0'.repeat(dec)).slice(0, dec) || '0');
}
// ABI encoding for a constructor (string name, string symbol, uint256 supply)
const word = (n) => BigInt(n).toString(16).padStart(64, '0');
function encString(s) { const b = new TextEncoder().encode(s); const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(''); return word(b.length) + hex.padEnd(Math.ceil(hex.length / 64) * 64, '0'); }
export function encodeTokenArgs(name, symbol, supply) {
  const a = encString(name), b = encString(symbol);
  return word(96) + word(96 + a.length / 2) + word(supply) + a + b;
}
// Seed encryption for local storage: PBKDF2-SHA256 (600k) + AES-GCM. Symmetric only, no curve.
export async function encryptSeed(seed, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, seed));
  return { v: 1, kdf: 'PBKDF2-SHA256-600000', salt: toHex(salt), iv: toHex(iv), ct: toHex(ct) };
}
export async function decryptSeed(box, password) {
  const key = await deriveKey(password, fromHex(box.salt));
  try { return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromHex(box.iv) }, key, fromHex(box.ct))); }
  catch { throw new Error('wrong password'); }
}
async function deriveKey(password, salt) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600000 }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
// Recovery key: the 48-byte seed in groups, with a 2-byte keccak checksum
export function seedToRecovery(seed) {
  const full = new Uint8Array([...seed, ...keccak(seed).slice(0, 2)]);
  return toHex(full).slice(2).match(/.{1,10}/g).join('-');
}
export function recoveryToSeed(text) {
  const hex = text.toLowerCase().replace(/[^0-9a-f]/g, '');
  if (hex.length !== 100) throw new Error('a recovery key has 100 hex characters');
  const b = fromHex('0x' + hex), seed = b.slice(0, 48), ck = keccak(seed).slice(0, 2);
  if (ck[0] !== b[48] || ck[1] !== b[49]) throw new Error('recovery key checksum does not match: check for a typo');
  return seed;
}
