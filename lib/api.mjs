// HTTP surface of a node: Ethereum-style JSON-RPC (reads work with viem, cast, ethers), the REST API
// used by the explorer, wallet and miner pages, server-sent events, mining work and the faucet.
import * as C from './config.mjs';
import { toHex, fromHex, decodeTx, checksumAddress, keccak, deriveAddress, signTx, keygen } from './pq.mjs';
import { headerToJSON } from './chain.mjs';
import { Prize, weekOf } from './prize.mjs';

const hx = (v) => '0x' + BigInt(v).toString(16);
const lower = (b) => toHex(b).toLowerCase();
const ZERO_BLOOM = '0x' + '00'.repeat(256);
const isAddr = (a) => typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a);
const isHash = (a) => typeof a === 'string' && /^0x[0-9a-fA-F]{64}$/.test(a);

export class Api {
  constructor(chain, { faucetKey = null, nodeName = 'node', version = '0.1.0', log = console.log } = {}) {
    this.chain = chain; this.faucetKey = faucetKey; this.nodeName = nodeName; this.version = version; this.log = log;
    this.sse = new Set();
    this.faucetSeen = new Map();   // address or ip → last time
    this.faucetQueue = Promise.resolve();
    this.rate = new Map();
    this.workers = new Map();      // miner address → { last, hashrate, ua }
    chain.on('head', (b, info) => this.push({ type: 'head', block: this.blockSummary(b), reorg: info?.reorg }));
    chain.on('tx', (h) => this.push({ type: 'tx', hash: h }));
    if (faucetKey) this.faucetAddr = lower(deriveAddress(faucetKey.alg, faucetKey.publicKey));
    // PRIZE_TEAM=0xaddr=label,… replaces the default team list (the mainnet nodes list their own miner)
    this.prize = new Prize(chain, { share: Number(process.env.PRIZE_SHARE ?? 0.5), ...(process.env.PRIZE_TEAM ? { team: process.env.PRIZE_TEAM.split(',').map((kv) => kv.split('=')) } : {}) });
  }

  push(ev) {
    const line = `data: ${JSON.stringify(ev)}\n\n`;
    for (const res of this.sse) { try { res.write(line); } catch { this.sse.delete(res); } }
  }
  limited(key, max, windowMs) {
    const now = Date.now(), a = (this.rate.get(key) ?? []).filter((t) => now - t < windowMs);
    a.push(now); this.rate.set(key, a);
    if (this.rate.size > 50_000) this.rate.clear();
    return a.length > max;
  }

  // ---------- formatting ----------
  blockSummary(b) {
    const h = b.header;
    return {
      number: Number(h.number), hash: b.hash, parentHash: lower(h.parentHash), timestamp: Number(h.timestamp),
      miner: checksumAddress(h.miner), txCount: b.txs.length, gasUsed: h.gasUsed.toString(), difficulty: h.difficulty.toString(),
      nonce: '0x' + h.nonce.toString(16).padStart(16, '0'), size: b.txs.reduce((n, t) => n + t.length, 0) + 540,
    };
  }
  txJSON(tx, raw, loc) {
    return {
      hash: lower(keccak(raw)), from: checksumAddress(tx.from), to: tx.to ? checksumAddress(tx.to) : null, value: tx.value.toString(),
      nonce: Number(tx.nonce), gasPrice: tx.gasPrice.toString(), gasLimit: tx.gasLimit.toString(), data: lower(tx.data),
      kind: tx.kind === C.TX_KIND_ROTATE ? 'rotate' : (tx.to ? 'call' : 'create'), newKey: tx.newKey ? lower(tx.newKey) : null,
      algorithm: C.ALGS[tx.alg].name, publicKey: lower(tx.publicKey), signatureBytes: tx.signature.length, size: raw.length,
      signatureHead: lower(tx.signature.subarray(0, 48)),
      ...(loc ? { block: Number(loc.block.header.number), blockHash: loc.block.hash, index: loc.index, timestamp: Number(loc.block.header.timestamp),
        status: loc.receipt.status, gasUsed: loc.receipt.gasUsed.toString(), contractAddress: loc.receipt.contractAddress ? checksumAddress(loc.receipt.contractAddress) : null,
        logs: loc.receipt.logs.length, error: loc.receipt.error ?? null } : { pending: true }),
    };
  }
  async stats() {
    const c = this.chain, head = c.head, n = Number(head.header.number);
    const from = Math.max(0, n - 30), b0 = c.blockByNumber(from);
    const span = Number(head.header.timestamp - b0.header.timestamp) || 1;
    let work = 0n; for (let i = from + 1; i <= n; i++) work += c.blockByNumber(i).header.difficulty;
    const hashrate = n > from ? Number(work) / span : 0;
    const txs = c.txCount;
    const now = Date.now();
    for (const [k, w] of this.workers) if (now - w.last > 120_000) this.workers.delete(k);
    return {
      chainId: Number(c.chainId), network: c.network, height: n, head: head.hash, timestamp: Number(head.header.timestamp),
      difficulty: head.header.difficulty.toString(), hashrate: Math.round(hashrate), blockTime: n > from ? span / (n - from) : null,
      txs, pending: c.mempool.size, accounts: c.addrIndex.size, miners: [...c.minerStats.values()].filter((x) => x > 0).length,
      activeMiners: this.workers.size, work: c.head.td.toString(), genesis: c.genesisHash, signature: C.ALGS[C.ALG_SLH_SHAKE_128F].name, node: this.nodeName, version: this.version,
      peers: this.p2p ? this.p2p.peerInfo() : [], faucet: this.faucetAddr ?? null, reward: c.blockReward(c.head.header.number + 1n).toString(),
    };
  }

