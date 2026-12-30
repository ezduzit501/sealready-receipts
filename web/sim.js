// Local simulation of the clearance-track contract.
//
// Pure functions: each one takes a ledger, checks the same rules in the same
// order as contracts/clearance-track/src/lib.rs, and returns a new ledger or
// throws a SimError carrying the contract's error code. The web app uses this
// when no deployment exists, and for the sandbox. test/sim.test.mjs keeps it
// in step with the contract.
//
// Addresses in the simulation are plain labels such as "sim:applicant-a".
// They are fictional and are not Stellar addresses.

export const ROLE = Object.freeze({ LegalAid: 1, Clerk: 2 });
export const REMEDY = Object.freeze({ Sealing: 1, Expunction: 2, Nondisclosure: 3, SetAside: 4 });
export const STEP = Object.freeze({
  Opened: 0,
  EligibilityChecked: 1,
  PetitionPrepared: 2,
  PetitionFiled: 3,
  HearingSet: 4,
  OrderGranted: 5,
  Denied: 6,
  Withdrawn: 7,
  Rescinded: 8,
});
export const STATUS = Object.freeze({ Active: 0, Cleared: 1, Denied: 2, Withdrawn: 3, Rescinded: 4 });

/** Same names and numbers as the contract's `Error` enum. */
export const ERRORS = Object.freeze({
  NotFound: 1,
  NotAuthorized: 2,
  WrongStep: 3,
  TrackClosed: 4,
  CommitmentInUse: 5,
  InvalidState: 6,
  EmptyEvidence: 7,
  RoleAlreadyAssigned: 8,
  NoRole: 9,
  WrongJurisdiction: 10,
  InvalidLabel: 11,
  NotCleared: 12,
  TooManyTracks: 13,
  EmptyCommitment: 14,
  Overflow: 15,
  ApplicantCannotAct: 16,
});

export const ERROR_TEXT = Object.freeze({
  0: "Missing signature from the address this call needs.",
  1: "No track with that id.",
  2: "This signer does not hold a role allowed to record this step.",
  3: "That step is out of order.",
  4: "This track is no longer active.",
  5: "Another track already uses this commitment.",
  6: "State must be two uppercase letters.",
  7: "Evidence hash must not be empty.",
  8: "This address already holds a role. Revoke it first.",
  9: "This address holds no role.",
  10: "This role holder is registered for a different state.",
  11: "Label must be 1 to 64 characters.",
  12: "Only a cleared track can be rescinded.",
  13: "This applicant address has opened the maximum number of tracks.",
  14: "Commitment must not be empty.",
  15: "Counter overflow.",
  16: "The applicant cannot record a step that belongs to legal aid or the clerk.",
});

export const MAX_TRACKS_PER_APPLICANT = 10;
export const MAX_LABEL_LEN = 64;
export const MAX_PAGE = 20;
const U32_MAX = 0xffffffff;

export const STEP_NAMES = Object.freeze(Object.fromEntries(Object.entries(STEP).map(([k, v]) => [v, k])));
export const STATUS_NAMES = Object.freeze(Object.fromEntries(Object.entries(STATUS).map(([k, v]) => [v, k])));
export const REMEDY_NAMES = Object.freeze(Object.fromEntries(Object.entries(REMEDY).map(([k, v]) => [v, k])));
export const ROLE_NAMES = Object.freeze(Object.fromEntries(Object.entries(ROLE).map(([k, v]) => [v, k])));

export class SimError extends Error {
  constructor(code) {
    const name = code === 0 ? "MissingSignature" : Object.keys(ERRORS).find((k) => ERRORS[k] === code);
    super(`${name} (#${code}): ${ERROR_TEXT[code]}`);
    this.code = code;
    this.errorName = name;
  }
}

const fail = (code) => {
  throw new SimError(code);
};

const ZERO = "0".repeat(64);
const isHex32 = (h) => typeof h === "string" && /^[0-9a-f]{64}$/.test(h);
const isZero = (h) => !isHex32(h) || h === ZERO;

