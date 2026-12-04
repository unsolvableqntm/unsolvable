// node tools/guardian-keys.mjs <dir> — the keys the mainnet bridge needs, one JSON file each (mode 600), never overwritten:
//   guardian-0.json, guardian-1.json  run inside the two mainnet nodes (SLH-DSA seed for Unsolvable, secp256k1 key for Robinhood Chain)
//   guardian-2.json                    kept offline; signs only if one of the two others is lost
//   relayer.json                       sends releases on the mainnet; it is also the mining address of node A, so it pays its own gas
// Prints what goes public: the three SLH-DSA public keys (genesis) and the three Robinhood addresses (bridge contract).
import fs from 'node:fs';
import path from 'node:path';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keygen, toHex, deriveAddress, checksumAddress } from '../lib/pq.mjs';
import { rhAddressOf } from '../lib/guardian.mjs';

const dir = process.argv[2]; if (!dir) { console.log('usage: node tools/guardian-keys.mjs <dir>'); process.exit(1); }
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
const write = (name, o) => { const f = path.join(dir, name); if (fs.existsSync(f)) throw new Error(f + ' exists, refusing to overwrite'); fs.writeFileSync(f, JSON.stringify(o, null, 1) + '\n', { mode: 0o600 }); };
const slh = () => { const seed = crypto.getRandomValues(new Uint8Array(48)), k = keygen(seed); return { seed: toHex(seed), publicKey: toHex(k.publicKey), address: checksumAddress(deriveAddress(k.alg, k.publicKey)) }; };
const out = [];
for (let i = 0; i < 3; i++) {
  const s = slh(), rk = secp256k1.utils.randomSecretKey();
  const g = { index: i, GUARDIAN_INDEX: String(i), GUARDIAN_SEED: s.seed, GUARDIAN_RH_KEY: toHex(rk), slhPublicKey: s.publicKey, robinhoodAddress: rhAddressOf(rk) };
  write(`guardian-${i}.json`, g); out.push(g);
}
const r = slh(); write('relayer.json', { RELAYER_SEED: r.seed, address: r.address });
console.log('genesis  --guardians', out.map((g) => g.slhPublicKey).join(','));
console.log('robinhood guardians  ', out.map((g) => g.robinhoodAddress).join(','));
console.log('relayer / node A MINE', r.address);
