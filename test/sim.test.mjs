// Tests for web/sim.js, the local mirror of the clearance-track contract.
// Run with: node --test test/
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as sim from "../web/sim.js";

const { ROLE, REMEDY, STEP, STATUS, ERRORS } = sim;
const LIB = readFileSync(new URL("../contracts/clearance-track/src/lib.rs", import.meta.url), "utf8");

/** Reads `Name = N,` lines from a Rust enum in lib.rs. */
function rustEnum(name) {
  const m = LIB.match(new RegExp(`pub enum ${name} \\{([\\s\\S]*?)\\n\\}`));
  assert.ok(m, `enum ${name} not found in lib.rs`);
  return Object.fromEntries([...m[1].matchAll(/^\s+(\w+) = (\d+),/gm)].map((x) => [x[1], Number(x[2])]));
}

const H = (n) => n.toString(16).padStart(2, "0").repeat(32);
const ZERO = "0".repeat(64);
const C = { admin: "admin", aid: "aid-ar", clerk: "clerk-ar", txClerk: "clerk-tx", app: "applicant" };

function base() {
  let l = sim.createLedger(C.admin);
  l = sim.grantRole(l, { signer: C.admin, holder: C.aid, role: ROLE.LegalAid, state: "AR", label: "Fictional aid" });
  l = sim.grantRole(l, { signer: C.admin, holder: C.clerk, role: ROLE.Clerk, state: "AR", label: "Fictional clerk" });
  l = sim.grantRole(l, { signer: C.admin, holder: C.txClerk, role: ROLE.Clerk, state: "TX", label: "Fictional TX clerk" });
  return l;
}

function opened(l = base(), commitment = H(0xc1)) {
  return sim.openTrack(l, { signer: C.app, applicant: C.app, commitment, state: "AR", remedy: REMEDY.Sealing, now: 100 });
}

const step = (fn, l, actor, id, extra = {}) => fn(l, { signer: actor, actor, id, evidence: H(1), ...extra });

function toHearing() {
  let { ledger: l, id } = opened();
  l = step(sim.checkEligibility, l, C.aid, id);
  l = step(sim.preparePetition, l, C.aid, id);
  l = step(sim.filePetition, l, C.aid, id);
  l = step(sim.setHearing, l, C.clerk, id, { hearingAt: 500 });
  return { l, id };
}

const code = (fn, expected) => assert.throws(fn, (e) => e instanceof sim.SimError && e.code === expected);

test("error codes match the contract's Error enum", () => {
  assert.deepEqual(rustEnum("Error"), { ...ERRORS });
});

test("Role, Remedy, Step and Status numbers match the contract", () => {
  assert.deepEqual(rustEnum("Role"), { ...ROLE });
  assert.deepEqual(rustEnum("Remedy"), { ...REMEDY });
  assert.deepEqual(rustEnum("Step"), { ...STEP });
  assert.deepEqual(rustEnum("Status"), { ...STATUS });
});

test("limits match the contract constants", () => {
  assert.match(LIB, new RegExp(`MAX_TRACKS_PER_APPLICANT: u32 = ${sim.MAX_TRACKS_PER_APPLICANT};`));
  assert.match(LIB, new RegExp(`MAX_LABEL_LEN: u32 = ${sim.MAX_LABEL_LEN};`));
  assert.match(LIB, new RegExp(`MAX_PAGE: u32 = ${sim.MAX_PAGE};`));
});

test("commitment matches the vector the Rust test uses", async () => {
  const salt = "5b1f0c2e9a7d4e3b8c6a1f2d3e4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b";
  assert.equal(sim.commitmentPreimage("AR", "CR-2014-0042", salt), `AR|CR-2014-0042|${salt}`);
  assert.equal(
    await sim.computeCommitment("AR", "  cr-2014-0042 ", salt.toUpperCase()),
    "a7f3c35f16bb8b9d7890981cd39ff4608464ca5237c915654b81346835a22d40",
  );
  assert.ok(LIB.length > 0);
});

