/**
 * EVM interop / migration. ngchain and Ethereum share the secp256k1 curve, so
 * an EVM key maps deterministically to an ngchain address —
 *   ngAddr = base58(blake3(0x01 ‖ 0x01 ‖ compressedPubKey))
 * where the pubkey is recovered from an EIP-191 `personal_sign` challenge.
 *
 * For SPENDING, an EVM wallet must sign the ngchain content hash *raw*. Modern
 * wallets restrict `eth_sign` (or prefix it), so EvmSigner self-verifies: if the
 * wallet returns a recover-consistent signature over the raw digest it signs
 * ngchain txs directly; otherwise it throws and the UI falls back to importing
 * the key into the native wallet.
 */
import { keccak_256 } from '@noble/hashes/sha3';
import { secp256k1 } from '@noble/curves/secp256k1';
import { SigScheme } from './constants.js';
import { addressOfPublicKey, bytesToHex, concatBytes, hexToBytes } from './crypto.js';
import type { Signer } from './signer.js';

/** The subset of an EIP-1193 provider we use (MetaMask, WalletConnect, …). */
export interface Eip1193Provider {
  request(args: { method: string; params?: unknown[] | object }): Promise<unknown>;
  on?(event: string, listener: (...args: unknown[]) => void): void;
  removeListener?(event: string, listener: (...args: unknown[]) => void): void;
}

const te = new TextEncoder();

/** keccak256("\x19Ethereum Signed Message:\n" + len + msg) — the personal_sign digest. */
export function personalSignDigest(message: string): Uint8Array {
  const msg = te.encode(message);
  const prefix = te.encode(`\x19Ethereum Signed Message:\n${msg.length}`);
  return keccak_256(concatBytes(prefix, msg));
}

/** Recover the compressed secp256k1 pubkey from a 65-byte [r,s,v] sig over `digest`. */
export function recoverCompressedPubkey(digest: Uint8Array, sig65: Uint8Array): Uint8Array {
  if (sig65.length !== 65) throw new Error('signature must be 65 bytes');
  const rs = sig65.slice(0, 64);
  const v = sig65[64];
  const recovery = v >= 27 ? v - 27 : v;
  const sig = secp256k1.Signature.fromCompact(rs).addRecoveryBit(recovery & 1);
  return sig.recoverPublicKey(digest).toRawBytes(true);
}

/** 0x-prefixed EVM address (keccak(uncompressedPubKey)[12:]) from a pubkey. */
export function evmAddressFromPubkey(compressed: Uint8Array): string {
  const uncompressed = secp256k1.ProjectivePoint.fromHex(bytesToHex(compressed)).toRawBytes(false).slice(1);
  return '0x' + bytesToHex(keccak_256(uncompressed).slice(12));
}

/** The ngchain address controlled by an EVM key. */
export function ngchainAddressFromPubkey(compressed: Uint8Array): string {
  return addressOfPublicKey(SigScheme.Secp256k1, compressed);
}

/**
 * Prove control of an EVM account and derive its ngchain address, by asking the
 * wallet to personal_sign a challenge and recovering the pubkey.
 */
export async function linkEvmAccount(
  provider: Eip1193Provider,
  evmAddress: string,
  challenge = `Link this address to ngchain\n${new Date().toISOString().slice(0, 10)}`,
): Promise<{ ngchainAddress: string; evmAddress: string; pubkey: Uint8Array; challenge: string }> {
  const hexMsg = '0x' + bytesToHex(te.encode(challenge));
  const sigHex = (await provider.request({ method: 'personal_sign', params: [hexMsg, evmAddress] })) as string;
  const pubkey = recoverCompressedPubkey(personalSignDigest(challenge), hexToBytes(sigHex));
  if (evmAddressFromPubkey(pubkey).toLowerCase() !== evmAddress.toLowerCase())
    throw new Error('recovered key does not match the EVM address');
  return { ngchainAddress: ngchainAddressFromPubkey(pubkey), evmAddress, pubkey, challenge };
}

/**
 * A Signer backed by an EVM wallet. It signs the ngchain digest via `eth_sign`
 * (raw-hash signing) and verifies the result recovers the linked key; if the
 * wallet won't sign raw hashes it throws EvmRawSignUnsupported.
 */
export class EvmRawSignUnsupported extends Error {
  constructor() {
    super('this EVM wallet cannot sign raw hashes — import the key into the ngchain wallet to transact');
    this.name = 'EvmRawSignUnsupported';
  }
}

export class EvmSigner implements Signer {
  readonly scheme = SigScheme.Secp256k1;

  constructor(
    private readonly provider: Eip1193Provider,
    readonly evmAddress: string,
    readonly pubkey: Uint8Array,
  ) {}

  get ngchainAddress(): string {
    return ngchainAddressFromPubkey(this.pubkey);
  }

  /** Ask the wallet to sign the 32-byte digest, then normalise to btcec compact. */
  async signHash(digest: Uint8Array): Promise<Uint8Array> {
    let sigHex: string;
    try {
      sigHex = (await this.provider.request({
        method: 'eth_sign',
        params: [this.evmAddress, '0x' + bytesToHex(digest)],
      })) as string;
    } catch {
      throw new EvmRawSignUnsupported();
    }
    const sig = hexToBytes(sigHex);
    if (sig.length !== 65) throw new EvmRawSignUnsupported();
    // capability check: the signature must recover the linked key over the RAW
    // digest (i.e. the wallet did not apply an EIP-191 prefix)
    if (bytesToHex(recoverCompressedPubkey(digest, sig)) !== bytesToHex(this.pubkey)) throw new EvmRawSignUnsupported();
    const recovery = (sig[64] >= 27 ? sig[64] - 27 : sig[64]) & 1;
    return concatBytes(new Uint8Array([31 + recovery]), sig.slice(0, 64)); // 27+recid+4
  }
}
