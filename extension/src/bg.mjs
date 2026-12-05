// Unsolvable Wallet, background service worker. Holds the encrypted vault, signs with SLH-DSA (FIPS 205) and
// answers dapps through an EIP-1193 provider. Keys never leave the extension: the seed is stored encrypted
// (PBKDF2-SHA256 600k + AES-256-GCM) in X.storage.local, and the unlocked seed only lives in
// X.storage.session (memory, extension pages only) until the auto-lock.
import * as K from '../../web/src/core.mjs';
const X = globalThis.browser ?? globalThis.chrome; // Firefox exposes browser.*, Chrome chrome.*

// The two public networks. A wallet made before mainnet support stays on the testnet it was using.
const NETS = {
  mainnet: { id: 'mainnet', name: 'Unsolvable mainnet', rpc: 'https://unsolvable-mainnet.fly.dev', backup: 'https://unsolvable-mainnet-2.fly.dev', chainId: 1601, coin: 'UNSOLVABLE', faucet: false },
  testnet: { id: 'testnet', name: 'Unsolvable testnet', rpc: 'https://unsolvablequantum.com', chainId: 1600, coin: 'TEST', faucet: true },
};
const DEFAULT_NET = NETS.mainnet;
const hexOf = (n) => '0x' + Number(n.chainId).toString(16);
const GAS_PRICE = K.CONFIG.BASE_FEE * 2n;
const LOCK_MS = 30 * 60_000;
const READS = new Set(['eth_blockNumber', 'eth_call', 'eth_estimateGas', 'eth_gasPrice', 'eth_getBalance', 'eth_getBlockByHash', 'eth_getBlockByNumber',
  'eth_getCode', 'eth_getLogs', 'eth_getStorageAt', 'eth_getTransactionByHash', 'eth_getTransactionCount', 'eth_getTransactionReceipt', 'eth_feeHistory',
  'eth_maxPriorityFeePerGas', 'eth_syncing', 'net_version', 'net_listening', 'web3_clientVersion', 'eth_sendRawTransaction', 'pq_getAccount', 'pq_networkInfo']);

