# AGENTS.md: SealReady Receipts (clearance-track)

Commands for judges and coding agents. Environment variables: none required. Never add secrets, seed phrases or private keys.

```bash
cargo test                      # 31 contract tests
cargo fmt --all -- --check
cargo clippy --all-targets -- -D warnings
sha256sum -c artifacts/SHA256SUMS
npm test                        # 22 simulation tests (node --test)
npm start                       # web app on http://localhost:4173
npm ci --prefix scripts && node scripts/deploy-and-seed.mjs   # deploy your own testnet copy
```

Rebuild the wasm: `stellar contract build --package clearance-track` (stellar-cli 30.1.0).

Layout: contract in `contracts/clearance-track/src/lib.rs`, tests in `src/test.rs`, front end in `web/` (mirror of the rules in `web/sim.js`, tested by `test/sim.test.mjs`), deploy script in `scripts/`.

Proof: new contract `clearance-track` contract ID: `CBDHX6JSXDU7VU5O7YUXLHNNCFS2LKCPTASFY2V3WKL2AC6LII24IE6V` (https://stellar.expert/explorer/testnet/contract/CBDHX6JSXDU7VU5O7YUXLHNNCFS2LKCPTASFY2V3WKL2AC6LII24IE6V). Deploy transaction: `c4c0d87b21c4a9e4d83b56f4cf0cb2379f7f2f7024da2ac432fd29775d29b0f2`. All 34 transactions are in `deployments/testnet.json`. `proofs/v1-2026-12-25.json` is the earlier v1 proof, a classic ManageData transaction made by the earlier version of this repo.

Limits: testnet only, fictional demo data, not legal advice, not a court or government service.
