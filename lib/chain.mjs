// The chain: state, blocks, mempool, block production (getWork / submitWork) and validation.
// Execution is the Ethereum Virtual Machine (ethereumjs, Shanghai rules) with every elliptic-curve
// precompile removed; transactions are authorised by SLH-DSA signatures checked before execution.
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { createVM, runTx } from '@ethereumjs/vm';
import { createEVM, EVMError } from '@ethereumjs/evm';
import { createCustomCommon, Mainnet, Hardfork } from '@ethereumjs/common';
import { MerkleStateManager } from '@ethereumjs/statemanager';
import { createLegacyTx } from '@ethereumjs/tx';
import { createBlock } from '@ethereumjs/block';
import { createAddressFromString, createAccount, setLengthLeft } from '@ethereumjs/util';
import { RLP } from '@ethereumjs/rlp';
import * as C from './config.mjs';
import {
  SLH, keccak, concat, toHex, fromHex, bigToBytes, bytesToBig, eqBytes, decodeTx, verifyTxSignature,
  keyCommit, deriveAddress, powHash, targetFor,
} from './pq.mjs';

const enc = new TextEncoder();
const ZERO32 = new Uint8Array(32);
const ZERO20 = new Uint8Array(20);
const addrObj = (b) => createAddressFromString(toHex(b));
const hexOf = (b) => toHex(b).toLowerCase();

// ---------- headers ----------
const HEADER_FIELDS = ['number', 'parentHash', 'timestamp', 'miner', 'stateRoot', 'txRoot', 'receiptRoot', 'gasUsed', 'gasLimit', 'baseFee', 'difficulty', 'extra'];
function sealList(h) {
  return [bigToBytes(h.number), h.parentHash, bigToBytes(h.timestamp), h.miner, h.stateRoot, h.txRoot, h.receiptRoot,
    bigToBytes(h.gasUsed), bigToBytes(h.gasLimit), bigToBytes(h.baseFee), bigToBytes(h.difficulty), h.extra];
}
export const sealHash = (h) => keccak(concat(enc.encode(C.DOMAIN_BLOCK), RLP.encode(sealList(h))));
export const blockHash = (h) => powHash(sealHash(h), h.nonce);
// aserti3-2d style fixed-point 2^x (Bitcoin Cash's integer approximation): exact and identical everywhere
export function nextDifficulty(parent, timestamp) {
  const dt = BigInt(timestamp) - parent.timestamp;
  const e = ((BigInt(C.BLOCK_TIME) - dt) * 65536n) / C.DIFF_HALF_LIFE; // exponent, 16.16 fixed point (truncated toward 0)
  const shifts = e >> 16n, frac = e - (shifts << 16n);                 // floor and remainder in [0, 65536)
  const factor = 65536n + ((195766423245049n * frac + 971821376n * frac * frac + 5127n * frac * frac * frac + (1n << 47n)) >> 48n);
  let d = (parent.difficulty * factor) >> 16n;
  d = shifts >= 0n ? d << shifts : d >> -shifts;
  return d < C.MIN_DIFFICULTY ? C.MIN_DIFFICULTY : d;
}
const txRootOf = (hashes) => keccak(RLP.encode(hashes));
function receiptList(r) {
  return [bigToBytes(BigInt(r.status)), bigToBytes(r.gasUsed), r.logs.map((l) => [l.address, l.topics, l.data])];
}
const receiptRootOf = (receipts) => keccak(RLP.encode(receipts.map(receiptList)));

// JSON-safe forms for disk and API
export function headerToJSON(h) {
  const o = {};
  for (const k of [...HEADER_FIELDS, 'nonce']) o[k] = typeof h[k] === 'bigint' ? '0x' + h[k].toString(16) : hexOf(h[k]);
  return o;
}
export function headerFromJSON(o) {
  const h = {};
  for (const k of [...HEADER_FIELDS, 'nonce']) {
    h[k] = ['number', 'timestamp', 'gasUsed', 'gasLimit', 'baseFee', 'difficulty', 'nonce'].includes(k) ? BigInt(o[k]) : fromHex(o[k]);
  }
  return h;
}

