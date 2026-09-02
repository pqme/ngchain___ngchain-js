/** EVM wallet discovery (EIP-6963) + connect/link to an ngchain identity. */
import { useEffect, useState } from 'react';
import { EvmSigner, linkEvmAccount, type Eip1193Provider } from '@ngchain/sdk';

export interface Eip6963ProviderInfo {
  uuid: string;
  name: string;
  icon: string;
  rdns: string;
}
export interface Eip6963ProviderDetail {
  info: Eip6963ProviderInfo;
  provider: Eip1193Provider;
}

/** Discover installed EVM wallets via EIP-6963 (MetaMask, Rabby, …). */
export function useEip6963Providers(): Eip6963ProviderDetail[] {
  const [list, setList] = useState<Eip6963ProviderDetail[]>([]);
  useEffect(() => {
    const found = new Map<string, Eip6963ProviderDetail>();
    const onAnnounce = (e: Event) => {
      const d = (e as CustomEvent<Eip6963ProviderDetail>).detail;
      if (d?.info?.uuid) {
        found.set(d.info.uuid, d);
        setList([...found.values()]);
      }
    };
    window.addEventListener('eip6963:announceProvider', onAnnounce as EventListener);
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    return () => window.removeEventListener('eip6963:announceProvider', onAnnounce as EventListener);
  }, []);
  return list;
}

export interface EvmLink {
  evmAddress: string;
  ngchainAddress: string;
  pubkey: Uint8Array;
  signer: EvmSigner;
  provider: Eip1193Provider;
}

/** Prompt an EVM wallet to connect, then derive+link its ngchain identity. */
export async function connectEvmWallet(provider: Eip1193Provider): Promise<EvmLink> {
  const accounts = (await provider.request({ method: 'eth_requestAccounts' })) as string[];
  const evmAddress = accounts?.[0];
  if (!evmAddress) throw new Error('no EVM account');
  const linked = await linkEvmAccount(provider, evmAddress);
  return {
    evmAddress,
    ngchainAddress: linked.ngchainAddress,
    pubkey: linked.pubkey,
    signer: new EvmSigner(provider, evmAddress, linked.pubkey),
    provider,
  };
}
