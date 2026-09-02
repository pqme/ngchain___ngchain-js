/**
 * Cryptographic primitives, matching ngtypes exactly:
 *   - content hash: BLAKE3-256 (utils.Hash256)
 *   - keys/signatures: secp256k1 with public-key recovery, in btcec's
 *     compact-recoverable 65-byte form ([27+recid+4] ‖ r ‖ s for a compressed
 *     key), which the recover envelope carries
 *   - address: base58( blake3(0x01 ‖ scheme ‖ compressedPubKey) )
 */
import { blake3 } from '@noble/hashes/blake3';
import { secp256k1 } from '@noble/curves/secp256k1';
import { base58 } from '@scure/base';
import { ADDRESS_VERSION, SigScheme } from './constants.js';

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

/** A secp256k1 keypair, addressed under its scheme byte. */
export class KeyPair {
  readonly scheme = SigScheme.Secp256k1;
  private readonly priv: Uint8Array;
  readonly publicKey: Uint8Array; // 33-byte compressed

  private constructor(priv: Uint8Array) {
    this.priv = priv;
    this.publicKey = secp256k1.getPublicKey(priv, true);
  }

  static fromPrivateKey(priv: Uint8Array): KeyPair {
    if (priv.length !== 32) throw new Error('secp256k1 private key must be 32 bytes');
    return new KeyPair(priv);
  }

  static generate(): KeyPair {
    return new KeyPair(secp256k1.utils.randomPrivateKey());
  }

  /** wallet serialization: scheme(1) ‖ seed(32). */
  serialize(): Uint8Array {
    return concatBytes(new Uint8Array([this.scheme]), this.priv);
  }

  static deserialize(raw: Uint8Array): KeyPair {
    if (raw.length !== 33) throw new Error('serialized key must be 33 bytes (scheme ‖ seed)');
    if (raw[0] !== SigScheme.Secp256k1)
      throw new Error(`unsupported scheme 0x${raw[0].toString(16)} (SDK signs secp256k1 only)`);
    return KeyPair.fromPrivateKey(raw.slice(1));
  }

  get privateKey(): Uint8Array {
    return this.priv.slice();
  }

  /** The bs58 address of this key. */
  get address(): string {
    return addressOfPublicKey(this.scheme, this.publicKey);
  }

  /**
   * Sign a 32-byte digest, producing btcec's compact-recoverable 65-byte
   * signature: header ‖ r(32) ‖ s(32), where header = 27 + recovery + 4
   * (the +4 marks a compressed pubkey, as ngcore's SignCompact(_, _, true)).
   */
  signHash(digest: Uint8Array): Uint8Array {
    if (digest.length !== 32) throw new Error('digest must be 32 bytes');
    const sig = secp256k1.sign(digest, this.priv, { lowS: true }); // canonical low-s
    const compact = sig.toCompactRawBytes(); // r ‖ s, 64 bytes
    const header = 27 + (sig.recovery ?? 0) + 4;
    return concatBytes(new Uint8Array([header]), compact);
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
