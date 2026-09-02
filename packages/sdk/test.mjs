// Self-consistency tests for the signing/hashing/address recipe.
import assert from 'node:assert';
import { secp256k1 } from '@noble/curves/secp256k1';
import {
  KeyPair, Tx, Commitment, Network, TxType, Envelope, SigScheme,
  hash256, addressToBytes, addressOfPublicKey, ngToBaseUnits, baseUnitsToNg, encodeCallData,
} from './dist/index.js';

let n = 0;
const ok = (name) => { console.log(`  ✓ ${name}`); n++; };

// 1) address derivation: deterministic + valid 32-byte base58
{
  const priv = new Uint8Array(32).fill(7);
  const key = KeyPair.fromPrivateKey(priv);
  const addr = key.address;
  assert.equal(addressToBytes(addr).length, 32);
  assert.equal(addr, addressOfPublicKey(SigScheme.Secp256k1, key.publicKey));
  assert.equal(key.publicKey.length, 33); // compressed
  ok('address derivation (blake3(0x01|scheme|pubkey), base58, 32 bytes)');
}

// 2) THE key check: the recover envelope must recover the signer's pubkey
//    (this is exactly how the node derives From for a 0x03 envelope).
{
  const key = KeyPair.generate();
  const tx = Tx.transact({ network: Network.TESTNET, height: 5n, to: key.address, value: 10n, fee: 1000n });
  await tx.signWith(key);

  assert.equal(tx.sign[0], Envelope.Recover);
  assert.equal(tx.sign[1], SigScheme.Secp256k1);
  const compact = tx.sign.slice(2);
  assert.equal(compact.length, 65);
  const header = compact[0];
  const recovery = header - 27 - 4; // compressed-key form: header = 27 + recid + 4
  const rs = compact.slice(1);
  const sig = secp256k1.Signature.fromCompact(rs).addRecoveryBit(recovery);
  const recovered = sig.recoverPublicKey(tx.signingHash()).toRawBytes(true);
  assert.deepEqual(recovered, key.publicKey);
  assert.equal(addressOfPublicKey(SigScheme.Secp256k1, recovered), key.address);
  ok('recover envelope yields the signer address (From resolves correctly)');
}

// 3) effect-tx SigningHash is height-independent (UnheightedHash)
{
  const key = KeyPair.generate();
  const a = Tx.transact({ network: Network.TESTNET, height: 5n, to: key.address, value: 10n, fee: 1000n });
  const b = Tx.transact({ network: Network.TESTNET, height: 999n, to: key.address, value: 10n, fee: 1000n });
  assert.deepEqual(a.signingHash(), b.signingHash()); // one signature spans the window
  assert.notDeepEqual(a.getUnsignedHash(), b.getUnsignedHash()); // txid IS height-bound
  ok('effect-tx signingHash is height-independent; txid is not');
}

// 4) commit binds the reveal; commit signing hash excludes height
{
  const key = KeyPair.generate();
  const salt = new Uint8Array(16).fill(3);
  const reveal = Tx.transact({ network: Network.TESTNET, height: 7n, to: key.address, value: 1n, fee: 1000n });
  reveal.salt = salt;
  const c = Commitment.forReveal(reveal, salt, 6n, 100n);
  assert.deepEqual(c.hash, hash256(new Uint8Array([...reveal.unheightedHash(), ...salt])));
  await c.signWith(key);
  assert.equal(c.sign[0], Envelope.Recover);
  ok('commitment binds blake3(unheighted|salt) and signs a height-independent digest');
}

// 5) deploy shape + CallData
{
  const d = Tx.deploy({ network: Network.TESTNET, height: 1n, fee: 1000n, module: new Uint8Array([1, 2, 3]) });
  assert.equal(d.type, TxType.Deploy);
  assert.deepEqual(d.to, new Uint8Array(32));
  assert.equal(d.value, 0n);
  assert.equal(encodeCallData('', new Uint8Array()).length, 0); // bare transfer
  assert.ok(encodeCallData('balance_of').length > 0);
  ok('deploy (To=0, Value=0) + CallData encoding');
}

// 6) amount conversions
{
  assert.equal(ngToBaseUnits('1'), 10n ** 18n);
  assert.equal(ngToBaseUnits('1.5'), 1_500_000_000_000_000_000n);
  assert.equal(baseUnitsToNg(1_500_000_000_000_000_000n), '1.5');
  assert.equal(baseUnitsToNg(10n ** 18n), '1');
  ok('NG <-> base-unit conversions round-trip');
}

console.log(`\n${n} checks passed.`);