export class Chain extends EventEmitter {
  constructor({ dataDir, genesis, log = console.log }) {
    super();
    this.dataDir = dataDir; this.genesisSpec = genesis; this.log = log;
    // network parameters come from the genesis file; the testnet genesis carries none and keeps the defaults
    this.chainId = BigInt(genesis.chainId ?? C.CHAIN_ID);
    this.network = genesis.network ?? C.NETWORK;
    this.rewardSpec = genesis.reward ? { initial: BigInt(genesis.reward.initial), halving: BigInt(genesis.reward.halvingInterval) } : null;
    this.blocks = new Map();      // hash hex → { header, hash, txs: [raw], receipts, td }
    this.canonical = [];          // number → hash hex
    this.txIndex = new Map();     // tx hash hex → { block hash hex, index }
    this.addrIndex = new Map();   // address hex → [tx hash hex] (newest last)
    this.minerStats = new Map();  // address hex → blocks mined on the canonical chain
    this.mempool = new Map();     // tx hash hex → entry
    this.sigOk = new Set();       // tx hashes whose signature has already been verified
    this.candidates = new Map();  // seal hash hex → candidate block awaiting a nonce
    this.mempoolVersion = 0;
    this.txCount = 0;
    this._lock = Promise.resolve();
  }

  // Every state operation (import, block building, queries, mempool admission) runs one at a time:
  // the three state views share one trie and their roots are switched with setStateRoot.
  withLock(fn) {
    const run = this._lock.then(fn, fn);
    this._lock = run.catch(() => {});
    return run;
  }
  importBlock(blk, opts) { return this.withLock(() => this._importBlock(blk, opts)); }
  getWork(minerHex, extra) { return this.withLock(() => this._getWork(minerHex, extra)); }
  submitWork(sealHex, nonce) { return this.withLock(() => this._submitWork(sealHex, nonce)); }
  addTx(raw) { return this.withLock(() => this._addTx(raw)); }
  account(addrHex) { return this.withLock(() => this._account(addrHex)); }
  call(args) { return this.withLock(() => this._call(args)); }
  getStorageAt(addrHex, slotHex) { return this.withLock(async () => { const sm = await this.viewState('head'); return sm.getStorage(createAddressFromString(addrHex), setLengthLeft(fromHex(slotHex), 32)); }); }
  getCode(addrHex) { return this.withLock(async () => { const sm = await this.viewState('head'); return sm.getCode(createAddressFromString(addrHex)); }); }

  // ---------- setup ----------
  async makeVM(stateManager) {
    const customPrecompiles = [
      ...C.REMOVED_PRECOMPILES.map((address) => ({ address })),
      { address: C.PRECOMPILE_SLH_VERIFY, function: (input) => this.precompileVerify(input) },
      { address: C.PRECOMPILE_KEY_OF, function: (input) => this.precompileKeyOf(input) },
    ];
    const chain = this;
    const blockchain = {
      async getBlock(n) {
        // ancestry of the block being executed (a side branch sees its own past, not the canonical one)
        let b = chain.blocks.get(chain._ctxParent ?? chain.canonical[chain.canonical.length - 1]);
        while (b && b.header.number > BigInt(n)) b = chain.blocks.get(hexOf(b.header.parentHash));
        const hash = b && b.header.number === BigInt(n) ? fromHex(b.hash) : ZERO32;
        return { hash: () => hash };
      },
      async putBlock() {},
      shallowCopy() { return this; },
    };
    const evm = await createEVM({ common: this.common, stateManager, blockchain, customPrecompiles });
    return createVM({ common: this.common, stateManager, evm, blockchain });
  }

