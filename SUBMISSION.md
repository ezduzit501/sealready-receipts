# SealReady Receipts submission copy

Status: Submitted. DoraHacks build 57487

## Name

SealReady Receipts

## Tagline

Record clearing proof, record stays private.

## Short description

SealReady Receipts anchors only a hash of each step, never the record itself. The applicant chooses what to reveal, and a verifier recomputes the hash.

## Problem

People clearing a record must prove eligibility checks, filings, and hearings to multiple offices. The record itself should not travel with every proof request.

## Solution

SealReady Receipts anchors only a hash of each step, never the record itself. The applicant chooses what to reveal, and a verifier recomputes the hash. Categories: eligibility-check, filing, hearing.

## How Stellar is used

The private record stays off chain. The app hashes subject ID, category, timestamp, and record text with SHA-256 (`src/receipt.js`), then anchors only that hash on Stellar testnet with a ManageData entry named `sealready_receipt` and a hash memo (`src/demo-testnet.js`). A verifier recomputes the hash from the record the owner chooses to reveal. No personal data or document text is stored on chain. There is no Soroban contract in this build, and none is claimed.

## Proof

- Network: Stellar testnet
- Category: `eligibility-check`
- Issued at: `2026-12-29T14:14:06.400Z`
- Receipt hash: `b3b519268e4a2f65cd1c7adcb2185ac58d964d59077f0cd0978057891df78aac`
- Issuer: `GBNBOJXXHUTPHFOW5FSHQYDFWPE52N5L4E7GSNMZLBEAB6E24RRX5I6V` (https://stellar.expert/explorer/testnet/account/GBNBOJXXHUTPHFOW5FSHQYDFWPE52N5L4E7GSNMZLBEAB6E24RRX5I6V)
- Transaction: `71dcd975ae873873a51beb030cc94438722a54437de6a43bb82c169f59499b6f` (https://stellar.expert/explorer/testnet/tx/71dcd975ae873873a51beb030cc94438722a54437de6a43bb82c169f59499b6f)

## Judge quickstart

```bash
npm install
npm test
npm start
# open http://localhost:4173
```

Create a receipt hash on the page, paste it into the verify box, change one character in the record, and create again to see the mismatch. Then open the transaction link above. Note: `npm run demo` anchors a fresh hash from a new Friendbot-funded testnet account and overwrites `proof.json`, so verify the committed proof first.

## 60 second video script

0:00 to 0:10. "Record clearing proof, record stays private. People clearing a record must prove eligibility checks, filings, and hearings to multiple offices. The record itself should not travel with every proof request."
0:10 to 0:30. Show the page. Create a receipt hash. Point out the record text never leaves the browser in this step.
0:30 to 0:45. Paste the hash into the verify box, change one character, create again, show the no match verdict.
0:45 to 0:60. Open the Stellar Expert transaction. Show the hash memo and the `sealready_receipt` entry. Close with the honest scope line below.

## Honest scope

Working testnet proof of concept built during Stellar Hacks: Full Orbit by James Hensley, Reclaimed Ventures. Production identity, sponsor countersignature, payments, legal advice, and mainnet deployment are not claimed.

## Still needed before submitting or updating

- Public repo URL pasted into the submission form (no repo URL is recorded in this folder).
- Live demo URL, or a clear note that judges run it locally with the quickstart above.
- 60 second video recorded from the script above.
- Logo from `public/logo.png` where present.
