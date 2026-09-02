/** Convenience hooks over the NgWalletProvider context. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { baseUnitsToNg } from '@ngchain/sdk';
import { useNgWallet } from './context.js';

export function useAccount(): { address?: string; evmAddress?: string; via?: 'native' | 'evm'; isConnected: boolean } {
  const { account, evmAddress, connectionType } = useNgWallet();
  return { address: account, evmAddress, via: connectionType, isConnected: !!account };
}

export function useNetwork(): number | undefined {
  return useNgWallet().network;
}

export interface BalanceState {
  total: bigint;
  mature: bigint;
  locked: bigint;
  totalNg: string;
  loading: boolean;
  error?: string;
  refetch: () => void;
}

/** Live balance of an address (defaults to the connected account). */
export function useBalance(address?: string, pollMs = 8000): BalanceState {
  const { getBalance, account } = useNgWallet();
  const target = address ?? account;
  const [state, setState] = useState<Omit<BalanceState, 'refetch'>>({
    total: 0n,
    mature: 0n,
    locked: 0n,
    totalNg: '0',
    loading: false,
  });
  const timer = useRef<ReturnType<typeof setInterval>>();

  const fetchNow = useCallback(async () => {
    if (!target) return;
    setState((s) => ({ ...s, loading: true, error: undefined }));
    try {
      const r = await getBalance(target);
      const total = BigInt(r.total ?? '0');
      setState({ total, mature: BigInt(r.mature ?? '0'), locked: BigInt(r.locked ?? '0'), totalNg: baseUnitsToNg(total), loading: false });
    } catch (e) {
      setState((s) => ({ ...s, loading: false, error: (e as Error).message }));
    }
  }, [getBalance, target]);

  useEffect(() => {
    fetchNow();
    if (pollMs > 0) {
      timer.current = setInterval(fetchNow, pollMs);
      return () => clearInterval(timer.current);
    }
  }, [fetchNow, pollMs]);

  return { ...state, refetch: fetchNow };
}

/** A transfer sender: returns [send, { pending, txid, error }]. */
export function useSendTransfer(): [
  (to: string, valueBaseUnits: bigint, extraHex?: string) => Promise<string>,
  { pending: boolean; txid?: string; error?: string },
] {
  const { sendTransfer } = useNgWallet();
  const [pending, setPending] = useState(false);
  const [txid, setTxid] = useState<string>();
  const [error, setError] = useState<string>();

  const send = useCallback(
    async (to: string, value: bigint, extra?: string) => {
      setPending(true);
      setError(undefined);
      try {
        const id = await sendTransfer(to, value, extra);
        setTxid(id);
        return id;
      } catch (e) {
        setError((e as Error).message);
        throw e;
      } finally {
        setPending(false);
      }
    },
    [sendTransfer],
  );

  return [send, { pending, txid, error }];
}