function requireAuth(signer, address) {
  if (signer !== address) fail(0);
}

function clone(ledger) {
  return structuredClone(ledger);
}

export function validState(state) {
  return typeof state === "string" && /^[A-Z]{2}$/.test(state);
}

/** A fresh ledger, as after the constructor. */
export function createLedger(admin) {
  return { admin, counter: 0, roles: {}, tracks: {}, commitments: {}, applicants: {}, events: [] };
}

// ------------------------------------------------------------ admin

export function transferAdmin(ledger, { signer, newAdmin }) {
  requireAuth(signer, ledger.admin);
  const l = clone(ledger);
  l.events.push({ type: "admin_changed", oldAdmin: l.admin, newAdmin });
  l.admin = newAdmin;
  return l;
}

export function grantRole(ledger, { signer, holder, role, state, label, now = 0 }) {
  requireAuth(signer, ledger.admin);
  if (!validState(state)) fail(ERRORS.InvalidState);
  const len = new TextEncoder().encode(label ?? "").length;
  if (len === 0 || len > MAX_LABEL_LEN) fail(ERRORS.InvalidLabel);
  if (ledger.roles[holder]) fail(ERRORS.RoleAlreadyAssigned);
  const l = clone(ledger);
  l.roles[holder] = { role, state, label, grantedAt: now };
  l.events.push({ type: "role_granted", holder, role, state, label });
  return l;
}

export function revokeRole(ledger, { signer, holder }) {
  requireAuth(signer, ledger.admin);
  const grant = ledger.roles[holder];
  if (!grant) fail(ERRORS.NoRole);
  const l = clone(ledger);
  delete l.roles[holder];
  l.events.push({ type: "role_revoked", holder, role: grant.role, state: grant.state });
  return l;
}

export function roleOf(ledger, holder) {
  return ledger.roles[holder] ?? null;
}

// ------------------------------------------------------------ helpers

function requireRole(ledger, actor, allowed, state) {
  const grant = ledger.roles[actor];
  if (!grant || !allowed.includes(grant.role)) fail(ERRORS.NotAuthorized);
  if (grant.state !== state) fail(ERRORS.WrongJurisdiction);
}

function loadTrack(ledger, id) {
  const t = ledger.tracks[id];
  if (!t) fail(ERRORS.NotFound);
  return t;
}

function record(l, track, step, actor, evidence, now) {
  track.step = step;
  track.updatedAt = now;
  track.history.push({ step, actor, at: now, evidenceHash: evidence });
  l.events.push({ type: "step", id: track.id, step, actor, at: now, evidenceHash: evidence });
}

function applicantOrLegalAid(ledger, { signer, actor, id, evidence }, from) {
  requireAuth(signer, actor);
  if (isZero(evidence)) fail(ERRORS.EmptyEvidence);
  const t = loadTrack(ledger, id);
  if (t.status !== STATUS.Active) fail(ERRORS.TrackClosed);
  if (t.step !== from) fail(ERRORS.WrongStep);
  if (actor !== t.applicant) requireRole(ledger, actor, [ROLE.LegalAid], t.state);
}

function roleStep(ledger, { signer, actor, id, evidence }, from, allowed) {
  requireAuth(signer, actor);
  if (isZero(evidence)) fail(ERRORS.EmptyEvidence);
  const t = loadTrack(ledger, id);
  if (t.status !== STATUS.Active) fail(ERRORS.TrackClosed);
  if (!from.includes(t.step)) fail(ERRORS.WrongStep);
  if (actor === t.applicant) fail(ERRORS.ApplicantCannotAct);
  requireRole(ledger, actor, allowed, t.state);
}

// ------------------------------------------------------------ applicant and steps

