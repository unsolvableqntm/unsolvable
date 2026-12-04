// node qa/bridge-e2e.mjs — the bridge end to end, on this machine only.
// A local Robinhood Chain (anvil, chain 4663) and two local mainnet nodes (chain 1601), each running a guardian;
// node A also mines and relays. Nothing here touches a public network.
//   1. Robinhood → Unsolvable: deposit $UNSOLVABLE into UnsolvableBridgeRH, the guardians sign with SLH-DSA,
//      node A relays, the vault releases native coins from the reserve.
//   2. Unsolvable → Robinhood: lock native coins in the vault, the guardians sign with their Robinhood keys,
//      the user claims the tokens on Robinhood with the gathered signatures. A replayed or forged claim is refused.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keygen, signTx, deriveAddress, checksumAddress, toHex, fromHex, concat } from '../lib/pq.mjs';
import { VAULT, u256, encodeDeposit, encodeApprove, encodeLock, encodeReturn, lockId, selector as keccakSel } from '../lib/bridge.mjs';
import { rhAddressOf } from '../lib/guardian.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ART = JSON.parse(fs.readFileSync(path.join(ROOT, 'lib/bridge-artifacts.json'), 'utf8'));
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'unsolvable-bridge-'));
const E = 10n ** 18n, RH_PORT = 8549, A = 'http://127.0.0.1:8561', B = 'http://127.0.0.1:8562', RH = `http://127.0.0.1:${RH_PORT}`;
const ANVIL = path.join(os.homedir(), '.foundry/bin/anvil');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const procs = [];
const ok = (c, m) => { if (!c) { console.log('FAIL ·', m); stop(1); throw new Error('stopped'); } console.log('ok ·', m); };
function stop(code = 0) { for (const p of procs) try { p.kill('SIGTERM'); } catch {} setTimeout(() => process.exit(code), 300); }
process.on('SIGINT', () => stop(130));
process.on('uncaughtException', (e) => { console.log('FAIL ·', e.message); stop(1); });
process.on('unhandledRejection', (e) => { if (e?.message !== 'stopped') console.log('FAIL ·', e?.message ?? e); stop(1); });

// anvil's well-known development accounts (unlocked, local only)
const DEV = ['0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266', '0x70997970C51812dc3A010C7d01b50e0d17dc79C8', '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC'];
const [deployer, holder, returnTo] = DEV;

const rpc = async (url, method, params = []) => {
  const r = await (await fetch(url.endsWith('/rpc') || url === RH ? url : url + '/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
  if (r.error) throw new Error(`${method}: ${r.error.message}`); return r.result;
};
const until = async (what, fn, ms = 180_000) => { const t = Date.now(); for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() - t > ms) ok(false, 'timed out waiting for ' + what); await sleep(1000); } };
const rhSend = async (from, to, data) => { const h = await rpc(RH, 'eth_sendTransaction', [{ from, to, data: toHex(data), gas: '0x7a1200' }]); const r = await until('Robinhood receipt', () => rpc(RH, 'eth_getTransactionReceipt', [h]), 20_000); if (r.status !== '0x1') throw new Error('reverted'); return r; };
const rhCall = async (to, data) => BigInt(await rpc(RH, 'eth_call', [{ to, data: toHex(data) }, 'latest']));
const word = (a) => concat(new Uint8Array(12), fromHex(a.toLowerCase()));
const balanceOf = (token, who) => rhCall(token, concat(keccakSel('balanceOf(address)'), word(who)));

// ---------- keys (fresh for this run) ----------
const slh = [0, 1, 2].map(() => { const s = crypto.getRandomValues(new Uint8Array(48)); return { seed: toHex(s), key: keygen(s) }; });
const rhKeys = [0, 1, 2].map(() => secp256k1.utils.randomSecretKey());
const relayer = (() => { const s = crypto.getRandomValues(new Uint8Array(48)); return { seed: toHex(s), key: keygen(s) }; })();
const user = keygen(crypto.getRandomValues(new Uint8Array(48)));
const addrOf = (k) => checksumAddress(deriveAddress(k.alg, k.publicKey));
const userU = addrOf(user), relayerU = addrOf(relayer.key);

