// node tools/genesis.mjs — creates the faucet key (.keys/faucet.seed, never published) and genesis.json.
// Run once per network: a new genesis is a new chain.
import fs from 'node:fs';
import { keygen, deriveAddress, toHex, checksumAddress } from '../lib/pq.mjs';
import { Chain } from '../lib/chain.mjs';
import * as C from '../lib/config.mjs';
if (fs.existsSync('genesis.json') && !process.argv.includes('--force')) { console.log('genesis.json exists (use --force to replace it: new chain)'); process.exit(1); }
fs.mkdirSync('.keys', { recursive: true, mode: 0o700 });
let seed;
if (fs.existsSync('.keys/faucet.seed')) seed = Uint8Array.from(Buffer.from(fs.readFileSync('.keys/faucet.seed', 'utf8').trim().replace(/^0x/, ''), 'hex'));
const k = keygen(seed);
if (!seed) fs.writeFileSync('.keys/faucet.seed', toHex(k.seed), { mode: 0o600 });
const faucet = checksumAddress(deriveAddress(k.alg, k.publicKey));
const spec = {
  chainId: Number(C.CHAIN_ID),
  timestamp: Math.floor(Date.now() / 1000),
  difficulty: '0x' + C.GENESIS_DIFFICULTY.toString(16),
  extra: process.env.GENESIS_EXTRA ?? '02/Dec/2026 maybe more appropriately called post-AI',
  alloc: { [faucet]: (10_000_000n * 10n ** 18n).toString() },
};
const chain = await new Chain({ genesis: spec, log: () => {} }).init();
spec.hash = chain.genesisHash;
fs.writeFileSync('genesis.json', JSON.stringify(spec, null, 2) + '\n');
console.log('genesis', spec.hash, 'faucet', faucet);
