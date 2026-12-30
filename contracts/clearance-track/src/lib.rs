//! # Clearance Track
//!
//! Record clearing (sealing, expunction, nondisclosure, set aside) as an
//! ordered, role-gated case track on Stellar, with a public clearance check
//! that needs no name, no docket number and no record.
//!
//! * The admin registers role holders: `LegalAid` (legal aid groups and
//!   nonprofits that help applicants) and `Clerk` (a court clerk office key).
//!   Each role holder is scoped to one state code, and the admin can revoke.
//! * An applicant, known on chain only by a pseudonymous address, opens a
//!   track with a `case_commitment`: the SHA-256 of
//!   `"<STATE>|<DOCKET>|<SALT>"`. The salt stays with the applicant, so the
//!   docket number cannot be guessed from the commitment.
//! * The track moves through fixed steps, in order, each signed by an allowed
//!   role: EligibilityChecked, PetitionPrepared, PetitionFiled, HearingSet,
//!   then OrderGranted or Denied. Every step stores who signed it, when, and
//!   the SHA-256 of an off-chain evidence file. The applicant can withdraw at
//!   any time while the track is active.
//! * Once a clerk records `OrderGranted`, anyone can call
//!   [`ClearanceTrack::verify_cleared`] with the commitment alone and see the
//!   remedy, the state, when it was granted and which clerk key granted it.
//!
//! Nothing stored here is personal data: addresses, enums, a two letter state
//! code, timestamps and hashes. Not legal advice. Not a court or government
//! service.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, Bytes, BytesN,
    Env, String, Vec,
};

/// Persistent entries are bumped to this many ledgers when they drop below
/// [`TTL_THRESHOLD`].
const TTL_EXTEND_TO: u32 = 500_000;
const TTL_THRESHOLD: u32 = 100_000;
/// Maximum page size for [`ClearanceTrack::list`].
const MAX_PAGE: u32 = 20;
/// Maximum tracks one applicant address can open.
pub const MAX_TRACKS_PER_APPLICANT: u32 = 10;
/// Maximum length of a role holder label, in bytes.
pub const MAX_LABEL_LEN: u32 = 64;

// ---------------------------------------------------------------- types

/// What a role holder may do. One role per address.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Role {
    /// Legal aid group or nonprofit helping applicants.
    LegalAid = 1,
    /// Court clerk office key. The only role that records court events.
    Clerk = 2,
}

/// The relief the applicant is asking the court for.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Remedy {
    Sealing = 1,
    Expunction = 2,
    Nondisclosure = 3,
    SetAside = 4,
}

/// Steps in the order they must happen. `Denied`, `Withdrawn` and
/// `Rescinded` are terminal or corrective steps.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Step {
    Opened = 0,
    EligibilityChecked = 1,
    PetitionPrepared = 2,
    PetitionFiled = 3,
    HearingSet = 4,
    OrderGranted = 5,
    Denied = 6,
    Withdrawn = 7,
    Rescinded = 8,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Status {
    /// Moving through the steps.
    Active = 0,
    /// A clerk recorded the order. `verify_cleared` returns `cleared: true`.
    Cleared = 1,
    /// A clerk recorded a denial. Final.
    Denied = 2,
    /// The applicant withdrew. Final.
    Withdrawn = 3,
    /// A clerk recorded that a granted order was vacated or entered in error.
    Rescinded = 4,
}

/// A registered role holder.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RoleGrant {
    pub role: Role,
    /// Two letter state code this holder acts in, such as `AR`.
    pub state: String,
    /// Public name of the office or group (organizations only, never a person).
    pub label: String,
    pub granted_at: u64,
}

/// One recorded step.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StepRecord {
    pub step: Step,
    pub actor: Address,
    pub at: u64,
    /// SHA-256 of the off-chain evidence for this step (a worksheet, a
    /// file-stamped petition, a notice of hearing, the signed order).
    pub evidence_hash: BytesN<32>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Track {
    pub id: u32,
    /// Pseudonymous applicant address. Use a fresh address per track.
    pub applicant: Address,
    pub case_commitment: BytesN<32>,
    pub state: String,
    pub remedy: Remedy,
    pub status: Status,
    /// The last step recorded.
    pub step: Step,
    pub opened_at: u64,
    pub updated_at: u64,
    /// Hearing time the clerk recorded. 0 means no hearing is required.
    pub hearing_at: u64,
    /// When the order was recorded. 0 until then.
    pub cleared_at: u64,
    /// Clerk key that recorded the order.
    pub clerk: Option<Address>,
    /// Optional reference to an eligibility check, such as the transaction
    /// hash of a paid SealReady Check request.
    pub check_ref: Option<BytesN<32>>,
    pub history: Vec<StepRecord>,
}