/** Returns `{ ledger, id }`. */
export function openTrack(ledger, { signer, applicant, commitment, state, remedy, now = 0 }) {
  requireAuth(signer, applicant);
  if (!validState(state)) fail(ERRORS.InvalidState);
  if (isZero(commitment)) fail(ERRORS.EmptyCommitment);
  if (ledger.commitments[commitment] !== undefined) fail(ERRORS.CommitmentInUse);
  const mine = ledger.applicants[applicant] ?? [];
  if (mine.length >= MAX_TRACKS_PER_APPLICANT) fail(ERRORS.TooManyTracks);
  if (ledger.counter >= U32_MAX) fail(ERRORS.Overflow);
  const l = clone(ledger);
  const id = l.counter + 1;
  l.counter = id;
  l.tracks[id] = {
    id,
    applicant,
    caseCommitment: commitment,
    state,
    remedy,
    status: STATUS.Active,
    step: STEP.Opened,
    openedAt: now,
    updatedAt: now,
    hearingAt: 0,
    clearedAt: 0,
    clerk: null,
    checkRef: null,
    history: [{ step: STEP.Opened, actor: applicant, at: now, evidenceHash: commitment }],
  };
  l.commitments[commitment] = id;
  l.applicants[applicant] = [...mine, id];
  l.events.push({ type: "opened", id, applicant, caseCommitment: commitment, state, remedy });
  return { ledger: l, id };
}

export function checkEligibility(ledger, { signer, actor, id, evidence, checkRef = null, now = 0 }) {
  if (checkRef !== null && isZero(checkRef)) fail(ERRORS.EmptyEvidence);
  applicantOrLegalAid(ledger, { signer, actor, id, evidence }, STEP.Opened);
  const l = clone(ledger);
  const t = l.tracks[id];
  t.checkRef = checkRef;
  record(l, t, STEP.EligibilityChecked, actor, evidence, now);
  return l;
}

export function preparePetition(ledger, { signer, actor, id, evidence, now = 0 }) {
  applicantOrLegalAid(ledger, { signer, actor, id, evidence }, STEP.EligibilityChecked);
  const l = clone(ledger);
  record(l, l.tracks[id], STEP.PetitionPrepared, actor, evidence, now);
  return l;
}

export function filePetition(ledger, { signer, actor, id, evidence, now = 0 }) {
  roleStep(ledger, { signer, actor, id, evidence }, [STEP.PetitionPrepared], [ROLE.LegalAid, ROLE.Clerk]);
  const l = clone(ledger);
  record(l, l.tracks[id], STEP.PetitionFiled, actor, evidence, now);
  return l;
}

export function setHearing(ledger, { signer, actor, id, hearingAt = 0, evidence, now = 0 }) {
  roleStep(ledger, { signer, actor, id, evidence }, [STEP.PetitionFiled], [ROLE.Clerk]);
  const l = clone(ledger);
  const t = l.tracks[id];
  t.hearingAt = hearingAt;
  record(l, t, STEP.HearingSet, actor, evidence, now);
  return l;
}

export function grantOrder(ledger, { signer, actor, id, evidence, now = 0 }) {
  roleStep(ledger, { signer, actor, id, evidence }, [STEP.HearingSet], [ROLE.Clerk]);
  const l = clone(ledger);
  const t = l.tracks[id];
  t.status = STATUS.Cleared;
  t.clearedAt = now;
  t.clerk = actor;
  record(l, t, STEP.OrderGranted, actor, evidence, now);
  l.events.push({
    type: "cleared",
    id,
    caseCommitment: t.caseCommitment,
    remedy: t.remedy,
    state: t.state,
    clerk: actor,
    clearedAt: now,
  });
  return l;
}

export function deny(ledger, { signer, actor, id, evidence, now = 0 }) {
  roleStep(ledger, { signer, actor, id, evidence }, [STEP.HearingSet], [ROLE.Clerk]);
  const l = clone(ledger);
  const t = l.tracks[id];
  t.status = STATUS.Denied;
  t.clerk = actor;
  record(l, t, STEP.Denied, actor, evidence, now);
  return l;
}

