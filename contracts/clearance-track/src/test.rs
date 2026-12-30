#![cfg(test)]
extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, AuthorizedFunction, Events as _, Ledger, MockAuth, MockAuthInvoke},
    Address, Bytes, BytesN, Env, Event, IntoVal, String, Symbol,
};

const START: u64 = 1_790_000_000;
const DAY: u64 = 86_400;

struct Setup<'a> {
    env: Env,
    client: ClearanceTrackClient<'a>,
    contract: Address,
    admin: Address,
    legal_aid: Address,
    clerk: Address,
    tx_clerk: Address,
    applicant: Address,
}

fn s(env: &Env, v: &str) -> String {
    String::from_str(env, v)
}

fn h(env: &Env, b: u8) -> BytesN<32> {
    BytesN::from_array(env, &[b; 32])
}

fn zero(env: &Env) -> BytesN<32> {
    BytesN::from_array(env, &[0; 32])
}

/// All role holders below are fictional demo offices.
fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(START);

    let admin = Address::generate(&env);
    let contract = env.register(ClearanceTrack, (admin.clone(),));
    let client = ClearanceTrackClient::new(&env, &contract);

    let legal_aid = Address::generate(&env);
    let clerk = Address::generate(&env);
    let tx_clerk = Address::generate(&env);
    let applicant = Address::generate(&env);

    client.grant_role(
        &legal_aid,
        &Role::LegalAid,
        &s(&env, "AR"),
        &s(&env, "Fictional Delta Legal Aid"),
    );
    client.grant_role(
        &clerk,
        &Role::Clerk,
        &s(&env, "AR"),
        &s(&env, "Fictional Faulkner County Circuit Clerk"),
    );
    client.grant_role(
        &tx_clerk,
        &Role::Clerk,
        &s(&env, "TX"),
        &s(&env, "Fictional Bexar County District Clerk"),
    );

    Setup {
        env,
        client,
        contract,
        admin,
        legal_aid,
        clerk,
        tx_clerk,
        applicant,
    }
}

fn open(st: &Setup) -> u32 {
    st.client.open(
        &st.applicant,
        &h(&st.env, 0xC1),
        &s(&st.env, "AR"),
        &Remedy::Sealing,
    )
}

/// Walks a track up to (and including) `HearingSet`.
fn to_hearing(st: &Setup) -> u32 {
    let id = open(st);
    st.client
        .check_eligibility(&st.legal_aid, &id, &h(&st.env, 1), &None);
    st.client
        .prepare_petition(&st.legal_aid, &id, &h(&st.env, 2));
    st.client.file_petition(&st.legal_aid, &id, &h(&st.env, 3));
    st.client
        .set_hearing(&st.clerk, &id, &(START + 30 * DAY), &h(&st.env, 4));
    id
}

#[test]
fn constructor_sets_admin_and_empty_state() {
    let st = setup();
    assert_eq!(st.client.admin(), st.admin);
    assert_eq!(st.client.count(), 0);
    assert_eq!(st.client.list(&1, &20).len(), 0);
}