  async init() {
    this.common = createCustomCommon({ chainId: Number(this.chainId), name: 'pqai-' + this.network }, Mainnet, { hardfork: Hardfork.Shanghai });
    this.state = new MerkleStateManager({ common: this.common });
    this.vm = await this.makeVM(this.state);
    // builder and query views share the trie database with the main state, so any committed root
    // can be opened on them with setStateRoot
    this.builderState = new MerkleStateManager({ common: this.common, trie: this.state['_trie'].shallowCopy(false) });
    this.builderVM = await this.makeVM(this.builderState);
    this.queryState = new MerkleStateManager({ common: this.common, trie: this.state['_trie'].shallowCopy(false) });
    this.queryVM = await this.makeVM(this.queryState);

    // genesis
    const g = this.genesisSpec;
    await this.state.checkpoint();
    for (const [a, v] of Object.entries(g.alloc)) {
      // an entry is a balance, or { balance, code, storage } for a contract placed at genesis
      const spec = typeof v === 'object' ? v : { balance: v }, addr = createAddressFromString(a);
      await this.state.putAccount(addr, createAccount({ nonce: spec.code ? 1n : 0n, balance: BigInt(spec.balance ?? 0) }));
      if (spec.code) await this.state.putCode(addr, fromHex(spec.code));
      for (const [k, val] of Object.entries(spec.storage ?? {})) await this.state.putStorage(addr, setLengthLeft(fromHex(k), 32), setLengthLeft(fromHex(val), 32));
    }
    await this.state.commit();
    const header = {
      number: 0n, parentHash: ZERO32, timestamp: BigInt(g.timestamp), miner: ZERO20, stateRoot: await this.state.getStateRoot(),
      txRoot: txRootOf([]), receiptRoot: receiptRootOf([]), gasUsed: 0n, gasLimit: C.BLOCK_GAS_LIMIT, baseFee: C.BASE_FEE,
      difficulty: BigInt(g.difficulty), extra: enc.encode(g.extra), nonce: 0n,
    };
    const hash = hexOf(blockHash(header));
    if (g.hash && g.hash.toLowerCase() !== hash) throw new Error(`genesis mismatch: computed ${hash}, expected ${g.hash}`);
    const gb = { header, hash, txs: [], receipts: [], td: header.difficulty };
    this.blocks.set(hash, gb); this.canonical = [hash]; this.genesisHash = hash;

    // replay the stored chain (our own past validations: signatures not re-checked, everything else is)
    this.file = this.dataDir ? path.join(this.dataDir, 'blocks.jsonl') : null;
    if (this.file && fs.existsSync(this.file)) {
      const lines = fs.readFileSync(this.file, 'utf8').split('\n').filter(Boolean);
      let n = 0;
      for (const line of lines) {
        const o = JSON.parse(line);
        if (o.header.number === '0x0') continue;
        const blk = { header: headerFromJSON(o.header), txs: o.txs.map(fromHex) };
        const r = await this._importBlock(blk, { trusted: true, persist: false, quiet: true });
        if (!r.ok) { this.log('replay stopped at', o.header.number, r.error); break; }
        n++;
      }
      this.log(`replayed ${n} blocks, head #${this.head.header.number}`);
      this.rewriteFile();
    } else if (this.file) this.rewriteFile();
    return this;
  }

  get head() { return this.blocks.get(this.canonical[this.canonical.length - 1]); }
  // reward for sealing block `number`: constant on the testnet, halving every `halvingInterval` blocks on networks that set it
  blockReward(number) {
    if (!this.rewardSpec) return C.BLOCK_REWARD;
    const era = BigInt(number) / this.rewardSpec.halving;
    return era >= 64n ? 0n : this.rewardSpec.initial >> era;
  }
  blockByNumber(n) { const h = this.canonical[Number(n)]; return h ? this.blocks.get(h) : null; }

  rewriteFile() {
    if (!this.file) return;
    const lines = this.canonical.map((h) => { const b = this.blocks.get(h); return JSON.stringify({ header: headerToJSON(b.header), txs: b.txs.map(hexOf) }); });
    fs.writeFileSync(this.file + '.tmp', lines.join('\n') + '\n');
    fs.renameSync(this.file + '.tmp', this.file);
  }
  appendFile(b) {
    if (this.file) fs.appendFileSync(this.file, JSON.stringify({ header: headerToJSON(b.header), txs: b.txs.map(hexOf) }) + '\n');
  }

  // ---------- precompiles ----------
  precompileVerify(input) {
    if (input.gasLimit < C.SLH_VERIFY_GAS) return { returnValue: new Uint8Array(0), executionGasUsed: input.gasLimit, exceptionError: new EVMError(EVMError.errorMessages.OUT_OF_GAS) };
    const d = input.data, out = new Uint8Array(32);
    // input: publicKey (32) || message (32) || signature (17088); returns 32-byte 1 when valid, 0 otherwise
    if (d.length === 32 + 32 + 17088) {
      try { if (SLH.verify(d.subarray(64), d.subarray(32, 64), d.subarray(0, 32))) out[31] = 1; } catch { /* invalid → 0 */ }
    }
    return { returnValue: out, executionGasUsed: C.SLH_VERIFY_GAS };
  }
  async precompileKeyOf(input) {
    if (input.gasLimit < C.KEY_OF_GAS) return { returnValue: new Uint8Array(0), executionGasUsed: input.gasLimit, exceptionError: new EVMError(EVMError.errorMessages.OUT_OF_GAS) };
    // input: 32-byte ABI-encoded address; returns the key commitment the account answers to now
    // (zero when it still answers to the key its address was derived from)
    const a = input.data.length >= 32 ? input.data.subarray(12, 32) : ZERO20;
    const v = await input._EVM.stateManager.getStorage(createAddressFromString(C.KEY_REGISTRY), keccak(a));
    return { returnValue: setLengthLeft(v, 32), executionGasUsed: C.KEY_OF_GAS };
  }

