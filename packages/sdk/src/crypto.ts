/**
 * Cryptographic primitives, matching ngtypes exactly:
 *   - content hash: BLAKE3-256 (utils.Hash256)
 *   - keys: derived from a 32-byte seed via a SHAKE256 DRBG
 *     (SHAKE256("ngcore-keygen" ‖ scheme ‖ seed)), exactly like ngcore's
 *     NewKeyFromSeed, so the same seed yields the same address in either impl
 *   - signatures, per scheme:
 *       secp256k1  — ECDSA with public-key recovery, btcec's 65-byte
 *                    compact-recoverable form ([27+recid+4] ‖ r ‖ s); carried
 *                    by the recover envelope (0x03 ‖ scheme ‖ sig)
 *       ML-DSA-44  — FIPS 204, deterministic, context "ngcore"
 *       SLH-DSA-128s (SHAKE) — FIPS 205, deterministic, context "ngcore"
 *     PQ signatures have no key recovery, so they travel in the full envelope
 *     (0x01 ‖ scheme ‖ pubkey ‖ sig). FN-DSA-512 (Falcon) is declared by the
 *     protocol but its keygen is not reproducible in pure JS (see fromSeed).
 *   - address: base58( blake3(0x01 ‖ scheme ‖ pubKey) )
 */
import { blake3 } from '@noble/hashes/blake3';
import { shake256 } from '@noble/hashes/sha3';
import { secp256k1 } from '@noble/curves/secp256k1';
import { base58 } from '@scure/base';
import { ml_dsa44 } from '@noble/post-quantum/ml-dsa.js';
import { slh_dsa_shake_128s } from '@noble/post-quantum/slh-dsa.js';
import { ADDRESS_VERSION, SigScheme, TX_DOMAIN } from './constants.js';

const utf8 = (s: string) => new TextEncoder().encode(s);
const KEYGEN_LABEL = utf8('ngcore-keygen');
const TX_DOMAIN_BYTES = utf8(TX_DOMAIN);
const KEY_SEED_SIZE = 32;

/** Whether a scheme recovers its public key from the signature (secp256k1 only). */
export function hasRecovery(scheme: SigScheme): boolean {
  return scheme === SigScheme.Secp256k1;
}

/** Whether a scheme tag is in the post-quantum range (0x10+). */
export function isPostQuantum(scheme: SigScheme): boolean {
  return scheme >= SigScheme.FNDSA512;
}

/** BLAKE3-256 content hash — the chain's H(·). */
export function hash256(data: Uint8Array): Uint8Array {
  return blake3(data, { dkLen: 32 });
}

/** Random bytes (crypto-secure; needs Web Crypto — Node 20+ / any browser). */
export function randomBytes(n: number): Uint8Array {
  if (!globalThis.crypto?.getRandomValues) throw new Error('Web Crypto unavailable');
  return globalThis.crypto.getRandomValues(new Uint8Array(n));
}

export function concatBytes(...arrs: Uint8Array[]): Uint8Array {
  let len = 0;
  for (const a of arrs) len += a.length;
  const out = new Uint8Array(len);
  let o = 0;
  for (const a of arrs) {
    out.set(a, o);
    o += a.length;
  }
  return out;
}

export function bytesToHex(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, '0');
  return s;
}

export function hexToBytes(hex: string): Uint8Array {
  const h = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (h.length % 2 !== 0) throw new Error('odd-length hex');
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
  return out;
}

/**
 * ngcore's keygen DRBG: the first `n` bytes of
 * SHAKE256("ngcore-keygen" ‖ scheme ‖ seed). Each scheme consumes a fixed
 * prefix of this stream (secp: 32, ML-DSA: 32, SLH-DSA: 48).
 */
function keygenStream(scheme: SigScheme, seed: Uint8Array, n: number): Uint8Array {
  return shake256(concatBytes(KEYGEN_LABEL, new Uint8Array([scheme]), seed), { dkLen: n });
}