#[test]
fn full_story_open_to_cleared_and_verified() {
    let st = setup();
    let env = &st.env;
    let commitment = h(env, 0xC1);
    let id = open(&st);
    assert_eq!(id, 1);

    let t = st.client.get_track(&id);
    assert_eq!(t.status, Status::Active);
    assert_eq!(t.step, Step::Opened);
    assert_eq!(t.opened_at, START);
    assert_eq!(t.history.len(), 1);
    assert_eq!(t.clerk, None);

    // Before the order, the check says not cleared.
    let v = st.client.verify_cleared(&commitment).unwrap();
    assert!(!v.cleared);
    assert_eq!(v.status, Status::Active);

    env.ledger().set_timestamp(START + DAY);
    st.client
        .check_eligibility(&st.applicant, &id, &h(env, 1), &Some(h(env, 0xAB)));
    env.ledger().set_timestamp(START + 3 * DAY);
    st.client.prepare_petition(&st.legal_aid, &id, &h(env, 2));
    env.ledger().set_timestamp(START + 5 * DAY);
    st.client.file_petition(&st.legal_aid, &id, &h(env, 3));
    env.ledger().set_timestamp(START + 9 * DAY);
    st.client
        .set_hearing(&st.clerk, &id, &(START + 40 * DAY), &h(env, 4));
    env.ledger().set_timestamp(START + 40 * DAY);
    st.client.grant_order(&st.clerk, &id, &h(env, 5));

    // Last event is the public "cleared" record.
    let last = env.events().all().events().last().unwrap().clone();
    let ev = ClearedEvent {
        id,
        case_commitment: commitment.clone(),
        remedy: Remedy::Sealing,
        state: s(env, "AR"),
        clerk: st.clerk.clone(),
        cleared_at: START + 40 * DAY,
    };
    assert_eq!(last, ev.to_xdr(env, &st.contract));

    let t = st.client.get_track(&id);
    assert_eq!(t.status, Status::Cleared);
    assert_eq!(t.step, Step::OrderGranted);
    assert_eq!(t.cleared_at, START + 40 * DAY);
    assert_eq!(t.hearing_at, START + 40 * DAY);
    assert_eq!(t.clerk, Some(st.clerk.clone()));
    assert_eq!(t.check_ref, Some(h(env, 0xAB)));
    assert_eq!(t.history.len(), 6);

    let expected = [
        (Step::Opened, st.applicant.clone(), START),
        (Step::EligibilityChecked, st.applicant.clone(), START + DAY),
        (
            Step::PetitionPrepared,
            st.legal_aid.clone(),
            START + 3 * DAY,
        ),
        (Step::PetitionFiled, st.legal_aid.clone(), START + 5 * DAY),
        (Step::HearingSet, st.clerk.clone(), START + 9 * DAY),
        (Step::OrderGranted, st.clerk.clone(), START + 40 * DAY),
    ];
    for (i, (step, actor, at)) in expected.iter().enumerate() {
        let r = t.history.get(i as u32).unwrap();
        assert_eq!(r.step, *step);
        assert_eq!(r.actor, *actor);
        assert_eq!(r.at, *at);
    }
    assert_eq!(t.history.get(5).unwrap().evidence_hash, h(env, 5));

    let v = st.client.verify_cleared(&commitment).unwrap();
    assert_eq!(
        v,
        Clearance {
            track_id: id,
            cleared: true,
            status: Status::Cleared,
            remedy: Remedy::Sealing,
            state: s(env, "AR"),
            cleared_at: START + 40 * DAY,
            clerk: Some(st.clerk.clone()),
            clerk_active: true,
        }
    );

    // Final: no more steps.
    assert_eq!(
        st.client.try_grant_order(&st.clerk, &id, &h(env, 6)),
        Err(Ok(Error::TrackClosed))
    );
    assert_eq!(st.client.try_withdraw(&id), Err(Ok(Error::TrackClosed)));
}

#[test]
fn every_step_emits_a_step_event() {
    let st = setup();
    let id = open(&st);
    st.client
        .check_eligibility(&st.legal_aid, &id, &h(&st.env, 1), &None);
    let last = st.env.events().all().events().last().unwrap().clone();
    let ev = StepEvent {
        id,
        step: Step::EligibilityChecked,
        actor: st.legal_aid.clone(),
        at: START,
        evidence_hash: h(&st.env, 1),
    };
    assert_eq!(last, ev.to_xdr(&st.env, &st.contract));
}

