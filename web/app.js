// SealReady Receipts front end. Static, no build step, read only.
//
// Two data sources:
//  * Testnet: when web/deployment.json exists, tracks and clearances are read
//    from the deployed clearance-track contract over Soroban RPC by simulating
//    read-only calls. No wallet, no signing.
//  * Sandbox: a local simulation (sim.js) that mirrors the contract rules,
//    with fictional people and offices. Visitors can play every role here.

import * as sim from "./sim.js";

const { STEP, STATUS, STATUS_NAMES } = sim;

const DEFAULTS = {
  rpcUrl: "https://soroban-testnet.stellar.org",
  networkPassphrase: "Test SDF Network ; September 2015",
  explorer: "https://stellar.expert/explorer/testnet",
};

const SDK_SOURCES = [
  "https://cdn.jsdelivr.net/npm/@stellar/stellar-sdk@16.4.1/+esm",
  "https://esm.sh/@stellar/stellar-sdk@16.4.1",
];

/** The earlier v1 proof, made by the first version of this repo (see proofs/). */
const V1_PROOF = {
  file: "proofs/v1-2026-12-25.json",
  txHash: "71dcd975ae873873a51beb030cc94438722a54437de6a43bb82c169f59499b6f",
  issuer: "GBNBOJXXHUTPHFOW5FSHQYDFWPE52N5L4E7GSNMZLBEAB6E24RRX5I6V",
  receiptHash: "b3b519268e4a2f65cd1c7adcb2185ac58d964d59077f0cd0978057891df78aac",
  issuedAt: "2026-12-29T14:14:06.400Z",
};

const STATE_NAMES = { AR: "Arkansas", TX: "Texas", AZ: "Arizona", OK: "Oklahoma", LA: "Louisiana", MO: "Missouri", TN: "Tennessee", MS: "Mississippi" };
const REMEDY_LABEL = { 1: "Sealing", 2: "Expunction", 3: "Nondisclosure", 4: "Set aside" };

const ICONS = {
  applicant:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="8" r="3.6"/><path d="M4.5 20c1.2-3.6 4-5.4 7.5-5.4s6.3 1.8 7.5 5.4"/></svg>',
  legalAid:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v16M7 20h10M5 8h14"/><path d="M5 8l-2.5 6a3 3 0 0 0 5 0L5 8zM19 8l-2.5 6a3 3 0 0 0 5 0L19 8z"/></svg>',
  clerk:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9l9-5 9 5H3zM5 9v8M9.5 9v8M14.5 9v8M19 9v8M3 20h18"/></svg>',
  check:
    '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#15803d"/><path d="M7 12.5l3.2 3.2L17 9" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  cross:
    '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#b45309"/><path d="M12 7v6M12 16.5v.5" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/></svg>',
};

const ROLE_TEXT = { applicant: "Applicant", legalAid: "Legal aid", clerk: "Clerk" };

const STEPS = [
  { step: STEP.EligibilityChecked, title: "Eligibility checked", who: ["applicant", "legalAid"] },
  { step: STEP.PetitionPrepared, title: "Petition prepared", who: ["applicant", "legalAid"] },
  { step: STEP.PetitionFiled, title: "Petition filed", who: ["legalAid", "clerk"] },
  { step: STEP.HearingSet, title: "Hearing set", who: ["clerk"] },
  { step: STEP.OrderGranted, title: "Order granted", who: ["clerk"] },
];

const ACTION_INFO = {
  checkEligibility: { title: "Record eligibility check", who: "Applicant or legal aid" },
  preparePetition: { title: "Record petition prepared", who: "Applicant or legal aid" },
  filePetition: { title: "Record petition filed", who: "Legal aid or clerk" },
  setHearing: { title: "Set hearing (in 14 days)", who: "Clerk" },
  grantOrder: { title: "Record order granted", who: "Clerk" },
  deny: { title: "Record denial", who: "Clerk" },
  withdraw: { title: "Withdraw the track", who: "Applicant" },
  rescind: { title: "Rescind a granted order", who: "Clerk" },
};

