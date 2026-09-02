/**
 * Commitment — the blind half of the mandatory commit–reveal flow.
 *
 * RLP order: [Network, Height, Hash(32), Fee, Sign?]  (Sign trailing optional)
 *   Hash        = H(reveal.unheightedHash() ‖ salt)
 *   SigningHash = H(rlp[Network, 0, Hash, Fee])   (Height & Sign excluded)
 *
 * Like an effect tx, the commitment signs a height-independent digest, so a
 * relay can re-height it across the window without a fresh signature.
 */
import { Envelope, Network } from './constants.js';
import { rlpEncode } from './codec.js';
import { concatBytes, hash256 } from './crypto.js';
import type { Signer } from './signer.js';
import { Tx } from './tx.js';

export class Commitment {
  network: Network;
  height: bigint;
  hash: Uint8Array; // 32
  fee: bigint;
  sign: Uint8Array;

  constructor(f: { network: Network; height: bigint; hash: Uint8Array; fee: bigint; sign?: Uint8Array }) {
    this.network = f.network;
    this.height = f.height;
    this.hash = f.hash;
    this.fee = f.fee;
    this.sign = f.sign ?? new Uint8Array();
    if (this.hash.length !== 32) throw new Error('commitment hash must be 32 bytes');
  }

  private encode(height: bigint, sign: Uint8Array): Uint8Array {
    const items: (Uint8Array | bigint)[] = [BigInt(this.network), height, this.hash, this.fee];
    if (sign.length > 0) items.push(sign);
    return rlpEncode(items as never);
  }

  serialize(): Uint8Array {
    return this.encode(this.height, this.sign);
  }

  signingHash(): Uint8Array {
    return hash256(this.encode(0n, new Uint8Array()));
  }

  async signWith(signer: Signer): Promise<this> {
    this.sign = new Uint8Array();
    const sig = await signer.signHash(this.signingHash());
    this.sign = concatBytes(new Uint8Array([Envelope.Recover, signer.scheme]), sig);
    return this;
  }

  /** Build the commitment binding a (salted) reveal tx. */
  static forReveal(reveal: Tx, salt: Uint8Array, commitHeight: bigint, fee: bigint): Commitment {
    const hash = hash256(concatBytes(reveal.unheightedHash(), salt));
    return new Commitment({ network: reveal.network, height: commitHeight, hash, fee });
  }
}
