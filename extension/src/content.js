// Isolated world: relays requests from the page's provider (inpage.js) to the background, and the answers back.
window.addEventListener('message', (e) => {
  if (e.source !== window || e.data?.target !== 'unsolvable-content') return;
  const { id, method, params } = e.data;
  const answer = (r) => window.postMessage({ target: 'unsolvable-inpage', id, ...r }, location.origin);
  try {
    (globalThis.browser ?? chrome).runtime.sendMessage({ type: 'dapp', method, params }).then(
      (r) => answer(r ?? { error: { code: -32603, message: 'no answer' } }),
      () => answer({ error: { code: -32603, message: 'Unsolvable Wallet is not responding: reload the page' } }));
  } catch { answer({ error: { code: -32603, message: 'Unsolvable Wallet was updated: reload the page' } }); }
});
// Wallet events (the network was switched) go from the background to the page's provider.
(globalThis.browser ?? chrome).runtime.onMessage.addListener((m) => {
  if (m?.type === 'unsolvable-event') window.postMessage({ target: 'unsolvable-inpage', event: m.event, data: m.data }, location.origin);
});
