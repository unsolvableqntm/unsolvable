// Page world: an EIP-1193 provider, announced with EIP-6963 so dapps list it next to other wallets.
// It is exposed as window.unsolvable, and as window.ethereum only when no other wallet already took that name.
(() => {
  if (window.unsolvable) return;
  const ICON = '__ICON__';
  const listeners = {};
  let n = 0;
  const waiting = new Map();
  let chain = '0x641'; // replaced by the wallet's answer as soon as the page loads
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.data?.target !== 'unsolvable-inpage') return;
    if (e.data.event === 'chainChanged') { if (e.data.data !== chain) { chain = e.data.data; emit('chainChanged', chain); } return; }
    const w = waiting.get(e.data.id); if (!w) return;
    waiting.delete(e.data.id);
    if (e.data.error) { const x = new Error(e.data.error.message); x.code = e.data.error.code; w.reject(x); } else w.resolve(e.data.result);
  });
  const emit = (ev, data) => (listeners[ev] || []).slice().forEach((f) => { try { f(data); } catch {} });
  const provider = {
    isUnsolvable: true,
    isMetaMask: false,
    get chainId() { return chain; },
    request({ method, params } = {}) {
      if (typeof method !== 'string') return Promise.reject(Object.assign(new Error('method must be a string'), { code: -32600 }));
      const id = ++n + ':' + Math.random().toString(36).slice(2);
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        window.postMessage({ target: 'unsolvable-content', id, method, params }, location.origin);
      }).then((r) => {
        if (method === 'eth_requestAccounts') emit('accountsChanged', r);
        if (method === 'wallet_revokePermissions') emit('accountsChanged', []);
        return r;
      });
    },
    on(ev, f) { (listeners[ev] = listeners[ev] || []).push(f); return provider; },
    removeListener(ev, f) { listeners[ev] = (listeners[ev] || []).filter((x) => x !== f); return provider; },
    // legacy helpers some dapps still call
    enable() { return provider.request({ method: 'eth_requestAccounts' }); },
    send(a, b) { return typeof a === 'string' ? provider.request({ method: a, params: b }) : provider.request(a); },
  };
  provider.off = provider.removeListener;
  Object.freeze(provider);
  Object.defineProperty(window, 'unsolvable', { value: provider, configurable: false, writable: false });
  if (!window.ethereum) { try { Object.defineProperty(window, 'ethereum', { value: provider, configurable: true, writable: true }); } catch {} }
  const info = Object.freeze({ uuid: crypto.randomUUID(), name: 'Unsolvable Wallet', icon: ICON, rdns: 'com.unsolvablequantum.wallet' });
  const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider }) }));
  window.addEventListener('eip6963:requestProvider', announce);
  announce();
  provider.request({ method: 'eth_chainId' }).then((c) => { chain = c; }, () => {}).finally(() => emit('connect', { chainId: chain }));
})();
