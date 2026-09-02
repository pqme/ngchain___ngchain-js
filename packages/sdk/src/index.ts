/** @ngchain/sdk — public API. */
export * from './constants.js';
export * from './crypto.js';
export * from './codec.js';
export * from './signer.js';
export * from './tx.js';
export * from './commitment.js';
export * from './evm.js';
export * from './rpc.js';
export * from './client.js';
export * from './provider.js';

/** Convert a decimal NG string (e.g. "1.5") to base units (1e18). */
export function ngToBaseUnits(amount: string): bigint {
  const neg = amount.startsWith('-');
  const s = neg ? amount.slice(1) : amount;
  const [int, frac = ''] = s.split('.');
  if (frac.length > 18) throw new Error('too many fractional digits (max 18)');
  const base = BigInt(int || '0') * 10n ** 18n + BigInt((frac + '0'.repeat(18)).slice(0, 18) || '0');
  return neg ? -base : base;
}

/** Format base units (1e18) as a trimmed decimal NG string. */
export function baseUnitsToNg(units: bigint): string {
  const neg = units < 0n;
  const u = neg ? -units : units;
  const int = u / 10n ** 18n;
  const frac = (u % 10n ** 18n).toString().padStart(18, '0').replace(/0+$/, '');
  return (neg ? '-' : '') + int.toString() + (frac ? '.' + frac : '');
}