/// What an employer, landlord or program sees for a commitment.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Clearance {
    pub track_id: u32,
    /// True only while the track status is `Cleared`.
    pub cleared: bool,
    pub status: Status,
    pub remedy: Remedy,
    pub state: String,
    pub cleared_at: u64,
    pub clerk: Option<Address>,
    /// Whether that clerk key still holds the Clerk role for this state.
    pub clerk_active: bool,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// No track with that id.
    NotFound = 1,
    /// The signer does not hold a role allowed to record this step.
    NotAuthorized = 2,
    /// The step is out of order.
    WrongStep = 3,
    /// The track is no longer active.
    TrackClosed = 4,
    /// Another track already uses this commitment.
    CommitmentInUse = 5,
    /// State must be two uppercase letters.
    InvalidState = 6,
    /// Evidence hash must not be all zeros.
    EmptyEvidence = 7,
    /// The address already holds a role. Revoke first.
    RoleAlreadyAssigned = 8,
    /// The address holds no role.
    NoRole = 9,
    /// The role holder is registered for a different state.
    WrongJurisdiction = 10,
    /// Label must be 1 to 64 bytes.
    InvalidLabel = 11,
    /// Only a cleared track can be rescinded.
    NotCleared = 12,
    /// This applicant address has opened the maximum number of tracks.
    TooManyTracks = 13,
    /// Commitment must not be all zeros.
    EmptyCommitment = 14,
    /// Counter overflow.
    Overflow = 15,
    /// The applicant cannot record a step that belongs to legal aid or the clerk.
    ApplicantCannotAct = 16,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    /// Instance: admin address.
    Admin,
    /// Instance: number of tracks opened (last id).
    Counter,
    /// Persistent: role grant by holder address.
    Role(Address),
    /// Persistent: track by id.
    Track(u32),
    /// Persistent: track id by case commitment.
    Commitment(BytesN<32>),
    /// Persistent: track ids opened by an applicant address.
    Applicant(Address),
}

// ---------------------------------------------------------------- events

/// Topics: `["role_granted", holder]`.
#[contractevent(topics = ["role_granted"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RoleGrantedEvent {
    #[topic]
    pub holder: Address,
    pub role: Role,
    pub state: String,
    pub label: String,
}

/// Topics: `["role_revoked", holder]`.
#[contractevent(topics = ["role_revoked"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RoleRevokedEvent {
    #[topic]
    pub holder: Address,
    pub role: Role,
    pub state: String,
}

/// Topics: `["admin_changed"]`.
#[contractevent(topics = ["admin_changed"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminChangedEvent {
    pub old_admin: Address,
    pub new_admin: Address,
}

/// Topics: `["opened", id]`.
#[contractevent(topics = ["opened"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OpenedEvent {
    #[topic]
    pub id: u32,
    pub applicant: Address,
    pub case_commitment: BytesN<32>,
    pub state: String,
    pub remedy: Remedy,
}

/// Topics: `["step", id]`. Emitted for every step after `Opened`.
#[contractevent(topics = ["step"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StepEvent {
    #[topic]
    pub id: u32,
    pub step: Step,
    pub actor: Address,
    pub at: u64,
    pub evidence_hash: BytesN<32>,
}

/// Topics: `["cleared", id]`. The public record that an order was granted.
#[contractevent(topics = ["cleared"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClearedEvent {
    #[topic]
    pub id: u32,
    pub case_commitment: BytesN<32>,
    pub remedy: Remedy,
    pub state: String,
    pub clerk: Address,
    pub cleared_at: u64,
}

/// Topics: `["rescinded", id]`.
#[contractevent(topics = ["rescinded"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RescindedEvent {
    #[topic]
    pub id: u32,
    pub case_commitment: BytesN<32>,
    pub clerk: Address,
    pub at: u64,
}

// ---------------------------------------------------------------- helpers

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn bump_persistent(env: &Env, key: &DataKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn read_admin(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Admin).unwrap()
}