  // ---------- accounts ----------
  async keyRecord(stateManager, from) {
    const v = await stateManager.getStorage(createAddressFromString(C.KEY_REGISTRY), keccak(from));
    return v.length && v.some((x) => x) ? setLengthLeft(v, 32) : null;
  }
  // The key that signs must be the account's current one: the key its address was derived from until
  // the first rotation, then the commitment recorded on-chain by the last rotation.
  async isAuthorised(stateManager, tx) {
    const rec = await this.keyRecord(stateManager, tx.from);
    if (!rec) return eqBytes(deriveAddress(tx.alg, tx.publicKey), tx.from);
    return eqBytes(keyCommit(tx.alg, tx.publicKey), rec);
  }
  async _account(addrHex) {
    const sm = await this.viewState('head');
    const a = await sm.getAccount(createAddressFromString(addrHex));
    const rec = await this.keyRecord(sm, fromHex(addrHex));
    return { balance: a?.balance ?? 0n, nonce: a?.nonce ?? 0n, codeHash: a ? hexOf(a.codeHash) : null, keyCommit: rec ? hexOf(rec) : null };
  }
  async viewState(view) {
    const root = view === 'head' ? this.head.header.stateRoot : view;
    if (!this._qroot || !eqBytes(this._qroot, root)) { await this.queryState.setStateRoot(root, true); this._qroot = root; }
    return this.queryState;
  }

  // ---------- execution ----------
  ethBlock(header) {
    return createBlock({ header: {
      number: header.number, coinbase: createAddressFromString(C.FEE_POT), timestamp: header.timestamp, gasLimit: header.gasLimit,
      baseFeePerGas: header.baseFee, mixHash: header.parentHash, difficulty: 0n,
    } }, { common: this.common, skipConsensusFormatValidation: true });
  }
  fakeTx(tx) {
    const t = createLegacyTx({ nonce: tx.nonce, gasPrice: tx.gasPrice, gasLimit: tx.gasLimit, to: tx.to ? toHex(tx.to) : undefined, value: tx.value, data: tx.data }, { common: this.common, freeze: false });
    const sender = addrObj(tx.from);
    t.getSenderAddress = () => sender; t.isSigned = () => true;
    return t;
  }
  // Applies one transaction to `vm`'s state. Throws when the transaction is not includable
  // (bad nonce, unauthorised key, balance too low…); a revert is a valid, included transaction.
  async applyTx(vm, ethBlock, header, tx, gasLeft) {
    const sm = vm.stateManager;
    if (tx.chainId !== this.chainId) throw new Error('wrong chain id');
    if (tx.gasPrice < C.MIN_GAS_PRICE) throw new Error('gas price under the base fee');
    if (!(await this.isAuthorised(sm, tx))) throw new Error('key not authorised for this account');
    const fromA = addrObj(tx.from);
    const acct = (await sm.getAccount(fromA)) ?? createAccount({ nonce: 0n, balance: 0n });
    if (acct.nonce !== tx.nonce) throw new Error(`nonce ${tx.nonce}, account at ${acct.nonce}`);
    const code = await sm.getCode(fromA);
    if (code.length) throw new Error('sender is a contract');
    const verifyFee = C.VERIFY_GAS * tx.gasPrice;
    const execGas = tx.kind === C.TX_KIND_ROTATE ? C.ROTATE_GAS : tx.gasLimit;
    if (C.VERIFY_GAS + execGas > gasLeft) throw new Error('block gas limit');
    if (acct.balance < verifyFee + tx.gasLimit * tx.gasPrice + tx.value) throw new Error('balance too low');

    // signature check fee: burned, charged whatever the outcome
    await sm.modifyAccountFields(fromA, { balance: acct.balance - verifyFee });

    if (tx.kind === C.TX_KIND_ROTATE) {
      if (tx.gasLimit < C.ROTATE_GAS) throw new Error('rotation needs gas limit ≥ ' + C.ROTATE_GAS);
      const a2 = await sm.getAccount(fromA);
      const fee = C.ROTATE_GAS * tx.gasPrice, tip = C.ROTATE_GAS * (tx.gasPrice - header.baseFee);
      await sm.modifyAccountFields(fromA, { balance: a2.balance - fee, nonce: a2.nonce + 1n });
      if (tip > 0n) await this.credit(sm, fromHex(C.FEE_POT), tip);
      const reg = createAddressFromString(C.KEY_REGISTRY);
      if (!(await sm.getAccount(reg))) await sm.putAccount(reg, createAccount({ nonce: 1n, balance: 0n }));
      await sm.putStorage(reg, keccak(tx.from), tx.newKey);
      return { status: 1, gasUsed: C.VERIFY_GAS + C.ROTATE_GAS, logs: [], contractAddress: null };
    }
    const r = await runTx(vm, { tx: this.fakeTx(tx), block: ethBlock, skipHardForkValidation: true, skipBlockGasLimitValidation: true });
    return {
      status: r.execResult.exceptionError ? 0 : 1,
      gasUsed: C.VERIFY_GAS + r.totalGasSpent,
      logs: (r.execResult.logs ?? []).map(([address, topics, data]) => ({ address, topics, data })),
      contractAddress: r.createdAddress ? fromHex(r.createdAddress.toString()) : null,
      error: r.execResult.exceptionError?.error,
    };
  }
  async credit(sm, addrBytes, amount) {
    const a = addrObj(addrBytes);
    const acc = await sm.getAccount(a);
    if (acc) await sm.modifyAccountFields(a, { balance: acc.balance + amount });
    else await sm.putAccount(a, createAccount({ nonce: 0n, balance: amount }));
  }

