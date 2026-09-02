/**
 * Content script (ISOLATED world). Injects the page provider and bridges
 * messages between the page (window.postMessage) and the background worker
 * (chrome.runtime), plus relays wallet events to the page.
 */
// inject the in-page provider
const s = document.createElement('script');
s.src = chrome.runtime.getURL('inpage.js');
s.onload = () => s.remove();
(document.head || document.documentElement).appendChild(s);

// page → background → page
window.addEventListener('message', async (ev: MessageEvent) => {
  if (ev.source !== window || !ev.data?.__ngchain_req) return;
  const { id, method, params } = ev.data;
  try {
    const res = await chrome.runtime.sendMessage({ type: 'dapp', method, params });
    window.postMessage({ __ngchain_res: true, id, ok: res?.ok, result: res?.result, error: res?.error }, '*');
  } catch (e) {
    window.postMessage({ __ngchain_res: true, id, ok: false, error: String((e as Error).message ?? e) }, '*');
  }
});

// background events → page
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.__ngchain_event) {
    window.postMessage({ __ngchain_event: true, event: msg.event, payload: msg.payload }, '*');
  }
});
