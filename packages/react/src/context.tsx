/**
 * NgWalletProvider — unified connect context supporting BOTH the native ngchain
 * wallet (window.ngchain) and any EVM wallet (EIP-6963). An EVM wallet is linked
 * to its deterministic ngchain address (same secp256k1 key); when it can sign
 * raw hashes it transacts directly, otherwise the UI offers key import.
 *
 * `account` is always the ngchain address, whichever wallet is connected.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  NgClient,
  NgMethod,
  Network,
  getInjectedProvider,
  hexToBytes,
  EvmRawSignUnsupported,
  type NgProvider,
} from '@ngchain/sdk';
import { connectEvmWallet, type Eip6963ProviderDetail, type EvmLink } from './evm.js';

export type ConnectionType = 'native' | 'evm';

interface NativeConnection {
  type: 'native';
  provider: NgProvider;
  account: string;
}
interface EvmConnection {
  type: 'evm';
  link: EvmLink;
  account: string;
  client: NgClient;
  canSign: boolean; // wallet supports raw-hash signing
}
type Connection = NativeConnection | EvmConnection;

export interface NgWalletContextValue {
  /** native ngchain wallet detected? */
  hasWallet: boolean;
  /** discovered EVM wallets (EIP-6963). */
  evmWallets: Eip6963ProviderDetail[];
  connection?: Connection;
  connectionType?: ConnectionType;
  /** the active ngchain address (native or EVM-derived). */
  account?: string;
  /** the linked EVM address, when connected via an EVM wallet. */
  evmAddress?: string;
  network?: number;
  connecting: boolean;
  error?: string;

  connectNative: () => Promise<void>;
  connectEvm: (detail: Eip6963ProviderDetail) => Promise<void>;
  disconnect: () => void;

  getBalance: (address?: string) => Promise<{ total: string; mature: string; locked: string }>;
  sendTransfer: (to: string, valueBaseUnits: bigint, extraHex?: string) => Promise<string>;
  signMessage: (message: string) => Promise<string>;
}

const Ctx = createContext<NgWalletContextValue | null>(null);

export interface NgWalletProviderProps {
  children: ReactNode;
  /** node RPC url — required for the EVM path (submitting the signed tx). */
  rpcUrl?: string;
  network?: Network;
  autoConnect?: boolean;
}

