# SealReady Receipts

**Record clearing proof. The record stays private.**

A Soroban contract (`clearance-track`) that tracks a record clearing case through ordered, role-signed steps, and lets an employer, landlord or program confirm a granted order with one code. No name, docket number or record goes on chain.

DoraHacks build 57487, Stellar Hacks: Full Orbit. Not legal advice. Not a court or government service.

## Who it is for

- **Applicants** clearing a record by sealing, expunction, nondisclosure or set aside.
- **Legal aid groups and nonprofits** that help them through eligibility and paperwork.
- **Court clerk offices** that record filings, hearings and orders.
- **Employers, landlords and reentry programs** that need to confirm an order fast.

## The problem

Clearing a record is a sequence: check eligibility, prepare the petition, file it, get a hearing or a ruling, get the order. People have to show progress to employers, landlords and programs along the way, and the usual way to show it is to hand over the record itself.

After the order is granted, the problem gets worse, not better. Background checks can lag behind the court. The person holding the order is asked to prove it, and the verifier has no quick way to confirm it is real and current.

## How it works

1. The admin registers role holders. `LegalAid` for legal aid groups and nonprofits. `Clerk` for a court clerk office key. Each holder is scoped to one state code. The admin can revoke.
2. The applicant opens a track from a pseudonymous address. They pass a **case commitment**: `SHA-256("<STATE>|<DOCKET>|<SALT>")`. The salt is 32 random bytes the applicant keeps. Without it, nobody can test docket numbers against the commitment.
3. Steps go in order. Each one stores who signed, when, and the SHA-256 of an off-chain evidence file (a worksheet, a file-stamped petition, a notice of hearing, the signed order).
4. When a clerk records the order, `verify_cleared(commitment)` returns `cleared: true` with the remedy, state, time and clerk key, plus whether that key still holds the Clerk role.
5. The applicant shares the commitment, not the docket. A verifier who already has the docket from a background report can instead take the applicant's salt and recompute the commitment locally.

```mermaid
stateDiagram-v2
    [*] --> Opened: open (applicant)
    Opened --> EligibilityChecked: check_eligibility (applicant or legal aid)
    EligibilityChecked --> PetitionPrepared: prepare_petition (applicant or legal aid)
    PetitionPrepared --> PetitionFiled: file_petition (legal aid or clerk)
    PetitionFiled --> HearingSet: set_hearing (clerk, 0 = no hearing)
    HearingSet --> OrderGranted: grant_order (clerk)
    HearingSet --> Denied: deny (clerk)
    OrderGranted --> Rescinded: rescind (clerk)
    Opened --> Withdrawn: withdraw (applicant)
    EligibilityChecked --> Withdrawn
    PetitionPrepared --> Withdrawn
    PetitionFiled --> Withdrawn
    HearingSet --> Withdrawn
    Denied --> [*]
    Withdrawn --> [*]
```

```mermaid
sequenceDiagram
    participant A as Applicant
    participant L as Legal aid
    participant C as Clerk key
    participant K as clearance-track
    participant E as Employer
    A->>K: open(applicant, commitment, "AR", Sealing)
    L->>K: check_eligibility, prepare_petition, file_petition
    C->>K: set_hearing, grant_order
    A-->>E: shares the commitment (64 hex)
    E->>K: verify_cleared(commitment), read only
    K-->>E: cleared, Sealing, AR, cleared_at, clerk, clerk_active
```

## Contract API

`contracts/clearance-track/src/lib.rs`. Every state-changing call uses `require_auth` on the signer named in the table, emits an event, and bumps storage TTLs.

