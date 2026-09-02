import type { SigScheme } from './constants.js';

/**
 * A signer over the ngchain content hash. It returns a compact-recoverable
 * secp256k1 signature (btcec form: [27+recid+4] ‖ r ‖ s for a compressed key)
 * so a tx/commitment can carry the self-contained recover envelope. Both an
 * in-wallet KeyPair and an external EVM wallet (EvmSigner) implement this.
 */
export interface Signer {
  readonly scheme: SigScheme;
  signHash(digest: Uint8Array): Uint8Array | Promise<Uint8Array>;
}
