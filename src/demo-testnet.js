import * as StellarSdk from '@stellar/stellar-sdk';
import { receiptHash, publicProof } from './receipt.js';
import { writeFileSync } from 'node:fs';
const pair = StellarSdk.Keypair.random();
const server = new StellarSdk.Horizon.Server('https://horizon-testnet.stellar.org');
const friendbot = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(pair.publicKey())}`);
if (!friendbot.ok) throw new Error(`Friendbot failed ${friendbot.status}`);
const issuedAt = new Date().toISOString();
const hash = receiptHash({subjectId:'demo-001',category:'eligibility-check',documentText:'Demo record clearing step record kept off chain. No charge or case detail included.',issuedAt});
const account = await server.loadAccount(pair.publicKey());
const tx = new StellarSdk.TransactionBuilder(account,{fee:StellarSdk.BASE_FEE,networkPassphrase:StellarSdk.Networks.TESTNET})
  .addOperation(StellarSdk.Operation.manageData({name:'sealready_receipt',value:Buffer.from(hash.slice(0,64))}))
  .addMemo(StellarSdk.Memo.hash(Buffer.from(hash,'hex')))
  .setTimeout(180).build();
tx.sign(pair);
const result = await server.submitTransaction(tx);
const proof = publicProof({hash,category:'eligibility-check',issuedAt,issuer:pair.publicKey(),txHash:result.hash});
writeFileSync(new URL('../proof.json',import.meta.url),JSON.stringify(proof,null,2)+'\n');
console.log(JSON.stringify(proof,null,2));