export function withdraw(ledger, { signer, id, now = 0 }) {
  const t0 = loadTrack(ledger, id);
  requireAuth(signer, t0.applicant);
  if (t0.status !== STATUS.Active) fail(ERRORS.TrackClosed);
  const l = clone(ledger);
  const t = l.tracks[id];
  t.status = STATUS.Withdrawn;
  record(l, t, STEP.Withdrawn, t.applicant, t.caseCommitment, now);
  return l;
}

export function rescind(ledger, { signer, actor, id, evidence, now = 0 }) {
  requireAuth(signer, actor);
  if (isZero(evidence)) fail(ERRORS.EmptyEvidence);
  const t0 = loadTrack(ledger, id);
  if (t0.status !== STATUS.Cleared) fail(ERRORS.NotCleared);
  if (actor === t0.applicant) fail(ERRORS.ApplicantCannotAct);
  requireRole(ledger, actor, [ROLE.Clerk], t0.state);
  const l = clone(ledger);
  const t = l.tracks[id];
  t.status = STATUS.Rescinded;
  record(l, t, STEP.Rescinded, actor, evidence, now);
  l.events.push({ type: "rescinded", id, caseCommitment: t.caseCommitment, clerk: actor, at: now });
  return l;
}

// ------------------------------------------------------------ reads

/** The employer check. `null` if no track uses the commitment. */
export function verifyCleared(ledger, commitment) {
  const id = ledger.commitments[commitment];
  if (id === undefined) return null;
  const t = ledger.tracks[id];
  const g = t.clerk ? ledger.roles[t.clerk] : null;
  return {
    trackId: t.id,
    cleared: t.status === STATUS.Cleared,
    status: t.status,
    remedy: t.remedy,
    state: t.state,
    clearedAt: t.clearedAt,
    clerk: t.clerk,
    clerkActive: !!(g && g.role === ROLE.Clerk && g.state === t.state),
  };
}

export function getTrack(ledger, id) {
  return loadTrack(ledger, id);
}

export function count(ledger) {
  return ledger.counter;
}

export function list(ledger, start, limit) {
  const lim = Math.min(limit, MAX_PAGE);
  const end = Math.min(start + lim, U32_MAX);
  const out = [];
  for (let id = Math.max(start, 1); id < end && id <= ledger.counter; id++) {
    if (ledger.tracks[id]) out.push(ledger.tracks[id]);
  }
  return out;
}

export function tracksOf(ledger, applicant) {
  return ledger.applicants[applicant] ?? [];
}

// ------------------------------------------------------------ actions for the UI

/** Every action the UI offers, keyed by name. */
export const ACTIONS = Object.freeze({
  checkEligibility: { fn: checkEligibility, step: STEP.EligibilityChecked },
  preparePetition: { fn: preparePetition, step: STEP.PetitionPrepared },
  filePetition: { fn: filePetition, step: STEP.PetitionFiled },
  setHearing: { fn: setHearing, step: STEP.HearingSet },
  grantOrder: { fn: grantOrder, step: STEP.OrderGranted },
  deny: { fn: deny, step: STEP.Denied },
  withdraw: { fn: withdraw, step: STEP.Withdrawn },
  rescind: { fn: rescind, step: STEP.Rescinded },
});

/**
 * Dry runs every action for `who` on track `id` and reports which would
 * succeed, with the contract error for the ones that would not.
 */
export function availableActions(ledger, id, who) {
  const probe = "1".repeat(64);
  const out = {};
  for (const [name, { fn }] of Object.entries(ACTIONS)) {
    try {
      fn(ledger, { signer: who, actor: who, id, evidence: probe, hearingAt: 0, now: 0 });
      out[name] = { ok: true };
    } catch (e) {
      if (!(e instanceof SimError)) throw e;
      out[name] = { ok: false, code: e.code, error: e.errorName, message: ERROR_TEXT[e.code] };
    }
  }
  return out;
}