  // ---------- block import ----------
  // Validates `blk` ({ header, txs: [raw] }) against its parent and adds it; switches the canonical
  // chain when it brings more total difficulty. Returns { ok, hash, error }.
  async _importBlock(blk, { trusted = false, persist = true, quiet = false, fromPeer = null } = {}) {
    const h = blk.header;
    let hash;
    try { hash = hexOf(blockHash(h)); } catch (e) { return { ok: false, error: 'malformed header' }; }
    if (this.blocks.has(hash)) return { ok: true, hash, known: true };
    const parent = this.blocks.get(hexOf(h.parentHash));
    if (!parent) return { ok: false, error: 'unknown parent', hash };
    try {
      if (h.number !== parent.header.number + 1n) throw new Error('bad number');
      if (h.timestamp <= parent.header.timestamp) throw new Error('timestamp not after parent');
      if (!trusted && h.timestamp > BigInt(Math.floor(Date.now() / 1000) + C.MAX_FUTURE_SECONDS)) throw new Error('timestamp in the future');
      if (h.difficulty !== nextDifficulty(parent.header, h.timestamp)) throw new Error('bad difficulty');
      if (h.gasLimit !== C.BLOCK_GAS_LIMIT || h.baseFee !== C.BASE_FEE) throw new Error('bad gas limit or base fee');
      if (h.extra.length > C.MAX_EXTRA_BYTES || h.miner.length !== 20 || h.parentHash.length !== 32) throw new Error('bad field length');
      if (h.nonce < 0n || h.nonce >= 1n << 64n) throw new Error('bad nonce');
      if (BigInt(hash) > targetFor(h.difficulty)) throw new Error('proof of work does not meet the difficulty');
      const txHashes = blk.txs.map((r) => keccak(r));
      if (!eqBytes(txRootOf(txHashes), h.txRoot)) throw new Error('tx root mismatch');
      const decoded = blk.txs.map((r) => decodeTx(r));
      if (!trusted) {
        decoded.forEach((tx, i) => {
          const th = hexOf(txHashes[i]);
          if (!this.sigOk.has(th)) { if (!verifyTxSignature(tx)) throw new Error('invalid signature in tx ' + i); this.sigOk.add(th); }
        });
      }
      // execute on top of the parent state
      const isExtension = hexOf(h.parentHash) === this.canonical[this.canonical.length - 1];
      const sm = isExtension ? this.state : this.builderState;
      const vm = isExtension ? this.vm : this.builderVM;
      await sm.setStateRoot(parent.header.stateRoot, true);
      this._ctxParent = parent.hash;
      const receipts = await this.execute(vm, h, parent.header, decoded, txHashes);
      if (receipts.gasUsed !== h.gasUsed) throw new Error('gas used mismatch');
      if (!eqBytes(receiptRootOf(receipts.list), h.receiptRoot)) throw new Error('receipt root mismatch');
      const root = await sm.getStateRoot();
      if (!eqBytes(root, h.stateRoot)) throw new Error('state root mismatch');
      const b = { header: h, hash, txs: blk.txs, txHashes: txHashes.map(hexOf), receipts: receipts.list, td: parent.td + h.difficulty };
      this.blocks.set(hash, b);
      if (b.td > this.head.td) await this.setHead(b, { persist, quiet });
      else if (!isExtension) await this.state.setStateRoot(this.head.header.stateRoot, true);
      if (!quiet) this.emit('block-accepted', b, { fromPeer });
      return { ok: true, hash };
    } catch (e) {
      // leave the main state on the canonical head whatever happened
      try { await this.state.setStateRoot(this.head.header.stateRoot, true); } catch {}
      return { ok: false, error: e.message, hash };
    }
  }