#[test]
fn grant_role_stores_grant_and_rejects_duplicates() {
    let st = setup();
    let g = st.client.role_of(&st.clerk).unwrap();
    assert_eq!(g.role, Role::Clerk);
    assert_eq!(g.state, s(&st.env, "AR"));
    assert_eq!(g.granted_at, START);
    assert_eq!(st.client.role_of(&Address::generate(&st.env)), None);

    // One role per address. Revoke first to change it.
    assert_eq!(
        st.client.try_grant_role(
            &st.clerk,
            &Role::LegalAid,
            &s(&st.env, "AR"),
            &s(&st.env, "x")
        ),
        Err(Ok(Error::RoleAlreadyAssigned))
    );
}

#[test]
fn grant_role_validates_state_and_label() {
    let st = setup();
    let who = Address::generate(&st.env);
    for bad in ["", "A", "ark", "ar", "A1", "TXX"] {
        assert_eq!(
            st.client
                .try_grant_role(&who, &Role::Clerk, &s(&st.env, bad), &s(&st.env, "Office")),
            Err(Ok(Error::InvalidState)),
            "state {bad:?}"
        );
    }
    assert_eq!(
        st.client
            .try_grant_role(&who, &Role::Clerk, &s(&st.env, "AZ"), &s(&st.env, "")),
        Err(Ok(Error::InvalidLabel))
    );
    let long = "x".repeat(65);
    assert_eq!(
        st.client
            .try_grant_role(&who, &Role::Clerk, &s(&st.env, "AZ"), &s(&st.env, &long)),
        Err(Ok(Error::InvalidLabel))
    );
    let max = "x".repeat(64);
    st.client
        .grant_role(&who, &Role::Clerk, &s(&st.env, "AZ"), &s(&st.env, &max));
}

#[test]
fn revoked_legal_aid_cannot_record_new_steps() {
    let st = setup();
    let id = open(&st);
    st.client
        .check_eligibility(&st.legal_aid, &id, &h(&st.env, 1), &None);
    st.client.revoke_role(&st.legal_aid);
    assert_eq!(st.client.role_of(&st.legal_aid), None);
    assert_eq!(
        st.client
            .try_prepare_petition(&st.legal_aid, &id, &h(&st.env, 2)),
        Err(Ok(Error::NotAuthorized))
    );
    // The step it already recorded stays in the history.
    let t = st.client.get_track(&id);
    assert_eq!(t.history.get(1).unwrap().actor, st.legal_aid);
    // Revoking twice fails.
    assert_eq!(
        st.client.try_revoke_role(&st.legal_aid),
        Err(Ok(Error::NoRole))
    );
}

#[test]
fn revoked_clerk_shows_as_inactive_on_clearance() {
    let st = setup();
    let id = to_hearing(&st);
    st.client.grant_order(&st.clerk, &id, &h(&st.env, 5));
    st.client.revoke_role(&st.clerk);
    let v = st.client.verify_cleared(&h(&st.env, 0xC1)).unwrap();
    assert!(v.cleared);
    assert!(!v.clerk_active);
}

#[test]
fn steps_must_go_in_order() {
    let st = setup();
    let id = open(&st);
    let e = &st.env;
    assert_eq!(
        st.client.try_prepare_petition(&st.legal_aid, &id, &h(e, 2)),
        Err(Ok(Error::WrongStep))
    );
    assert_eq!(
        st.client.try_file_petition(&st.legal_aid, &id, &h(e, 3)),
        Err(Ok(Error::WrongStep))
    );
    assert_eq!(
        st.client.try_grant_order(&st.clerk, &id, &h(e, 5)),
        Err(Ok(Error::WrongStep))
    );
    st.client
        .check_eligibility(&st.legal_aid, &id, &h(e, 1), &None);
    // A step cannot be recorded twice.
    assert_eq!(
        st.client
            .try_check_eligibility(&st.legal_aid, &id, &h(e, 1), &None),
        Err(Ok(Error::WrongStep))
    );
    st.client.prepare_petition(&st.legal_aid, &id, &h(e, 2));
    st.client.file_petition(&st.legal_aid, &id, &h(e, 3));
    // No skipping the hearing step.
    assert_eq!(
        st.client.try_grant_order(&st.clerk, &id, &h(e, 5)),
        Err(Ok(Error::WrongStep))
    );
    assert_eq!(
        st.client.try_deny(&st.clerk, &id, &h(e, 5)),
        Err(Ok(Error::WrongStep))
    );
    assert_eq!(st.client.get_track(&id).step, Step::PetitionFiled);
}