  // ---------- JSON-RPC ----------
  rpcBlock(b, full) {
    const h = b.header;
    return {
      number: hx(h.number), hash: b.hash, parentHash: lower(h.parentHash), nonce: '0x' + h.nonce.toString(16).padStart(16, '0'),
      sha3Uncles: '0x1dcc4de8dec75d7aab85b567b6ccd41ad312451b948a7413f0a142fd40d49347', logsBloom: ZERO_BLOOM,
      transactionsRoot: lower(h.txRoot), stateRoot: lower(h.stateRoot), receiptsRoot: lower(h.receiptRoot), miner: lower(h.miner),
      difficulty: hx(h.difficulty), totalDifficulty: hx(b.td), extraData: lower(h.extra), size: hx(b.txs.reduce((n, t) => n + t.length, 540)),
      gasLimit: hx(h.gasLimit), gasUsed: hx(h.gasUsed), timestamp: hx(h.timestamp), baseFeePerGas: hx(h.baseFee), mixHash: lower(h.parentHash),
      transactions: full ? b.txs.map((raw, i) => this.rpcTx(decodeTx(raw), raw, b, i)) : b.txHashes ?? b.txs.map((r) => lower(keccak(r))), uncles: [],
    };
  }
  rpcTx(tx, raw, b, i) {
    return {
      hash: lower(keccak(raw)), nonce: hx(tx.nonce), blockHash: b ? b.hash : null, blockNumber: b ? hx(b.header.number) : null,
      transactionIndex: b ? hx(i) : null, from: lower(tx.from), to: tx.to ? lower(tx.to) : null, value: hx(tx.value), gas: hx(tx.gasLimit),
      gasPrice: hx(tx.gasPrice), input: lower(tx.data), type: '0x50', chainId: hx(tx.chainId),
      pqAlgorithm: C.ALGS[tx.alg].name, pqPublicKey: lower(tx.publicKey), pqSignatureBytes: hx(tx.signature.length),
    };
  }
  async blockArg(tag) {
    const c = this.chain;
    if (tag === undefined || tag === 'latest' || tag === 'pending' || tag === 'safe' || tag === 'finalized') return c.head;
    if (tag === 'earliest') return c.blockByNumber(0);
    if (isHash(tag)) return c.blocks.get(tag.toLowerCase()) ?? null;
    return c.blockByNumber(BigInt(tag));
  }
  async rpc(method, params = []) {
    const c = this.chain;
    switch (method) {
      case 'web3_clientVersion': return `pqai-node/${this.version}`;
      case 'net_version': return String(this.chain.chainId);
      case 'net_listening': return true;
      case 'net_peerCount': return hx(this.p2p ? this.p2p.peers.length : 0);
      case 'eth_chainId': return hx(this.chain.chainId);
      case 'eth_syncing': return false;
      case 'eth_mining': return !!this.miner;
      case 'eth_hashrate': return hx((await this.stats()).hashrate);
      case 'eth_blockNumber': return hx(c.head.header.number);
      case 'eth_gasPrice': return hx(C.BASE_FEE * 2n);
      case 'eth_maxPriorityFeePerGas': return hx(C.BASE_FEE);
      case 'eth_feeHistory': return { oldestBlock: hx(c.head.header.number), baseFeePerGas: [hx(C.BASE_FEE), hx(C.BASE_FEE)], gasUsedRatio: [0], reward: [[hx(C.BASE_FEE)]] };
      case 'eth_accounts': return [];
      case 'eth_getBalance': return hx((await c.account(params[0])).balance);
      case 'eth_getTransactionCount': {
        const a = await c.account(params[0]);
        if (params[1] === 'pending') { let n = a.nonce; const from = params[0].toLowerCase(); for (const e of c.mempool.values()) if (e.from === from && e.tx.nonce >= n) n = e.tx.nonce + 1n; return hx(n); }
        return hx(a.nonce);
      }
      case 'eth_getCode': return lower(await c.getCode(params[0]));
      case 'eth_getStorageAt': { const v = await c.getStorageAt(params[0], params[1]); return '0x' + Array.from(v, (x) => x.toString(16).padStart(2, '0')).join('').padStart(64, '0'); }
      case 'eth_call': {
        const r = await c.call(params[0] ?? {});
        if (r.exceptionError) { const e = new Error('execution reverted'); e.code = 3; e.data = lower(r.returnValue); throw e; }
        return lower(r.returnValue);
      }
      case 'eth_estimateGas': {
        const p = params[0] ?? {};
        const r = await c.call(p);
        if (r.exceptionError) { const e = new Error('execution reverted'); e.code = 3; e.data = lower(r.returnValue); throw e; }
        const data = p.data ?? p.input ?? '0x';
        const bytes = fromHex(data); let intrinsic = 21_000n; for (const x of bytes) intrinsic += x ? 16n : 4n;
        if (!p.to) intrinsic += 32_000n;
        return hx(((intrinsic + r.executionGasUsed) * 13n) / 10n);
      }
      case 'eth_getBlockByNumber': case 'eth_getBlockByHash': { const b = await this.blockArg(params[0]); return b ? this.rpcBlock(b, !!params[1]) : null; }
      case 'eth_getBlockTransactionCountByNumber': { const b = await this.blockArg(params[0]); return b ? hx(b.txs.length) : null; }
      case 'eth_getTransactionByHash': {
        const r = c.receipt(params[0]);
        if (r) return this.rpcTx(r.tx, r.raw, r.block, r.index);
        const p = c.mempool.get(params[0].toLowerCase());
        return p ? this.rpcTx(p.tx, p.raw, null, null) : null;
      }
      case 'eth_getTransactionReceipt': {
        const r = c.receipt(params[0]);
        if (!r) return null;
        let cum = 0n; for (let i = 0; i <= r.index; i++) cum += r.block.receipts[i].gasUsed;
        let logIndex = 0; for (let i = 0; i < r.index; i++) logIndex += r.block.receipts[i].logs.length;
        return {
          transactionHash: lower(keccak(r.raw)), transactionIndex: hx(r.index), blockHash: r.block.hash, blockNumber: hx(r.block.header.number),
          from: lower(r.tx.from), to: r.tx.to ? lower(r.tx.to) : null, cumulativeGasUsed: hx(cum), gasUsed: hx(r.receipt.gasUsed),
          effectiveGasPrice: hx(r.tx.gasPrice), contractAddress: r.receipt.contractAddress ? lower(r.receipt.contractAddress) : null,
          logs: r.receipt.logs.map((l, j) => this.rpcLog(l, r.block, r.index, lower(keccak(r.raw)), logIndex + j)), logsBloom: ZERO_BLOOM,
          status: hx(r.receipt.status), type: '0x50',
        };
      }
      case 'eth_getLogs': return this.getLogs(params[0] ?? {});
      case 'eth_sendRawTransaction': {
        // An Ethereum transaction carries a secp256k1 signature: this chain cannot accept one.
        const raw = fromHex(params[0]);
        try { return (await c.addTx(raw)).hash; } catch (e) {
          if (/malformed|unknown signature|too large|bad /.test(e.message)) {
            throw Object.assign(new Error('this network has no elliptic curves: transactions are signed with SLH-DSA (FIPS 205). Use pq_sendTransaction with a native envelope, see /docs'), { code: -32000 });
          }
          throw e;
        }
      }
      case 'eth_sendTransaction': case 'eth_sign': case 'personal_sign': case 'eth_signTypedData_v4':
        throw Object.assign(new Error('the node holds no keys; sign in your wallet with SLH-DSA'), { code: -32601 });
      // native namespace
      case 'pq_sendTransaction': return (await c.addTx(fromHex(params[0]))).hash;
      case 'pq_getAccount': { const a = await c.account(params[0]); return { balance: hx(a.balance), nonce: hx(a.nonce), keyCommit: a.keyCommit, rotated: !!a.keyCommit }; }
      case 'pq_getWork': { const w = await c.getWork(params[0]); return { sealHash: w.sealHash, target: w.target, number: hx(w.number), difficulty: hx(w.difficulty) }; }
      case 'pq_submitWork': return c.submitWork(params[0], params[1]);
      case 'pq_networkInfo': return this.stats();
      default: throw Object.assign(new Error(`method ${method} not supported`), { code: -32601 });
    }
  }
  rpcLog(l, b, txIndex, txHash, logIndex) {
    return { address: lower(l.address), topics: l.topics.map(lower), data: lower(l.data), blockNumber: hx(b.header.number), blockHash: b.hash,
      transactionHash: txHash, transactionIndex: hx(txIndex), logIndex: hx(logIndex), removed: false };
  }
  async getLogs(f) {
    const c = this.chain;
    let from = f.fromBlock && f.fromBlock !== 'latest' ? Number(BigInt(f.fromBlock)) : Number(c.head.header.number);
    let to = f.toBlock && f.toBlock !== 'latest' ? Number(BigInt(f.toBlock)) : Number(c.head.header.number);
    if (f.blockHash) { const b = c.blocks.get(f.blockHash.toLowerCase()); if (!b) return []; from = to = Number(b.header.number); }
    if (to - from > 10_000) throw Object.assign(new Error('range too large (max 10000 blocks)'), { code: -32005 });
    const addrs = f.address ? (Array.isArray(f.address) ? f.address : [f.address]).map((a) => a.toLowerCase()) : null;
    const out = [];
    for (let n = from; n <= to; n++) {
      const b = c.blockByNumber(n); if (!b) break;
      let li = 0;
      b.receipts.forEach((r, i) => r.logs.forEach((l) => {
        const idx = li++;
        if (addrs && !addrs.includes(lower(l.address))) return;
        if (f.topics && !f.topics.every((t, k) => t == null || (Array.isArray(t) ? t.map((x) => x.toLowerCase()).includes(lower(l.topics[k] ?? new Uint8Array())) : lower(l.topics[k] ?? new Uint8Array()) === t.toLowerCase()))) return;
        out.push(this.rpcLog(l, b, i, b.txHashes[i], idx));
      }));
    }
    return out;
  }

