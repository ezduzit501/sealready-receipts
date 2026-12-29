# SealReady Receipts

Record clearing proof, record stays private.

Built for legal aid, reentry programs, and applicants. People clearing a record must prove eligibility checks, filings, and hearings to multiple offices. SealReady Receipts anchors only a hash of each step, never the record itself.

## How it works
1. The private record stays off chain with the owner.
2. The app creates a SHA-256 hash from subject ID, category, timestamp, and record text.
3. `npm run demo` anchors that hash on Stellar testnet with ManageData (`sealready_receipt`) and a hash memo.
4. A verifier recomputes the hash from the record the owner chooses to reveal.

Categories: eligibility-check, filing, hearing.

## Stellar testnet proof
See `proof.json` after running the demo. Explorer: https://stellar.expert/explorer/testnet/tx/71dcd975ae873873a51beb030cc94438722a54437de6a43bb82c169f59499b6f

No personal data or document text is stored on chain. The demo key is a throwaway testnet key generated in memory and never saved or printed.

## Run
```bash
npm install
npm test
npm run demo
npm start
```
Open http://localhost:4173 after `npm start`.

## Honest scope
Working testnet proof of concept built during Stellar Hacks: Full Orbit by James Hensley, Reclaimed Ventures. Production identity, sponsor countersignature, payments, and mainnet deployment are not claimed.