// ------------------------------------------------------------ commitments

/** Uppercases, trims and collapses spaces, so "cr 2014 - 42" style typos still match. */
export function normalizeDocket(docket) {
  return String(docket ?? "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, " ");
}

/** The exact text that is hashed: "<STATE>|<DOCKET>|<SALT>". */
export function commitmentPreimage(state, docket, salt) {
  if (!validState(state)) throw new Error("State must be two uppercase letters, like AR.");
  const d = normalizeDocket(docket);
  if (!d) throw new Error("Docket number is required.");
  const s = String(salt ?? "").trim().toLowerCase();
  if (!/^[0-9a-f]{32,128}$/.test(s)) throw new Error("Salt must be 32 to 128 hex characters.");
  return `${state}|${d}|${s}`;
}

export async function sha256Hex(text) {
  const bytes = typeof text === "string" ? new TextEncoder().encode(text) : text;
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function computeCommitment(state, docket, salt) {
  return sha256Hex(commitmentPreimage(state, docket, salt));
}

export function randomSaltHex(bytes = 32) {
  const a = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ------------------------------------------------------------ fictional demo

/** Fictional cast for the sandbox. None of these are real people or offices. */
export const DEMO_CAST = Object.freeze({
  admin: "sim:admin",
  applicantA: "sim:applicant-a",
  applicantB: "sim:applicant-b",
  applicantC: "sim:applicant-c",
  applicantD: "sim:applicant-d",
  legalAid: "sim:legal-aid-ar",
  clerkAR: "sim:clerk-ar",
  clerkTX: "sim:clerk-tx",
  clerkAZ: "sim:clerk-az",
});

/** Fictional dockets and salts so the "I have the docket" check can be tried. */
export const DEMO_OPENINGS = Object.freeze({
  A: { state: "AR", docket: "60CR-14-0042", salt: "5b1f0c2e9a7d4e3b8c6a1f2d3e4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b", remedy: REMEDY.Sealing },
  B: { state: "TX", docket: "2017-CR-1188", salt: "9e2d7c4b1a0f8e6d5c3b2a1908f7e6d5c4b3a291807f6e5d4c3b2a19087f6e5d", remedy: REMEDY.Nondisclosure },
  C: { state: "AZ", docket: "CR2012-004417", salt: "1c3e5a7b9d0f2e4c6a8b0d1f3e5c7a9b2d4f6e8c0a1b3d5f7e9c2a4b6d8f0e1c", remedy: REMEDY.SetAside },
  D: { state: "AR", docket: "23CR-16-0907", salt: "7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8b7c6d5e4f3a2b1c0d9e8f7a6b", remedy: REMEDY.Expunction },
});

/**
 * Builds the fictional sandbox: four tracks in four states of the machine,
 * the same story the deploy script seeds on testnet.
 */
export async function demoLedger(t0 = Date.UTC(2026, 10, 2) / 1000) {
  const c = DEMO_CAST;
  const day = 86400;
  const ev = (label) => sha256Hex(`fictional demo evidence: ${label}`);
  let l = createLedger(c.admin);
  l = grantRole(l, { signer: c.admin, holder: c.legalAid, role: ROLE.LegalAid, state: "AR", label: "Fictional Delta Legal Aid", now: t0 });
  l = grantRole(l, { signer: c.admin, holder: c.clerkAR, role: ROLE.Clerk, state: "AR", label: "Fictional Faulkner County Circuit Clerk", now: t0 });
  l = grantRole(l, { signer: c.admin, holder: c.clerkTX, role: ROLE.Clerk, state: "TX", label: "Fictional Bexar County District Clerk", now: t0 });
  l = grantRole(l, { signer: c.admin, holder: c.clerkAZ, role: ROLE.Clerk, state: "AZ", label: "Fictional Pima County Clerk of Court", now: t0 });

  const o = DEMO_OPENINGS;
  const cm = {};
  for (const k of Object.keys(o)) cm[k] = await computeCommitment(o[k].state, o[k].docket, o[k].salt);

  // A: cleared in Arkansas with legal aid help.
  let r = openTrack(l, { signer: c.applicantA, applicant: c.applicantA, commitment: cm.A, state: "AR", remedy: o.A.remedy, now: t0 });
  l = r.ledger;
  const a = r.id;
  l = checkEligibility(l, { signer: c.legalAid, actor: c.legalAid, id: a, evidence: await ev("A eligibility worksheet"), now: t0 + day });
  l = preparePetition(l, { signer: c.legalAid, actor: c.legalAid, id: a, evidence: await ev("A petition draft"), now: t0 + 4 * day });
  l = filePetition(l, { signer: c.legalAid, actor: c.legalAid, id: a, evidence: await ev("A file-stamped petition"), now: t0 + 6 * day });
  l = setHearing(l, { signer: c.clerkAR, actor: c.clerkAR, id: a, hearingAt: t0 + 30 * day, evidence: await ev("A notice of hearing"), now: t0 + 9 * day });
  l = grantOrder(l, { signer: c.clerkAR, actor: c.clerkAR, id: a, evidence: await ev("A signed order"), now: t0 + 30 * day });

  // B: self-help in Texas, filed, waiting on the clerk.
  r = openTrack(l, { signer: c.applicantB, applicant: c.applicantB, commitment: cm.B, state: "TX", remedy: o.B.remedy, now: t0 + 2 * day });
  l = r.ledger;
  const b = r.id;
  l = checkEligibility(l, { signer: c.applicantB, actor: c.applicantB, id: b, evidence: await ev("B eligibility result"), now: t0 + 2 * day });
  l = preparePetition(l, { signer: c.applicantB, actor: c.applicantB, id: b, evidence: await ev("B petition"), now: t0 + 5 * day });
  l = filePetition(l, { signer: c.clerkTX, actor: c.clerkTX, id: b, evidence: await ev("B filing receipt"), now: t0 + 8 * day });

  // C: denied in Arizona after a hearing.
  r = openTrack(l, { signer: c.applicantC, applicant: c.applicantC, commitment: cm.C, state: "AZ", remedy: o.C.remedy, now: t0 + day });
  l = r.ledger;
  const cc = r.id;
  l = checkEligibility(l, { signer: c.applicantC, actor: c.applicantC, id: cc, evidence: await ev("C eligibility result"), now: t0 + day });
  l = preparePetition(l, { signer: c.applicantC, actor: c.applicantC, id: cc, evidence: await ev("C petition"), now: t0 + 3 * day });
  l = filePetition(l, { signer: c.clerkAZ, actor: c.clerkAZ, id: cc, evidence: await ev("C filing receipt"), now: t0 + 4 * day });
  l = setHearing(l, { signer: c.clerkAZ, actor: c.clerkAZ, id: cc, hearingAt: t0 + 20 * day, evidence: await ev("C notice of hearing"), now: t0 + 5 * day });
  l = deny(l, { signer: c.clerkAZ, actor: c.clerkAZ, id: cc, evidence: await ev("C order denying"), now: t0 + 20 * day });

  // D: withdrawn by the applicant after the eligibility check.
  r = openTrack(l, { signer: c.applicantD, applicant: c.applicantD, commitment: cm.D, state: "AR", remedy: o.D.remedy, now: t0 + 3 * day });
  l = r.ledger;
  const d = r.id;
  l = checkEligibility(l, { signer: c.legalAid, actor: c.legalAid, id: d, evidence: await ev("D eligibility worksheet"), now: t0 + 4 * day });
  l = withdraw(l, { signer: c.applicantD, id: d, now: t0 + 7 * day });

  return { ledger: l, ids: { cleared: a, inProgress: b, denied: cc, withdrawn: d }, commitments: cm };
}