  // ---------- faucet ----------
  async faucet(address, ip) {
    if (!this.faucetKey) throw new Error('this node runs no faucet');
    if (!isAddr(address)) throw new Error('give a 0x address');
    const a = address.toLowerCase(), now = Date.now(), day = 12 * 3600_000;
    if (now - (this.faucetSeen.get(a) ?? 0) < day) throw new Error('this address already received test coins in the last 12 hours');
    if (this.limited('faucet:' + ip, 4, day)) throw new Error('too many requests from this connection, try again later');
    this.faucetSeen.set(a, now);
    const run = this.faucetQueue.then(async () => {
      const c = this.chain;
      const acc = await c.account(this.faucetAddr);
      let nonce = acc.nonce; for (const e of c.mempool.values()) if (e.from === this.faucetAddr && e.tx.nonce >= nonce) nonce = e.tx.nonce + 1n;
      const { raw } = signTx({ chainId: this.chain.chainId, nonce, to: fromHex(a), value: 25n * 10n ** 18n, gasPrice: 2n * C.BASE_FEE }, this.faucetKey);
      return (await c.addTx(raw)).hash;
    });
    this.faucetQueue = run.catch(() => {});
    try { return await run; } catch (e) { this.faucetSeen.delete(a); throw e; }
  }

  // ---------- HTTP ----------
  async handle(req, res, url, body) {
    const c = this.chain, p = url.pathname;
    const ip = (req.headers['fly-client-ip'] ?? req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').toString().split(',')[0].trim();
    const json = (code, o) => { res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'no-store' }); res.end(JSON.stringify(o, (k, v) => (typeof v === 'bigint' ? v.toString() : v))); };
    try {
      if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'GET,POST' }); return res.end(); }
      if ((p === '/rpc' || p === '/') && req.method === 'POST') {
        if (this.limited('rpc:' + ip, 600, 60_000)) return json(429, { jsonrpc: '2.0', id: null, error: { code: -32005, message: 'rate limited' } });
        let msg; try { msg = JSON.parse(body); } catch { return json(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); }
        const one = async (m) => {
          try { return { jsonrpc: '2.0', id: m.id ?? null, result: await this.rpc(m.method, m.params) }; } catch (e) { return { jsonrpc: '2.0', id: m.id ?? null, error: { code: e.code ?? -32000, message: e.message, ...(e.data ? { data: e.data } : {}) } }; }
        };
        return json(200, Array.isArray(msg) ? await Promise.all(msg.slice(0, 50).map(one)) : await one(msg));
      }
      if (p === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'access-control-allow-origin': '*' });
        res.write(`data: ${JSON.stringify({ type: 'hello', block: this.blockSummary(c.head) })}\n\n`);
        this.sse.add(res);
        const ka = setInterval(() => res.write(': ka\n\n'), 20_000);
        res.on('close', () => { clearInterval(ka); this.sse.delete(res); }); // req 'close' fires once the request body is read
        return;
      }
      if (p === '/health') return json(200, { ok: true, height: Number(c.head.header.number) });
      if (p === '/api/stats') return json(200, await this.stats());
      if (p === '/api/bridge') return json(200, this.guardian ? this.guardian.state() : { enabled: false });
      if (p === '/api/prize') { const w = url.searchParams.get('week'); return json(200, this.prize.week(w === null ? weekOf(Date.now() / 1000) : Number(w))); }
      if (p.startsWith('/api/prize/miner/')) { const a = p.slice(17); if (!isAddr(a)) return json(400, { error: 'bad address' }); return json(200, { address: checksumAddress(fromHex(a.toLowerCase())), link: this.prize.link(a) }); }
      if (p === '/api/blocks') {
        const before = url.searchParams.get('before'); const limit = Math.min(Number(url.searchParams.get('limit') ?? 20), 100);
        const top = before ? Number(before) - 1 : Number(c.head.header.number);
        const out = []; for (let n = top; n >= 0 && out.length < limit; n--) out.push(this.blockSummary(c.blockByNumber(n)));
        return json(200, out);
      }
      let m;
      if ((m = p.match(/^\/api\/block\/(0x[0-9a-fA-F]{64}|\d+)$/))) {
        const b = m[1].startsWith('0x') ? c.blocks.get(m[1].toLowerCase()) : c.blockByNumber(Number(m[1]));
        if (!b) return json(404, { error: 'unknown block' });
        const canonical = c.canonical[Number(b.header.number)] === b.hash;
        return json(200, { ...this.blockSummary(b), canonical, header: headerToJSON(b.header), totalDifficulty: b.td.toString(),
          extra: new TextDecoder().decode(b.header.extra), txs: b.txs.map((raw, i) => this.txJSON(decodeTx(raw), raw, { block: b, index: i, receipt: b.receipts[i] })) });
      }
      if ((m = p.match(/^\/api\/tx\/(0x[0-9a-fA-F]{64})$/))) {
        const r = c.receipt(m[1]);
        if (r) return json(200, { ...this.txJSON(r.tx, r.raw, r), confirmations: Number(c.head.header.number - r.block.header.number) + 1 });
        const pe = c.mempool.get(m[1].toLowerCase());
        if (pe) return json(200, this.txJSON(pe.tx, pe.raw, null));
        return json(404, { error: 'unknown transaction' });
      }
      if ((m = p.match(/^\/api\/address\/(0x[0-9a-fA-F]{40})$/))) {
        const a = m[1].toLowerCase(), acc = await c.account(a), code = await c.getCode(a);
        const hashes = (c.addrIndex.get(a) ?? []).slice(-50).reverse();
        const txs = hashes.map((h) => { const r = c.receipt(h); return r ? this.txJSON(r.tx, r.raw, r) : null; }).filter(Boolean);
        const pending = [...c.mempool.values()].filter((e) => e.from === a || (e.tx.to && lower(e.tx.to) === a)).map((e) => this.txJSON(e.tx, e.raw, null));
        return json(200, { address: checksumAddress(fromHex(a)), balance: acc.balance.toString(), nonce: Number(acc.nonce), keyCommit: acc.keyCommit,
          isContract: code.length > 0, codeSize: code.length, blocksMined: c.minerStats.get(a) ?? 0, txs, pending });
      }
      if (p === '/api/miners') {
        const rows = [...c.minerStats.entries()].filter(([, n]) => n > 0).sort((x, y) => y[1] - x[1]).slice(0, 50)
          .map(([a, n]) => ({ address: checksumAddress(fromHex(a)), blocks: n, active: this.workers.has(a) }));
        return json(200, rows);
      }
      if (p === '/api/txs') {
        const limit = Math.min(Number(url.searchParams.get('limit') ?? 20), 100), out = [];
        for (let n = Number(c.head.header.number); n >= 0 && out.length < limit && Number(c.head.header.number) - n < 20000; n--) {
          const b = c.blockByNumber(n);
          for (let i = b.txs.length - 1; i >= 0 && out.length < limit; i--) out.push(this.txJSON(decodeTx(b.txs[i]), b.txs[i], { block: b, index: i, receipt: b.receipts[i] }));
        }
        return json(200, out);
      }
      if (p === '/api/mempool') return json(200, c.pendingOrdered().slice(0, 100).map((e) => this.txJSON(e.tx, e.raw, null)));
      if (p === '/api/token') {
        // the coin on Robinhood Chain, set at launch with ./set-ca.sh (env TOKEN_CA / TOKEN_SYMBOL); null before
        const ca = process.env.TOKEN_CA;
        if (!ca || !isAddr(ca)) return json(200, null);
        return json(200, { address: checksumAddress(fromHex(ca.toLowerCase())), symbol: process.env.TOKEN_SYMBOL || 'UNSOLVABLE', chain: 'Robinhood Chain', chainId: 4663,
          links: { pons: `https://ponsfamily.com/launchpad/${ca}`, dexscreener: `https://dexscreener.com/robinhood/${ca}`, explorer: `https://robinhoodchain.blockscout.com/token/${ca}` } });
      }
      if (p === '/api/genesis') return json(200, this.genesis ?? null);
      if (p === '/api/work' && req.method === 'GET') {
        const miner = url.searchParams.get('miner');
        if (!isAddr(miner)) return json(400, { error: 'miner must be a 0x address' });
        if (this.limited('work:' + ip, 240, 60_000)) return json(429, { error: 'rate limited' });
        const mk = 'miners:' + ip, seen = (this.minersByIp ??= new Map()).get(mk) ?? new Map(), now = Date.now();
        for (const [m, t] of seen) if (now - t > 600_000) seen.delete(m);
        if (!seen.has(miner.toLowerCase()) && seen.size >= 16) return json(429, { error: 'too many reward addresses from one connection' });
        seen.set(miner.toLowerCase(), now); this.minersByIp.set(mk, seen);
        if (this.minersByIp.size > 20_000) this.minersByIp.clear();
        const w = await c.getWork(miner, 'browser');
        const hr = Number(url.searchParams.get('hashrate') ?? 0);
        this.workers.set(miner.toLowerCase(), { last: Date.now(), hashrate: Number.isFinite(hr) ? hr : 0 });
        return json(200, { sealHash: w.sealHash, target: w.target, number: Number(w.number), difficulty: w.difficulty.toString(), txCount: w.txCount });
      }
      if (p === '/api/work' && req.method === 'POST') {
        const { sealHash, nonce } = JSON.parse(body || '{}');
        if (!isHash(sealHash) || !/^(0x[0-9a-fA-F]{1,16}|\d{1,20})$/.test(String(nonce))) return json(400, { error: 'bad work' });
        const r = await c.submitWork(sealHash, nonce);
        return json(r.ok ? 200 : 409, r);
      }
      if (p === '/api/tx' && req.method === 'POST') {
        const { raw } = JSON.parse(body || '{}');
        if (this.limited('tx:' + ip, 60, 60_000)) return json(429, { error: 'rate limited' });
        try { return json(200, await c.addTx(fromHex(raw))); } catch (e) { return json(400, { error: e.message }); }
      }
      if (p === '/api/faucet' && req.method === 'POST') {
        const { address } = JSON.parse(body || '{}');
        try { return json(200, { hash: await this.faucet(address, ip), amount: '25' }); } catch (e) { return json(400, { error: e.message }); }
      }
      if (p.startsWith('/p2p/') && this.p2p) return this.p2p.handle(req, res, url, body, json);
      return false;
    } catch (e) {
      this.log('api error', p, e.message);
      return json(500, { error: e.message });
    }
  }
}
