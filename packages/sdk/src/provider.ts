/**
 * The injected wallet provider contract (EIP-1193-shaped). A wallet (e.g. the
 * ngchain browser extension) exposes an object matching NgProvider at
 * `window.ngchain`; dapps and the React kit talk to it only through request().
 */
export interface NgRequestArguments {
  method: NgMethod | string;
  params?: unknown;
}

export interface NgProviderEventMap {
  connect: { network: number };
  disconnect: { reason?: string };
  accountsChanged: string[];
  networkChanged: number;
}

export interface NgProvider {
  /** Identifies the ngchain wallet. */
  readonly isNgWallet?: boolean;
  /** EIP-1193-style request. */
  request<T = unknown>(args: NgRequestArguments): Promise<T>;
  on<K extends keyof NgProviderEventMap>(event: K, listener: (payload: NgProviderEventMap[K]) => void): void;
  removeListener<K extends keyof NgProviderEventMap>(
    event: K,
    listener: (payload: NgProviderEventMap[K]) => void,
  ): void;
}

/** The methods a wallet provider is expected to handle. */
export enum NgMethod {
  /** connect — prompts the user, returns the authorized address list. */
  RequestAccounts = 'ng_requestAccounts',
  /** currently authorized addresses (no prompt). */
  Accounts = 'ng_accounts',
  /** the active network id (0/1/2). */
  Network = 'ng_network',
  /** balance of an address {address}. */
  GetBalance = 'ng_getBalance',
  /** sign+send a transfer {to, value, extra?, fee?}. */
  SendTransfer = 'ng_sendTransfer',
  /** sign+send a contract call {contract, method, args?, value?}. */
  CallContract = 'ng_callContract',
  /** sign+send a deploy {module}. */
  Deploy = 'ng_deploy',
  /** sign an arbitrary message {message} → signature hex. */
  SignMessage = 'ng_signMessage',
  /** read-only passthrough to the node RPC {method, params}. */
  NodeRpc = 'ng_rpc',
}

declare global {
  interface Window {
    ngchain?: NgProvider;
  }
}

/** Resolve the injected provider in a browser, if a wallet is installed. */
export function getInjectedProvider(): NgProvider | undefined {
  return typeof window !== 'undefined' ? window.ngchain : undefined;
}