test("commitment inputs are validated and normalized", () => {
  assert.equal(sim.normalizeDocket("  60cr   14 0042 "), "60CR 14 0042");
  assert.throws(() => sim.commitmentPreimage("ar", "X", "a".repeat(64)), /State/);
  assert.throws(() => sim.commitmentPreimage("AR", "  ", "a".repeat(64)), /Docket/);
  assert.throws(() => sim.commitmentPreimage("AR", "X", "abc"), /Salt/);
  assert.equal(sim.randomSaltHex().length, 64);
  assert.notEqual(sim.randomSaltHex(), sim.randomSaltHex());
});

test("full story: open to cleared, then verify with the commitment alone", () => {
  let { ledger: l, id } = opened();
  assert.equal(id, 1);
  assert.equal(sim.verifyCleared(l, H(0xc1)).cleared, false);
  l = sim.checkEligibility(l, { signer: C.app, actor: C.app, id, evidence: H(1), checkRef: H(0xab), now: 200 });
  l = sim.preparePetition(l, { signer: C.aid, actor: C.aid, id, evidence: H(2), now: 300 });
  l = sim.filePetition(l, { signer: C.aid, actor: C.aid, id, evidence: H(3), now: 400 });
  l = sim.setHearing(l, { signer: C.clerk, actor: C.clerk, id, hearingAt: 900, evidence: H(4), now: 500 });
  l = sim.grantOrder(l, { signer: C.clerk, actor: C.clerk, id, evidence: H(5), now: 900 });
  const t = sim.getTrack(l, id);
  assert.equal(t.status, STATUS.Cleared);
  assert.equal(t.checkRef, H(0xab));
  assert.deepEqual(
    t.history.map((r) => [r.step, r.actor, r.at]),
    [
      [STEP.Opened, C.app, 100],
      [STEP.EligibilityChecked, C.app, 200],
      [STEP.PetitionPrepared, C.aid, 300],
      [STEP.PetitionFiled, C.aid, 400],
      [STEP.HearingSet, C.clerk, 500],
      [STEP.OrderGranted, C.clerk, 900],
    ],
  );
  assert.deepEqual(sim.verifyCleared(l, H(0xc1)), {
    trackId: 1,
    cleared: true,
    status: STATUS.Cleared,
    remedy: REMEDY.Sealing,
    state: "AR",
    clearedAt: 900,
    clerk: C.clerk,
    clerkActive: true,
  });
  assert.equal(l.events.at(-1).type, "cleared");
  code(() => step(sim.grantOrder, l, C.clerk, id), ERRORS.TrackClosed);
});

test("functions do not mutate the ledger they are given", () => {
  const { ledger: l, id } = opened();
  const before = JSON.stringify(l);
  step(sim.checkEligibility, l, C.aid, id);
  assert.equal(JSON.stringify(l), before);
});

test("steps must go in order and cannot repeat", () => {
  let { ledger: l, id } = opened();
  code(() => step(sim.preparePetition, l, C.aid, id), ERRORS.WrongStep);
  code(() => step(sim.filePetition, l, C.aid, id), ERRORS.WrongStep);
  code(() => step(sim.grantOrder, l, C.clerk, id), ERRORS.WrongStep);
  l = step(sim.checkEligibility, l, C.aid, id);
  code(() => step(sim.checkEligibility, l, C.aid, id), ERRORS.WrongStep);
  l = step(sim.preparePetition, l, C.aid, id);
  l = step(sim.filePetition, l, C.aid, id);
  code(() => step(sim.deny, l, C.clerk, id), ERRORS.WrongStep);
});