// ---------- local Robinhood Chain ----------
const anvil = spawn(ANVIL, ['--port', String(RH_PORT), '--chain-id', '4663', '--silent'], { stdio: 'ignore' }); procs.push(anvil);
await until('anvil', () => rpc(RH, 'eth_chainId'), 20_000);
const deploy = async (bytecode, args) => (await rhSend(deployer, null, concat(fromHex(bytecode), args))).contractAddress;
const SUPPLY = 1_000_000n * E;
const token = await deploy(ART.TestToken.bytecode, u256(SUPPLY));
const guardianRh = rhKeys.map(rhAddressOf);
const bridge = await deploy(ART.UnsolvableBridgeRH.bytecode, concat(word(token), ...guardianRh.map(word), u256(2)));
await rhSend(deployer, token, concat(keccakSel('transfer(address,uint256)'), word(holder), u256(1_000n * E)));
ok(true, `Robinhood (local): token ${token}, bridge ${bridge}, guardians ${guardianRh.map((a) => a.slice(0, 8)).join(' ')}`);

// ---------- mainnet genesis and two nodes ----------
const genesisFile = path.join(DIR, 'genesis.json');
await new Promise((res, rej) => spawn(process.execPath, [path.join(ROOT, 'tools/mainnet-genesis.mjs'), genesisFile, '--reserve', '1000000', '--guardians', slh.map((g) => toHex(g.key.publicKey)).join(','), '--difficulty', '150000', '--extra', 'bridge e2e'], { stdio: 'inherit' }).on('exit', (c) => (c ? rej(new Error('genesis')) : res())));
const common = { ...process.env, GENESIS: genesisFile, FAUCET: 'off', ALLOW_LOCAL_PEERS: '1', BRIDGE_RH_RPC: RH, BRIDGE_RH_CONTRACT: bridge, BRIDGE_RH_CHAIN_ID: '4663', BRIDGE_RH_CONFIRM: '0', BRIDGE_TICK_MS: '1500' };
const node = (name, port, extra) => {
  const out = fs.openSync(path.join(DIR, name + '.log'), 'w');
  const p = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { cwd: ROOT, stdio: ['ignore', out, out], env: { ...common, PORT: String(port), DATA_DIR: path.join(DIR, name), NODE_NAME: name, ...extra } });
  procs.push(p); return p;
};
node('a', 8561, { SELF_URL: A, PEERS: B, MINE: relayerU, MINER_TAG: 'e2e', GUARDIAN_INDEX: '0', GUARDIAN_SEED: slh[0].seed, GUARDIAN_RH_KEY: toHex(rhKeys[0]), RELAYER_SEED: relayer.seed, BRIDGE_PEERS: B });
node('b', 8562, { SELF_URL: B, PEERS: A, GUARDIAN_INDEX: '1', GUARDIAN_SEED: slh[1].seed, GUARDIAN_RH_KEY: toHex(rhKeys[1]), BRIDGE_PEERS: A });
await until('both nodes', async () => (await rpc(A, 'eth_chainId')) && (await rpc(B, 'eth_chainId')), 30_000);
ok(BigInt(await rpc(A, 'eth_chainId')) === 1601n, 'mainnet nodes answer as chain 1601');
const bal = async (url, a) => BigInt(await rpc(url, 'eth_getBalance', [a, 'latest']));
ok((await bal(A, VAULT)) === SUPPLY, 'vault holds the whole reserve at genesis (1,000,000 coins)');