#[test]
fn applicant_can_self_help_through_preparation() {
    let st = setup();
    let id = open(&st);
    st.client
        .check_eligibility(&st.applicant, &id, &h(&st.env, 1), &None);
    st.client
        .prepare_petition(&st.applicant, &id, &h(&st.env, 2));
    let t = st.client.get_track(&id);
    assert_eq!(t.step, Step::PetitionPrepared);
    assert_eq!(t.history.get(2).unwrap().actor, st.applicant);
}

#[test]
fn applicant_cannot_file_or_decide_even_with_a_role() {
    let st = setup();
    // The applicant address is also registered as a clerk. It still cannot
    // act on its own track.
    st.client.grant_role(
        &st.applicant,
        &Role::Clerk,
        &s(&st.env, "AR"),
        &s(&st.env, "Fictional office"),
    );
    let id = open(&st);
    st.client
        .check_eligibility(&st.applicant, &id, &h(&st.env, 1), &None);
    st.client
        .prepare_petition(&st.applicant, &id, &h(&st.env, 2));
    assert_eq!(
        st.client
            .try_file_petition(&st.applicant, &id, &h(&st.env, 3)),
        Err(Ok(Error::ApplicantCannotAct))
    );
    st.client.file_petition(&st.clerk, &id, &h(&st.env, 3));
    st.client.set_hearing(&st.clerk, &id, &0, &h(&st.env, 4));
    assert_eq!(
        st.client
            .try_grant_order(&st.applicant, &id, &h(&st.env, 5)),
        Err(Ok(Error::ApplicantCannotAct))
    );
}

#[test]
fn legal_aid_cannot_set_hearing_or_decide() {
    let st = setup();
    let id = open(&st);
    let e = &st.env;
    st.client
        .check_eligibility(&st.legal_aid, &id, &h(e, 1), &None);
    st.client.prepare_petition(&st.legal_aid, &id, &h(e, 2));
    st.client.file_petition(&st.legal_aid, &id, &h(e, 3));
    assert_eq!(
        st.client.try_set_hearing(&st.legal_aid, &id, &0, &h(e, 4)),
        Err(Ok(Error::NotAuthorized))
    );
    st.client.set_hearing(&st.clerk, &id, &0, &h(e, 4));
    assert_eq!(
        st.client.try_grant_order(&st.legal_aid, &id, &h(e, 5)),
        Err(Ok(Error::NotAuthorized))
    );
    assert_eq!(
        st.client.try_deny(&st.legal_aid, &id, &h(e, 5)),
        Err(Ok(Error::NotAuthorized))
    );
}

#[test]
fn clerk_can_record_filing_but_not_eligibility() {
    let st = setup();
    let id = open(&st);
    assert_eq!(
        st.client
            .try_check_eligibility(&st.clerk, &id, &h(&st.env, 1), &None),
        Err(Ok(Error::NotAuthorized))
    );
    st.client
        .check_eligibility(&st.applicant, &id, &h(&st.env, 1), &None);
    st.client
        .prepare_petition(&st.applicant, &id, &h(&st.env, 2));
    st.client.file_petition(&st.clerk, &id, &h(&st.env, 3));
    assert_eq!(st.client.get_track(&id).step, Step::PetitionFiled);
}

