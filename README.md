# SealReady Receipts

**Record clearing proof, record stays private.**

DoraHacks build 57487. Stellar testnet proof of concept, built during Stellar Hacks: Full Orbit by James Hensley, Reclaimed Ventures.

Built for legal aid, reentry programs, and record clearing applicants.

## The problem

People clearing a record must prove eligibility checks, filings, and hearings to multiple offices. The record itself should not travel with every proof request.

## The build

SealReady Receipts anchors only a hash of each step, never the record itself. The applicant chooses what to reveal, and a verifier recomputes the hash.

Categories: eligibility-check, filing, hearing.

## Judge quickstart (about a minute)

```bash
npm install
npm test
npm start
# open http://localhost:4173
```

1. On the page, click **Create receipt hash**.
2. Paste that hash into the verify box, change one character in the record text, and create again. The verdict flips to no match. That is the tamper check.
3. Open the transaction link below and confirm the hash memo and the `sealready_receipt` ManageData entry on Stellar testnet.

Verify the committed proof first. `npm run demo` creates a fresh Friendbot-funded testnet account, anchors a new hash, and **overwrites `proof.json`**. Run it last, or copy `proof.json` first.

## Stellar testnet proof

Source: `proof.json` in this repo.

| Field | Value |
|---|---|
| Network | Stellar testnet |
| Category | `eligibility-check` |
| Issued at | `2026-12-29T14:14:06.400Z` |
| Receipt hash | `b3b519268e4a2f65cd1c7adcb2185ac58d964d59077f0cd0978057891df78aac` |
| Issuer | [`GBNBOJXXHUTPHFOW5FSHQYDFWPE52N5L4E7GSNMZLBEAB6E24RRX5I6V`](https://stellar.expert/explorer/testnet/account/GBNBOJXXHUTPHFOW5FSHQYDFWPE52N5L4E7GSNMZLBEAB6E24RRX5I6V) |
| Transaction | [`71dcd975ae873873a51beb030cc94438722a54437de6a43bb82c169f59499b6f`](https://stellar.expert/explorer/testnet/tx/71dcd975ae873873a51beb030cc94438722a54437de6a43bb82c169f59499b6f) |
| Personal data on chain | None. Hash only. |

## How it works

1. The private record stays off chain with its owner.
2. The app creates a SHA-256 hash from subject ID, category, timestamp, and record text (`src/receipt.js`).
3. `npm run demo` anchors that hash on Stellar testnet with ManageData (`sealready_receipt`) and a hash memo (`src/demo-testnet.js`).
4. A verifier recomputes the hash from the record the owner chooses to reveal, and compares it with the anchored hash.

There is no Soroban contract in this build. The anchor is a classic Stellar transaction. The demo key is a throwaway testnet key generated in memory and never saved or printed, so the issuer above proves the anchor happened, not a production identity.

## What is on chain, and what is not

On chain: receipt hash, ManageData entry name, issuer account, transaction timestamp.

Never on chain: record text, names, addresses, amounts, or document contents.

## Honest scope

Working testnet proof of concept. Production identity, sponsor countersignature, payments, legal advice, and mainnet deployment are not claimed.

## Organizer checklist

- Public repo with full source: this repo. App source is in `src/`, front end source is `public/index.html`, tests are in `test/`, and proof data is in `proof.json` and `SUBMISSION.md`.
- Who it is for: legal aid, reentry programs, and record clearing applicants.
- How it works: see "How it works" above. Private record stays off chain, only its SHA-256 hash is anchored.
- Stellar proof: no Soroban contract is claimed in this build. The Stellar testnet transaction is `71dcd975ae873873a51beb030cc94438722a54437de6a43bb82c169f59499b6f`, issuer `GBNBOJXXHUTPHFOW5FSHQYDFWPE52N5L4E7GSNMZLBEAB6E24RRX5I6V`, receipt hash `b3b519268e4a2f65cd1c7adcb2185ac58d964d59077f0cd0978057891df78aac`, also in `proof.json` above.
- Live link: no public live demo link is claimed for this repo. Run it locally with the command below.
- Video: no YouTube or Vimeo link is claimed in this README, and no hosted demo video is claimed. Video is optional for this hackathon.
- Unfinished or mocked: testnet proof of concept, throwaway Friendbot-funded issuer key generated in memory and never saved, so the issuer proves the anchor happened and is not a production identity. Production identity, sponsor countersignature, payments, telephony or office integration, legal advice where relevant, and mainnet deployment are not claimed. See "Honest scope" above.

## How to run

Environment variables: none required. No secrets are needed to run tests, serve the front end, or verify the committed proof. `npm run demo` creates a fresh throwaway testnet account, anchors a new hash, and overwrites `proof.json`, so verify the committed proof first and run demo last.

```bash
npm install
npm test
npm start
# open http://localhost:4173

# Optional, last: anchor a fresh testnet proof and overwrite proof.json
npm run demo
```