/** Reduce 32 big-endian bytes mod the secp256k1 group order (matches btcec SetByteSlice). */
function secpScalarFromSeed(stream: Uint8Array): Uint8Array {
  let x = 0n;
  for (const b of stream) x = (x << 8n) | BigInt(b);
  const scalar = x % secp256k1.CURVE.n;
  if (scalar === 0n) throw new Error('derived secp256k1 scalar is zero (retry with a different seed)');
  return hexToBytes(scalar.toString(16).padStart(64, '0'));
}

/**
 * A key pair under a chosen signature scheme, addressed by its scheme byte.
 *
 * The canonical constructor is `fromSeed(scheme, seed)`: a 32-byte seed is
 * expanded exactly like ngcore's NewKeyFromSeed, so the wallet format
 * (scheme ‖ seed) is portable between this SDK and the node. secp256k1,
 * ML-DSA-44 and SLH-DSA-128s are supported; FN-DSA-512 (Falcon) is not
 * derivable in pure JS (its keygen does not match go-fn-dsa).
 */
export class KeyPair {
  readonly scheme: SigScheme;
  /** The 32-byte wallet seed, when the key was derived from one (absent for raw secp keys). */
  private readonly seed?: Uint8Array;
  /** secp256k1 private scalar (secp only). */
  private readonly priv?: Uint8Array;
  /** PQ secret key (ML-DSA / SLH-DSA). */
  private readonly pqSecret?: Uint8Array;
  readonly publicKey: Uint8Array;

  private constructor(fields: {
    scheme: SigScheme;
    publicKey: Uint8Array;
    seed?: Uint8Array;
    priv?: Uint8Array;
    pqSecret?: Uint8Array;
  }) {
    this.scheme = fields.scheme;
    this.publicKey = fields.publicKey;
    this.seed = fields.seed;
    this.priv = fields.priv;
    this.pqSecret = fields.pqSecret;
  }

  /** Derive a key from a 32-byte seed under `scheme`, exactly like ngcore. */
  static fromSeed(scheme: SigScheme, seed: Uint8Array): KeyPair {
    if (seed.length !== KEY_SEED_SIZE) throw new Error(`seed must be ${KEY_SEED_SIZE} bytes`);
    const seedCopy = seed.slice();
    switch (scheme) {
      case SigScheme.Secp256k1: {
        const priv = secpScalarFromSeed(keygenStream(scheme, seedCopy, 32));
        return new KeyPair({ scheme, seed: seedCopy, priv, publicKey: secp256k1.getPublicKey(priv, true) });
      }
      case SigScheme.MLDSA44: {
        const { publicKey, secretKey } = ml_dsa44.keygen(keygenStream(scheme, seedCopy, 32));
        return new KeyPair({ scheme, seed: seedCopy, pqSecret: secretKey, publicKey });
      }
      case SigScheme.SLHDSA128: {
        const { publicKey, secretKey } = slh_dsa_shake_128s.keygen(keygenStream(scheme, seedCopy, 48));
        return new KeyPair({ scheme, seed: seedCopy, pqSecret: secretKey, publicKey });
      }
      case SigScheme.FNDSA512:
        throw new Error(
          'FN-DSA-512 (Falcon) keys are not derivable in pure JS — its keygen does not match go-fn-dsa. ' +
            'Use secp256k1, ML-DSA-44, or SLH-DSA-128s (or a wasm signer).',
        );
      default:
        throw new Error(`unsupported scheme 0x${scheme.toString(16)}`);
    }
  }

  /**
   * A secp256k1 key from a raw 32-byte private scalar (e.g. an EVM key). This
   * is NOT the seed path: the bytes are the scalar itself, so `serialize()` is
   * unavailable (there is no seed to store).
   */
  static fromPrivateKey(priv: Uint8Array): KeyPair {
    if (priv.length !== 32) throw new Error('secp256k1 private key must be 32 bytes');
    return new KeyPair({
      scheme: SigScheme.Secp256k1,
      priv: priv.slice(),
      publicKey: secp256k1.getPublicKey(priv, true),
    });
  }

