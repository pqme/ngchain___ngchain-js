// Validate the EVM interop: a secp256k1 key's EVM signature must derive the
// right ngchain address, and an EVM "raw" signer must produce a valid ngchain
// recover envelope (self-verifying capability check).
import assert from 'node:assert';
import { keccak_256 } from '@noble/hashes/sha3';
import { secp256k1 } from '@noble/curves/secp256k1';
import {
  KeyPair, SigScheme, addressOfPublicKey, bytesToHex, hexToBytes,
  personalSignDigest, recoverCompressedPubkey, evmAddressFromPubkey,
  linkEvmAccount, EvmSigner, Tx, Network,
} from './dist/index.js';

let n = 0;
const ok = (s) => { console.log(`  ✓ ${s}`); n++; };

// a local secp256k1 key that behaves like an EVM wallet
const priv = secp256k1.utils.randomPrivateKey();
const pub = secp256k1.getPublicKey(priv, true);
const evmAddr = evmAddressFromPubkey(pub);

// mock EIP-1193 provider: personal_sign (EIP-191) + eth_sign (raw digest)
const provider = {
  async request({ method, params }) {
    if (method === 'personal_sign') {
      const msg = new TextDecoder().decode(hexToBytes(params[0]));
      const sig = secp256k1.sign(personalSignDigest(msg), priv, { lowS: true });
      return '0x' + bytesToHex(sig.toCompactRawBytes()) + (27 + (sig.recovery ?? 0)).toString(16).padStart(2, '0');
    }
    if (method === 'eth_sign') {
      const digest = hexToBytes(params[1]); // raw 32-byte hash
      const sig = secp256k1.sign(digest, priv, { lowS: true });
      return '0x' + bytesToHex(sig.toCompactRawBytes()) + (27 + (sig.recovery ?? 0)).toString(16).padStart(2, '0');
    }
    throw new Error('unsupported ' + method);
  },
};

// 1) EVM address <-> ngchain address derive from the same key
{
  const expectedNg = addressOfPublicKey(SigScheme.Secp256k1, pub);
  const linked = await linkEvmAccount(provider, evmAddr);
  assert.equal(linked.ngchainAddress, expectedNg);
  assert.equal(linked.evmAddress.toLowerCase(), evmAddr.toLowerCase());
  assert.deepEqual(linked.pubkey, pub);
  ok('linkEvmAccount: personal_sign recovers the key and derives the ngchain address');
}

// 2) EvmSigner signs an ngchain tx; the recover envelope resolves to the same address
{
  const linked = await linkEvmAccount(provider, evmAddr);
  const signer = new EvmSigner(provider, evmAddr, linked.pubkey);
  assert.equal(signer.ngchainAddress, addressOfPublicKey(SigScheme.Secp256k1, pub));

  const tx = Tx.transact({ network: Network.TESTNET, height: 5n, to: signer.ngchainAddress, value: 1n, fee: 1000n });
  await tx.signWith(signer);

  const env = tx.sign; // [0x03, 0x01, header, r, s]
  const compact = env.slice(2);
  const recovery = compact[0] - 27 - 4;
  const rs = compact.slice(1);
  const s2 = secp256k1.Signature.fromCompact(rs).addRecoveryBit(recovery);
  const recovered = s2.recoverPublicKey(tx.signingHash()).toRawBytes(true);
  assert.deepEqual(recovered, pub);
  ok('EvmSigner signs a real ngchain tx (recover envelope resolves to the linked key)');
}

// 3) a prefixing wallet is rejected (import-key fallback)
{
  const prefixing = {
    async request({ method, params }) {
      if (method === 'eth_sign') {
        const digest = personalSignDigest('x' + params[1]); // pretends to add a prefix
        const sig = secp256k1.sign(digest, priv, { lowS: true });
        return '0x' + bytesToHex(sig.toCompactRawBytes()) + (27 + (sig.recovery ?? 0)).toString(16).padStart(2, '0');
      }
      throw new Error('n/a');
    },
  };
  const signer = new EvmSigner(prefixing, evmAddr, pub);
  const tx = Tx.transact({ network: Network.TESTNET, height: 5n, to: signer.ngchainAddress, value: 1n, fee: 1000n });
  await assert.rejects(() => tx.signWith(signer), /cannot sign raw hashes/);
  ok('a prefixing EVM wallet is detected and rejected (falls back to key import)');
}

console.log(`\n${n} EVM checks passed.`);