const err = (code, message) => Object.assign(new Error(message), { code });
const local = {
  get: async (k) => (await X.storage.local.get(k))[k],
  set: (o) => X.storage.local.set(o),
  del: (k) => X.storage.local.remove(k),
};
async function network() {
  const n = await local.get('network');
  if (!n) return DEFAULT_NET;
  if (NETS[n.id]) return NETS[n.id];
  if (!n.id && n.rpc === NETS.testnet.rpc) return NETS.testnet; // saved by version 0.1
  const chainId = n.chainId ?? 1600;
  return { id: 'custom', name: n.name ?? 'Custom node', rpc: n.rpc, chainId, coin: chainId === 1601 ? 'UNSOLVABLE' : 'TEST', faucet: false };
}
// tries the network's node, then its backup when the first one cannot be reached
async function reach(path, init) {
  const net = await network(), bases = [net.rpc, net.backup].filter(Boolean).map((b) => b.replace(/\/$/, ''));
  let e;
  for (const b of bases) { try { const r = await fetch(b + path, init); if (r.status >= 500 && b !== bases.at(-1)) continue; return r; } catch (x) { e = x; } }
  throw e ?? err(-32603, 'the network is not reachable');
}
async function rpc(method, params = []) {
  const j = await (await reach('/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }) })).json();
  if (j.error) throw err(j.error.code ?? -32603, j.error.message);
  return j.result;
}
async function api(path, body) {
  const r = await reach('/api' + path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw err(-32000, j.error || r.statusText);
  return j;
}
// tells every open page that the chain changed (EIP-1193 chainChanged)
async function announceChain() {
  const hex = hexOf(await network());
  for (const t of await X.tabs.query({}).catch(() => [])) { try { X.tabs.sendMessage(t.id, { type: 'unsolvable-event', event: 'chainChanged', data: hex })?.catch?.(() => {}); } catch {} }
}
async function useNet(net) { await local.set({ network: net.id === 'custom' ? net : { id: net.id } }); await announceChain(); return network(); }

// ---------- vault and session ----------
let cache = null; // { hex, key }
const keyOf = (seedHex) => { if (cache?.hex !== seedHex) cache = { hex: seedHex, key: K.keygen(K.fromHex(seedHex)) }; return cache.key; };
async function unlocked() {
  const s = (await X.storage.session.get('unlocked')).unlocked;
  if (!s || s.until < Date.now()) { if (s) await lock(); return null; }
  await X.storage.session.set({ unlocked: { ...s, until: Date.now() + LOCK_MS } });
  return keyOf(s.seed);
}
async function openWith(seed) { await X.storage.session.set({ unlocked: { seed: K.toHex(seed), until: Date.now() + LOCK_MS } }); }
async function lock() { cache = null; await X.storage.session.remove(['unlocked', 'draft', 'rotateNext']); }
async function unlock(password) {
  const v = await local.get('vault'); if (!v) throw err(4100, 'no wallet yet');
  const seed = await K.decryptSeed(v.box, password); await openWith(seed); return keyOf(K.toHex(seed));
}
async function vault() {
  let v = await local.get('vault'); const next = await local.get('vaultNext');
  if (v && next) { // a key rotation was signed: switch to the new key once the chain records it
    try { const a = await rpc('pq_getAccount', [v.address]); if (a.keyCommit && a.keyCommit.toLowerCase() === next.commit) { v = { address: v.address, box: next.box }; await local.set({ vault: v }); await local.del('vaultNext'); await lock(); } } catch {}
  }
  return v;
}

// ---------- transactions ----------
async function submit(key, address, fields) {
  const nonce = BigInt(await rpc('eth_getTransactionCount', [address, 'pending']));
  const { raw } = K.signTx({ gasPrice: GAS_PRICE, ...fields, chainId: BigInt((await network()).chainId), nonce, from: K.fromHex(address.toLowerCase()) }, key);
  const r = await api('/tx', { raw: K.toHex(raw) });
  return r.hash;
}
async function txFromDapp(p, address) {
  if (p.from && p.from.toLowerCase() !== address.toLowerCase()) throw err(4100, 'the transaction is not from the connected account');
  if (p.to != null && !/^0x[0-9a-fA-F]{40}$/.test(p.to)) throw err(-32602, 'bad "to" address');
  const value = p.value ? BigInt(p.value) : 0n, data = p.data || p.input || '0x';
  let gasLimit = p.gas || p.gasLimit ? BigInt(p.gas || p.gasLimit) : null;
  if (!gasLimit) {
    const est = BigInt(await rpc('eth_estimateGas', [{ from: address, to: p.to ?? undefined, value: '0x' + value.toString(16), data }]));
    gasLimit = data === '0x' ? est : (est * 12n) / 10n;
  }
  return { to: p.to ? K.fromHex(p.to.toLowerCase()) : null, value, data: K.fromHex(data), gasLimit };
}
const maxFee = (gasLimit) => (gasLimit + K.CONFIG.VERIFY_GAS) * GAS_PRICE;
function personalDigest(msgHex) {
  const msg = /^0x([0-9a-fA-F]{2})*$/.test(msgHex) ? K.fromHex(msgHex) : new TextEncoder().encode(msgHex);
  return K.keccak(K.concat(new TextEncoder().encode('\x19Ethereum Signed Message:\n' + msg.length), msg));
}

// ---------- approvals (connect, send, sign) ----------
const pending = new Map(); let seq = 0;
async function ask(kind, origin, payload) {
  const id = String(++seq) + '-' + Date.now();
  const p = new Promise((resolve, reject) => pending.set(id, { kind, origin, payload, resolve, reject }));
  const win = await X.windows.create({ url: X.runtime.getURL('approve.html#' + id), type: 'popup', width: 380, height: 640, focused: true });
  pending.get(id).win = win.id;
  return p;
}
X.windows.onRemoved.addListener((wid) => { for (const [id, a] of pending) if (a.win === wid) { pending.delete(id); a.reject(err(4001, 'the user rejected the request')); } });

async function dapp(origin, method, params = []) {
  const v = await vault(); const connected = (await local.get('connected')) ?? {};
  const isOn = v && connected[origin], net = await network();
  switch (method) {
    case 'eth_chainId': return hexOf(net);
    case 'net_version': return String(net.chainId);
    case 'eth_accounts': return isOn ? [v.address] : [];
    case 'eth_requestAccounts': {
      if (!v) { X.action.openPopup?.().catch(() => {}); throw err(4100, 'create a wallet in Unsolvable Wallet first'); }
      if (isOn) return [v.address];
      await ask('connect', origin, { address: v.address });
      await local.set({ connected: { ...connected, [origin]: { at: Date.now() } } });
      return [v.address];
    }
    case 'wallet_getPermissions': return isOn ? [{ parentCapability: 'eth_accounts', invoker: origin }] : [];
    case 'wallet_requestPermissions': await dapp(origin, 'eth_requestAccounts'); return [{ parentCapability: 'eth_accounts', invoker: origin }];
    case 'wallet_revokePermissions': { delete connected[origin]; await local.set({ connected }); return null; }
    case 'wallet_switchEthereumChain': case 'wallet_addEthereumChain': {
      const want = String(params[0]?.chainId ?? '').toLowerCase();
      if (want === hexOf(net)) return null;
      const to = Object.values(NETS).find((n) => hexOf(n) === want);
      if (!to) throw err(4902, 'Unsolvable Wallet only signs for the Unsolvable mainnet (chain 1601) and testnet (chain 1600)');
      await useNet(to); return null;
    }
    case 'eth_sendTransaction': {
      if (!isOn) throw err(4100, 'connect first (eth_requestAccounts)');
      const fields = await txFromDapp(params[0] ?? {}, v.address);
      return ask('send', origin, { address: v.address, to: params[0].to ?? null, value: fields.value.toString(), data: params[0].data || params[0].input || '0x', gasLimit: fields.gasLimit.toString(), maxFee: maxFee(fields.gasLimit).toString(), fields });
    }
    case 'personal_sign': case 'unsolvable_signMessage': {
      if (!isOn) throw err(4100, 'connect first (eth_requestAccounts)');
      const msg = method === 'personal_sign' ? params[0] : params[0];
      return ask('sign', origin, { address: v.address, message: msg });
    }
    case 'unsolvable_getPublicKey': {
      if (!isOn) throw err(4100, 'connect first (eth_requestAccounts)');
      const k = await unlocked(); if (!k) throw err(4100, 'unlock Unsolvable Wallet first');
      return { alg: 'SLH-DSA-SHAKE-128f', publicKey: K.toHex(k.publicKey), keyCommit: K.toHex(K.keyCommit(k.alg, k.publicKey)) };
    }
    case 'eth_sign': case 'eth_signTypedData': case 'eth_signTypedData_v3': case 'eth_signTypedData_v4':
      throw err(4200, 'this network has no elliptic curves, so there is no ECDSA signature to give. Use personal_sign (returns an SLH-DSA signature, verifiable on chain at 0x…0f01)');
    default:
      if (READS.has(method)) return rpc(method, params);
      throw err(4200, `method ${method} is not supported`);
  }
}

async function decide(id, ok, password) {
  const a = pending.get(id); if (!a) throw err(4001, 'this request has expired');
  if (!ok) { pending.delete(id); a.reject(err(4001, 'the user rejected the request')); return { done: true }; }
  let result = null;
  if (a.kind === 'send' || a.kind === 'sign') {
    let key = await unlocked(); if (!key) key = await unlock(password ?? '');
    const v = await vault();
    if (a.kind === 'send') result = await submit(key, v.address, a.payload.fields);
    else result = K.toHex(K.SLH.sign(personalDigest(a.payload.message), key.secretKey));
  }
  pending.delete(id); a.resolve(result);
  return { done: true, result };
}

// ---------- popup ----------
async function ui(m) {
  switch (m.op) {
    case 'state': {
      const v = await vault(), k = v && (await unlocked()), net = await network();
      return { hasVault: !!v, address: v?.address ?? null, unlocked: !!k, network: net, nets: Object.values(NETS), chainId: net.chainId, rotating: !!(await local.get('vaultNext')) };
    }
    case 'create': {
      const k = K.keygen(); await X.storage.session.set({ draft: K.toHex(k.seed) });
      return { recovery: K.seedToRecovery(k.seed), address: K.checksumAddress(K.deriveAddress(k.alg, k.publicKey)) };
    }
    case 'finishCreate': {
      const draft = (await X.storage.session.get('draft')).draft; if (!draft) throw err(-32000, 'start again');
      if ((m.password ?? '').length < 8) throw err(-32602, 'use at least 8 characters');
      const seed = K.fromHex(draft), k = keyOf(draft), address = K.checksumAddress(K.deriveAddress(k.alg, k.publicKey));
      await local.set({ vault: { address, box: await K.encryptSeed(seed, m.password) } });
      await X.storage.session.remove('draft'); await openWith(seed); return { address };
    }
    case 'restore': {
      if ((m.password ?? '').length < 8) throw err(-32602, 'use at least 8 characters');
      const seed = K.recoveryToSeed(m.recovery), k = K.keygen(seed);
      let address = K.checksumAddress(K.deriveAddress(k.alg, k.publicKey));
      if (m.address) {
        if (!/^0x[0-9a-fA-F]{40}$/.test(m.address)) throw err(-32602, 'address must be 0x + 40 hex characters');
        const acc = await rpc('pq_getAccount', [m.address]);
        if ((acc.keyCommit ?? '').toLowerCase() !== K.toHex(K.keyCommit(k.alg, k.publicKey)).toLowerCase()) throw err(-32602, 'this key is not the current key of that address');
        address = K.checksumAddress(K.fromHex(m.address.toLowerCase()));
      }
      await local.set({ vault: { address, box: await K.encryptSeed(seed, m.password) } }); await local.del('vaultNext');
      await openWith(seed); return { address };
    }
    case 'unlock': await unlock(m.password ?? ''); return { ok: true };
    case 'lock': await lock(); return { ok: true };
    case 'forget': await lock(); await local.del(['vault', 'vaultNext', 'connected']); return { ok: true };
    case 'account': { const v = await vault(); return api('/address/' + v.address); }
    case 'faucet': { const v = await vault(); return api('/faucet', { address: v.address }); }
    case 'send': {
      const v = await vault(), key = await unlocked(); if (!key) throw err(4100, 'locked');
      if (!/^0x[0-9a-fA-F]{40}$/.test(m.to ?? '')) throw err(-32602, 'enter a 0x address');
      const t0 = Date.now(); const hash = await submit(key, v.address, { to: K.fromHex(m.to.toLowerCase()), value: K.parseUnits(m.amount), gasLimit: 21000n });
      return { hash, ms: Date.now() - t0 };
    }
    case 'tx': return api('/tx/' + m.hash).catch(() => null);
    case 'rotateStart': {
      if (!(await unlocked())) throw err(4100, 'locked');
      const next = K.keygen(); await X.storage.session.set({ rotateNext: K.toHex(next.seed) });
      return { recovery: K.seedToRecovery(next.seed) };
    }
    case 'rotateConfirm': {
      const v = await vault(); await K.decryptSeed(v.box, m.password ?? ''); // checks the password
      const nh = (await X.storage.session.get('rotateNext')).rotateNext; if (!nh) throw err(-32000, 'start again');
      const key = await unlocked(); if (!key) throw err(4100, 'locked');
      const next = keyOf(nh), commit = K.keyCommit(next.alg, next.publicKey); cache = null;
      const hash = await submit(key, v.address, { kind: K.CONFIG.TX_KIND_ROTATE, newKey: commit, gasLimit: K.CONFIG.ROTATE_GAS, value: 0n });
      await local.set({ vaultNext: { commit: K.toHex(commit).toLowerCase(), box: await K.encryptSeed(K.fromHex(nh), m.password), hash } });
      return { hash };
    }
    case 'connected': return (await local.get('connected')) ?? {};
    case 'disconnect': { const c = (await local.get('connected')) ?? {}; delete c[m.origin]; await local.set({ connected: c }); return c; }
    case 'setNetwork': {
      if (m.id && NETS[m.id]) return useNet(NETS[m.id]);
      const url = String(m.rpc ?? '').trim().replace(/\/$/, '');
      if (!/^https?:\/\/[^\s/]+$/.test(url)) throw err(-32602, 'enter a node address like https://node.example.com');
      const preset = Object.values(NETS).find((n) => n.rpc === url || n.backup === url);
      if (preset) return useNet(preset);
      const r = await (await fetch(url + '/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }) })).json();
      const chainId = parseInt(r.result, 16);
      if (chainId !== 1600 && chainId !== 1601) throw err(-32602, `that node answers chain ${r.result}, not the Unsolvable mainnet (0x641) or testnet (0x640)`);
      return useNet({ id: 'custom', rpc: url, name: 'Custom node', chainId });
    }
    case 'approval': { const a = pending.get(m.id); if (!a) throw err(4001, 'this request has expired'); const k = await unlocked(); return { kind: a.kind, origin: a.origin, payload: { ...a.payload, fields: undefined }, unlocked: !!k, network: await network() }; }
    case 'decide': return decide(m.id, m.ok, m.password);
    default: throw err(4200, 'unknown op');
  }
}

X.runtime.onMessage.addListener((m, sender, reply) => {
  const own = sender.id === X.runtime.id && (sender.url ?? '').startsWith(X.runtime.getURL('')); // popup and approval pages
  let job;
  const origin = sender.origin ?? (sender.url ? new URL(sender.url).origin : null);
  if (m?.type === 'dapp' && !own && sender.tab && origin && /^https?:/.test(origin)) job = dapp(origin, String(m.method), Array.isArray(m.params) ? m.params : m.params == null ? [] : [m.params]);
  else if (m?.type === 'ui' && own) job = ui(m);
  else return false;
  job.then((result) => reply({ result }), (e) => reply({ error: { code: e.code ?? -32603, message: e.message } }));
  return true;
});