  /** Generate a fresh key under `scheme` (default secp256k1) from a random seed. */
  static generate(scheme: SigScheme = SigScheme.Secp256k1): KeyPair {
    return KeyPair.fromSeed(scheme, randomBytes(KEY_SEED_SIZE));
  }

  /** wallet serialization: scheme(1) ‖ seed(32). */
  serialize(): Uint8Array {
    if (!this.seed) throw new Error('this key has no seed (raw private key) and cannot be serialized');
    return concatBytes(new Uint8Array([this.scheme]), this.seed);
  }

  /** Parse the wallet format scheme(1) ‖ seed(32). */
  static deserialize(raw: Uint8Array): KeyPair {
    if (raw.length !== 1 + KEY_SEED_SIZE)
      throw new Error(`serialized key must be ${1 + KEY_SEED_SIZE} bytes (scheme ‖ seed)`);
    return KeyPair.fromSeed(raw[0] as SigScheme, raw.slice(1));
  }

  /** The secp256k1 private scalar (secp keys only). */
  get privateKey(): Uint8Array {
    if (!this.priv) throw new Error('privateKey is only available for secp256k1 keys');
    return this.priv.slice();
  }

  /** The bs58 address of this key. */
  get address(): string {
    return addressOfPublicKey(this.scheme, this.publicKey);
  }

  /**
   * Sign a 32-byte digest under this key's scheme:
   *   - secp256k1: btcec's compact-recoverable 65-byte signature
   *     header ‖ r(32) ‖ s(32), header = 27 + recovery + 4 (+4 = compressed).
   *   - ML-DSA-44 / SLH-DSA-128s: FIPS-standard deterministic signature with
   *     domain-separation context "ngcore".
   */
  signHash(digest: Uint8Array): Uint8Array {
    if (digest.length !== 32) throw new Error('digest must be 32 bytes');
    switch (this.scheme) {
      case SigScheme.Secp256k1: {
        const sig = secp256k1.sign(digest, this.priv!, { lowS: true }); // canonical low-s
        const compact = sig.toCompactRawBytes(); // r ‖ s, 64 bytes
        const header = 27 + (sig.recovery ?? 0) + 4;
        return concatBytes(new Uint8Array([header]), compact);
      }
      case SigScheme.MLDSA44:
        return ml_dsa44.sign(digest, this.pqSecret!, { context: TX_DOMAIN_BYTES, extraEntropy: false });
      case SigScheme.SLHDSA128:
        return slh_dsa_shake_128s.sign(digest, this.pqSecret!, { context: TX_DOMAIN_BYTES, extraEntropy: false });
      default:
        throw new Error(`cannot sign with scheme 0x${this.scheme.toString(16)}`);
    }
  }
}

/** blake3(0x01 ‖ scheme ‖ pubkey) → 32-byte address, base58-encoded. */
export function addressOfPublicKey(scheme: SigScheme, pubKey: Uint8Array): string {
  const preimage = concatBytes(new Uint8Array([ADDRESS_VERSION, scheme]), pubKey);
  return base58.encode(hash256(preimage));
}

/** Decode a bs58 address to its 32 raw bytes (validates length). */
export function addressToBytes(addr: string): Uint8Array {
  const raw = base58.decode(addr);
  if (raw.length !== 32) throw new Error(`address decodes to ${raw.length} bytes, want 32`);
  return raw;
}

export function bytesToAddress(raw: Uint8Array): string {
  if (raw.length !== 32) throw new Error('address bytes must be length 32');
  return base58.encode(raw);
}

/** The all-zero burn/genesis address (base58 "1111…"). */
export const ZERO_ADDRESS = bytesToAddress(new Uint8Array(32));
