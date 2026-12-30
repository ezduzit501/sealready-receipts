# Deployments

`testnet.json` is written by `node scripts/deploy-and-seed.mjs` (or the
"Deploy to testnet" workflow). It is not in the repo yet: the new
clearance-track contract is **pending deploy**.

The file holds only public data: contract ID, wasm hash, public keys of the
throwaway demo accounts, and every transaction hash with a stellar.expert link.
No secret key is ever written.
