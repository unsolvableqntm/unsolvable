// node tools/sign-release.mjs : lists every download in web/downloads/SHA256SUMS and signs that file with SLH-DSA
// (FIPS 205) using the release key in .keys/release.seed (created on first run, never published).
// Writes SHA256SUMS, SHA256SUMS.sig (hex signature) and release-key.pub (hex public key).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { keygen, SLH, toHex, fromHex, keccak } from '../lib/pq.mjs';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), DL = path.join(ROOT, 'web/downloads'), KEY = path.join(ROOT, '.keys/release.seed');
if (!fs.existsSync(KEY)) { fs.mkdirSync(path.dirname(KEY), { recursive: true }); fs.writeFileSync(KEY, toHex(crypto.getRandomValues(new Uint8Array(48))), { mode: 0o600 }); }
const key = keygen(fromHex(fs.readFileSync(KEY, 'utf8').trim()));
const files = fs.readdirSync(DL).filter((f) => /\.(tar\.gz|zip)$/.test(f)).sort();
const sums = files.map((f) => `${crypto.createHash('sha256').update(fs.readFileSync(path.join(DL, f))).digest('hex')}  ${f}`).join('\n') + '\n';
const msg = new TextEncoder().encode(sums), sig = SLH.sign(msg, key.secretKey);
if (!SLH.verify(sig, msg, key.publicKey)) throw new Error('signature does not verify');
fs.writeFileSync(path.join(DL, 'SHA256SUMS'), sums);
fs.writeFileSync(path.join(DL, 'SHA256SUMS.sig'), toHex(sig) + '\n');
fs.writeFileSync(path.join(DL, 'release-key.pub'), toHex(key.publicKey) + '\n');
console.log('signed', files.join(', '), '· release key', toHex(key.publicKey), '· fingerprint', toHex(keccak(key.publicKey).slice(0, 8)));
