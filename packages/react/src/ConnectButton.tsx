/**
 * ConnectButton — a multi-wallet connect control. The modal lists the native
 * ngchain wallet AND any EVM wallet (EIP-6963); picking an EVM wallet links it
 * to its deterministic ngchain address, so users can migrate straight from
 * MetaMask/WalletConnect. When connected it shows the short ngchain address.
 */
import { useState, type CSSProperties } from 'react';
import { useNgWallet } from './context.js';
import type { Eip6963ProviderDetail } from './evm.js';

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export interface ConnectButtonProps {
  label?: string;
  installUrl?: string;
  className?: string;
  style?: CSSProperties;
}

const s: Record<string, CSSProperties> = {
  btn: { font: '600 14px system-ui,sans-serif', padding: '10px 16px', borderRadius: 10, border: 'none', background: '#c6ff3a', color: '#0b0d10', cursor: 'pointer' },
  ghost: { font: '600 13px system-ui,sans-serif', padding: '8px 12px', borderRadius: 10, border: '1px solid #2a3038', background: '#12151a', color: '#e6e8ea', cursor: 'pointer' },
  overlay: { position: 'fixed', inset: 0, background: 'rgba(0,0,0,.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999 },
  modal: { width: 340, background: '#0f1216', border: '1px solid #1c2127', borderRadius: 16, padding: 20, color: '#e6e8ea', font: '14px/1.5 system-ui,sans-serif' },
  wallet: { display: 'flex', alignItems: 'center', gap: 12, width: '100%', padding: '12px 14px', margin: '6px 0', borderRadius: 12, border: '1px solid #2a3038', background: '#12151a', color: '#e6e8ea', cursor: 'pointer', textAlign: 'left', font: '600 14px system-ui,sans-serif' },
  icon: { width: 26, height: 26, borderRadius: 7 },
  muted: { color: '#9aa4af', fontSize: 12 },
};

export function ConnectButton({ label = 'Connect Wallet', installUrl = 'https://ngchain.org/wallet', className, style }: ConnectButtonProps): JSX.Element {
  const { hasWallet, evmWallets, account, evmAddress, connectionType, connecting, error, connectNative, connectEvm, disconnect, network } = useNgWallet();
  const [open, setOpen] = useState(false);

  if (account) {
    const via = connectionType === 'evm' ? ` · via ${short(evmAddress ?? '')}` : '';
    return (
      <button
        className={className}
        style={{ ...s.ghost, ...style }}
        onClick={disconnect}
        title={`${account}\nnetwork ${['ZERONET', 'TESTNET', 'MAINNET'][network ?? -1] ?? '?'}${via}\n(click to disconnect)`}
      >
        ● {short(account)}{connectionType === 'evm' ? ' (EVM)' : ''}
      </button>
    );
  }

  const pick = async (fn: () => Promise<void>) => {
    await fn();
    setOpen(false);
  };

  return (
    <>
      <button className={className} style={{ ...s.btn, ...style }} onClick={() => setOpen(true)} disabled={connecting}>
        {connecting ? 'Connecting…' : label}
      </button>
      {open && (
        <div style={s.overlay} onClick={() => setOpen(false)}>
          <div style={s.modal} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ margin: '0 0 6px' }}>Connect a wallet</h3>
            <p style={s.muted}>Native ngchain wallet, or migrate from an EVM wallet (same key → your ngchain address).</p>

            {hasWallet ? (
              <button style={s.wallet} onClick={() => pick(connectNative)}>
                <span style={{ ...s.icon, background: '#c6ff3a' }} />
                ngchain Wallet
              </button>
            ) : (
              <a href={installUrl} target="_blank" rel="noreferrer" style={{ textDecoration: 'none' }}>
                <button style={s.wallet}>
                  <span style={{ ...s.icon, background: '#2a3038' }} />
                  Install ngchain Wallet ↗
                </button>
              </a>
            )}

            {evmWallets.length > 0 && <div style={{ ...s.muted, margin: '12px 0 2px' }}>EVM wallets (migrate)</div>}
            {evmWallets.map((w: Eip6963ProviderDetail) => (
              <button key={w.info.uuid} style={s.wallet} onClick={() => pick(() => connectEvm(w))}>
                <img src={w.info.icon} alt="" style={s.icon} />
                {w.info.name}
              </button>
            ))}

            {error && <div style={{ color: '#ff6b6b', fontSize: 12, marginTop: 10 }}>{error}</div>}
            <button style={{ ...s.ghost, width: '100%', marginTop: 12 }} onClick={() => setOpen(false)}>Close</button>
          </div>
        </div>
      )}
    </>
  );
}