#[test]
fn clerk_from_another_state_is_rejected() {
    let st = setup();
    let id = open(&st);
    st.client
        .check_eligibility(&st.applicant, &id, &h(&st.env, 1), &None);
    st.client
        .prepare_petition(&st.applicant, &id, &h(&st.env, 2));
    assert_eq!(
        st.client
            .try_file_petition(&st.tx_clerk, &id, &h(&st.env, 3)),
        Err(Ok(Error::WrongJurisdiction))
    );
}

#[test]
fn stranger_cannot_record_any_step() {
    let st = setup();
    let id = open(&st);
    let stranger = Address::generate(&st.env);
    assert_eq!(
        st.client
            .try_check_eligibility(&stranger, &id, &h(&st.env, 1), &None),
        Err(Ok(Error::NotAuthorized))
    );
    assert_eq!(
        st.client
            .try_check_eligibility(&st.legal_aid, &99, &h(&st.env, 1), &None),
        Err(Ok(Error::NotFound))
    );
}

#[test]
fn denial_ends_the_track() {
    let st = setup();
    let id = to_hearing(&st);
    st.client.deny(&st.clerk, &id, &h(&st.env, 6));
    let t = st.client.get_track(&id);
    assert_eq!(t.status, Status::Denied);
    assert_eq!(t.step, Step::Denied);
    assert_eq!(t.cleared_at, 0);
    let v = st.client.verify_cleared(&h(&st.env, 0xC1)).unwrap();
    assert!(!v.cleared);
    assert_eq!(v.status, Status::Denied);
    assert_eq!(
        st.client.try_grant_order(&st.clerk, &id, &h(&st.env, 5)),
        Err(Ok(Error::TrackClosed))
    );
    assert_eq!(st.client.try_withdraw(&id), Err(Ok(Error::TrackClosed)));
}

#[test]
fn applicant_can_withdraw_an_active_track() {
    let st = setup();
    let id = open(&st);
    st.client
        .check_eligibility(&st.legal_aid, &id, &h(&st.env, 1), &None);
    st.client.withdraw(&id);
    assert_eq!(st.env.auths()[0].0, st.applicant);
    let t = st.client.get_track(&id);
    assert_eq!(t.status, Status::Withdrawn);
    assert_eq!(t.step, Step::Withdrawn);
    assert_eq!(
        st.client
            .try_prepare_petition(&st.legal_aid, &id, &h(&st.env, 2)),
        Err(Ok(Error::TrackClosed))
    );
    assert_eq!(st.client.try_withdraw(&id), Err(Ok(Error::TrackClosed)));
}

#[test]
fn rescind_turns_a_clearance_off() {
    let st = setup();
    let id = to_hearing(&st);
    assert_eq!(
        st.client.try_rescind(&st.clerk, &id, &h(&st.env, 7)),
        Err(Ok(Error::NotCleared))
    );
    st.client.grant_order(&st.clerk, &id, &h(&st.env, 5));
    assert_eq!(
        st.client.try_rescind(&st.legal_aid, &id, &h(&st.env, 7)),
        Err(Ok(Error::NotAuthorized))
    );
    assert_eq!(
        st.client.try_rescind(&st.tx_clerk, &id, &h(&st.env, 7)),
        Err(Ok(Error::WrongJurisdiction))
    );
    st.client.rescind(&st.clerk, &id, &h(&st.env, 7));
    let v = st.client.verify_cleared(&h(&st.env, 0xC1)).unwrap();
    assert!(!v.cleared);
    assert_eq!(v.status, Status::Rescinded);
    let t = st.client.get_track(&id);
    assert_eq!(t.history.len(), 7);
    assert_eq!(t.history.get(6).unwrap().step, Step::Rescinded);
    assert_eq!(
        st.client.try_rescind(&st.clerk, &id, &h(&st.env, 7)),
        Err(Ok(Error::NotCleared))
    );
}

