/**
 * Injected provider (runs in the PAGE world). Exposes window.ngchain matching
 * the NgProvider contract. Every request is postMessage'd to the content script
 * (isolated world), which forwards it to the background; keys never enter here.
 */
type Listener = (payload: unknown) => void;

const pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
const listeners = new Map<string, Set<Listener>>();

window.addEventListener('message', (ev: MessageEvent) => {
  if (ev.source !== window) return;
  const d = ev.data;
  if (d?.__ngchain_res && pending.has(d.id)) {
    const p = pending.get(d.id)!;
    pending.delete(d.id);
    if (d.ok) p.resolve(d.result);
    else p.reject(new Error(d.error ?? 'request failed'));
  } else if (d?.__ngchain_event) {
    listeners.get(d.event)?.forEach((fn) => fn(d.payload));
  }
});

const provider = {
  isNgWallet: true as const,
  request<T = unknown>({ method, params }: { method: string; params?: unknown }): Promise<T> {
    const id = crypto.randomUUID();
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      window.postMessage({ __ngchain_req: true, id, method, params }, '*');
    });
  },
  on(event: string, fn: Listener): void {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event)!.add(fn);
  },
  removeListener(event: string, fn: Listener): void {
    listeners.get(event)?.delete(fn);
  },
};

Object.defineProperty(window, 'ngchain', { value: provider, configurable: false, writable: false });
window.dispatchEvent(new Event('ngchain#initialized'));
