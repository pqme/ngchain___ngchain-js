/** ngchain protocol constants — mirror of ngtypes (Go). */

/** Network selector (the header/tx Network byte). */
export enum Network {
  ZERONET = 0,
  TESTNET = 1,
  MAINNET = 2,
}

/** Transaction verb. */
export enum TxType {
  Invalid = 0,
  Generate = 1,
  Transact = 2,
  Deploy = 3,
}

/**
 * Signature scheme tag. Partitioned: classical 0x00–0x0F, post-quantum 0x10+.
 * The SDK implements secp256k1 (classical, key-recoverable) and the post-quantum
 * ML-DSA-44 and SLH-DSA-128s natively, all keyed from a 32-byte seed exactly as
 * ngcore does. FN-DSA-512 (Falcon) is declared for completeness but is not
 * derivable in pure JS — its keygen does not match go-fn-dsa (needs a wasm signer).
 */
export enum SigScheme {
  Secp256k1 = 0x01,
  Secp256r1 = 0x02, // contract-only (never a tx-signing scheme)
  FNDSA512 = 0x10, // post-quantum, not supported in pure JS
  MLDSA44 = 0x11, // post-quantum, native
  SLHDSA128 = 0x12, // post-quantum, native
}

/** Signature envelope forms (the first byte of Tx.Sign / Commitment.Sign). */
export enum Envelope {
  Full = 0x01, // 0x01 ‖ scheme ‖ pubkey ‖ sig
  Compact = 0x02, // 0x02 ‖ scheme ‖ From(32) ‖ sig
  Recover = 0x03, // 0x03 ‖ scheme ‖ sig (secp256k1 only)
}

/** Address preimage domain-separation byte: blake3(0x01 ‖ scheme ‖ pubkey). */
export const ADDRESS_VERSION = 0x01;
export const ADDRESS_SIZE = 32;
export const HASH_SIZE = 32;

/** Minimum reveal-nonce (salt) length: 16 bytes = 128 bits. */
export const MIN_SALT_SIZE = 16;
/** Reveal window: a reveal is valid at [commitHeight+1, commitHeight+W]. */
export const COMMIT_WINDOW = 3;

/** 1 NG = 10^18 base units (pico-... internally: 18 decimals). */
export const NG_DECIMALS = 18;
export const ONE_NG = 10n ** 18n;

/** The signing/verifying domain string used by the PQ schemes. */
export const TX_DOMAIN = 'ngcore';
