import { Envelope, SigScheme } from './constants.js';
import { concatBytes, hasRecovery } from './crypto.js';

/**
 * A signer over the ngchain content hash.
 *
 * secp256k1 signers return a compact-recoverable signature (btcec form:
 * [27+recid+4] ‖ r ‖ s for a compressed key), so the tx/commitment can carry
 * the self-contained recover envelope. Post-quantum signers have no key
 * recovery, so they must also expose `publicKey`: their signature travels in
 * the full envelope (0x01 ‖ scheme ‖ pubkey ‖ sig). Both an in-wallet KeyPair
 * (any scheme) and an external EVM wallet (EvmSigner, secp256k1) implement this.
 */
export interface Signer {
  readonly scheme: SigScheme;
  signHash(digest: Uint8Array): Uint8Array | Promise<Uint8Array>;
  /** Required for schemes without key recovery (PQ), to build the full envelope. */
  readonly publicKey?: Uint8Array;
}

/**
 * Sign `digest` and wrap it in the smallest valid envelope for the signer's
 * scheme: the recover envelope for secp256k1, or the full envelope (carrying
 * the public key) for the recovery-less post-quantum schemes.
 */
export async function buildEnvelope(signer: Signer, digest: Uint8Array): Promise<Uint8Array> {
  const sig = await signer.signHash(digest);
  if (hasRecovery(signer.scheme)) {
    // recover envelope: 0x03 ‖ scheme ‖ sig
    return concatBytes(new Uint8Array([Envelope.Recover, signer.scheme]), sig);
  }
  if (!signer.publicKey) {
    throw new Error(
      `scheme 0x${signer.scheme.toString(16)} has no key recovery; the signer must expose publicKey`,
    );
  }
  // full envelope: 0x01 ‖ scheme ‖ pubkey ‖ sig
  return concatBytes(new Uint8Array([Envelope.Full, signer.scheme]), signer.publicKey, sig);
}
