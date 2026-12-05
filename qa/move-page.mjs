// node qa/move-page.mjs — /move in a real browser, on this machine only: a local Robinhood Chain (anvil, chain 4663),
// two local mainnet nodes with guardians (node A serves the site and relays), and a stand-in EVM wallet that sends
// through anvil's unlocked development account. Creates the Unsolvable wallet on the page, connects, deposits, and
// waits until the page says the coins landed, then checks the balance on the mainnet node.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keygen, deriveAddress, checksumAddress, toHex, fromHex, concat } from '../lib/pq.mjs';
import { u256, selector as keccakSel } from '../lib/bridge.mjs';
import { rhAddressOf } from '../lib/guardian.mjs';
const { chromium } = await import(process.env.PLAYWRIGHT ?? 'playwright'); // PLAYWRIGHT=/path/to/playwright/index.mjs to use another install

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ART = JSON.parse(fs.readFileSync(path.join(ROOT, 'lib/bridge-artifacts.json'), 'utf8'));
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'unsolvable-move-'));
const E = 10n ** 18n, RH = 'http://127.0.0.1:8549', A = 'http://127.0.0.1:8561', B = 'http://127.0.0.1:8562';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const procs = []; let pass = 0;
const ok = (c, m) => { if (!c) { console.log('FAIL ·', m); stop(1); throw new Error('stopped'); } pass++; console.log('ok ·', m); };
function stop(code = 0) { for (const p of procs) try { p.kill('SIGTERM'); } catch {} setTimeout(() => process.exit(code), 300); }
process.on('unhandledRejection', (e) => { if (e?.message !== 'stopped') { console.log('FAIL ·', e?.message ?? e); stop(1); } });
const rpc = async (url, method, params = []) => { const r = await (await fetch(url === RH ? url : url + '/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json(); if (r.error) throw new Error(`${method}: ${r.error.message}`); return r.result; };
const until = async (what, fn, ms = 120_000) => { const t = Date.now(); for (;;) { const v = await fn().catch(() => null); if (v) return v; if (Date.now() - t > ms) ok(false, 'timed out waiting for ' + what); await sleep(1000); } };
const word = (a) => concat(new Uint8Array(12), fromHex(a.toLowerCase()));
const DEV = ['0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266', '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'];
const [deployer, holder] = DEV;
const rhSend = async (from, to, data) => { const h = await rpc(RH, 'eth_sendTransaction', [{ from, to, data: toHex(data), gas: '0x7a1200' }]); return until('receipt', () => rpc(RH, 'eth_getTransactionReceipt', [h]), 20_000); };

const slh = [0, 1, 2].map(() => { const s = crypto.getRandomValues(new Uint8Array(48)); return { seed: toHex(s), key: keygen(s) }; });
const rhKeys = [0, 1, 2].map(() => secp256k1.utils.randomSecretKey());
const relayer = (() => { const s = crypto.getRandomValues(new Uint8Array(48)); return { seed: toHex(s), key: keygen(s) }; })();
const relayerU = checksumAddress(deriveAddress(relayer.key.alg, relayer.key.publicKey));

procs.push(spawn(path.join(os.homedir(), '.foundry/bin/anvil'), ['--port', '8549', '--chain-id', '4663', '--silent'], { stdio: 'ignore' }));
await until('anvil', () => rpc(RH, 'eth_chainId'), 20_000);
const deploy = async (bytecode, args) => (await rhSend(deployer, null, concat(fromHex(bytecode), args))).contractAddress;
const token = await deploy(ART.TestToken.bytecode, u256(1_000_000n * E));
const bridge = await deploy(ART.UnsolvableBridgeRH.bytecode, concat(word(token), ...rhKeys.map(rhAddressOf).map(word), u256(2)));
await rhSend(deployer, token, concat(keccakSel('transfer(address,uint256)'), word(holder), u256(1_000n * E)));
ok(true, `local Robinhood Chain: token ${token.slice(0, 10)}…, bridge ${bridge.slice(0, 10)}…, holder has 1,000`);

const genesisFile = path.join(DIR, 'genesis.json');
await new Promise((res, rej) => spawn(process.execPath, [path.join(ROOT, 'tools/mainnet-genesis.mjs'), genesisFile, '--reserve', '1000000', '--guardians', slh.map((g) => toHex(g.key.publicKey)).join(','), '--difficulty', '150000', '--extra', 'move page test'], { stdio: 'ignore' }).on('exit', (c) => (c ? rej(new Error('genesis')) : res())));
const common = { ...process.env, GENESIS: genesisFile, FAUCET: 'off', ALLOW_LOCAL_PEERS: '1', BRIDGE_RH_RPC: RH, BRIDGE_RH_CONTRACT: bridge, BRIDGE_RH_CHAIN_ID: '4663', BRIDGE_RH_CONFIRM: '0', BRIDGE_TICK_MS: '1500' };
const node = (name, port, extra) => { const out = fs.openSync(path.join(DIR, name + '.log'), 'w'); procs.push(spawn(process.execPath, [path.join(ROOT, 'server.mjs')], { cwd: ROOT, stdio: ['ignore', out, out], env: { ...common, PORT: String(port), DATA_DIR: path.join(DIR, name), NODE_NAME: name, ...extra } })); };
node('a', 8561, { SELF_URL: A, PEERS: B, MINE: relayerU, MINER_TAG: 'move', GUARDIAN_INDEX: '0', GUARDIAN_SEED: slh[0].seed, GUARDIAN_RH_KEY: toHex(rhKeys[0]), RELAYER_SEED: relayer.seed, BRIDGE_PEERS: B });
node('b', 8562, { SELF_URL: B, PEERS: A, GUARDIAN_INDEX: '1', GUARDIAN_SEED: slh[1].seed, GUARDIAN_RH_KEY: toHex(rhKeys[1]), BRIDGE_PEERS: A });
await until('both nodes', async () => (await rpc(A, 'eth_chainId')) && (await rpc(B, 'eth_chainId')), 30_000);
ok(true, 'two local mainnet nodes with guardians');

const cfg = { open: true, mainnet: { chainId: 1601, rpc: A + '/rpc', guardians: [A, B], guardianCount: 3 }, robinhood: { chainId: 4663, name: 'Robinhood Chain (local)', rpc: RH, bridge, token, explorer: null, symbol: 'UNSOLVABLE' } };
const browser = await chromium.launch(), ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.route('**/bridge.json', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(cfg) }));
await ctx.addInitScript(({ RH, holder }) => {
  const call = async (method, params = []) => { const r = await (await fetch(RH, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json(); if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code }); return r.result; };
  window.ethereum = { isMetaMask: true, request: async ({ method, params = [] }) => method === 'eth_requestAccounts' || method === 'eth_accounts' ? [holder] : method === 'eth_chainId' ? '0x1237' : method === 'wallet_switchEthereumChain' ? null : method === 'eth_sendTransaction' ? call(method, [{ ...params[0], gas: '0x7a1200' }]) : call(method, params) };
}, { RH, holder });
const p = await ctx.newPage(); const errs = []; p.on('pageerror', (e) => errs.push(e.message));
await p.goto(A + '/move'); await p.waitForSelector('#mk');
await p.click('#mk'); await p.waitForSelector('#ok');
ok(/^[a-z0-9-]{20,}/.test((await p.textContent('.rk')).trim()), 'step 1 shows a recovery key');
await p.check('#ok'); await p.click('#pw'); await p.keyboard.type('movepass123'); await p.click('#sv');
await p.waitForSelector('#c1.done', { timeout: 20_000 });
const unsolvable = (await p.evaluate(() => JSON.parse(localStorage.getItem('pq.wallet')).address));
ok(/^0x[0-9a-fA-F]{40}$/.test(unsolvable), 'step 1 saved the wallet in this browser: ' + unsolvable.slice(0, 10) + '…');
await p.click('#cn'); await p.waitForSelector('#c2.done', { timeout: 20_000 });
ok((await p.textContent('#b2')).includes('1,000'), 'step 2 connected the EVM wallet and read its 1,000 tokens');
await p.click('#am'); await p.keyboard.type('250'); await p.click('#mv');
await p.waitForSelector('#c3.done', { timeout: 60_000 });
ok(true, 'step 3 approved and deposited 250');
await p.waitForSelector('.landed', { timeout: 150_000 });
ok((await p.textContent('#b4')).includes('Landed'), 'step 4 tracked it until the page said Landed');
const got = BigInt(await rpc(A, 'eth_getBalance', [unsolvable, 'latest']));
ok(got === 250n * E, 'the mainnet node shows 250 coins at the new wallet');
ok(!(await p.evaluate(() => localStorage.getItem('move.pending'))), 'the pending move was cleared');
ok((await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) === 0, 'no horizontal overflow on a phone');
ok(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.join(' | ') : ''));
await p.screenshot({ path: path.join(os.tmpdir(), 'move-landed.png'), fullPage: true });
await browser.close();
console.log(`\n${pass} checks passed · screenshot ${path.join(os.tmpdir(), 'move-landed.png')}`); stop(0);