#[test]
fn hearing_can_be_waived_with_zero() {
    let st = setup();
    let id = open(&st);
    let e = &st.env;
    st.client
        .check_eligibility(&st.applicant, &id, &h(e, 1), &None);
    st.client.prepare_petition(&st.applicant, &id, &h(e, 2));
    st.client.file_petition(&st.clerk, &id, &h(e, 3));
    st.client.set_hearing(&st.clerk, &id, &0, &h(e, 4));
    st.client.grant_order(&st.clerk, &id, &h(e, 5));
    let t = st.client.get_track(&id);
    assert_eq!(t.hearing_at, 0);
    assert_eq!(t.status, Status::Cleared);
}

#[test]
fn duplicate_commitment_is_rejected() {
    let st = setup();
    open(&st);
    let other = Address::generate(&st.env);
    assert_eq!(
        st.client.try_open(
            &other,
            &h(&st.env, 0xC1),
            &s(&st.env, "TX"),
            &Remedy::Nondisclosure
        ),
        Err(Ok(Error::CommitmentInUse))
    );
    assert_eq!(st.client.count(), 1);
}

#[test]
fn zero_hashes_are_rejected() {
    let st = setup();
    let e = &st.env;
    assert_eq!(
        st.client
            .try_open(&st.applicant, &zero(e), &s(e, "AR"), &Remedy::Sealing),
        Err(Ok(Error::EmptyCommitment))
    );
    let id = open(&st);
    assert_eq!(
        st.client
            .try_check_eligibility(&st.applicant, &id, &zero(e), &None),
        Err(Ok(Error::EmptyEvidence))
    );
    assert_eq!(
        st.client
            .try_check_eligibility(&st.applicant, &id, &h(e, 1), &Some(zero(e))),
        Err(Ok(Error::EmptyEvidence))
    );
    st.client
        .check_eligibility(&st.applicant, &id, &h(e, 1), &None);
    st.client.prepare_petition(&st.applicant, &id, &h(e, 2));
    assert_eq!(
        st.client.try_file_petition(&st.legal_aid, &id, &zero(e)),
        Err(Ok(Error::EmptyEvidence))
    );
}

#[test]
fn open_validates_state_code() {
    let st = setup();
    for bad in ["", "Arkansas", "ar", "A"] {
        assert_eq!(
            st.client.try_open(
                &st.applicant,
                &h(&st.env, 9),
                &s(&st.env, bad),
                &Remedy::Expunction
            ),
            Err(Ok(Error::InvalidState))
        );
    }
}

#[test]
fn verify_unknown_commitment_returns_none() {
    let st = setup();
    assert_eq!(st.client.verify_cleared(&h(&st.env, 0x77)), None);
    assert_eq!(st.client.track_id_of(&h(&st.env, 0x77)), None);
    assert_eq!(st.client.try_get_track(&1), Err(Ok(Error::NotFound)));
}

#[test]
fn commitment_matches_known_vector() {
    // Same vector is checked in test/sim.test.mjs so web and contract agree.
    let env = Env::default();
    let contract = env.register(ClearanceTrack, (Address::generate(&env),));
    let client = ClearanceTrackClient::new(&env, &contract);
    let preimage = Bytes::from_slice(
        &env,
        b"AR|CR-2014-0042|5b1f0c2e9a7d4e3b8c6a1f2d3e4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b",
    );
    let expected = BytesN::from_array(
        &env,
        &[
            0xa7, 0xf3, 0xc3, 0x5f, 0x16, 0xbb, 0x8b, 0x9d, 0x78, 0x90, 0x98, 0x1c, 0xd3, 0x9f,
            0xf4, 0x60, 0x84, 0x64, 0xca, 0x52, 0x37, 0xc9, 0x15, 0x65, 0x4b, 0x81, 0x34, 0x68,
            0x35, 0xa2, 0x2d, 0x40,
        ],
    );
    assert!(client.commitment_matches(&expected, &preimage));
    let wrong = Bytes::from_slice(&env, b"AR|CR-2014-0043|5b1f");
    assert!(!client.commitment_matches(&expected, &wrong));
}

