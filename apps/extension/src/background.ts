/**
 * Background service worker: the wallet's trusted core. Holds the keyring,
 * talks to the node over RPC (@ngchain/sdk), and mediates every dapp request —
 * routing connect/sign/send through a user-approval popup. Page code never
 * touches keys.
 */
import { NgClient, Network, hexToBytes, bytesToHex, baseUnitsToNg } from '@ngchain/sdk';
import { Keyring } from './keyring.js';

const keyring = new Keyring();
void keyring.restoreSession();

interface Settings {
  rpcUrl: string;
  network: Network;
}
const DEFAULT_SETTINGS: Settings = { rpcUrl: 'http://92.112.124.43:52521', network: Network.TESTNET };

async function getSettings(): Promise<Settings> {
  const { settings } = await chrome.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...(settings ?? {}) };
}
async function client(): Promise<NgClient> {
  const s = await getSettings();
  return NgClient.http(s.rpcUrl, s.network);
}

// ---- connected dapp origins ----
async function connections(): Promise<Record<string, string[]>> {
  const { connections } = await chrome.storage.local.get('connections');
  return connections ?? {};
}
async function setConnection(origin: string, addrs: string[]): Promise<void> {
  const c = await connections();
  c[origin] = addrs;
  await chrome.storage.local.set({ connections: c });
}

// ---- pending approvals ----
interface Pending {
  id: string;
  kind: 'connect' | 'tx' | 'sign';
  origin: string;
  summary: unknown;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}
const pending = new Map<string, Pending>();

function newPending<T>(kind: Pending['kind'], origin: string, summary: unknown): Promise<T> {
  const id = crypto.randomUUID();
  const p = new Promise<T>((resolve, reject) => {
    pending.set(id, { id, kind, origin, summary, resolve: resolve as (v: unknown) => void, reject });
  });
  void chrome.windows.create({
    url: chrome.runtime.getURL(`popup.html#approve?id=${id}`),
    type: 'popup',
    width: 380,
    height: 600,
  });
  return p;
}

// ---- dapp request handling (from content script) ----
async function handleDapp(origin: string, method: string, params: Record<string, unknown> = {}): Promise<unknown> {
  const conn = await connections();
  const authorized = conn[origin] ?? [];

  switch (method) {
    case 'ng_requestAccounts': {
      if (authorized.length) return authorized;
      return newPending('connect', origin, { accounts: keyring.addresses() });
    }
    case 'ng_accounts':
      return authorized;
    case 'ng_network':
      return (await getSettings()).network;
    case 'ng_getBalance': {
      const c = await client();
      const b = await c.balance(String(params.address));
      return { total: b.total.toString(), mature: b.mature.toString(), locked: b.locked.toString() };
    }
    case 'ng_rpc': {
      // read-only passthrough; block state-changing methods
      const m = String(params.method);
      if (/send|submit|admin_|deploy|gen/i.test(m)) throw new Error('method not allowed via ng_rpc');
      return (await client()).rpc.call(m, params.params);
    }
    case 'ng_sendTransfer':
    case 'ng_callContract':
    case 'ng_deploy':
      if (!authorized.length) throw new Error('not connected — call ng_requestAccounts first');
      return newPending('tx', origin, { method, params, from: authorized[0] });
    case 'ng_signMessage':
      if (!authorized.length) throw new Error('not connected');
      return newPending('sign', origin, { message: String(params.message), from: authorized[0] });
    default:
      throw new Error(`unsupported method ${method}`);
  }
}