| Function | Who signs | Effect |
|---|---|---|
| `__constructor(admin)` | deployer | Sets the admin. |
| `grant_role(holder, role, state, label)` | admin | Registers a LegalAid or Clerk for one state. One role per address. |
| `revoke_role(holder)` | admin | Removes the role. Past steps stay. Clearances it granted show `clerk_active: false`. |
| `transfer_admin(new_admin)` | admin | Hands over the admin key. |
| `open(applicant, case_commitment, state, remedy)` | applicant | Opens a track. Commitment must be unique and non-zero. Max 10 tracks per address. |
| `check_eligibility(actor, id, evidence_hash, check_ref)` | applicant or LegalAid (same state) | Step 1. `check_ref` can hold the hash of a paid SealReady Check request. |
| `prepare_petition(actor, id, evidence_hash)` | applicant or LegalAid | Step 2. |
| `file_petition(actor, id, evidence_hash)` | LegalAid or Clerk | Step 3. The applicant cannot sign it. |
| `set_hearing(clerk, id, hearing_at, evidence_hash)` | Clerk | Step 4. `hearing_at = 0` means no hearing is required. |
| `grant_order(clerk, id, evidence_hash)` | Clerk | Step 5. Sets `cleared_at` and the clerk. Emits `cleared`. |
| `deny(clerk, id, evidence_hash)` | Clerk | Step 5, other outcome. Ends the track. |
| `withdraw(id)` | applicant | Ends an active track. |
| `rescind(clerk, id, evidence_hash)` | Clerk | Records that a granted order was vacated or entered in error. `cleared` turns false. |
| `verify_cleared(case_commitment)` | nobody (read) | `Option<Clearance>`: track id, cleared, status, remedy, state, cleared_at, clerk, clerk_active. |
| `commitment_matches(case_commitment, preimage)` | nobody (read) | True if SHA-256(preimage) equals the commitment. The web app runs the same check locally so the preimage never leaves the browser. |
| `get_track`, `list`, `count`, `track_id_of`, `tracks_of`, `role_of`, `admin` | nobody (read) | Public reads. No personal data in any of them. |

Rules the contract enforces: steps in strict order; no step twice; role and state must match the track; the applicant can never record a legal aid or clerk step on their own track, even if that address also holds a role; zero hashes are rejected; state codes are two uppercase letters; labels are 1 to 64 bytes. Typed errors `#1` to `#16` are listed in `Error` in `lib.rs`.

## Stellar tech used

- Soroban smart contract, `soroban-sdk` 30.1.0, Rust 2021, `wasm32v1-none`.
- Constructor arguments (`__constructor`), typed `#[contracterror]` errors, `#[contracttype]` structs and integer enums, `#[contractevent]` events.
- `require_auth` per role, `env.crypto().sha256` for the commitment check.
- Instance storage for admin and counter, persistent storage for tracks, roles and the commitment index, with TTL extension on every touch.
- Front end reads the contract with `@stellar/stellar-sdk` 16.4 by simulating read-only calls against Soroban RPC. No wallet, no signing.
- Deploy script: `Operation.uploadContractWasm`, `Operation.createCustomContract` with constructor args, `rpc.Server.prepareTransaction`.

## How to run

Environment variables: none required. No secrets needed.

```bash
# Contract: 31 tests, including auth, error paths and a run against the committed wasm
cargo test

# Simulation logic used by the web app: 22 tests, including checks that its
# error codes and enum numbers match lib.rs
npm test

# Web app at http://localhost:4173
npm start
# or, without npx: python3 -m http.server 4173 --directory web

# Deploy your own copy to testnet and seed the fictional demo story
npm ci --prefix scripts && node scripts/deploy-and-seed.mjs
```

**Deploy from GitHub, no local setup:** open this repo's **Actions** tab, pick **Deploy to testnet**, press **Run workflow**. It runs `scripts/deploy-and-seed.mjs` on GitHub's machines with fresh throwaway testnet accounts and commits `deployments/testnet.json` and `web/deployment.json` back to `main`.


The deploy script makes fresh friendbot-funded throwaway keys, uploads `artifacts/clearance_track.wasm`, deploys it, grants fictional roles, and seeds five fictional tracks: cleared (AR), in progress (TX), denied (AZ), withdrawn (AR), and granted then rescinded (AR). It also grants and revokes one role. It writes `deployments/testnet.json` and `web/deployment.json`. The web app then switches to live reads. The "Deploy to testnet" GitHub workflow (manual trigger) does the same and commits both files.

### Try it in the browser

1. Open the page. Without a deployment it runs in Sandbox mode with fictional data and says so in a banner.
2. Click **use a cleared track's code** under "Verify a clearance". You get the employer view.
3. Switch to **I have the docket number** and click **use its docket and salt**. The code is recomputed in your browser and checked.
4. In **Play every role**, pick a track and act as the applicant, legal aid, the Arkansas clerk or the Texas clerk. Disallowed actions show the same error the contract returns, for example `WrongJurisdiction (#10)`.
5. You can attach any file as evidence. It is hashed in your browser. Only the hash is used.

### Build the wasm

```bash
rustup target add wasm32v1-none
cargo install --locked stellar-cli   # stellar-cli 30.1.0 was used
stellar contract build --package clearance-track
sha256sum target/wasm32v1-none/release/clearance_track.wasm   # compare with artifacts/SHA256SUMS
```