test("role gates: legal aid cannot decide, clerk cannot check eligibility, strangers cannot act", () => {
  let { ledger: l, id } = opened();
  code(() => step(sim.checkEligibility, l, C.clerk, id), ERRORS.NotAuthorized);
  code(() => step(sim.checkEligibility, l, "stranger", id), ERRORS.NotAuthorized);
  l = step(sim.checkEligibility, l, C.aid, id);
  l = step(sim.preparePetition, l, C.aid, id);
  l = step(sim.filePetition, l, C.clerk, id);
  code(() => step(sim.setHearing, l, C.aid, id), ERRORS.NotAuthorized);
  l = step(sim.setHearing, l, C.clerk, id);
  code(() => step(sim.grantOrder, l, C.aid, id), ERRORS.NotAuthorized);
});

test("a clerk from another state is rejected", () => {
  const { l, id } = toHearing();
  code(() => step(sim.grantOrder, l, C.txClerk, id), ERRORS.WrongJurisdiction);
});

test("the applicant cannot file or decide, even holding a clerk role", () => {
  let l = sim.grantRole(base(), { signer: C.admin, holder: C.app, role: ROLE.Clerk, state: "AR", label: "x" });
  let id;
  ({ ledger: l, id } = opened(l));
  l = step(sim.checkEligibility, l, C.app, id);
  l = step(sim.preparePetition, l, C.app, id);
  code(() => step(sim.filePetition, l, C.app, id), ERRORS.ApplicantCannotAct);
});

test("a missing signature fails with code 0", () => {
  const { ledger: l, id } = opened();
  code(() => sim.checkEligibility(l, { signer: C.app, actor: C.aid, id, evidence: H(1) }), 0);
  code(() => sim.withdraw(l, { signer: C.aid, id }), 0);
  code(() => sim.grantRole(l, { signer: C.app, holder: "x", role: ROLE.Clerk, state: "AR", label: "x" }), 0);
});

test("denial and withdrawal end the track", () => {
  const { l, id } = toHearing();
  const denied = step(sim.deny, l, C.clerk, id);
  assert.equal(sim.verifyCleared(denied, H(0xc1)).status, STATUS.Denied);
  code(() => sim.withdraw(denied, { signer: C.app, id }), ERRORS.TrackClosed);

  const w = sim.withdraw(l, { signer: C.app, id });
  assert.equal(sim.getTrack(w, id).step, STEP.Withdrawn);
  code(() => step(sim.grantOrder, w, C.clerk, id), ERRORS.TrackClosed);
});

test("rescind turns a clearance off and needs a cleared track", () => {
  const { l, id } = toHearing();
  code(() => step(sim.rescind, l, C.clerk, id), ERRORS.NotCleared);
  const g = step(sim.grantOrder, l, C.clerk, id);
  code(() => step(sim.rescind, g, C.aid, id), ERRORS.NotAuthorized);
  code(() => step(sim.rescind, g, C.txClerk, id), ERRORS.WrongJurisdiction);
  const r = step(sim.rescind, g, C.clerk, id);
  const v = sim.verifyCleared(r, H(0xc1));
  assert.equal(v.cleared, false);
  assert.equal(v.status, STATUS.Rescinded);
});

test("revoking the clerk marks the clearance clerkActive false", () => {
  const { l, id } = toHearing();
  let g = step(sim.grantOrder, l, C.clerk, id);
  g = sim.revokeRole(g, { signer: C.admin, holder: C.clerk });
  const v = sim.verifyCleared(g, H(0xc1));
  assert.equal(v.cleared, true);
  assert.equal(v.clerkActive, false);
  code(() => sim.revokeRole(g, { signer: C.admin, holder: C.clerk }), ERRORS.NoRole);
});

test("role grants are validated", () => {
  const l = base();
  const g = (o) => sim.grantRole(l, { signer: C.admin, holder: "new", role: ROLE.Clerk, state: "AZ", label: "ok", ...o });
  code(() => g({ state: "az" }), ERRORS.InvalidState);
  code(() => g({ state: "AZZ" }), ERRORS.InvalidState);
  code(() => g({ label: "" }), ERRORS.InvalidLabel);
  code(() => g({ label: "x".repeat(65) }), ERRORS.InvalidLabel);
  code(() => g({ holder: C.clerk }), ERRORS.RoleAlreadyAssigned);
  assert.equal(sim.roleOf(g({ label: "x".repeat(64) }), "new").state, "AZ");
});