#[test]
fn one_applicant_address_is_capped() {
    let st = setup();
    for i in 0..MAX_TRACKS_PER_APPLICANT {
        st.client.open(
            &st.applicant,
            &h(&st.env, 10 + i as u8),
            &s(&st.env, "AR"),
            &Remedy::SetAside,
        );
    }
    assert_eq!(
        st.client.try_open(
            &st.applicant,
            &h(&st.env, 200),
            &s(&st.env, "AR"),
            &Remedy::SetAside
        ),
        Err(Ok(Error::TooManyTracks))
    );
    assert_eq!(
        st.client.tracks_of(&st.applicant).len(),
        MAX_TRACKS_PER_APPLICANT
    );
}

#[test]
fn list_count_and_tracks_of() {
    let st = setup();
    let other = Address::generate(&st.env);
    let a = open(&st);
    let b = st.client.open(
        &other,
        &h(&st.env, 0xC2),
        &s(&st.env, "TX"),
        &Remedy::Nondisclosure,
    );
    let c = st.client.open(
        &other,
        &h(&st.env, 0xC3),
        &s(&st.env, "AZ"),
        &Remedy::SetAside,
    );
    assert_eq!((a, b, c), (1, 2, 3));
    assert_eq!(st.client.count(), 3);
    assert_eq!(st.client.list(&1, &20).len(), 3);
    assert_eq!(st.client.list(&2, &1).get(0).unwrap().id, 2);
    assert_eq!(st.client.list(&0, &2).len(), 1);
    assert_eq!(st.client.list(&4, &20).len(), 0);
    assert_eq!(st.client.list(&1, &u32::MAX).len(), 3);
    assert_eq!(st.client.tracks_of(&other).len(), 2);
    assert_eq!(st.client.track_id_of(&h(&st.env, 0xC3)), Some(3));
    assert_eq!(st.client.get_track(&2).remedy, Remedy::Nondisclosure);
}

#[test]
fn auth_is_required_from_the_right_signer() {
    let st = setup();
    let id = open(&st);
    let auths = st.env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, st.applicant);
    match &auths[0].1.function {
        AuthorizedFunction::Contract((addr, func, args)) => {
            assert_eq!(addr, &st.contract);
            assert_eq!(func, &Symbol::new(&st.env, "open"));
            let expected: soroban_sdk::Vec<soroban_sdk::Val> = (
                st.applicant.clone(),
                h(&st.env, 0xC1),
                s(&st.env, "AR"),
                Remedy::Sealing,
            )
                .into_val(&st.env);
            assert_eq!(args, &expected);
        }
        _ => panic!("unexpected auth"),
    }

    st.client
        .check_eligibility(&st.legal_aid, &id, &h(&st.env, 1), &None);
    assert_eq!(st.env.auths()[0].0, st.legal_aid);
    st.client
        .prepare_petition(&st.legal_aid, &id, &h(&st.env, 2));
    assert_eq!(st.env.auths()[0].0, st.legal_aid);
    st.client.file_petition(&st.legal_aid, &id, &h(&st.env, 3));
    assert_eq!(st.env.auths()[0].0, st.legal_aid);
    st.client.set_hearing(&st.clerk, &id, &0, &h(&st.env, 4));
    assert_eq!(st.env.auths()[0].0, st.clerk);
    st.client.grant_order(&st.clerk, &id, &h(&st.env, 5));
    assert_eq!(st.env.auths()[0].0, st.clerk);

    let who = Address::generate(&st.env);
    st.client
        .grant_role(&who, &Role::LegalAid, &s(&st.env, "AZ"), &s(&st.env, "x"));
    assert_eq!(st.env.auths()[0].0, st.admin);

    // Reads need no signature.
    st.client.verify_cleared(&h(&st.env, 0xC1));
    assert_eq!(st.env.auths().len(), 0);
}