  async execute(vm, h, parentHeader, txs, txHashes, { build = false } = {}) {
    const sm = vm.stateManager;
    await sm.checkpoint();
    try {
      // pay the parent's miner: block reward + the tips its block collected
      if (parentHeader.number >= 1n) {
        const potA = createAddressFromString(C.FEE_POT), pot = await sm.getAccount(potA);
        await this.credit(sm, parentHeader.miner, this.blockReward(parentHeader.number) + (pot?.balance ?? 0n));
        if (pot) await sm.deleteAccount(potA);
      }
      const ethBlock = this.ethBlock(h);
      const list = [], included = [], failed = [];
      let gasUsed = 0n;
      for (let i = 0; i < txs.length; i++) {
        if (build) await sm.checkpoint();
        try {
          const r = await this.applyTx(vm, ethBlock, h, txs[i], C.BLOCK_GAS_LIMIT - gasUsed);
          if (build) await sm.commit();
          gasUsed += r.gasUsed; list.push(r); included.push(i);
        } catch (e) {
          if (!build) throw new Error(`tx ${i} ${hexOf(txHashes[i])}: ${e.message}`);
          await sm.revert();
          failed.push([i, e.message]);
        }
      }
      await sm.commit();
      return { list, gasUsed, included, failed };
    } catch (e) {
      await sm.revert();
      throw e;
    }
  }

  async setHead(b, { persist = true, quiet = false } = {}) {
    const oldHead = this.head;
    // walk back from the new head to the canonical chain
    const branch = [];
    let cur = b;
    while (this.canonical[Number(cur.header.number)] !== cur.hash) {
      branch.unshift(cur);
      cur = this.blocks.get(hexOf(cur.header.parentHash));
    }
    const forkNum = Number(cur.header.number);
    const reorg = forkNum < Number(oldHead.header.number);
    if (reorg) {
      for (let n = this.canonical.length - 1; n > forkNum; n--) this.unindexBlock(this.blocks.get(this.canonical[n]));
      this.canonical.length = forkNum + 1;
    }
    for (const blk of branch) { this.canonical.push(blk.hash); this.indexBlock(blk); }
    await this.state.setStateRoot(b.header.stateRoot, true);
    this._qroot = null;
    this.candidates.clear();
    this._base = null;
    this.pruneMempool();
    if (persist) { if (reorg) this.rewriteFile(); else branch.forEach((x) => this.appendFile(x)); }
    if (reorg && !quiet) this.log(`reorg: ${oldHead.hash.slice(0, 10)} → ${b.hash.slice(0, 10)} at #${forkNum}`);
    if (!quiet) this.emit('head', b, { reorg });
  }
  indexBlock(b) {
    b.txHashes = b.txHashes ?? b.txs.map((r) => hexOf(keccak(r)));
    const minerHex = hexOf(b.header.miner);
    this.minerStats.set(minerHex, (this.minerStats.get(minerHex) ?? 0) + 1);
    this.txCount += b.txs.length;
    b.txHashes.forEach((th, i) => {
      this.txIndex.set(th, { block: b.hash, index: i });
      this.mempool.delete(th);
      const tx = decodeTx(b.txs[i]);
      for (const a of [tx.from, tx.to, b.receipts[i]?.contractAddress]) {
        if (!a) continue;
        const k = hexOf(a); const arr = this.addrIndex.get(k) ?? []; if (arr[arr.length - 1] !== th) arr.push(th); this.addrIndex.set(k, arr);
      }
    });
  }
  unindexBlock(b) {
    const minerHex = hexOf(b.header.miner);
    this.minerStats.set(minerHex, (this.minerStats.get(minerHex) ?? 1) - 1);
    this.txCount -= b.txs.length;
    b.txHashes.forEach((th, i) => {
      this.txIndex.delete(th);
      const tx = decodeTx(b.txs[i]);
      for (const a of [tx.from, tx.to, b.receipts[i]?.contractAddress]) {
        if (!a) continue;
        const arr = this.addrIndex.get(hexOf(a)); if (arr) this.addrIndex.set(hexOf(a), arr.filter((x) => x !== th));
      }
      // back to the mempool: it may be valid again on the new branch
      this.mempool.set(th, { raw: b.txs[i], tx, hash: th, from: hexOf(tx.from), addedAt: Date.now() });
    });
  }