fn load_role(env: &Env, who: &Address) -> Option<RoleGrant> {
    let key = DataKey::Role(who.clone());
    let grant: Option<RoleGrant> = env.storage().persistent().get(&key);
    if grant.is_some() {
        bump_persistent(env, &key);
    }
    grant
}

fn load_track(env: &Env, id: u32) -> Result<Track, Error> {
    let key = DataKey::Track(id);
    let track: Track = env
        .storage()
        .persistent()
        .get(&key)
        .ok_or(Error::NotFound)?;
    bump_persistent(env, &key);
    // Keep the commitment index alive as long as the track.
    let ckey = DataKey::Commitment(track.case_commitment.clone());
    if env.storage().persistent().has(&ckey) {
        bump_persistent(env, &ckey);
    }
    Ok(track)
}

fn save_track(env: &Env, track: &Track) {
    let key = DataKey::Track(track.id);
    env.storage().persistent().set(&key, track);
    bump_persistent(env, &key);
    bump_instance(env);
}

fn is_zero(hash: &BytesN<32>) -> bool {
    hash.to_array() == [0u8; 32]
}

fn validate_state(state: &String) -> Result<(), Error> {
    if state.len() != 2 {
        return Err(Error::InvalidState);
    }
    let mut buf = [0u8; 2];
    state.copy_into_slice(&mut buf);
    if buf.iter().all(|b| b.is_ascii_uppercase()) {
        Ok(())
    } else {
        Err(Error::InvalidState)
    }
}

fn validate_label(label: &String) -> Result<(), Error> {
    let len = label.len();
    if len == 0 || len > MAX_LABEL_LEN {
        return Err(Error::InvalidLabel);
    }
    Ok(())
}

/// Checks that `actor` holds one of `allowed` roles for the track's state.
fn require_role(env: &Env, actor: &Address, allowed: &[Role], state: &String) -> Result<(), Error> {
    let grant = load_role(env, actor).ok_or(Error::NotAuthorized)?;
    if !allowed.contains(&grant.role) {
        return Err(Error::NotAuthorized);
    }
    if grant.state != *state {
        return Err(Error::WrongJurisdiction);
    }
    Ok(())
}

/// Loads an active track and checks that its last step is `expected`.
fn load_active_at(env: &Env, id: u32, expected: Step) -> Result<Track, Error> {
    let track = load_track(env, id)?;
    if track.status != Status::Active {
        return Err(Error::TrackClosed);
    }
    if track.step != expected {
        return Err(Error::WrongStep);
    }
    Ok(track)
}

/// Appends a step, saves the track and emits the step event.
fn record(env: &Env, track: &mut Track, step: Step, actor: &Address, evidence_hash: BytesN<32>) {
    let now = env.ledger().timestamp();
    track.step = step;
    track.updated_at = now;
    track.history.push_back(StepRecord {
        step,
        actor: actor.clone(),
        at: now,
        evidence_hash: evidence_hash.clone(),
    });
    save_track(env, track);
    StepEvent {
        id: track.id,
        step,
        actor: actor.clone(),
        at: now,
        evidence_hash,
    }
    .publish(env);
}

/// Shared checks for steps that the applicant or legal aid may record.
fn applicant_or_legal_aid_step(
    env: &Env,
    actor: &Address,
    id: u32,
    from: Step,
    evidence_hash: &BytesN<32>,
) -> Result<Track, Error> {
    actor.require_auth();
    if is_zero(evidence_hash) {
        return Err(Error::EmptyEvidence);
    }
    let track = load_active_at(env, id, from)?;
    if *actor != track.applicant {
        require_role(env, actor, &[Role::LegalAid], &track.state)?;
    }
    Ok(track)
}

/// Shared checks for steps that need legal aid or clerk roles, never the
/// applicant.
fn role_step(
    env: &Env,
    actor: &Address,
    id: u32,
    from: &[Step],
    allowed: &[Role],
    evidence_hash: &BytesN<32>,
) -> Result<Track, Error> {
    actor.require_auth();
    if is_zero(evidence_hash) {
        return Err(Error::EmptyEvidence);
    }
    let track = load_track(env, id)?;
    if track.status != Status::Active {
        return Err(Error::TrackClosed);
    }
    if !from.contains(&track.step) {
        return Err(Error::WrongStep);
    }
    if *actor == track.applicant {
        return Err(Error::ApplicantCannotAct);
    }
    require_role(env, actor, allowed, &track.state)?;
    Ok(track)
}

