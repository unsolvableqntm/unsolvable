// Isolated world: relays requests from the page's provider (inpage.js) to the background, and the answers back.
window.addEventListener('message', (e) => {
  if (e.source !== window || e.data?.target !== 'unsolvable-content') return;
  const { id, method, params } = e.data;
  const answer = (r) => window.postMessage({ target: 'unsolvable-inpage', id, ...r }, location.origin);
  try {
    chrome.runtime.sendMessage({ type: 'dapp', method, params }, (r) => {
      if (chrome.runtime.lastError) return answer({ error: { code: -32603, message: 'Unsolvable Wallet is not responding: reload the page' } });
      answer(r ?? { error: { code: -32603, message: 'no answer' } });
    });
  } catch { answer({ error: { code: -32603, message: 'Unsolvable Wallet was updated: reload the page' } }); }
});