const CAST = sim.DEMO_CAST;
const ACTORS = {
  applicant: { name: "Applicant", note: "of the selected track", icon: "applicant" },
  legalAid: { name: "Fictional Delta Legal Aid", note: "Legal aid, AR", icon: "legalAid", addr: CAST.legalAid },
  clerkAR: { name: "Fictional Faulkner Co. Clerk", note: "Clerk, AR", icon: "clerk", addr: CAST.clerkAR },
  clerkTX: { name: "Fictional Bexar Co. Clerk", note: "Clerk, TX (other state)", icon: "clerk", addr: CAST.clerkTX },
};

const state = {
  deployment: null,
  source: "sandbox",
  sdk: null,
  server: null,
  chain: { tracks: [], roles: new Map(), loaded: false, error: null },
  sandbox: null,
  nextApplicant: 1,
  selected: { sandbox: null, testnet: null },
  actor: "applicant",
};

// ------------------------------------------------------------ small helpers

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const short = (hex, a = 8, b = 6) => (hex && hex.length > a + b + 1 ? `${hex.slice(0, a)}…${hex.slice(-b)}` : hex ?? "");
const toHex = (v) => {
  if (v == null) return null;
  if (typeof v === "string") return v;
  return [...new Uint8Array(v)].map((b) => b.toString(16).padStart(2, "0")).join("");
};
const fromHex = (hex) => new Uint8Array(hex.match(/../g).map((h) => parseInt(h, 16)));
const cleanHex = (s) => String(s ?? "").toLowerCase().replace(/[^0-9a-f]/g, "");
const nowSecs = () => Math.floor(Date.now() / 1000);
const fmtDate = (secs) =>
  secs ? new Date(Number(secs) * 1000).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "";
const fmtDateTime = (secs) =>
  secs ? new Date(Number(secs) * 1000).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
const stateName = (code) => STATE_NAMES[code] ?? code;
const explorer = () => state.deployment?.explorer ?? DEFAULTS.explorer;
const isLive = () => state.source === "testnet";

function addrHtml(addr) {
  if (!addr) return "";
  if (addr.startsWith("sim:")) return `<span class="mono">${esc(addr)}</span>`;
  const kind = addr.startsWith("C") ? "contract" : "account";
  return `<a class="mono" href="${explorer()}/${kind}/${esc(addr)}" target="_blank" rel="noopener">${esc(short(addr, 5, 4))}</a>`;
}

// ------------------------------------------------------------ chain access

async function loadDeployment() {
  try {
    const res = await fetch("deployment.json", { cache: "no-store" });
    if (!res.ok) return null;
    const d = await res.json();
    return d && typeof d.contractId === "string" && d.contractId.startsWith("C") ? d : null;
  } catch {
    return null;
  }
}

async function loadSdk() {
  if (state.sdk) return state.sdk;
  let lastErr;
  for (const url of SDK_SOURCES) {
    try {
      const mod = await import(/* @vite-ignore */ url);
      const sdk = mod.rpc ? mod : mod.default;
      if (sdk?.rpc?.Server && sdk.Contract && sdk.scValToNative) {
        state.sdk = sdk;
        state.server = new sdk.rpc.Server(state.deployment.rpcUrl ?? DEFAULTS.rpcUrl);
        return sdk;
      }
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error(`Could not load the Stellar SDK (${lastErr?.message ?? "unknown error"})`);
}

/** Read-only contract call: simulate with a throwaway source account. */
async function readCall(method, args = []) {
  const sdk = await loadSdk();
  const { Account, Keypair, Contract, TransactionBuilder, BASE_FEE, rpc, scValToNative } = sdk;
  const source = new Account(Keypair.random().publicKey(), "0");
  const tx = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: state.deployment.networkPassphrase ?? DEFAULTS.networkPassphrase,
  })
    .addOperation(new Contract(state.deployment.contractId).call(method, ...args))
    .setTimeout(30)
    .build();
  const res = await state.server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(res)) throw new Error(friendlyError(res.error));
  const retval = res.result?.retval;
  return retval ? scValToNative(retval) : undefined;
}

