# SealReady Receipts: DoraHacks submission text

DoraHacks build 57487. Stellar Hacks: Full Orbit.

## Name

SealReady Receipts

## Tagline

Record clearing proof. The record stays private.

## Short description

A Soroban contract that tracks a record clearing case (sealing, expunction, nondisclosure, set aside) through ordered, role-signed steps. Once a clerk key records the order, an employer, landlord or program confirms it with one code. No name, docket number or record goes on chain.

## Who it is for

Applicants clearing a record, the legal aid groups that help them, court clerk offices, and the employers, landlords and reentry programs that need to confirm an order.

## Problem

Clearing a record is a sequence of steps, and people have to prove progress along the way without handing over the record. After the order is granted, people still get turned away because nobody can quickly confirm it is real and current.

## How it works

- The admin registers role holders: LegalAid (legal aid groups, nonprofits) and Clerk (a court clerk office key), each scoped to one state. Roles can be revoked.
- The applicant opens a track from a pseudonymous address with a case commitment: SHA-256 of state, docket number and a secret salt the applicant keeps.
- Steps go in strict order, each signed by an allowed role: eligibility checked (applicant or legal aid), petition prepared (applicant or legal aid), petition filed (legal aid or clerk), hearing set (clerk), order granted or denied (clerk). The applicant can withdraw. A clerk can rescind a granted order entered in error.
- Each step stores the signer, the time and the SHA-256 of an off-chain evidence file.
- `verify_cleared(commitment)` returns cleared, remedy, state, cleared_at, the clerk key, and whether that key still holds the Clerk role.
- A verifier who already has the docket from a background report can take the applicant's salt and recompute the commitment in the browser.

## How Stellar is used

Soroban contract on soroban-sdk 30.1.0 with a constructor, typed errors, contract types, events on every state change, `require_auth` per role, `env.crypto().sha256`, and persistent storage with TTL extension. The static web app reads the contract over Soroban RPC with `@stellar/stellar-sdk` 16.4 by simulating read-only calls. The deploy script uses `uploadContractWasm` and `createCustomContract` with constructor arguments.

## Proof

- `clearance-track` contract ID: `CBDHX6JSXDU7VU5O7YUXLHNNCFS2LKCPTASFY2V3WKL2AC6LII24IE6V` (https://stellar.expert/explorer/testnet/contract/CBDHX6JSXDU7VU5O7YUXLHNNCFS2LKCPTASFY2V3WKL2AC6LII24IE6V). Deploy transaction: `c4c0d87b21c4a9e4d83b56f4cf0cb2379f7f2f7024da2ac432fd29775d29b0f2`. All 34 transactions are in `deployments/testnet.json`.
- v1 proof (earlier version of this repo, classic ManageData transaction, no contract): https://stellar.expert/explorer/testnet/tx/71dcd975ae873873a51beb030cc94438722a54437de6a43bb82c169f59499b6f. Made by the earlier code, kept in `proofs/v1-2026-12-25.json`.

## How to run

```bash
cargo test
npm test
npm start            # http://localhost:4173
npm ci --prefix scripts && node scripts/deploy-and-seed.mjs
```

No environment variables required.

## Honest scope

Real: the contract and its 31 tests, the compiled wasm, the web verify box, stepper and docket check, and the sandbox that mirrors the contract rules (22 tests). Fictional: every person, office, docket and evidence file in the demo. Not done: any real court or legal aid use, holder binding beyond the docket check. Not legal advice. Not a court or government service.

## Builder

James Hensley, founder of Reclaimed Ventures LLC (SealReady and On Paper), Conway, Arkansas. Part of SealReady (https://sealready.online).
