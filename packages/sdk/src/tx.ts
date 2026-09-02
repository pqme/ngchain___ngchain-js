/**
 * FullTx — construction, the three content hashes, signing, and wire encoding,
 * matching ngtypes.FullTx exactly.
 *
 * RLP field order: [Network, Type, Height, To(32), Value, Fee, Extra, Sign?, Salt?]
 * with Sign/Salt as trailing optional (omitted when empty).
 *
 *   GetUnsignedHash = H(rlp[net,type,height,to,value,fee,extra])        (txid & signing digest for Generate)
 *   UnheightedHash  = H(rlp[net,type,0,to,value,fee,extra])             (Height zeroed)
 *   SigningHash     = UnheightedHash for Transact/Deploy, else GetUnsignedHash
 *
 * Effect txs (Transact/Deploy) sign the height-independent UnheightedHash, so
 * one signature is valid across the whole reveal window.
 */
import { Envelope, Network, SigScheme, TxType } from './constants.js';
import { rlpEncode } from './codec.js';
import { addressToBytes, concatBytes, hash256 } from './crypto.js';
import type { Signer } from './signer.js';

export interface TxFields {
  network: Network;
  type: TxType;
  height: bigint;
  to: Uint8Array; // 32 bytes
  value: bigint;
  fee: bigint;
  extra: Uint8Array;
  sign?: Uint8Array;
  salt?: Uint8Array;
}

export class Tx {
  network: Network;
  type: TxType;
  height: bigint;
  to: Uint8Array;
  value: bigint;
  fee: bigint;
  extra: Uint8Array;
  sign: Uint8Array;
  salt: Uint8Array;

  constructor(f: TxFields) {
    this.network = f.network;
    this.type = f.type;
    this.height = f.height;
    this.to = f.to;
    this.value = f.value;
    this.fee = f.fee;
    this.extra = f.extra ?? new Uint8Array();
    this.sign = f.sign ?? new Uint8Array();
    this.salt = f.salt ?? new Uint8Array();
    if (this.to.length !== 32) throw new Error('to must be 32 bytes');
  }

  /** Encode with the given field masking, honouring optional-trailing omission. */
  private encode(height: bigint, sign: Uint8Array, salt: Uint8Array): Uint8Array {
    const items: (Uint8Array | bigint)[] = [
      BigInt(this.network),
      BigInt(this.type),
      height,
      this.to,
      this.value,
      this.fee,
      this.extra,
    ];
    // trailing optionals: include Sign if Sign OR Salt present; include Salt if present
    if (sign.length > 0 || salt.length > 0) items.push(sign);
    if (salt.length > 0) items.push(salt);
    return rlpEncode(items as never);
  }

  /** The signed wire bytes (hex-encode for ng_sendTx / ng_sendReveal). */
  serialize(): Uint8Array {
    return this.encode(this.height, this.sign, this.salt);
  }

  /** txid = H(tx without Sign & Salt). */
  getUnsignedHash(): Uint8Array {
    return hash256(this.encode(this.height, new Uint8Array(), new Uint8Array()));
  }

  /** H(tx with Height, Sign, Salt all excluded) — what a commitment binds. */
  unheightedHash(): Uint8Array {
    return hash256(this.encode(0n, new Uint8Array(), new Uint8Array()));
  }

  /** The digest the signature covers. */
  signingHash(): Uint8Array {
    return this.type === TxType.Transact || this.type === TxType.Deploy
      ? this.unheightedHash()
      : this.getUnsignedHash();
  }

  /** Sign in place with the smallest self-contained envelope (recover form). */
  async signWith(signer: Signer): Promise<this> {
    this.sign = new Uint8Array();
    const sig = await signer.signHash(this.signingHash());
    // secp256k1 has key recovery → recover envelope: 0x03 ‖ scheme ‖ sig
    this.sign = concatBytes(new Uint8Array([Envelope.Recover, signer.scheme]), sig);
    return this;
  }

  // ---- constructors ----

  /** A value transfer / contract call (Transact). Add a salt + sign to reveal. */
  static transact(opts: {
    network: Network;
    height: bigint;
    to: string | Uint8Array;
    value: bigint;
    fee: bigint;
    extra?: Uint8Array;
  }): Tx {
    return new Tx({
      network: opts.network,
      type: TxType.Transact,
      height: opts.height,
      to: typeof opts.to === 'string' ? addressToBytes(opts.to) : opts.to,
      value: opts.value,
      fee: opts.fee,
      extra: opts.extra ?? new Uint8Array(),
    });
  }

  /** A contract deploy/upgrade/destroy (Deploy): To=0, Value=0, module in Extra. */
  static deploy(opts: { network: Network; height: bigint; fee: bigint; module: Uint8Array }): Tx {
    return new Tx({
      network: opts.network,
      type: TxType.Deploy,
      height: opts.height,
      to: new Uint8Array(32),
      value: 0n,
      fee: opts.fee,
      extra: opts.module,
    });
  }
}