The committed wasm was built with `stellar contract build` (stellar-cli 30.1.0). `soroban-sdk` 30 expects that command, so plain `cargo build` for wasm is refused. `sha256sum -c artifacts/SHA256SUMS` checks the committed bytes, which are the bytes the deploy script uploads.

## Testnet proof

**`clearance-track` is deployed on Stellar testnet** (December 31, 2026, protocol 30, by this repo's Deploy to testnet GitHub Action).

- Contract ID: `CBDHX6JSXDU7VU5O7YUXLHNNCFS2LKCPTASFY2V3WKL2AC6LII24IE6V` ([stellar.expert](https://stellar.expert/explorer/testnet/contract/CBDHX6JSXDU7VU5O7YUXLHNNCFS2LKCPTASFY2V3WKL2AC6LII24IE6V))
- Deploy transaction: `c4c0d87b21c4a9e4d83b56f4cf0cb2379f7f2f7024da2ac432fd29775d29b0f2` ([stellar.expert](https://stellar.expert/explorer/testnet/tx/c4c0d87b21c4a9e4d83b56f4cf0cb2379f7f2f7024da2ac432fd29775d29b0f2))
- Wasm SHA-256 on chain: `c352a211ef6d43456957124ee31499737f32817666b4813aa8f52bf399515e5a`, the same as `artifacts/SHA256SUMS`.
- All 34 transactions (upload, deploy and demo seeding), each labeled with its explorer link: [`deployments/testnet.json`](deployments/testnet.json).

**v1 proof, from the earlier version of this repo.** The first version had no contract. It anchored one SHA-256 receipt hash with a classic ManageData transaction. That proof was made by the earlier code, which the rebuild removed. It is kept in [`proofs/v1-2026-12-25.json`](proofs/v1-2026-12-25.json) and explained in [`proofs/README.md`](proofs/README.md).

- Transaction: [`71dcd975…99b6f`](https://stellar.expert/explorer/testnet/tx/71dcd975ae873873a51beb030cc94438722a54437de6a43bb82c169f59499b6f)
- Issuer: [`GBNBOJXX…RRX5I6V`](https://stellar.expert/explorer/testnet/account/GBNBOJXXHUTPHFOW5FSHQYDFWPE52N5L4E7GSNMZLBEAB6E24RRX5I6V)

## Honest scope

Real:
- The contract, its rules and its 31 tests. The compiled wasm and its hash.
- The web app's verify box, stepper and docket check. In Testnet mode they read the deployed contract.
- The sandbox simulation, tested against the same rules and error codes.

Simulated or fictional:
- Every person, office, docket, salt and evidence file in the demo. Role holders are throwaway keys, not real clerk offices or legal aid groups.
- The admin is a single throwaway key. In production it should be a multisig held by the court system or a state administrative office.

Not done:
- No court, clerk office or legal aid group uses this. No real records.
- No holder binding. The commitment shows that an order exists for that case. Linking it to the person in front of you still takes the docket check or an off-chain signature from the applicant's address.
- Metadata can still leak. State, remedy and dates are public. Use a fresh applicant address per track.
- No wallet writes in the web app. It is read only. Writes go through the deploy script or the Stellar CLI.
- A cleared result here does not replace a certified copy of the court's order.

## Related builds

Sibling entries cover generic attestations (Reentry Receipts) and paid eligibility checks (SealReady Check via x402). This one is the case-progress state machine. The `check_ref` field on step 1 is where a SealReady Check payment hash would go.

## Code map

```
contracts/clearance-track/src/lib.rs   Contract: types, errors, events, rules
contracts/clearance-track/src/test.rs  31 contract tests
artifacts/clearance_track.wasm         Release build, uploaded by the deploy script
artifacts/SHA256SUMS                   Hash of the committed wasm
scripts/deploy-and-seed.mjs            Testnet deploy plus fictional seed story
web/index.html, styles.css, app.js     Static front end, no build step
web/sim.js                             Contract rules mirrored in JavaScript
test/sim.test.mjs                      Tests for sim.js, including parity with lib.rs
proofs/                                v1 proof from the earlier version
deployments/                           Testnet deployment record (after deploy)
.github/workflows/                     CI and manual testnet deploy
```

## Builder

James Hensley, founder of Reclaimed Ventures LLC (SealReady and On Paper), Conway, Arkansas. Part of [SealReady](https://sealready.online).

## License

MIT. See [LICENSE](LICENSE).