function friendlyError(text) {
  const m = /Error\(Contract, #(\d+)\)/.exec(String(text));
  if (m) {
    const code = Number(m[1]);
    const name = Object.keys(sim.ERRORS).find((k) => sim.ERRORS[k] === code);
    return `${name} (#${code}): ${sim.ERROR_TEXT[code] ?? ""}`;
  }
  return String(text).split("\n")[0].slice(0, 200);
}

const u32 = (n) => state.sdk.nativeToScVal(n, { type: "u32" });
const bytesArg = (hex) => state.sdk.nativeToScVal(fromHex(hex));
const addrArg = (a) => new state.sdk.Address(a).toScVal();

/** Turns a raw scValToNative Track into the shape sim.js uses. */
function normTrack(t) {
  return {
    id: Number(t.id),
    applicant: String(t.applicant),
    caseCommitment: toHex(t.case_commitment),
    state: String(t.state),
    remedy: Number(t.remedy),
    status: Number(t.status),
    step: Number(t.step),
    openedAt: Number(t.opened_at),
    updatedAt: Number(t.updated_at),
    hearingAt: Number(t.hearing_at),
    clearedAt: Number(t.cleared_at),
    clerk: t.clerk ? String(t.clerk) : null,
    checkRef: t.check_ref ? toHex(t.check_ref) : null,
    history: (t.history ?? []).map((r) => ({
      step: Number(r.step),
      actor: String(r.actor),
      at: Number(r.at),
      evidenceHash: toHex(r.evidence_hash),
    })),
  };
}

function normGrant(g) {
  return g ? { role: Number(g.role), state: String(g.state), label: String(g.label), grantedAt: Number(g.granted_at) } : null;
}

async function roleOfLive(addr) {
  if (!state.chain.roles.has(addr)) {
    state.chain.roles.set(addr, normGrant(await readCall("role_of", [addrArg(addr)])));
  }
  return state.chain.roles.get(addr);
}

async function loadChain() {
  const c = state.chain;
  c.error = null;
  try {
    const count = Number(await readCall("count"));
    const tracks = [];
    for (let start = 1; start <= count; start += 20) {
      const page = await readCall("list", [u32(start), u32(20)]);
      tracks.push(...(page ?? []).map(normTrack));
    }
    c.tracks = tracks;
    const actors = new Set();
    for (const t of tracks) for (const r of t.history) if (r.actor !== t.applicant) actors.add(r.actor);
    await Promise.all([...actors].map((a) => roleOfLive(a).catch(() => null)));
    c.loaded = true;
  } catch (e) {
    c.error = e.message;
  }
}

// ------------------------------------------------------------ data source facade

function tracks() {
  return isLive() ? state.chain.tracks : sim.list(state.sandbox.ledger, 1, 1000);
}

function grantFor(addr) {
  if (isLive()) return state.chain.roles.get(addr) ?? null;
  return state.sandbox.ledger.roles[addr] ?? null;
}

function actorLabel(addr, track) {
  if (addr === track.applicant) return "Applicant";
  const g = grantFor(addr);
  if (g) return g.label;
  if (isLive() && !state.chain.roles.has(addr)) return "Role holder";
  return "Former role holder (revoked)";
}

async function verifyCommitment(hex) {
  if (!isLive()) {
    const v = sim.verifyCleared(state.sandbox.ledger, hex);
    return v && { ...v, clerkLabel: v.clerk ? grantFor(v.clerk)?.label ?? "Former role holder (revoked)" : null };
  }
  const raw = await readCall("verify_cleared", [bytesArg(hex)]);
  if (!raw) return null;
  const v = {
    trackId: Number(raw.track_id),
    cleared: !!raw.cleared,
    status: Number(raw.status),
    remedy: Number(raw.remedy),
    state: String(raw.state),
    clearedAt: Number(raw.cleared_at),
    clerk: raw.clerk ? String(raw.clerk) : null,
    clerkActive: !!raw.clerk_active,
  };
  if (v.clerk) {
    state.chain.roles.delete(v.clerk);
    const g = await roleOfLive(v.clerk).catch(() => null);
    v.clerkLabel = g ? g.label : "Former role holder (revoked)";
  }
  return v;
}

// ------------------------------------------------------------ rendering

function renderSource() {
  for (const b of $$(".seg")) {
    b.setAttribute("aria-checked", String(b.dataset.source === state.source));
    if (b.dataset.source === "testnet") {
      b.disabled = !state.deployment;
      b.title = state.deployment ? "Read the deployed contract on Stellar testnet" : "Not deployed yet";
    }
  }
  for (const t of $$("[data-source-tag]")) {
    t.textContent = isLive() ? "Testnet, live reads" : "Sandbox, fictional";
    t.classList.toggle("live", isLive());
  }
  for (const n of $$("[data-source-name]")) n.textContent = isLive() ? "testnet contract" : "sandbox";

  const banner = $("#banner");
  banner.hidden = false;
  if (!state.deployment) {
    banner.className = "banner";
    banner.textContent = "Not deployed yet. Simulation mode with fictional data.";
  } else if (isLive()) {
    banner.className = state.chain.error ? "banner" : "banner live";
    banner.textContent = state.chain.error
      ? `Testnet contract found but could not be read: ${state.chain.error}. Switch to Sandbox for the simulation.`
      : `Reading contract ${short(state.deployment.contractId, 6, 6)} on Stellar testnet. Demo data on it is fictional.`;
  } else {
    banner.className = "banner";
    banner.textContent = "Sandbox mode. Local simulation with fictional data. Switch to Testnet for the deployed contract.";
  }
}

function renderTrackList() {
  const list = $("#track-list");
  const all = tracks();
  if (isLive() && !state.chain.loaded) {
    list.innerHTML = `<p class="muted full">${state.chain.error ? esc(state.chain.error) : "Loading tracks from testnet…"}</p>`;
    return;
  }
  if (!all.length) {
    list.innerHTML = '<p class="muted full">No tracks yet.</p>';
    return;
  }
  const sel = state.selected[state.source];
  list.innerHTML = all
    .map(
      (t) => `<button type="button" class="track-chip" role="listitem" data-id="${t.id}" aria-current="${t.id === sel}">
        <strong>Track #${t.id} · ${esc(t.state)}</strong>
        <span>${esc(REMEDY_LABEL[t.remedy] ?? "?")} · <span class="pill s${t.status}">${esc(STATUS_NAMES[t.status] ?? "?")}</span></span>
      </button>`,
    )
    .join("");
}

function stepRecord(track, step) {
  return track.history.find((r) => r.step === step) ?? null;
}

function renderDetail() {
  const box = $("#track-detail");
  const id = state.selected[state.source];
  const t = tracks().find((x) => x.id === id);
  if (!t) {
    box.innerHTML = '<p class="muted">Pick a track.</p>';
    return;
  }
  const denied = stepRecord(t, STEP.Denied);
  let currentMarked = false;
  const items = STEPS.map((s, i) => {
    let rec = stepRecord(t, s.step);
    let title = s.title;
    let cls = "";
    if (s.step === STEP.OrderGranted && denied) {
      rec = denied;
      title = "Denied";
      cls = "failed";
    } else if (rec) {
      cls = "done";
    } else if (t.status === STATUS.Active && !currentMarked) {
      cls = "current";
      currentMarked = true;
    }
    const who = s.who.map((w) => `<span>${ICONS[w]}${ROLE_TEXT[w]}</span>`).join("");
    let signed = '<span class="muted">Waiting</span>';
    if (rec) {
      signed = `Signed by <b>${esc(actorLabel(rec.actor, t))}</b><br>${esc(fmtDateTime(rec.at))}<br>evidence <span class="mono" title="${esc(rec.evidenceHash)}">${esc(short(rec.evidenceHash, 6, 4))}</span>`;
      if (s.step === STEP.HearingSet) signed += `<br>${t.hearingAt ? `hearing ${esc(fmtDateTime(t.hearingAt))}` : "no hearing required"}`;
      if (s.step === STEP.EligibilityChecked && t.checkRef) signed += `<br>check ref <span class="mono">${esc(short(t.checkRef, 6, 4))}</span>`;
    } else if (t.status !== STATUS.Active) {
      signed = '<span class="muted">Not reached</span>';
    }
    const mark = cls === "done" ? "✓" : cls === "failed" ? "✕" : String(i + 1);
    return `<li class="${cls}"><div class="dot">${mark}</div><div class="step-title">${esc(title)}</div><div class="who">${who}</div><div class="signed">${signed}</div></li>`;
  }).join("");

  let note = "";
  if (t.status === STATUS.Withdrawn) {
    const r = stepRecord(t, STEP.Withdrawn);
    note = `<p class="note s3">Withdrawn by the applicant on ${esc(fmtDate(r?.at))}. The track is closed.</p>`;
  } else if (t.status === STATUS.Denied) {
    note = `<p class="note s2">The clerk recorded a denial on ${esc(fmtDate(denied?.at))}. The track is closed. A new petition would open a new track.</p>`;
  } else if (t.status === STATUS.Rescinded) {
    const r = stepRecord(t, STEP.Rescinded);
    note = `<p class="note s4">The clerk rescinded this order on ${esc(fmtDate(r?.at))}. A clearance check now returns not cleared.</p>`;
  }

  box.innerHTML = `
    <div class="detail-head">
      <h3>Track #${t.id} · ${esc(stateName(t.state))} · ${esc(REMEDY_LABEL[t.remedy] ?? "?")}</h3>
      <span class="pill s${t.status}">${esc(STATUS_NAMES[t.status])}</span>
    </div>
    <div class="meta">
      <span>Applicant ${addrHtml(t.applicant)}</span>
      <span>Opened ${esc(fmtDate(t.openedAt))}</span>
      <span>Code <span class="mono" title="${esc(t.caseCommitment)}">${esc(short(t.caseCommitment))}</span>
        <button type="button" class="link" data-verify="${esc(t.caseCommitment)}">verify this code</button></span>
    </div>
    <ol class="stepper">${items}</ol>
    ${note}`;
}

function renderVerdict(v, hex) {
  const box = $("#verify-result");
  if (!v) {
    box.className = "result no";
    box.innerHTML = `<div class="verdict">${ICONS.cross}<span>No track uses this code</span></div>
      <p class="hint">Check for typos, or ask the applicant to share the code again. ${isLive() ? "Source: testnet contract." : "Source: sandbox."}</p>`;
    return;
  }
  const remedy = REMEDY_LABEL[v.remedy] ?? "?";
  const link = `${location.origin}${location.pathname}?c=${hex}&src=${state.source}`;
  const clerkLine = v.clerk
    ? `${addrHtml(v.clerk)} · ${esc(v.clerkLabel ?? "")} · ${v.clerkActive ? "still holds the Clerk role" : "<strong>no longer holds the Clerk role</strong>"}`
    : "None yet";
  const t = tracks().find((x) => x.id === v.trackId);
  const stepName = t ? (sim.STEP_NAMES[t.step] ?? "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase() : "";
  box.className = `result ${v.cleared ? "ok" : "no"}`;
  box.innerHTML = `
    <div class="verdict">${v.cleared ? ICONS.check : ICONS.cross}
      <span>${v.cleared ? `Cleared: ${esc(remedy)} granted in ${esc(stateName(v.state))}` : `Not cleared: ${esc(STATUS_NAMES[v.status])}${v.status === STATUS.Active && stepName ? `, last step ${esc(stepName)}` : ""}`}</span>
    </div>
    <dl>
      <dt>Track</dt><dd>#${v.trackId} <button type="button" class="link" data-show="${v.trackId}">show steps</button></dd>
      <dt>Remedy</dt><dd>${esc(remedy)}</dd>
      <dt>State</dt><dd>${esc(stateName(v.state))}</dd>
      <dt>Order recorded</dt><dd>${v.clearedAt ? esc(fmtDateTime(v.clearedAt)) : "No"}</dd>
      <dt>Clerk key</dt><dd>${clerkLine}</dd>
      <dt>Source</dt><dd>${isLive() ? `testnet contract ${addrHtml(state.deployment.contractId)}` : "sandbox (fictional)"}</dd>
    </dl>
    <p class="share">Share this check: <a href="${esc(link)}">${esc(short(link, 40, 10))}</a></p>
    <p class="hint">This confirms what the court clerk key recorded. For official use, still ask for a certified copy of the order.</p>`;
}

async function runVerify(hex) {
  const box = $("#verify-result");
  if (!/^[0-9a-f]{64}$/.test(hex)) {
    box.className = "result err";
    box.textContent = "A clearance code is 64 hex characters (0-9, a-f).";
    return;
  }
  box.className = "result";
  box.textContent = "Checking…";
  try {
    renderVerdict(await verifyCommitment(hex), hex);
  } catch (e) {
    box.className = "result err";
    box.textContent = `Could not check: ${e.message}`;
  }
}

function renderActors() {
  const t = selectedSandboxTrack();
  for (const b of $$(".role-btn")) {
    const a = ACTORS[b.dataset.actor];
    const note = b.dataset.actor === "applicant" ? (t ? `of track #${t.id}` : "of a new track") : a.note;
    b.innerHTML = `${ICONS[a.icon]}<span><strong>${esc(a.name)}</strong><small>${esc(note)}</small></span>`;
    b.setAttribute("aria-checked", String(b.dataset.actor === state.actor));
  }
}

function selectedSandboxTrack() {
  const id = state.selected.sandbox;
  return id ? state.sandbox.ledger.tracks[id] ?? null : null;
}

function actorAddr(track) {
  if (state.actor === "applicant") return track?.applicant ?? null;
  return ACTORS[state.actor].addr;
}

function renderActions() {
  const t = selectedSandboxTrack();
  const box = $("#actions");
  $("#play-target").textContent = t
    ? `Track #${t.id}, ${stateName(t.state)}, ${REMEDY_LABEL[t.remedy]}, status ${STATUS_NAMES[t.status]}. Acting as ${ACTORS[state.actor].name}.`
    : "No track selected. Open one on the right.";
  if (!t) {
    box.innerHTML = "";
    return;
  }
  const who = actorAddr(t);
  const avail = sim.availableActions(state.sandbox.ledger, t.id, who);
  box.innerHTML = Object.entries(ACTION_INFO)
    .map(([name, info]) => {
      const a = avail[name];
      const why = a.ok ? "Allowed for this signer" : a.code === 0 ? `Needs the signature of: ${info.who.toLowerCase()}` : `${a.error}: ${a.message}`;
      return `<div class="action"><div><b>${esc(info.title)}</b><span class="why ${a.ok ? "ok" : ""}">${esc(why)}</span></div>
        <button type="button" class="btn ${a.ok ? "primary" : "ghost"} small" data-action="${name}">Sign</button></div>`;
    })
    .join("");
}

function log(kind, text) {
  const li = document.createElement("li");
  li.className = kind;
  li.innerHTML = text;
  const ol = $("#log");
  ol.prepend(li);
}

function renderProof() {
  const d = state.deployment;
  const v1 = `<h3>v1 proof (earlier version)</h3>
    <p>The first version of this repo had no contract. It anchored one SHA-256 receipt hash with a classic ManageData transaction on testnet. That proof was made by the earlier code and is kept in <code>${V1_PROOF.file}</code>.</p>
    <p>Transaction <a class="mono" href="${DEFAULTS.explorer}/tx/${V1_PROOF.txHash}" target="_blank" rel="noopener">${short(V1_PROOF.txHash, 10, 8)}</a> · issued ${esc(V1_PROOF.issuedAt)} · receipt hash <span class="mono">${short(V1_PROOF.receiptHash, 8, 6)}</span></p>`;
  if (!d) {
    $("#proof-body").innerHTML = `<h3>Clearance Track contract</h3>
      <p>Contract ID: <strong>pending deploy</strong>. Run <code>npm ci --prefix scripts &amp;&amp; node scripts/deploy-and-seed.mjs</code> to deploy your own copy. It writes <code>web/deployment.json</code> and this page switches to live reads.</p>${v1}`;
    return;
  }
  const txs = (d.transactions ?? [])
    .map((t) => `<li><span>${esc(t.label)}</span><a href="${esc(t.url)}" target="_blank" rel="noopener">${esc(short(t.hash, 8, 6))}</a></li>`)
    .join("");
  $("#proof-body").innerHTML = `<h3>Clearance Track contract</h3>
    <p>Contract ${addrHtml(d.contractId)} · deployed ${esc(fmtDateTime(Date.parse(d.deployedAt) / 1000))} · wasm sha256 <span class="mono">${esc(short(d.wasmSha256, 10, 8))}</span></p>
    <p class="hint">${esc(d.note ?? "")}</p>
    <h3>${(d.transactions ?? []).length} transactions</h3><ol class="txs">${txs}</ol>${v1}`;
}

function renderAll() {
  renderSource();
  renderTrackList();
  renderDetail();
  renderActors();
  renderActions();
}

// ------------------------------------------------------------ sandbox actions

async function evidenceHash(label) {
  const file = $("#evidence-file").files?.[0];
  if (file) {
    const hash = await sim.sha256Hex(new Uint8Array(await file.arrayBuffer()));
    return { hash, from: `file ${file.name}` };
  }
  return { hash: await sim.sha256Hex(`fictional sandbox evidence: ${label} ${Date.now()}`), from: "generated" };
}

async function doAction(name) {
  const t = selectedSandboxTrack();
  if (!t) return;
  const who = actorAddr(t);
  const { fn } = sim.ACTIONS[name];
  const ev = await evidenceHash(`${name} track ${t.id}`);
  const now = nowSecs();
  try {
    state.sandbox.ledger = fn(state.sandbox.ledger, { signer: who, actor: who, id: t.id, evidence: ev.hash, hearingAt: now + 14 * 86400, now });
    log("ok", `<span><b>${esc(ACTION_INFO[name].title)}</b> on track #${t.id}, signed by ${esc(ACTORS[state.actor].name)}. Evidence ${esc(short(ev.hash, 8, 6))} (${esc(ev.from)}).</span>`);
    if (name === "grantOrder") {
      log("ok", `<span>Cleared. The applicant can now share code <span class="mono">${esc(short(t.caseCommitment))}</span>. <button type="button" class="link" data-verify="${t.caseCommitment}">Verify it as an employer</button></span>`);
    }
  } catch (e) {
    if (!(e instanceof sim.SimError)) throw e;
    log("err", `<span><b>${esc(ACTION_INFO[name].title)}</b> rejected: ${esc(e.message)}</span>`);
  }
  $("#evidence-file").value = "";
  renderAll();
}

async function openSandboxTrack(ev) {
  ev.preventDefault();
  const st = $("#o-state").value;
  const remedy = Number($("#o-remedy").value);
  const docket = $("#o-docket").value;
  const salt = $("#o-salt").value;
  let commitment;
  try {
    commitment = await sim.computeCommitment(st, docket, salt);
  } catch (e) {
    log("err", `<span>${esc(e.message)}</span>`);
    return;
  }
  const applicant = `sim:applicant-${state.nextApplicant++}`;
  try {
    const r = sim.openTrack(state.sandbox.ledger, { signer: applicant, applicant, commitment, state: st, remedy, now: nowSecs() });
    state.sandbox.ledger = r.ledger;
    state.selected.sandbox = r.id;
    state.actor = "applicant";
    log("ok", `<span><b>Opened track #${r.id}</b> (${esc(st)}, ${esc(REMEDY_LABEL[remedy])}) from fresh address ${esc(applicant)}. Code <span class="mono">${esc(short(commitment))}</span>. Salt kept in this page only.</span>`);
    $("#o-salt").value = sim.randomSaltHex();
  } catch (e) {
    if (!(e instanceof sim.SimError)) throw e;
    log("err", `<span><b>Open track</b> rejected: ${esc(e.message)}</span>`);
  }
  if (state.source !== "sandbox") setSource("sandbox");
  renderAll();
}

async function resetSandbox() {
  state.sandbox = await sim.demoLedger();
  state.selected.sandbox = state.sandbox.ids.inProgress;
  state.nextApplicant = 1;
  $("#log").innerHTML = "";
  renderAll();
}

// ------------------------------------------------------------ wiring

function setSource(src) {
  if (src === "testnet" && !state.deployment) return;
  state.source = src;
  renderAll();
  if (src === "testnet" && !state.chain.loaded) {
    loadChain().then(() => {
      if (!state.selected.testnet && state.chain.tracks.length) {
        state.selected.testnet = state.deployment.demoTracks?.cleared ?? state.chain.tracks[0].id;
      }
      renderAll();
    });
  }
}

function selectTab(which) {
  const code = which === "code";
  $("#tab-code").setAttribute("aria-selected", String(code));
  $("#tab-docket").setAttribute("aria-selected", String(!code));
  $("#tab-code").tabIndex = code ? 0 : -1;
  $("#tab-docket").tabIndex = code ? -1 : 0;
  $("#panel-code").hidden = !code;
  $("#panel-docket").hidden = code;
}

function demoOpening() {
  if (isLive() && state.deployment?.fictionalOpening) return state.deployment.fictionalOpening;
  return sim.DEMO_OPENINGS.A;
}

function demoCode() {
  if (isLive()) return state.deployment?.commitments?.A ?? null;
  return state.sandbox.commitments.A;
}

function showTrack(id) {
  state.selected[state.source] = id;
  renderAll();
  $("#tracks").scrollIntoView({ behavior: "smooth", block: "start" });
}

function wire() {
  for (const b of $$(".seg")) b.addEventListener("click", () => setSource(b.dataset.source));

  $("#tab-code").addEventListener("click", () => selectTab("code"));
  $("#tab-docket").addEventListener("click", () => selectTab("docket"));
  $(".tabs").addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      const toDocket = $("#tab-code").getAttribute("aria-selected") === "true";
      selectTab(toDocket ? "docket" : "code");
      (toDocket ? $("#tab-docket") : $("#tab-code")).focus();
    }
  });

  $("#panel-code").addEventListener("submit", (e) => {
    e.preventDefault();
    runVerify(cleanHex($("#code-input").value));
  });
  $("#panel-docket").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const hex = await sim.computeCommitment($("#d-state").value, $("#d-docket").value, $("#d-salt").value);
      $("#code-input").value = hex;
      runVerify(hex);
    } catch (err) {
      const box = $("#verify-result");
      box.className = "result err";
      box.textContent = err.message;
    }
  });
  $("#demo-code").addEventListener("click", () => {
    const c = demoCode();
    if (!c) return;
    selectTab("code");
    $("#code-input").value = c;
    runVerify(c);
  });
  $("#demo-docket").addEventListener("click", () => {
    const o = demoOpening();
    selectTab("docket");
    $("#d-state").value = o.state;
    $("#d-docket").value = o.docket;
    $("#d-salt").value = o.salt;
  });

  document.addEventListener("click", (e) => {
    const chip = e.target.closest(".track-chip");
    if (chip) {
      state.selected[state.source] = Number(chip.dataset.id);
      if (!isLive()) state.actor = state.actor ?? "applicant";
      renderAll();
      return;
    }
    const ver = e.target.closest("[data-verify]");
    if (ver) {
      selectTab("code");
      $("#code-input").value = ver.dataset.verify;
      runVerify(ver.dataset.verify);
      $("#verify").scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    const show = e.target.closest("[data-show]");
    if (show) {
      showTrack(Number(show.dataset.show));
      return;
    }
    const act = e.target.closest("[data-action]");
    if (act) {
      if (isLive()) setSource("sandbox");
      doAction(act.dataset.action);
      return;
    }
    const role = e.target.closest(".role-btn");
    if (role) {
      state.actor = role.dataset.actor;
      if (isLive()) setSource("sandbox");
      renderAll();
    }
  });

  $("#open-form").addEventListener("submit", openSandboxTrack);
  $("#new-salt").addEventListener("click", () => ($("#o-salt").value = sim.randomSaltHex()));
  $("#reset").addEventListener("click", resetSandbox);
}

async function main() {
  wire();
  $("#o-salt").value = sim.randomSaltHex();
  state.sandbox = await sim.demoLedger();
  state.selected.sandbox = state.sandbox.ids.inProgress;
  state.deployment = await loadDeployment();
  renderProof();

  const params = new URLSearchParams(location.search);
  const wanted = params.get("src");
  if (state.deployment && wanted !== "sandbox") setSource("testnet");
  else renderAll();

  const c = cleanHex(params.get("c"));
  if (c) {
    $("#code-input").value = c;
    if (isLive()) await loadSdk().catch(() => null);
    runVerify(c);
  }
}

main();