// ---- executing an approved request ----
async function execApproved(p: Pending): Promise<unknown> {
  const c = await client();
  if (p.kind === 'connect') {
    const addrs = keyring.addresses().slice(0, 1);
    await setConnection(p.origin, addrs);
    broadcast('accountsChanged', addrs);
    return addrs;
  }
  if (p.kind === 'sign') {
    const s = p.summary as { message: string; from: string };
    const key = keyring.getKey(s.from);
    if (!key) throw new Error('locked or unknown account');
    const { hash256, concatBytes } = await import('@ngchain/sdk');
    const digest = hash256(concatBytes(new TextEncoder().encode('\x19ngchain signed message:\n'), new TextEncoder().encode(s.message)));
    return bytesToHex(key.signHash(digest));
  }
  // kind === 'tx'
  const s = p.summary as { method: string; params: Record<string, unknown>; from: string };
  const key = keyring.getKey(s.from);
  if (!key) throw new Error('locked or unknown account');
  if (s.method === 'ng_sendTransfer') {
    return c.transfer(key, {
      to: String(s.params.to),
      value: BigInt(String(s.params.value ?? '0')),
      extra: s.params.extra ? hexToBytes(String(s.params.extra)) : undefined,
    });
  }
  if (s.method === 'ng_callContract') {
    return c.callContract(key, {
      contract: String(s.params.contract),
      method: String(s.params.method),
      args: s.params.args ? hexToBytes(String(s.params.args)) : undefined,
      value: s.params.value ? BigInt(String(s.params.value)) : 0n,
    });
  }
  if (s.method === 'ng_deploy') {
    return c.deployContract(key, hexToBytes(String(s.params.module)));
  }
  throw new Error('unknown tx method');
}

// ---- popup (privileged UI) commands ----
async function handlePopup(action: string, args: Record<string, unknown>): Promise<unknown> {
  switch (action) {
    case 'getState':
      return {
        hasVault: await keyring.hasVault(),
        unlocked: keyring.isUnlocked,
        accounts: keyring.addresses(),
        settings: await getSettings(),
        pending: [...pending.values()].map((p) => ({ id: p.id, kind: p.kind, origin: p.origin, summary: p.summary })),
      };
    case 'create':
      return keyring.create(String(args.password), args.scheme as number | undefined);
    case 'import':
      return keyring.importPrivateKey(String(args.password), hexToBytes(String(args.privateKey)));
    case 'importSeed':
      return keyring.importSeed(String(args.password), Number(args.scheme), hexToBytes(String(args.seed)));
    case 'unlock':
      await keyring.unlock(String(args.password));
      return true;
    case 'lock':
      await keyring.lock();
      return true;
    case 'addAccount':
      return keyring.addAccount(String(args.password), args.scheme as number | undefined);
    case 'export':
      return keyring.exportSecret(String(args.address));
    case 'setSettings':
      await chrome.storage.local.set({ settings: { ...(await getSettings()), ...(args.settings as object) } });
      return true;
    case 'balance': {
      const b = await (await client()).balance(String(args.address));
      return { total: b.total.toString(), mature: b.mature.toString(), locked: b.locked.toString() };
    }
    case 'balanceNg': {
      const b = await (await client()).balance(String(args.address));
      return { total: baseUnitsToNg(b.total), mature: baseUnitsToNg(b.mature) };
    }
    case 'send': {
      const key = keyring.getKey(String(args.from));
      if (!key) throw new Error('locked or unknown account');
      return (await client()).transfer(key, { to: String(args.to), value: BigInt(String(args.value)) });
    }
    case 'approve': {
      const p = pending.get(String(args.id));
      if (!p) throw new Error('no such request');
      pending.delete(p.id);
      try {
        p.resolve(await execApproved(p));
      } catch (e) {
        p.reject(e as Error);
      }
      return true;
    }
    case 'reject': {
      const p = pending.get(String(args.id));
      if (p) {
        pending.delete(p.id);
        p.reject(new Error('user rejected'));
      }
      return true;
    }
    default:
      throw new Error(`unknown popup action ${action}`);
  }
}

// ---- event broadcast to connected pages ----
function broadcast(event: string, payload: unknown): void {
  chrome.tabs.query({}, (tabs) => {
    for (const t of tabs) if (t.id != null) chrome.tabs.sendMessage(t.id, { __ngchain_event: true, event, payload }).catch(() => {});
  });
}

// ---- message router ----
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (msg?.type === 'dapp') {
        const origin = sender.origin ?? new URL(sender.url ?? 'null:').origin;
        sendResponse({ ok: true, result: await handleDapp(origin, msg.method, msg.params) });
      } else if (msg?.type === 'popup') {
        sendResponse({ ok: true, result: await handlePopup(msg.action, msg.args ?? {}) });
      }
    } catch (e) {
      sendResponse({ ok: false, error: (e as Error).message });
    }
  })();
  return true; // async
});
