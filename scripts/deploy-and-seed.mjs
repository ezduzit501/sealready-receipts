// Deploys the clearance-track contract to Stellar testnet and seeds it with a
// fictional story that reaches every state of the track:
//   A  Arkansas sealing, helped by legal aid, granted by the clerk  -> Cleared
//   B  Texas nondisclosure, self-help, filed with the clerk          -> Active
//   C  Arizona set aside, heard and denied                          -> Denied
//   D  Arkansas expunction, withdrawn by the applicant              -> Withdrawn
//   E  Arkansas sealing, granted, then rescinded as entered in error -> Rescinded
// It also grants and revokes a role so the revoke path is on chain.
//
// Every account is a fresh throwaway testnet keypair funded by friendbot.
// No secret key is written to disk or printed. The public record (contract ID,
// wasm hash, every transaction hash) goes to deployments/testnet.json and
// web/deployment.json. All dockets, salts, offices and evidence are fictional.
//
// Usage: npm ci --prefix scripts && node scripts/deploy-and-seed.mjs   (Node 20+)

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RPC_URL = process.env.RPC_URL || "https://soroban-testnet.stellar.org";
const FRIENDBOT = process.env.FRIENDBOT_URL || "https://friendbot.stellar.org";
const PASSPHRASE = Networks.TESTNET;
const EXPLORER = "https://stellar.expert/explorer/testnet";
const WASM_FILE = "artifacts/clearance_track.wasm";

// Same numbers as the contract enums.
const ROLE = { LegalAid: 1, Clerk: 2 };
const REMEDY = { Sealing: 1, Expunction: 2, Nondisclosure: 3, SetAside: 4 };