test("open rejects bad input, duplicates and too many tracks", () => {
  const l = base();
  const o = (x) => sim.openTrack(l, { signer: C.app, applicant: C.app, commitment: H(9), state: "AR", remedy: REMEDY.Sealing, ...x });
  code(() => o({ commitment: ZERO }), ERRORS.EmptyCommitment);
  code(() => o({ state: "Arkansas" }), ERRORS.InvalidState);
  const { ledger: one } = opened(l, H(9));
  code(() => sim.openTrack(one, { signer: "b", applicant: "b", commitment: H(9), state: "TX", remedy: 3 }), ERRORS.CommitmentInUse);

  let many = l;
  for (let i = 0; i < sim.MAX_TRACKS_PER_APPLICANT; i++) ({ ledger: many } = opened(many, H(20 + i)));
  code(() => opened(many, H(99)), ERRORS.TooManyTracks);
  assert.equal(sim.tracksOf(many, C.app).length, sim.MAX_TRACKS_PER_APPLICANT);
});

test("zero evidence and zero check refs are rejected", () => {
  const { ledger: l, id } = opened();
  code(() => sim.checkEligibility(l, { signer: C.app, actor: C.app, id, evidence: ZERO }), ERRORS.EmptyEvidence);
  code(() => sim.checkEligibility(l, { signer: C.app, actor: C.app, id, evidence: H(1), checkRef: ZERO }), ERRORS.EmptyEvidence);
});

test("unknown commitments and ids", () => {
  const l = base();
  assert.equal(sim.verifyCleared(l, H(0x77)), null);
  code(() => sim.getTrack(l, 1), ERRORS.NotFound);
});

test("list pages like the contract", () => {
  let l = base();
  for (let i = 0; i < 3; i++) ({ ledger: l } = sim.openTrack(l, { signer: `a${i}`, applicant: `a${i}`, commitment: H(40 + i), state: "AR", remedy: 1 }));
  assert.equal(sim.count(l), 3);
  assert.equal(sim.list(l, 1, 20).length, 3);
  assert.equal(sim.list(l, 2, 1)[0].id, 2);
  assert.equal(sim.list(l, 0, 2).length, 1);
  assert.equal(sim.list(l, 4, 20).length, 0);
  assert.equal(sim.list(l, 1, 0xffffffff).length, 3);
});

test("availableActions explains what each role can do next", () => {
  const { ledger: l, id } = opened();
  const app = sim.availableActions(l, id, C.app);
  assert.equal(app.checkEligibility.ok, true);
  assert.equal(app.withdraw.ok, true);
  assert.equal(app.grantOrder.error, "WrongStep");
  const clerk = sim.availableActions(l, id, C.clerk);
  assert.equal(clerk.checkEligibility.error, "NotAuthorized");
  assert.equal(clerk.withdraw.error, "MissingSignature");
});

test("the fictional demo ledger has one track in each end state", async () => {
  const d = await sim.demoLedger();
  const s = (id) => sim.getTrack(d.ledger, id).status;
  assert.equal(s(d.ids.cleared), STATUS.Cleared);
  assert.equal(s(d.ids.inProgress), STATUS.Active);
  assert.equal(sim.getTrack(d.ledger, d.ids.inProgress).step, STEP.PetitionFiled);
  assert.equal(s(d.ids.denied), STATUS.Denied);
  assert.equal(s(d.ids.withdrawn), STATUS.Withdrawn);
  const o = sim.DEMO_OPENINGS.A;
  const c = await sim.computeCommitment(o.state, o.docket, o.salt);
  assert.equal(sim.verifyCleared(d.ledger, c).cleared, true);
  for (const t of sim.list(d.ledger, 1, 20)) assert.ok(t.applicant.startsWith("sim:"));
});
