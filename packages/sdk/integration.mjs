// Live-testnet validation: the SDK must build/sign bytes the real node accepts
// through decode + signature verification. A fresh (unfunded) key can't fund a
// tx, so a *reveal/affordability* rejection proves signing is byte-correct; a
// *decode/signature* rejection would mean it is not.
import {
  NgClient, KeyPair, Tx, Network, bytesToHex, baseUnitsToNg,
} from './dist/index.js';

const URL = process.env.NG_RPC ?? 'http://92.112.124.43:52521';
const c = NgClient.http(URL, Network.TESTNET);

const head = await c.head();
console.log(`node: network=${head.network} height=${head.height} hash=${head.blockHash.slice(0, 16)}…`);

const key = KeyPair.generate();
console.log(`fresh key address: ${key.address}`);
const bal = await c.balance(key.address);
console.log(`balance: ${baseUnitsToNg(bal.total)} NG (mature ${baseUnitsToNg(bal.mature)})`);

// build + sign a real reveal from this key and submit it raw via ng_sendTx
const tip = await c.latestHeight();
// direct ng_sendTx admission requires Height == tip+1 (pool height-lock)
const tx = Tx.transact({ network: Network.TESTNET, height: tip + 1n, to: key.address, value: 0n, fee: 100_000_000_000_000n });
tx.salt = crypto.getRandomValues(new Uint8Array(16));
tx.signWith(key);
console.log(`signed reveal: ${bytesToHex(tx.serialize()).slice(0, 40)}… (${tx.serialize().length} bytes)`);

try {
  const res = await c.rpc.call('ng_sendTx', { rawTx: bytesToHex(tx.serialize()) });
  console.log('ng_sendTx accepted (unexpected for unfunded):', res);
} catch (e) {
  const msg = String(e.message ?? e);
  console.log(`ng_sendTx rejected: ${msg}`);
  const decodeOrSig = /rlp|decode|EOF|signature|invalid sign|unmarshal|scheme/i.test(msg);
  const revealOrFund = /commit|reveal|balance|afford|fee|unfunded|require/i.test(msg);
  if (revealOrFund && !decodeOrSig) {
    console.log('\n✅ VALIDATED: node decoded the tx and verified the signature (rejected only for the missing commitment / funds).');
  } else if (decodeOrSig) {
    console.log('\n❌ signing/encoding mismatch — node failed at decode/signature.');
    process.exit(1);
  } else {
    console.log('\n⚠️ inconclusive — inspect the message above.');
  }
}
