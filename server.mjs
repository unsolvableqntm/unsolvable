// node server.mjs [--mainnet] [--peer URL]… [--mine 0xADDRESS] [--threads N] [--port 8545] [--data ./data]
// --mainnet joins the Unsolvable mainnet (chain 1601) through the bootnodes in genesis.mainnet.json, with its own data folder.
// A full node: validates every block and signature itself, serves JSON-RPC, the explorer and the API.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Chain } from './lib/chain.mjs';
import { Api } from './lib/api.mjs';
import { P2P } from './lib/p2p.mjs';
import { Miner } from './lib/miner.mjs';
import { keygen } from './lib/pq.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const args = process.argv.slice(2);
const arg = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const argAll = (name) => args.flatMap((a, i) => (a === '--' + name ? [args[i + 1]] : []));
const env = process.env;

const port = Number(arg('port', env.PORT ?? 8545));
const onMainnet = args.includes('--mainnet') || env.NETWORK === 'mainnet';
const dataDir = path.resolve(arg('data', env.DATA_DIR ?? path.join(ROOT, onMainnet ? 'data-mainnet' : 'data')));
let peers = [...argAll('peer'), ...(env.PEERS ? env.PEERS.split(',') : [])].filter(Boolean);
const mine = arg('mine', env.MINE);
const threads = Number(arg('threads', env.THREADS ?? 1));
const selfUrl = arg('public-url', env.SELF_URL);
const staticDir = fs.existsSync(path.join(ROOT, 'site/index.html')) ? path.join(ROOT, 'site') : path.join(ROOT, 'web');
fs.mkdirSync(dataDir, { recursive: true });
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const genesis = JSON.parse(fs.readFileSync(env.GENESIS ? path.resolve(env.GENESIS) : path.join(ROOT, onMainnet ? 'genesis.mainnet.json' : 'genesis.json'), 'utf8'));
// with no --peer, a node joins through the bootnodes listed next to the genesis (a bootnode itself skips this)
if (!peers.length && env.BOOTNODE !== '1') peers = (genesis.bootnodes ?? []).filter((u) => u !== selfUrl);
const chain = await new Chain({ dataDir, genesis, log }).init();
log(`genesis ${chain.genesisHash.slice(0, 18)}… head #${chain.head.header.number}`);

let faucetKey = null;
const seedHex = env.FAUCET_SEED ?? (fs.existsSync(path.join(ROOT, '.keys/faucet.seed')) && env.FAUCET !== 'off' ? fs.readFileSync(path.join(ROOT, '.keys/faucet.seed'), 'utf8').trim() : null);
if (seedHex) faucetKey = keygen(Uint8Array.from(Buffer.from(seedHex.replace(/^0x/, ''), 'hex')));

const api = new Api(chain, { faucetKey, nodeName: env.NODE_NAME ?? 'node', version: VERSION, log });
api.genesis = genesis;
if (peers.length || env.P2P !== 'off') { api.p2p = new P2P(chain, { peers, self: selfUrl, log }); api.p2p.start(); }
import('./lib/guardian.mjs').then(({ Guardian }) => { api.guardian = new Guardian(chain, api, env, log); api.guardian.start(); });
// community chat (the site's own node only): COMMUNITY=on, team key from COMMUNITY_ADMIN_KEY or .keys/community.key
let community = null;
if (env.COMMUNITY === 'on') {
  const keyFile = path.join(ROOT, '.keys/community.key');
  const { Community } = await import('./lib/community.mjs');
  community = new Community({ dataDir, adminKey: env.COMMUNITY_ADMIN_KEY ?? (fs.existsSync(keyFile) ? fs.readFileSync(keyFile, 'utf8').trim() : null), log });
  log('community chat on');
}
if (mine) { api.miner = new Miner(chain, { address: mine, threads, extra: env.MINER_TAG ?? 'node', log }); log(`mining to ${mine} on ${threads} thread(s)`); }

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.gz': 'application/gzip', '.ico': 'image/x-icon', '.mp4': 'video/mp4', '.avif': 'image/avif' };
const PAGES = [[/^\/(block|tx|address)\/[^/]+$/, 'explorer.html'], [/^\/explorer\/?$/, 'explorer.html'], [/^\/prize\/?$/, 'leaderboard.html'], [/^\/wallet\/?$/, 'wallet.html'], [/^\/mine\/?$/, 'mine.html'], [/^\/node\/?$/, 'node.html'], [/^\/docs\/?$/, 'docs.html'], [/^\/(developers|status|changelog|security|integrations|token|extension|privacy|verification|media|leaderboard|bridge|community|start|exposed|move)\/?$/, '$1.html']];
function serveStatic(req, res, url) {
  let p = decodeURIComponent(url.pathname);
  for (const [re, file] of PAGES) if (re.test(p)) { p = '/' + p.replace(re, file); break; }
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(staticDir, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(staticDir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    const nf = path.join(staticDir, '404.html');
    res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(fs.existsSync(nf) ? fs.readFileSync(nf) : 'not found');
  }
  const ext = path.extname(file);
  res.writeHead(200, { 'content-type': TYPES[ext] ?? 'application/octet-stream', 'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=300' });
  fs.createReadStream(file).pipe(res);
}

http.createServer((req, res) => {
  if (/^www\.unsolvablequantum\.com$/i.test(req.headers.host ?? '')) { res.writeHead(301, { location: 'https://unsolvablequantum.com' + req.url }); return res.end(); }
  const url = new URL(req.url, 'http://x');
  let body = '';
  const max = url.pathname === '/p2p/block' ? 16_000_000 : 2_000_000; // a full block is ~3 MB of signatures
  req.on('data', (d) => { body += d; if (body.length > max) req.destroy(); });
  req.on('end', async () => {
    const handled = community && url.pathname.startsWith('/api/community') ? await community.handle(req, res, url, body) : await api.handle(req, res, url, body);
    if (handled === false) {
      if (req.method === 'GET' || req.method === 'HEAD') serveStatic(req, res, url);
      else { res.writeHead(404); res.end(); }
    }
  });
}).listen(port, () => log(`node on :${port} — RPC POST /rpc, explorer /explorer, data ${dataDir}`));
