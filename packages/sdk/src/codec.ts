/**
 * RLP helpers. ngchain encodes txs/commitments with go-ethereum RLP, where
 * integers (Network, Type, Height, and *big.Int Value/Fee) become minimal
 * big-endian byte strings and trailing `rlp:"optional"` fields (Sign, Salt)
 * are OMITTED when empty. We reproduce both rules so hashes and wire bytes
 * match byte-for-byte.
 */
import { RLP } from '@ethereumjs/rlp';

export type RlpItem = Uint8Array | bigint | RlpItem[];

export function rlpEncode(item: RlpItem): Uint8Array {
  return RLP.encode(item as never);
}

export function rlpDecode(data: Uint8Array): unknown {
  return RLP.decode(data);
}

/** Minimal big-endian bytes of a non-negative bigint (0n → empty). */
export function bigintToBytes(n: bigint): Uint8Array {
  if (n < 0n) throw new Error('negative bigint not encodable');
  if (n === 0n) return new Uint8Array();
  let hex = n.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

export function bytesToBigint(b: Uint8Array): bigint {
  let n = 0n;
  for (const x of b) n = (n << 8n) | BigInt(x);
  return n;
}
