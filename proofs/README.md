# v1 proof (earlier version of this repo)

`v1-2026-12-25.json` is the testnet proof made by the **first version** of
SealReady Receipts, before the rebuild into the clearance-track contract.

That version had no Soroban contract. Its script anchored one SHA-256 receipt
hash on Stellar testnet with a classic transaction: a ManageData entry named
`sealready_receipt` plus a hash memo, sent from a throwaway Friendbot-funded
account. The file's own `issuedAt` field is `2026-12-29T14:14:06.400Z`.

- Transaction: https://stellar.expert/explorer/testnet/tx/71dcd975ae873873a51beb030cc94438722a54437de6a43bb82c169f59499b6f
- Issuer: https://stellar.expert/explorer/testnet/account/GBNBOJXXHUTPHFOW5FSHQYDFWPE52N5L4E7GSNMZLBEAB6E24RRX5I6V

The code that made it was removed in the rebuild and stays in git history
(commit `80750cd` and earlier). This proof is not evidence for the new
contract. The new contract's proof goes in `deployments/testnet.json` once it
is deployed.
