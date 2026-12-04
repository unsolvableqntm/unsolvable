// node tools/mainnet-genesis.mjs <out.json> --reserve <whole tokens> --guardians <pk0,pk1,pk2> [--chain-id 1601] [--extra "..."]
//   [--alloc 0xaddr=coins,...] [--difficulty 2000000] [--timestamp now] [--bootnodes url,url]
// Writes a mainnet genesis: the bridge vault (UnsolvableVault runtime) holding the whole reserve, 2-of-3 guardians,
// block reward 2 coins halving every 5,256,000 blocks (21,024,000 coins mined in total), nothing else unless --alloc.
import fs from 'node:fs';
import { VAULT, vaultGenesis } from '../lib/bridge.mjs';
import { fromHex } from '../lib/pq.mjs';
const args = process.argv.slice(2), out = args[0], opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
const E = 10n ** 18n, ART = JSON.parse(fs.readFileSync(new URL('../lib/bridge-artifacts.json', import.meta.url), 'utf8'));
const reserve = BigInt(opt('reserve')) * E, guardians = opt('guardians').split(',').map((h) => fromHex(h.trim()));
if (guardians.length !== 3 || guardians.some((g) => g.length !== 32)) throw new Error('three 32-byte SLH-DSA public keys');
const alloc = { [VAULT]: vaultGenesis(ART.UnsolvableVault.runtime, reserve, 2, guardians) };
for (const kv of (opt('alloc', '') || '').split(',').filter(Boolean)) { const [a, c] = kv.split('='); alloc[a.toLowerCase()] = (BigInt(c) * E).toString(); }
const g = {
  chainId: Number(opt('chain-id', 1601)), network: opt('network', 'mainnet'),
  reward: { initial: (2n * E).toString(), halvingInterval: Number(opt('halving', 5_256_000)) },
  timestamp: opt('timestamp', 'now') === 'now' ? Math.floor(Date.now() / 1000) : Number(opt('timestamp')),
  difficulty: '0x' + BigInt(opt('difficulty', 2_000_000)).toString(16), extra: opt('extra', 'Unsolvable mainnet'),
  alloc, bootnodes: (opt('bootnodes', '') || '').split(',').filter(Boolean),
};
fs.writeFileSync(out, JSON.stringify(g, null, 1) + '\n');
console.log('genesis →', out, '· chain', g.chainId, '· reserve', opt('reserve'), 'coins in', VAULT);
