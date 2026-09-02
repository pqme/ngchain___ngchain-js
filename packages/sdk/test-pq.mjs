/**
 * PQ wallet vectors — validates that KeyPair reproduces ngcore's keygen,
 * address, deterministic signature, and full envelope byte-for-byte, for
 * secp256k1, ML-DSA-44, and SLH-DSA-128s. Vectors in test/pq-vectors.json are
 * ground truth emitted by ngcore (ngtypes).
 *
 *   node test-pq.mjs
 */
import { readFileSync } from 'node:fs';
import { KeyPair, buildEnvelope, SigScheme } from './dist/index.js';

const V = JSON.parse(readFileSync(new URL('./test/pq-vectors.json', import.meta.url), 'utf8'));
const hex = (u) => Buffer.from(u).toString('hex');
const fromHex = (h) => Uint8Array.from(Buffer.from(h, 'hex'));
const seed = fromHex(V.seed);
const digest = fromHex(V.digest);

let pass = 0;
let fail = 0;
const ok = (cond, msg) => {
  if (cond) pass++;
  else {
    fail++;
    console.log('  FAIL:', msg);
  }
};

for (const [tag, v] of Object.entries(V.schemes)) {
  const kp = KeyPair.fromSeed(v.scheme, seed);
  ok(hex(kp.publicKey) === v.pub, `${v.name} pubkey`);
  ok(kp.address === v.addr, `${v.name} address`);
  ok(hex(kp.signHash(digest)) === v.sig, `${v.name} deterministic signature`);

  const env = await buildEnvelope(kp, digest);
  if (v.scheme === SigScheme.Secp256k1) {
    ok(env[0] === 0x03, `${v.name} uses recover envelope (0x03)`);
  } else {
    ok(env[0] === 0x01 && hex(env) === v.fullEnvelope, `${v.name} full envelope (0x01 ‖ scheme ‖ pub ‖ sig)`);
  }

  ok(KeyPair.deserialize(kp.serialize()).address === v.addr, `${v.name} wallet serialize round-trip`);
  console.log(`${v.name.padEnd(14)} ${kp.address}`);
}

// FN-DSA-512 (Falcon) is declared by the protocol but not derivable in pure JS.
try {
  KeyPair.fromSeed(SigScheme.FNDSA512, seed);
  ok(false, 'FN-DSA-512 should throw');
} catch (e) {
  ok(/Falcon|FN-DSA|go-fn-dsa/i.test(e.message), 'FN-DSA-512 rejected with a clear message');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
