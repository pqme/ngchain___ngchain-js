/**
 * NgClient — the high-level wallet API over a node's RPC. It builds, signs and
 * submits transactions through the mandatory commit–reveal flow, so a plain
 * `transfer()` is a one-call fire-and-forget (ng_sendPrivateTx re-heights both
 * halves until they land).
 */
import { MIN_SALT_SIZE, Network } from './constants.js';
import { bytesToHex, randomBytes } from './crypto.js';
import { rlpEncode } from './codec.js';
import type { Signer } from './signer.js';
import { RpcClient } from './rpc.js';
import { Tx } from './tx.js';
import { Commitment } from './commitment.js';

export interface Head {
  network: number;
  height: number;
  blockHash: string;
  timestamp: number;
}

export interface Balance {
  total: bigint;
  mature: bigint;
  locked: bigint;
}

export interface FeeRates {
  minFeePerByte: bigint;
  baseFee: bigint;
  /** present when a rawTx was priced: the least fee that tx must carry. */
  minFee?: bigint;
}

/** RLP-encode a contract CallData{Method, Args}; empty/empty → empty (bare transfer). */
export function encodeCallData(method: string, args: Uint8Array = new Uint8Array()): Uint8Array {
  if (!method && args.length === 0) return new Uint8Array();
  return rlpEncode([new TextEncoder().encode(method), args]);
}

export interface SendOptions {
  /** explicit tx fee (base units); estimated from the node if omitted. */
  fee?: bigint;
  /** explicit commitment anti-spam fee; defaults to 1e14. */
  commitFee?: bigint;
}

export class NgClient {
  constructor(
    readonly rpc: RpcClient,
    readonly network: Network = Network.TESTNET,
  ) {}

  static http(url: string, network: Network = Network.TESTNET): NgClient {
    return new NgClient(new RpcClient(url), network);
  }

  // ---- chain / account reads ----

  head(): Promise<Head> {
    return this.rpc.call<Head>('ng_getHead');
  }

  async latestHeight(): Promise<bigint> {
    return BigInt(await this.rpc.call<number>('ng_getLatestBlockHeight'));
  }

  async syncing(): Promise<{ syncing: boolean; height: number }> {
    return this.rpc.call('ng_syncing');
  }

  async balance(address: string): Promise<Balance> {
    const r = await this.rpc.call<{ TotalBalance: string; MatureBalance: string; LockedBalance: string }>(
      'ng_getBalanceByAddress',
      { address },
    );
    return {
      total: BigInt(r.TotalBalance ?? '0'),
      mature: BigInt(r.MatureBalance ?? '0'),
      locked: BigInt(r.LockedBalance ?? '0'),
    };
  }

  contractInfo(address: string): Promise<unknown> {
    return this.rpc.call('ng_getContractInfo', { address });
  }

  contractStorage(address: string, keyHex: string): Promise<unknown> {
    return this.rpc.call('ng_getContractStorage', { address, key: keyHex });
  }

  /** Dry-run a contract call (no state change); returns outcome/gas/events/trace. */
  callDryRun(opts: { address: string; entry?: string; value?: string; args?: string }): Promise<unknown> {
    return this.rpc.call('ng_callContract', {
      address: opts.address,
      entry: opts.entry ?? '',
      value: opts.value ?? '0',
      args: opts.args ?? '',
    });
  }

  // ---- fees ----

  async suggestFee(rawTxHex?: string): Promise<FeeRates> {
    const r = await this.rpc.call<{ minFeePerByte: string; baseFee: string; minFee?: string }>(
      'ng_suggestFee',
      rawTxHex ? { rawTx: rawTxHex } : {},
    );
    return {
      minFeePerByte: BigInt(r.minFeePerByte ?? '0'),
      baseFee: BigInt(r.baseFee ?? '0'),
      minFee: r.minFee != null ? BigInt(r.minFee) : undefined,
    };
  }

  /** Estimate a sufficient fee for a tx (prices its wire size + a safety margin). */
  private async estimateFee(tx: Tx): Promise<bigint> {
    const probe = new Tx({ ...tx, fee: 0n, sign: new Uint8Array(), salt: new Uint8Array() });
    const rates = await this.suggestFee(bytesToHex(probe.serialize()));
    const min = rates.minFee ?? 0n;
    // +20% margin covers the extra bytes the real fee/sign/salt fields add
    return (min * 12n) / 10n + rates.minFeePerByte * 128n;
  }

  // ---- the commit–reveal submit path ----

  /**
   * Sign and submit an effect tx (Transact/Deploy) as a private commit–reveal.
   * The reveal is salted+signed and the commitment binds it; ng_sendPrivateTx
   * relays both, re-heighting until they land. Returns the reveal txid (hex).
   */
  async sendPrivate(signer: Signer, tx: Tx, opts: SendOptions = {}): Promise<string> {
    const tip = await this.latestHeight();
    tx.height = tip + 2n; // reveal lands strictly after its commit; node re-heights
    tx.salt = randomBytes(MIN_SALT_SIZE + 8);

    if (opts.fee == null) tx.fee = await this.estimateFee(tx);
    else tx.fee = opts.fee;

    await tx.signWith(signer);

    const commitFee = opts.commitFee ?? 100_000_000_000_000n; // 1e14
    const commit = Commitment.forReveal(tx, tx.salt, tip + 1n, commitFee);
    await commit.signWith(signer);

    await this.rpc.call('ng_sendPrivateTx', {
      rawCommitment: bytesToHex(commit.serialize()),
      rawReveal: bytesToHex(tx.serialize()),
    });
    return bytesToHex(tx.getUnsignedHash());
  }

  /** Transfer value (optionally with call data) to an address. */
  transfer(signer: Signer, opts: { to: string; value: bigint; extra?: Uint8Array } & SendOptions): Promise<string> {
    const tx = Tx.transact({
      network: this.network,
      height: 0n,
      to: opts.to,
      value: opts.value,
      fee: 0n,
      extra: opts.extra,
    });
    return this.sendPrivate(signer, tx, opts);
  }

  /** Call a contract method with args (value optional). */
  callContract(
    signer: Signer,
    opts: { contract: string; method: string; args?: Uint8Array; value?: bigint } & SendOptions,
  ): Promise<string> {
    const tx = Tx.transact({
      network: this.network,
      height: 0n,
      to: opts.contract,
      value: opts.value ?? 0n,
      fee: 0n,
      extra: encodeCallData(opts.method, opts.args ?? new Uint8Array()),
    });
    return this.sendPrivate(signer, tx, opts);
  }

  /** Deploy / upgrade / destroy the sender's contract (empty module = destroy). */
  deployContract(signer: Signer, module: Uint8Array, opts: SendOptions = {}): Promise<string> {
    const tx = Tx.deploy({ network: this.network, height: 0n, fee: 0n, module });
    return this.sendPrivate(signer, tx, opts);
  }
}