#[test]
fn open_without_applicant_signature_fails() {
    let env = Env::default();
    let contract = env.register(ClearanceTrack, (Address::generate(&env),));
    let client = ClearanceTrackClient::new(&env, &contract);
    let r = client.try_open(
        &Address::generate(&env),
        &h(&env, 1),
        &s(&env, "AR"),
        &Remedy::Sealing,
    );
    assert!(r.is_err());
    assert_eq!(client.count(), 0);
}

#[test]
fn grant_role_signed_by_non_admin_fails() {
    let env = Env::default();
    let admin = Address::generate(&env);
    let contract = env.register(ClearanceTrack, (admin.clone(),));
    let client = ClearanceTrackClient::new(&env, &contract);
    let intruder = Address::generate(&env);
    let state = s(&env, "AR");
    let label = s(&env, "Fake clerk");
    // The intruder signs the exact call. The admin does not.
    let r = client
        .mock_auths(&[MockAuth {
            address: &intruder,
            invoke: &MockAuthInvoke {
                contract: &contract,
                fn_name: "grant_role",
                args: (intruder.clone(), Role::Clerk, state.clone(), label.clone()).into_val(&env),
                sub_invokes: &[],
            },
        }])
        .try_grant_role(&intruder, &Role::Clerk, &state, &label);
    assert!(r.is_err());
    assert_eq!(client.role_of(&intruder), None);
}

#[test]
fn grant_order_and_withdraw_fail_without_signatures() {
    let st = setup();
    let id = to_hearing(&st);
    st.env.set_auths(&[]);
    assert!(st
        .client
        .try_grant_order(&st.clerk, &id, &h(&st.env, 5))
        .is_err());
    assert!(st.client.try_withdraw(&id).is_err());
    assert_eq!(st.client.get_track(&id).status, Status::Active);
}

#[test]
fn transfer_admin_moves_control() {
    let st = setup();
    let next = Address::generate(&st.env);
    st.client.transfer_admin(&next);
    assert_eq!(st.env.auths()[0].0, st.admin);
    assert_eq!(st.client.admin(), next);
    st.client.revoke_role(&st.tx_clerk);
    assert_eq!(st.env.auths()[0].0, next);
}

/// Runs a full story against the committed release wasm in `artifacts/`
/// (the exact bytes the deploy script uploads). Skips if it is missing.
#[test]
fn compiled_wasm_smoke() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../artifacts/clearance_track.wasm");
    let Ok(wasm) = std::fs::read(&path) else {
        std::println!("skipping: {} not built", path.display());
        return;
    };
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(START);
    let admin = Address::generate(&env);
    let contract = env.register(wasm.as_slice(), (admin.clone(),));
    let client = ClearanceTrackClient::new(&env, &contract);
    assert_eq!(client.admin(), admin);

    let clerk = Address::generate(&env);
    let applicant = Address::generate(&env);
    client.grant_role(
        &clerk,
        &Role::Clerk,
        &s(&env, "TX"),
        &s(&env, "Fictional clerk"),
    );
    let id = client.open(
        &applicant,
        &h(&env, 3),
        &s(&env, "TX"),
        &Remedy::Nondisclosure,
    );
    client.check_eligibility(&applicant, &id, &h(&env, 1), &None);
    client.prepare_petition(&applicant, &id, &h(&env, 2));
    client.file_petition(&clerk, &id, &h(&env, 3));
    client.set_hearing(&clerk, &id, &0, &h(&env, 4));
    client.grant_order(&clerk, &id, &h(&env, 5));
    let v = client.verify_cleared(&h(&env, 3)).unwrap();
    assert!(v.cleared);
    assert_eq!(v.remedy, Remedy::Nondisclosure);
    assert_eq!(
        client.try_grant_order(&clerk, &id, &h(&env, 5)),
        Err(Ok(Error::TrackClosed))
    );
}