// ---------------------------------------------------------------- contract

#[contract]
pub struct ClearanceTrack;

#[contractimpl]
impl ClearanceTrack {
    pub fn __constructor(env: Env, admin: Address) {
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Counter, &0u32);
        bump_instance(&env);
    }

    // ------------------------------------------------------------ admin

    pub fn admin(env: Env) -> Address {
        read_admin(&env)
    }

    /// Current admin hands the admin key to `new_admin`.
    pub fn transfer_admin(env: Env, new_admin: Address) {
        let old_admin = read_admin(&env);
        old_admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &new_admin);
        bump_instance(&env);
        AdminChangedEvent {
            old_admin,
            new_admin,
        }
        .publish(&env);
    }

    /// Admin registers `holder` as a LegalAid or Clerk for one state.
    pub fn grant_role(
        env: Env,
        holder: Address,
        role: Role,
        state: String,
        label: String,
    ) -> Result<(), Error> {
        read_admin(&env).require_auth();
        validate_state(&state)?;
        validate_label(&label)?;
        let key = DataKey::Role(holder.clone());
        if env.storage().persistent().has(&key) {
            return Err(Error::RoleAlreadyAssigned);
        }
        let grant = RoleGrant {
            role,
            state: state.clone(),
            label: label.clone(),
            granted_at: env.ledger().timestamp(),
        };
        env.storage().persistent().set(&key, &grant);
        bump_persistent(&env, &key);
        bump_instance(&env);
        RoleGrantedEvent {
            holder,
            role,
            state,
            label,
        }
        .publish(&env);
        Ok(())
    }

    /// Admin removes a role. Steps the holder already recorded stay in the
    /// history; `verify_cleared` reports `clerk_active: false` afterwards.
    pub fn revoke_role(env: Env, holder: Address) -> Result<(), Error> {
        read_admin(&env).require_auth();
        let key = DataKey::Role(holder.clone());
        let grant: RoleGrant = env.storage().persistent().get(&key).ok_or(Error::NoRole)?;
        env.storage().persistent().remove(&key);
        bump_instance(&env);
        RoleRevokedEvent {
            holder,
            role: grant.role,
            state: grant.state,
        }
        .publish(&env);
        Ok(())
    }

    pub fn role_of(env: Env, holder: Address) -> Option<RoleGrant> {
        load_role(&env, &holder)
    }

    // ------------------------------------------------------------ applicant

    /// The applicant opens a track. `case_commitment` is the SHA-256 of
    /// `"<STATE>|<DOCKET>|<SALT>"`; see [`Self::commitment_matches`].
    /// Returns the track id (ids start at 1).
    pub fn open(
        env: Env,
        applicant: Address,
        case_commitment: BytesN<32>,
        state: String,
        remedy: Remedy,
    ) -> Result<u32, Error> {
        applicant.require_auth();
        validate_state(&state)?;
        if is_zero(&case_commitment) {
            return Err(Error::EmptyCommitment);
        }
        let ckey = DataKey::Commitment(case_commitment.clone());
        if env.storage().persistent().has(&ckey) {
            return Err(Error::CommitmentInUse);
        }
        let akey = DataKey::Applicant(applicant.clone());
        let mut mine: Vec<u32> = env
            .storage()
            .persistent()
            .get(&akey)
            .unwrap_or_else(|| Vec::new(&env));
        if mine.len() >= MAX_TRACKS_PER_APPLICANT {
            return Err(Error::TooManyTracks);
        }

        let id = Self::count(env.clone())
            .checked_add(1)
            .ok_or(Error::Overflow)?;
        env.storage().instance().set(&DataKey::Counter, &id);

        let now = env.ledger().timestamp();
        let mut history = Vec::new(&env);
        history.push_back(StepRecord {
            step: Step::Opened,
            actor: applicant.clone(),
            at: now,
            evidence_hash: case_commitment.clone(),
        });
        let track = Track {
            id,
            applicant: applicant.clone(),
            case_commitment: case_commitment.clone(),
            state: state.clone(),
            remedy,
            status: Status::Active,
            step: Step::Opened,
            opened_at: now,
            updated_at: now,
            hearing_at: 0,
            cleared_at: 0,
            clerk: None,
            check_ref: None,
            history,
        };
        save_track(&env, &track);
        env.storage().persistent().set(&ckey, &id);
        bump_persistent(&env, &ckey);
        mine.push_back(id);
        env.storage().persistent().set(&akey, &mine);
        bump_persistent(&env, &akey);

        OpenedEvent {
            id,
            applicant,
            case_commitment,
            state,
            remedy,
        }
        .publish(&env);
        Ok(id)
    }

    /// Step 1. The applicant or a LegalAid for the track's state records the
    /// eligibility check. `check_ref` can point at the check that was run,
    /// such as the transaction hash of a paid SealReady Check request.
    pub fn check_eligibility(
        env: Env,
        actor: Address,
        id: u32,
        evidence_hash: BytesN<32>,
        check_ref: Option<BytesN<32>>,
    ) -> Result<(), Error> {
        if let Some(r) = &check_ref {
            if is_zero(r) {
                return Err(Error::EmptyEvidence);
            }
        }
        let mut track =
            applicant_or_legal_aid_step(&env, &actor, id, Step::Opened, &evidence_hash)?;
        track.check_ref = check_ref;
        record(
            &env,
            &mut track,
            Step::EligibilityChecked,
            &actor,
            evidence_hash,
        );
        Ok(())
    }

    /// Step 2. The applicant or a LegalAid records that the petition is ready.
    pub fn prepare_petition(
        env: Env,
        actor: Address,
        id: u32,
        evidence_hash: BytesN<32>,
    ) -> Result<(), Error> {
        let mut track = applicant_or_legal_aid_step(
            &env,
            &actor,
            id,
            Step::EligibilityChecked,
            &evidence_hash,
        )?;
        record(
            &env,
            &mut track,
            Step::PetitionPrepared,
            &actor,
            evidence_hash,
        );
        Ok(())
    }

    /// Step 3. A LegalAid or Clerk records that the petition was filed.
    pub fn file_petition(
        env: Env,
        actor: Address,
        id: u32,
        evidence_hash: BytesN<32>,
    ) -> Result<(), Error> {
        let mut track = role_step(
            &env,
            &actor,
            id,
            &[Step::PetitionPrepared],
            &[Role::LegalAid, Role::Clerk],
            &evidence_hash,
        )?;
        record(&env, &mut track, Step::PetitionFiled, &actor, evidence_hash);
        Ok(())
    }

    /// Step 4. The Clerk records the hearing time, or 0 when the court will
    /// decide without a hearing.
    pub fn set_hearing(
        env: Env,
        clerk: Address,
        id: u32,
        hearing_at: u64,
        evidence_hash: BytesN<32>,
    ) -> Result<(), Error> {
        let mut track = role_step(
            &env,
            &clerk,
            id,
            &[Step::PetitionFiled],
            &[Role::Clerk],
            &evidence_hash,
        )?;
        track.hearing_at = hearing_at;
        record(&env, &mut track, Step::HearingSet, &clerk, evidence_hash);
        Ok(())
    }

    /// Step 5. The Clerk records that the order was granted. From here
    /// `verify_cleared` returns `cleared: true`.
    pub fn grant_order(
        env: Env,
        clerk: Address,
        id: u32,
        evidence_hash: BytesN<32>,
    ) -> Result<(), Error> {
        let mut track = role_step(
            &env,
            &clerk,
            id,
            &[Step::HearingSet],
            &[Role::Clerk],
            &evidence_hash,
        )?;
        let now = env.ledger().timestamp();
        track.status = Status::Cleared;
        track.cleared_at = now;
        track.clerk = Some(clerk.clone());
        record(&env, &mut track, Step::OrderGranted, &clerk, evidence_hash);
        ClearedEvent {
            id,
            case_commitment: track.case_commitment.clone(),
            remedy: track.remedy,
            state: track.state.clone(),
            clerk,
            cleared_at: now,
        }
        .publish(&env);
        Ok(())
    }

    /// Step 5, the other outcome. The Clerk records a denial. Ends the track.
    pub fn deny(env: Env, clerk: Address, id: u32, evidence_hash: BytesN<32>) -> Result<(), Error> {
        let mut track = role_step(
            &env,
            &clerk,
            id,
            &[Step::HearingSet],
            &[Role::Clerk],
            &evidence_hash,
        )?;
        track.status = Status::Denied;
        track.clerk = Some(clerk.clone());
        record(&env, &mut track, Step::Denied, &clerk, evidence_hash);
        Ok(())
    }

    /// The applicant withdraws an active track. Ends the track.
    pub fn withdraw(env: Env, id: u32) -> Result<(), Error> {
        let mut track = load_track(&env, id)?;
        track.applicant.require_auth();
        if track.status != Status::Active {
            return Err(Error::TrackClosed);
        }
        track.status = Status::Withdrawn;
        let applicant = track.applicant.clone();
        let marker = track.case_commitment.clone();
        record(&env, &mut track, Step::Withdrawn, &applicant, marker);
        Ok(())
    }

    /// A Clerk for the track's state records that a granted order was vacated
    /// or entered in error. `verify_cleared` then returns `cleared: false`.
    pub fn rescind(
        env: Env,
        clerk: Address,
        id: u32,
        evidence_hash: BytesN<32>,
    ) -> Result<(), Error> {
        clerk.require_auth();
        if is_zero(&evidence_hash) {
            return Err(Error::EmptyEvidence);
        }
        let mut track = load_track(&env, id)?;
        if track.status != Status::Cleared {
            return Err(Error::NotCleared);
        }
        if clerk == track.applicant {
            return Err(Error::ApplicantCannotAct);
        }
        require_role(&env, &clerk, &[Role::Clerk], &track.state)?;
        track.status = Status::Rescinded;
        record(&env, &mut track, Step::Rescinded, &clerk, evidence_hash);
        RescindedEvent {
            id,
            case_commitment: track.case_commitment.clone(),
            clerk,
            at: env.ledger().timestamp(),
        }
        .publish(&env);
        Ok(())
    }

    // ------------------------------------------------------------ reads

    /// The employer check. Returns `None` if no track uses this commitment.
    pub fn verify_cleared(env: Env, case_commitment: BytesN<32>) -> Option<Clearance> {
        let id = Self::track_id_of(env.clone(), case_commitment)?;
        let track = load_track(&env, id).ok()?;
        let clerk_active = match &track.clerk {
            Some(c) => matches!(
                load_role(&env, c),
                Some(g) if g.role == Role::Clerk && g.state == track.state
            ),
            None => false,
        };
        Some(Clearance {
            track_id: track.id,
            cleared: track.status == Status::Cleared,
            status: track.status,
            remedy: track.remedy,
            state: track.state,
            cleared_at: track.cleared_at,
            clerk: track.clerk,
            clerk_active,
        })
    }

    /// True if `SHA-256(preimage) == case_commitment`. The preimage is the
    /// UTF-8 text `"<STATE>|<DOCKET>|<SALT>"`. A verifier who already knows
    /// the docket (for example from a background report) can run this check
    /// locally with the salt the applicant shares. Calling it against a
    /// public RPC sends the preimage to that RPC node, so prefer the local
    /// check in the web app.
    pub fn commitment_matches(env: Env, case_commitment: BytesN<32>, preimage: Bytes) -> bool {
        let digest: BytesN<32> = env.crypto().sha256(&preimage).to_bytes();
        digest == case_commitment
    }

    pub fn track_id_of(env: Env, case_commitment: BytesN<32>) -> Option<u32> {
        let key = DataKey::Commitment(case_commitment);
        let id: Option<u32> = env.storage().persistent().get(&key);
        if id.is_some() {
            bump_persistent(&env, &key);
        }
        id
    }

    pub fn get_track(env: Env, id: u32) -> Result<Track, Error> {
        load_track(&env, id)
    }

    /// Track ids opened by an applicant address.
    pub fn tracks_of(env: Env, applicant: Address) -> Vec<u32> {
        env.storage()
            .persistent()
            .get(&DataKey::Applicant(applicant))
            .unwrap_or_else(|| Vec::new(&env))
    }

    /// Number of tracks opened (also the highest id).
    pub fn count(env: Env) -> u32 {
        env.storage()
            .instance()
            .get::<_, u32>(&DataKey::Counter)
            .unwrap_or(0)
    }

    /// Tracks with ids `start..start+limit`. `limit` is capped at 20.
    pub fn list(env: Env, start: u32, limit: u32) -> Vec<Track> {
        let limit = limit.min(MAX_PAGE);
        let count = Self::count(env.clone());
        let mut out = Vec::new(&env);
        let end = start.saturating_add(limit);
        let mut id = start.max(1);
        while id < end && id <= count {
            if let Ok(t) = load_track(&env, id) {
                out.push_back(t);
            }
            id += 1;
        }
        out
    }
}

#[cfg(test)]
mod test;