const server = new rpc.Server(RPC_URL);
const log = (...a) => console.log(new Date().toISOString(), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const txs = [];

// ---------- helpers ----------

async function fund(label) {
  const kp = Keypair.random();
  for (let attempt = 1; attempt <= 5; attempt++) {
    const res = await fetch(`${FRIENDBOT}?addr=${kp.publicKey()}`);
    if (res.ok) {
      log(`funded ${label}: ${kp.publicKey()}`);
      return kp;
    }
    log(`friendbot ${res.status} for ${label}, retry ${attempt}`);
    await sleep(3000 * attempt);
  }
  throw new Error(`friendbot failed for ${label}`);
}

async function submit(signer, op, label) {
  const account = await server.getAccount(signer.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(op)
    .setTimeout(120)
    .build();
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(signer);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new Error(`${label}: send failed ${JSON.stringify(sent.errorResult ?? sent)}`);
  }
  const hash = sent.hash;
  for (let i = 0; i < 60; i++) {
    const got = await server.getTransaction(hash);
    if (got.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      const value = got.returnValue ? scValToNative(got.returnValue) : null;
      txs.push({ label, hash, url: `${EXPLORER}/tx/${hash}`, ledger: got.ledger });
      log(`ok ${label} ${hash}`);
      return { hash, value };
    }
    if (got.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new Error(`${label}: transaction ${hash} failed`);
    }
    await sleep(1500);
  }
  throw new Error(`${label}: timed out waiting for ${hash}`);
}

const u32 = (v) => nativeToScVal(v, { type: "u32" });
const u64 = (v) => nativeToScVal(BigInt(v), { type: "u64" });
const str = (v) => nativeToScVal(v, { type: "string" });
const bytes32 = (buf) => nativeToScVal(Buffer.from(buf));
const none = () => xdr.ScVal.scvVoid();
const addr = (kpOrKey) => new Address(typeof kpOrKey === "string" ? kpOrKey : kpOrKey.publicKey()).toScVal();

const sha256 = (data) => createHash("sha256").update(data).digest();
const nowSecs = () => Math.floor(Date.now() / 1000);
/** SHA-256 of a fictional label. Stands in for the hash of an off-chain file. */
const evidence = (label) => sha256(`fictional demo evidence: ${label}`);

/** Same encoding as web/sim.js commitmentPreimage: "<STATE>|<DOCKET>|<SALT>". */
function commitment(state, docket, salt) {
  return sha256(`${state}|${docket.trim().toUpperCase().replace(/\s+/g, " ")}|${salt}`);
}

// ---------- main ----------

async function main() {
  const latest = await server.getLatestLedger();
  const protocol = Number(latest.protocolVersion);
  log(`testnet ledger ${latest.sequence}, protocol ${protocol}`);
  if (protocol < 30) {
    throw new Error(`testnet protocol ${protocol} is older than 30; this build targets soroban-sdk 30`);
  }

  const wasm = readFileSync(join(ROOT, WASM_FILE));
  const wasmHash = sha256(wasm);
  log(`using ${WASM_FILE}, sha256 ${wasmHash.toString("hex")}`);

  // Roles. In production the admin is a multisig held by the court system
  // and role keys belong to real offices. Here every key is a throwaway.
  const admin = await fund("admin");
  const legalAid = await fund("legal aid, Arkansas (fictional)");
  const clerkAR = await fund("clerk, Arkansas (fictional)");
  const clerkTX = await fund("clerk, Texas (fictional)");
  const clerkAZ = await fund("clerk, Arizona (fictional)");
  // One fresh pseudonymous address per track, as the README recommends.
  const applicants = {};
  for (const k of ["A", "B", "C", "D", "E"]) applicants[k] = await fund(`applicant ${k} (fictional)`);
  // Never signs, so it needs no funding. Used to show grant then revoke.
  const retired = Keypair.random();

  // 1. Upload wasm and deploy with the admin as constructor argument.
  await submit(admin, Operation.uploadContractWasm({ wasm }), "upload wasm");
  const created = await submit(
    admin,
    Operation.createCustomContract({
      address: new Address(admin.publicKey()),
      wasmHash,
      salt: randomBytes(32),
      constructorArgs: [addr(admin)],
    }),
    "deploy contract",
  );
  const contractId = created.value;
  log(`contract ${contractId}`);

  const call = (signer, method, args, label) =>
    submit(signer, new Contract(contractId).call(method, ...args), label);

  // 2. Register fictional role holders.
  const grant = (holder, role, state, label) =>
    call(admin, "grant_role", [addr(holder), u32(role), str(state), str(label)], `admin grants ${label}`);
  await grant(legalAid, ROLE.LegalAid, "AR", "Fictional Delta Legal Aid");
  await grant(clerkAR, ROLE.Clerk, "AR", "Fictional Faulkner County Circuit Clerk");
  await grant(clerkTX, ROLE.Clerk, "TX", "Fictional Bexar County District Clerk");
  await grant(clerkAZ, ROLE.Clerk, "AZ", "Fictional Pima County Clerk of Court");
  await grant(retired, ROLE.LegalAid, "AR", "Fictional Retired Legal Clinic");
  await call(admin, "revoke_role", [addr(retired)], "admin revokes Fictional Retired Legal Clinic");

  // 3. Fictional tracks. Salts are random per run; track A's opening is
  // published in deployment.json so the docket check can be tried.
  const openings = {
    A: { state: "AR", docket: "60CR-14-0042", remedy: REMEDY.Sealing },
    B: { state: "TX", docket: "2017-CR-1188", remedy: REMEDY.Nondisclosure },
    C: { state: "AZ", docket: "CR2012-004417", remedy: REMEDY.SetAside },
    D: { state: "AR", docket: "23CR-16-0907", remedy: REMEDY.Expunction },
    E: { state: "AR", docket: "60CR-11-0310", remedy: REMEDY.Sealing },
  };
  const ids = {};
  const commitments = {};
  for (const [k, o] of Object.entries(openings)) {
    o.salt = randomBytes(32).toString("hex");
    commitments[k] = commitment(o.state, o.docket, o.salt);
    const r = await call(
      applicants[k],
      "open",
      [addr(applicants[k]), bytes32(commitments[k]), str(o.state), u32(o.remedy)],
      `${k}: applicant opens track (${o.state})`,
    );
    ids[k] = Number(r.value);
  }

  const elig = (signer, k, label) =>
    call(signer, "check_eligibility", [addr(signer), u32(ids[k]), bytes32(evidence(`${k} ${label}`)), none()], `${k}: ${label}`);
  const prep = (signer, k, label) =>
    call(signer, "prepare_petition", [addr(signer), u32(ids[k]), bytes32(evidence(`${k} ${label}`))], `${k}: ${label}`);
  const file = (signer, k, label) =>
    call(signer, "file_petition", [addr(signer), u32(ids[k]), bytes32(evidence(`${k} ${label}`))], `${k}: ${label}`);
  const hearing = (signer, k, at, label) =>
    call(signer, "set_hearing", [addr(signer), u32(ids[k]), u64(at), bytes32(evidence(`${k} ${label}`))], `${k}: ${label}`);
  const decide = (method, signer, k, label) =>
    call(signer, method, [addr(signer), u32(ids[k]), bytes32(evidence(`${k} ${label}`))], `${k}: ${label}`);

  // A: legal aid carries it, clerk sets a hearing and grants. Cleared.
  await elig(legalAid, "A", "legal aid records eligibility check");
  await prep(legalAid, "A", "legal aid records petition prepared");
  await file(legalAid, "A", "legal aid records petition filed");
  await hearing(clerkAR, "A", nowSecs(), "clerk records hearing held today");
  await decide("grant_order", clerkAR, "A", "clerk records order granted");

  // B: self-help in Texas, filed with the clerk, waiting.
  await elig(applicants.B, "B", "applicant records own eligibility check");
  await prep(applicants.B, "B", "applicant records petition prepared");
  await file(clerkTX, "B", "clerk records petition filed");

  // C: Arizona, heard and denied.
  await elig(applicants.C, "C", "applicant records own eligibility check");
  await prep(applicants.C, "C", "applicant records petition prepared");
  await file(clerkAZ, "C", "clerk records petition filed");
  await hearing(clerkAZ, "C", nowSecs(), "clerk records hearing held today");
  await decide("deny", clerkAZ, "C", "clerk records denial");

  // D: withdrawn by the applicant.
  await elig(legalAid, "D", "legal aid records eligibility check");
  await call(applicants.D, "withdraw", [u32(ids.D)], "D: applicant withdraws");

  // E: granted without a hearing, then rescinded as entered in error.
  await elig(legalAid, "E", "legal aid records eligibility check");
  await prep(legalAid, "E", "legal aid records petition prepared");
  await file(clerkAR, "E", "clerk records petition filed");
  await hearing(clerkAR, "E", 0, "clerk records no hearing required");
  await decide("grant_order", clerkAR, "E", "clerk records order granted");
  await decide("rescind", clerkAR, "E", "clerk rescinds order entered in error");

  const hex = (b) => Buffer.from(b).toString("hex");
  const out = {
    network: "testnet",
    rpcUrl: RPC_URL,
    networkPassphrase: PASSPHRASE,
    protocolVersion: protocol,
    sorobanSdk: "30.1.0",
    contractId,
    contractUrl: `${EXPLORER}/contract/${contractId}`,
    wasmFile: WASM_FILE,
    wasmSha256: wasmHash.toString("hex"),
    deployedAt: new Date().toISOString(),
    note: "All accounts are throwaway testnet keys. All dockets, salts, offices and evidence are fictional demo data.",
    accounts: {
      admin: admin.publicKey(),
      legalAidAR: legalAid.publicKey(),
      clerkAR: clerkAR.publicKey(),
      clerkTX: clerkTX.publicKey(),
      clerkAZ: clerkAZ.publicKey(),
      revokedLegalAid: retired.publicKey(),
      applicants: Object.fromEntries(Object.entries(applicants).map(([k, v]) => [k, v.publicKey()])),
    },
    demoTracks: {
      cleared: ids.A,
      inProgress: ids.B,
      denied: ids.C,
      withdrawn: ids.D,
      rescinded: ids.E,
    },
    commitments: Object.fromEntries(Object.entries(commitments).map(([k, v]) => [k, hex(v)])),
    fictionalOpening: {
      track: ids.A,
      state: openings.A.state,
      docket: openings.A.docket,
      salt: openings.A.salt,
      note: "Fictional docket and salt for demo track A, published so anyone can try the docket check. A real applicant never publishes the salt.",
    },
    transactions: txs,
  };
  mkdirSync(join(ROOT, "deployments"), { recursive: true });
  writeFileSync(join(ROOT, "deployments/testnet.json"), JSON.stringify(out, null, 2) + "\n");
  writeFileSync(join(ROOT, "web/deployment.json"), JSON.stringify(out, null, 2) + "\n");
  log(`wrote deployments/testnet.json and web/deployment.json (${txs.length} transactions)`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