  // ---------- mempool ----------
  async _addTx(raw) {
    const tx = decodeTx(raw);
    const th = hexOf(keccak(raw));
    if (this.txIndex.has(th) || this.mempool.has(th)) return { hash: th, known: true };
    if (tx.chainId !== this.chainId) throw new Error('wrong chain id');
    if (tx.gasPrice < C.MIN_GAS_PRICE) throw new Error('gas price under the base fee (' + C.MIN_GAS_PRICE + ' wei)');
    if (tx.kind === C.TX_KIND_CALL && (tx.gasLimit < 21_000n || tx.gasLimit > C.BLOCK_GAS_LIMIT - C.VERIFY_GAS)) throw new Error('gas limit out of range');
    if (tx.kind === C.TX_KIND_ROTATE && tx.gasLimit < C.ROTATE_GAS) throw new Error('rotation needs gas limit ≥ ' + C.ROTATE_GAS);
    if (tx.kind === C.TX_KIND_CALL) {
      let intrinsic = 21_000n; for (const x of tx.data) intrinsic += x ? 16n : 4n;
      if (!tx.to) { if (tx.data.length > 49_152) throw new Error('init code too large'); intrinsic += 32_000n + 2n * BigInt(Math.ceil(tx.data.length / 32)); }
      if (tx.gasLimit < intrinsic) throw new Error(`gas limit under the intrinsic cost (${intrinsic})`);
    }
    if (!this.sigOk.has(th)) { if (!verifyTxSignature(tx)) throw new Error('invalid signature'); this.sigOk.add(th); }
    const sm = await this.viewState('head');
    if (!(await this.isAuthorised(sm, tx))) throw new Error('this key is not the account\'s current key');
    const acct = await sm.getAccount(addrObj(tx.from));
    const nonce = acct?.nonce ?? 0n, balance = acct?.balance ?? 0n;
    if (tx.nonce < nonce) throw new Error(`nonce too low (account at ${nonce})`);
    if (tx.nonce > nonce + 16n) throw new Error('nonce too far ahead');
    if (balance < (C.VERIFY_GAS + tx.gasLimit) * tx.gasPrice + tx.value) throw new Error('balance too low for value + max fee');
    const from = hexOf(tx.from);
    for (const [k, e] of this.mempool) {
      if (e.from === from && e.tx.nonce === tx.nonce) {
        if (tx.gasPrice <= e.tx.gasPrice) throw new Error('a transaction with this nonce is already pending');
        this.mempool.delete(k);
      }
    }
    if (this.mempool.size >= 5000) throw new Error('mempool full');
    this.mempool.set(th, { raw, tx, hash: th, from, addedAt: Date.now() });
    this.mempoolVersion++;
    this.emit('tx', th, raw);
    return { hash: th };
  }
  pruneMempool() {
    const now = Date.now();
    for (const [k, e] of this.mempool) if (this.txIndex.has(k) || now - e.addedAt > 3600_000) this.mempool.delete(k);
    this.mempoolVersion++;
  }
  pendingOrdered() {
    // by sender, nonce ascending; senders by best gas price
    const bySender = new Map();
    for (const e of this.mempool.values()) { const a = bySender.get(e.from) ?? []; a.push(e); bySender.set(e.from, a); }
    const groups = [...bySender.values()].map((a) => a.sort((x, y) => (x.tx.nonce < y.tx.nonce ? -1 : 1)));
    groups.sort((a, b) => (b[0].tx.gasPrice > a[0].tx.gasPrice ? 1 : -1));
    return groups.flat();
  }