// ---------- 1. Robinhood → Unsolvable ----------
await rhSend(holder, token, encodeApprove(bridge, 300n * E));
await rhSend(holder, bridge, encodeDeposit(250n * E, userU));
await rhSend(holder, bridge, encodeDeposit(50n * E, userU));
ok((await balanceOf(token, bridge)) === 300n * E, 'two deposits on Robinhood: 250 + 50 tokens held by the bridge');
const t0 = Date.now();
await until('both releases on the mainnet', async () => (await bal(A, userU)) === 300n * E);
ok(true, `user received 300 native coins from the reserve in ${Math.round((Date.now() - t0) / 1000)} s`);
await until('node A to report both deposits released', async () => { const s = await (await fetch(A + '/api/bridge')).json(); return s.deposits.length === 2 && s.deposits.every((d) => d.released); }, 30_000);
ok(true, 'node A reports both deposits released');
await until('node B in sync', async () => (await bal(B, userU)) === 300n * E, 60_000);
ok((await bal(B, VAULT)) === SUPPLY - 300n * E, 'node B, which only follows, sees the same vault balance');

// ---------- 2. Unsolvable → Robinhood ----------
const nonce = BigInt(await rpc(A, 'eth_getTransactionCount', [userU, 'pending']));
const { raw } = signTx({ chainId: 1601n, nonce, to: fromHex(VAULT), value: 100n * E, data: encodeLock(returnTo), gasLimit: 200_000n }, user);
const lockTx = await rpc(A, 'eth_sendRawTransaction', [toHex(raw)]);
await until('lock included', async () => (await rpc(A, 'eth_getTransactionReceipt', [lockTx]))?.status === '0x1');
const id = toHex(lockId(1601n, VAULT, 0n)).toLowerCase();
const lock = await until('two guardian signatures on the lock', async () => { const s = await (await fetch(A + '/api/bridge')).json(); const k = s.locks.find((x) => x.id === id); return k && Object.keys(k.sigs).length >= 2 ? k : null; }, 60_000);
const pend = await (await fetch(A + '/api/bridge')).json();
ok(pend.liquidity === (200n * E).toString(), 'before the claim, the 100 owed are already counted out: 200 available');
ok(lock.to.toLowerCase() === returnTo.toLowerCase() && lock.amount === (100n * E).toString(), 'lock seen by the guardians: 100 coins for ' + returnTo.slice(0, 10));
const sigs = ['0', '1'].map((i) => fromHex(lock.sigs[i]));
const before = await balanceOf(token, returnTo);
await rhSend(returnTo, bridge, encodeReturn(fromHex(id), returnTo, 100n * E, sigs));
ok((await balanceOf(token, returnTo)) - before === 100n * E, 'claim on Robinhood paid 100 tokens with the gathered signatures');
ok((await balanceOf(token, bridge)) === 200n * E, 'bridge on Robinhood now holds 200 (300 deposited − 100 returned)');
let replay = false; try { await rhSend(returnTo, bridge, encodeReturn(fromHex(id), returnTo, 100n * E, sigs)); } catch { replay = true; }
ok(replay, 'the same claim a second time is refused');
let forged = false; try { await rhSend(returnTo, bridge, encodeReturn(lockId(1601n, VAULT, 7n), returnTo, 100n * E, [sigs[0], sigs[0]])); } catch { forged = true; }
ok(forged, 'a claim with one guardian signing twice is refused');
let wrong = false; try { await rhSend(returnTo, bridge, encodeReturn(fromHex(id), deployer, 100n * E, sigs)); } catch { wrong = true; }
ok(wrong, 'the signatures do not pay a different recipient');
const claimed = await until('guardian to see the claim', async () => { const s = await (await fetch(A + '/api/bridge')).json(); return s.locks.find((x) => x.id === id)?.claimed ? s : null; }, 30_000);
ok(claimed.liquidity === (200n * E).toString(), 'guardian marks the lock claimed and reports 200 tokens available to move back');
ok((await bal(A, VAULT)) === SUPPLY - 300n * E + 100n * E, 'vault balance on the mainnet: reserve − 300 released + 100 locked');
console.log('ALL PASSED · logs in', DIR);
stop(0);
