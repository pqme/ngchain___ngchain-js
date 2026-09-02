/**
 * Minimal JSON-RPC 2.0 client for an ngchain node (the ng_/net_/admin_ surface).
 * HTTP by default; pass a ws:// url for a persistent connection with
 * subscription support (ng_subscribe).
 */
export interface RpcError {
  code: number;
  message: string;
  data?: unknown;
}

export class RpcRequestError extends Error {
  constructor(readonly method: string, readonly error: RpcError) {
    super(`${method}: ${error.message}`);
    this.name = 'RpcRequestError';
  }
}

type Pending = { resolve: (v: unknown) => void; reject: (e: unknown) => void };

export class RpcClient {
  private id = 0;
  private ws?: WebSocket;
  private readonly pending = new Map<number, Pending>();
  private readonly subs = new Map<string, (payload: unknown) => void>();
  private connecting?: Promise<void>;

  constructor(readonly url: string) {}

  private nextId(): number {
    this.id = (this.id + 1) >>> 0;
    return this.id;
  }

  /** Invoke a JSON-RPC method; resolves the `result`, throws RpcRequestError on error. */
  async call<T = unknown>(method: string, params?: unknown): Promise<T> {
    const id = this.nextId();
    const body = { jsonrpc: '2.0', id, method, params: params ?? null };

    if (this.url.startsWith('ws')) {
      await this.ensureWs();
      return new Promise<T>((resolve, reject) => {
        this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
        this.ws!.send(JSON.stringify(body));
      });
    }

    const resp = await fetch(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await resp.json()) as { result?: T; error?: RpcError };
    if (json.error) throw new RpcRequestError(method, json.error);
    return json.result as T;
  }

  // ---- websocket / subscriptions ----

  private ensureWs(): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return Promise.resolve();
    if (this.connecting) return this.connecting;
    this.connecting = new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      ws.onopen = () => {
        this.connecting = undefined;
        resolve();
      };
      ws.onerror = (e) => {
        this.connecting = undefined;
        reject(e);
      };
      ws.onclose = () => {
        for (const [, p] of this.pending) p.reject(new Error('ws closed'));
        this.pending.clear();
        this.ws = undefined;
      };
      ws.onmessage = (ev) => this.onMessage(ev.data);
    });
    return this.connecting;
  }

  private onMessage(data: string): void {
    let msg: {
      id?: number;
      result?: unknown;
      error?: RpcError;
      method?: string;
      params?: { subscription?: string; result?: unknown };
    };
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    if (msg.id != null && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new RpcRequestError('subscription', msg.error));
      else p.resolve(msg.result);
      return;
    }
    // notification (subscription push)
    const subId = msg.params?.subscription;
    if (msg.method && subId && this.subs.has(subId)) {
      this.subs.get(subId)!(msg.params?.result);
    }
  }

  /** Subscribe to a topic (requires a ws:// url). Returns an unsubscribe fn. */
  async subscribe(topic: string, onEvent: (payload: unknown) => void, params?: unknown): Promise<() => Promise<void>> {
    await this.ensureWs();
    const subId = await this.call<string>('ng_subscribe', [topic, params]);
    this.subs.set(subId, onEvent);
    return async () => {
      this.subs.delete(subId);
      try {
        await this.call('ng_unsubscribe', [subId]);
      } catch {
        /* ignore */
      }
    };
  }

  close(): void {
    this.ws?.close();
  }
}
