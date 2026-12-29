import { createHash } from 'node:crypto';
export function receiptHash({subjectId, category, documentText, issuedAt}) {
  if (!subjectId || !category || !documentText || !issuedAt) throw new Error('missing receipt field');
  return createHash('sha256').update([subjectId,category,issuedAt,documentText].join('|')).digest('hex');
}
export function verifyReceipt(input, expected) { return receiptHash(input) === expected; }
export function publicProof({hash, category, issuedAt, issuer, txHash}) {
  return {hash, category, issuedAt, issuer, txHash, network:'Stellar testnet', personalDataOnChain:false};
}
