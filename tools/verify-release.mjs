// node tools/verify-release.mjs [dir|url] : checks a release of Unsolvable before you run it.
//  1. SHA256SUMS.sig is a valid SLH-DSA (FIPS 205) signature of SHA256SUMS by the pinned release key below;
//  2. every file listed in SHA256SUMS that is present in [dir] has that SHA-256.
// Default source: https://unsolvablequantum.com/downloads (signature only, no files) or a local directory.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { slh_dsa_shake_128f as SLH } from '@noble/post-quantum/slh-dsa.js';
export const RELEASE_KEY = '52e92ae74faf2c012f59c7a72c3383f4af42549886831a363d181910a045b923';
const src = process.argv[2] ?? 'https://unsolvablequantum.com/downloads';
const remote = /^https?:/.test(src);
const read = async (f) => (remote ? Buffer.from(await (await fetch(`${src}/${f}`)).arrayBuffer()) : fs.readFileSync(path.join(src, f)));
const hex = (s) => Uint8Array.from(Buffer.from(String(s).trim().replace(/^0x/, ''), 'hex'));
const sums = await read('SHA256SUMS'), sig = hex(await read('SHA256SUMS.sig'));
const pub = remote ? hex(await read('release-key.pub')) : hex(RELEASE_KEY);
if (Buffer.from(pub).toString('hex') !== RELEASE_KEY.replace(/^0x/, '')) { console.error('release-key.pub is not the pinned release key'); process.exit(1); }
if (!SLH.verify(sig, new Uint8Array(sums), pub)) { console.error('SHA256SUMS signature: INVALID'); process.exit(1); }
console.log('SHA256SUMS signature: valid (SLH-DSA-SHAKE-128f, release key 0x' + RELEASE_KEY.replace(/^0x/, '').slice(0, 16) + '…)');
let bad = 0;
for (const line of sums.toString().trim().split('\n')) {
  const [want, name] = line.split(/\s+/);
  if (remote || !fs.existsSync(path.join(src, name))) { console.log('listed  ', name, want.slice(0, 16) + '…'); continue; }
  const got = crypto.createHash('sha256').update(fs.readFileSync(path.join(src, name))).digest('hex');
  console.log(got === want ? 'ok      ' : 'MISMATCH', name); if (got !== want) bad++;
}
process.exit(bad ? 1 : 0);