  // ---------- block production ----------
  // One execution per head (and per mempool change, at most every 3 s): the state root does not
  // depend on the miner, so each miner only gets its own header (miner, extra) and seal hash.
  async buildBase() {
    const parent = this.head;
    const now = BigInt(Math.floor(Date.now() / 1000));
    const timestamp = now > parent.header.timestamp ? now : parent.header.timestamp + 1n;
    const h = {
      number: parent.header.number + 1n, parentHash: fromHex(parent.hash), timestamp, miner: ZERO20,
      stateRoot: ZERO32, txRoot: ZERO32, receiptRoot: ZERO32, gasUsed: 0n, gasLimit: C.BLOCK_GAS_LIMIT,
      baseFee: C.BASE_FEE, difficulty: nextDifficulty(parent.header, timestamp), extra: new Uint8Array(0), nonce: 0n,
    };
    const pending = this.pendingOrdered().slice(0, 400);
    await this.builderState.setStateRoot(parent.header.stateRoot, true);
    this._ctxParent = parent.hash;
    const r = await this.execute(this.builderVM, h, parent.header, pending.map((e) => e.tx), pending.map((e) => fromHex(e.hash)), { build: true });
    // drop what can never be included as is (bad key, balance, intrinsic gas); keep nonce gaps and overflow
    for (const [i, msg] of r.failed) if (!/^nonce|block gas limit/.test(msg)) { this.mempool.delete(pending[i].hash); this.mempoolVersion++; }
    const raws = r.included.map((i) => pending[i].raw);
    h.txRoot = txRootOf(raws.map((x) => keccak(x)));
    h.receiptRoot = receiptRootOf(r.list);
    h.gasUsed = r.gasUsed;
    h.stateRoot = await this.builderState.getStateRoot();
    this._base = { header: h, txs: raws, parent: parent.hash, mempoolVersion: this.mempoolVersion, builtAt: Date.now() };
    return this._base;
  }
  async _getWork(minerHex, extra = '') {
    const miner = fromHex(minerHex.toLowerCase());
    if (miner.length !== 20) throw new Error('miner must be a 20-byte address');
    let base = this._base;
    const age = base ? Date.now() - base.builtAt : Infinity;
    if (!base || base.parent !== this.head.hash || age > 10_000 || (base.mempoolVersion !== this.mempoolVersion && (base.txs.length === 0 || age > 3000))) {
      base = await this.buildBase();
    }
    const header = { ...base.header, miner, extra: enc.encode(extra).slice(0, C.MAX_EXTRA_BYTES) };
    const seal = hexOf(sealHash(header));
    if (!this.candidates.has(seal)) {
      this.candidates.set(seal, { header, txs: base.txs, seal, parent: base.parent });
      if (this.candidates.size > 5000) this.candidates.delete(this.candidates.keys().next().value);
    }
    return { sealHash: seal, target: '0x' + targetFor(header.difficulty).toString(16).padStart(64, '0'), difficulty: header.difficulty, number: header.number, txCount: base.txs.length };
  }
  async _submitWork(sealHex, nonce) {
    const cand = this.candidates.get(sealHex.toLowerCase());
    if (!cand) return { ok: false, error: 'unknown or stale work' };
    const header = { ...cand.header, nonce: BigInt(nonce) };
    const r = await this._importBlock({ header, txs: cand.txs });
    if (r.ok && !r.known) this.log(`#${header.number} ${r.hash.slice(0, 12)} by ${hexOf(header.miner).slice(0, 10)} (${cand.txs.length} tx)`);
    return r;
  }

  // ---------- reads ----------
  receipt(txHashHex) {
    const loc = this.txIndex.get(txHashHex.toLowerCase());
    if (!loc) return null;
    const b = this.blocks.get(loc.block);
    return { block: b, index: loc.index, receipt: b.receipts[loc.index], tx: decodeTx(b.txs[loc.index]), raw: b.txs[loc.index] };
  }
  async _call({ from, to, data, value, gas }) {
    const sm = await this.viewState('head');
    await sm.checkpoint();
    this._ctxParent = this.head.hash;
    try {
      const h = this.head.header;
      const r = await this.queryVM.evm.runCall({
        caller: createAddressFromString(from ?? '0x0000000000000000000000000000000000000000'),
        origin: createAddressFromString(from ?? '0x0000000000000000000000000000000000000000'),
        to: to ? createAddressFromString(to) : undefined, data: data ? fromHex(data) : new Uint8Array(0),
        value: value ? BigInt(value) : 0n, gasLimit: gas ? BigInt(gas) : C.BLOCK_GAS_LIMIT,
        block: this.ethBlock({ ...h, number: h.number + 1n, timestamp: h.timestamp + 1n, parentHash: fromHex(this.head.hash) }),
        skipBalance: true,
      });
      return r.execResult;
    } finally { await sm.revert(); }
  }
}