export function NgWalletProvider({
  children,
  rpcUrl,
  network = Network.TESTNET,
  autoConnect = true,
}: NgWalletProviderProps): JSX.Element {
  const [native, setNative] = useState<NgProvider | undefined>(() => getInjectedProvider());
  const [evmWallets, setEvmWallets] = useState<Eip6963ProviderDetail[]>([]);
  const [connection, setConnection] = useState<Connection | undefined>();
  const [network_, setNetwork] = useState<number | undefined>(network);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const connRef = useRef(connection);
  connRef.current = connection;

  // discover wallets (native may inject late; EVM via EIP-6963)
  useEffect(() => {
    if (!native) {
      const onInit = () => setNative(getInjectedProvider());
      window.addEventListener('ngchain#initialized', onInit);
      const t = setTimeout(onInit, 300);
      return () => {
        window.removeEventListener('ngchain#initialized', onInit);
        clearTimeout(t);
      };
    }
  }, [native]);
  useEffect(() => {
    const found = new Map<string, Eip6963ProviderDetail>();
    const onA = (e: Event) => {
      const d = (e as CustomEvent<Eip6963ProviderDetail>).detail;
      if (d?.info?.uuid) {
        found.set(d.info.uuid, d);
        setEvmWallets([...found.values()]);
      }
    };
    window.addEventListener('eip6963:announceProvider', onA as EventListener);
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    return () => window.removeEventListener('eip6963:announceProvider', onA as EventListener);
  }, []);

  // restore an existing native session
  useEffect(() => {
    if (!native || !autoConnect) return;
    native
      .request<string[]>({ method: NgMethod.Accounts })
      .then((a) => {
        if (a?.[0]) setConnection({ type: 'native', provider: native, account: a[0] });
      })
      .catch(() => {});
    native.request<number>({ method: NgMethod.Network }).then(setNetwork).catch(() => {});
    const onAcc = (a: string[]) =>
      setConnection((c) => (c?.type === 'native' ? (a?.[0] ? { ...c, account: a[0] } : undefined) : c));
    native.on('accountsChanged', onAcc);
    native.on('networkChanged', setNetwork);
    return () => {
      native.removeListener('accountsChanged', onAcc);
      native.removeListener('networkChanged', setNetwork);
    };
  }, [native, autoConnect]);

  const connectNative = useCallback(async () => {
    if (!native) return setError('no ngchain wallet found');
    setConnecting(true);
    setError(undefined);
    try {
      const a = await native.request<string[]>({ method: NgMethod.RequestAccounts });
      if (a?.[0]) setConnection({ type: 'native', provider: native, account: a[0] });
      const n = await native.request<number>({ method: NgMethod.Network }).catch(() => undefined);
      if (n != null) setNetwork(n);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setConnecting(false);
    }
  }, [native]);

  const connectEvm = useCallback(
    async (detail: Eip6963ProviderDetail) => {
      setConnecting(true);
      setError(undefined);
      try {
        const link = await connectEvmWallet(detail.provider);
        if (!rpcUrl) throw new Error('rpcUrl is required on <NgWalletProvider> to transact via an EVM wallet');
        const client = NgClient.http(rpcUrl, network);
        // probe raw-sign capability once (a harmless throwaway digest)
        let canSign = true;
        try {
          await link.signer.signHash(new Uint8Array(32));
        } catch (e) {
          if (e instanceof EvmRawSignUnsupported) canSign = false;
        }
        setConnection({ type: 'evm', link, account: link.ngchainAddress, client, canSign });
        setNetwork(network);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setConnecting(false);
      }
    },
    [rpcUrl, network],
  );

  const disconnect = useCallback(() => {
    const c = connRef.current;
    if (c?.type === 'native') c.provider.request({ method: NgMethod.Accounts }).catch(() => {});
    setConnection(undefined);
  }, []);

  const getBalance = useCallback(async (address?: string) => {
    const c = connRef.current;
    const addr = address ?? c?.account;
    if (!addr) throw new Error('no address');
    if (c?.type === 'native')
      return c.provider.request<{ total: string; mature: string; locked: string }>({
        method: NgMethod.GetBalance,
        params: { address: addr },
      });
    if (c?.type === 'evm') {
      const b = await c.client.balance(addr);
      return { total: b.total.toString(), mature: b.mature.toString(), locked: b.locked.toString() };
    }
    throw new Error('not connected');
  }, []);

  const sendTransfer = useCallback(async (to: string, value: bigint, extraHex?: string) => {
    const c = connRef.current;
    if (!c) throw new Error('not connected');
    if (c.type === 'native')
      return c.provider.request<string>({
        method: NgMethod.SendTransfer,
        params: { to, value: value.toString(), extra: extraHex },
      });
    if (!c.canSign)
      throw new EvmRawSignUnsupported(); // UI should offer "import key into ngchain wallet"
    return c.client.transfer(c.link.signer, { to, value, extra: extraHex ? hexToBytes(extraHex) : undefined });
  }, []);

  const signMessage = useCallback(async (message: string) => {
    const c = connRef.current;
    if (!c) throw new Error('not connected');
    if (c.type === 'native') return c.provider.request<string>({ method: NgMethod.SignMessage, params: { message } });
    // EVM: personal_sign passthrough
    const { bytesToHex } = await import('@ngchain/sdk');
    const hex = '0x' + bytesToHex(new TextEncoder().encode(message));
    return c.link.provider.request({ method: 'personal_sign', params: [hex, c.link.evmAddress] }) as Promise<string>;
  }, []);

  const value = useMemo<NgWalletContextValue>(
    () => ({
      hasWallet: !!native,
      evmWallets,
      connection,
      connectionType: connection?.type,
      account: connection?.account,
      evmAddress: connection?.type === 'evm' ? connection.link.evmAddress : undefined,
      network: network_,
      connecting,
      error,
      connectNative,
      connectEvm,
      disconnect,
      getBalance,
      sendTransfer,
      signMessage,
    }),
    [native, evmWallets, connection, network_, connecting, error, connectNative, connectEvm, disconnect, getBalance, sendTransfer, signMessage],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useNgWallet(): NgWalletContextValue {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useNgWallet must be used within <NgWalletProvider>');
  return ctx;
}
