"""Claim filing, acceptance, contesting, defaults and withdrawals."""

import json

import pytest

from helpers import (
    CLAIM_URL,
    DEPOSIT,
    GEN,
    MOVE_OUT_URL,
    advance,
    evidence,
    file_claim,
    fund_lease,
    items,
    make_lease,
    move_out,
)


def test_file_claim_requires_the_landlord(court, checkout_id, direct_vm, direct_alice):
    direct_vm.sender = direct_alice
    with direct_vm.expect_revert('only the landlord can file a deduction claim'):
        file_claim(court, direct_vm, direct_alice, checkout_id)


def test_file_claim_rejects_bad_item_ids(court, checkout_id, direct_vm, direct_owner):
    direct_vm.sender = direct_owner
    with direct_vm.expect_revert('item ids may only use'):
        court.file_claim(
            checkout_id,
            items(('it 1', 'Broken door', 'damage', GEN)),
            json.dumps(evidence(CLAIM_URL)),
            'Reasonable note',
        )

    with direct_vm.expect_revert('duplicate item id'):
        court.file_claim(
            checkout_id,
            items(('it1', 'Broken door', 'damage', GEN), ('it1', 'Broken window', 'damage', GEN)),
            json.dumps(evidence(CLAIM_URL)),
            'Reasonable note',
        )


def test_file_claim_rejects_bad_amounts(court, checkout_id, direct_vm, direct_owner):
    direct_vm.sender = direct_owner
    with direct_vm.expect_revert('item amounts must be positive'):
        court.file_claim(
            checkout_id,
            items(('it1', 'Broken door', 'damage', 0)),
            json.dumps(evidence(CLAIM_URL)),
            'Reasonable note',
        )

    with direct_vm.expect_revert('claim total exceeds the deposit'):
        court.file_claim(
            checkout_id,
            items(('it1', 'Whole deposit', 'damage', DEPOSIT + 1)),
            json.dumps(evidence(CLAIM_URL)),
            'Reasonable note',
        )


def test_file_claim_rejects_bad_category_and_labels(court, checkout_id, direct_vm, direct_owner):
    direct_vm.sender = direct_owner
    with direct_vm.expect_revert('unsupported category'):
        court.file_claim(
            checkout_id,
            items(('it1', 'Late fee', 'penalty', GEN)),
            json.dumps(evidence(CLAIM_URL)),
            'Reasonable note',
        )

    with direct_vm.expect_revert('item labels need at least 3 characters'):
        court.file_claim(
            checkout_id,
            items(('it1', 'ab', 'damage', GEN)),
            json.dumps(evidence(CLAIM_URL)),
            'Reasonable note',
        )


def test_file_claim_rejects_empty_claim(court, checkout_id, direct_vm, direct_owner):
    direct_vm.sender = direct_owner
    with direct_vm.expect_revert('claim needs 1-12 items'):
        court.file_claim(checkout_id, '[]', json.dumps(evidence(CLAIM_URL)), 'Reasonable note')

    with direct_vm.expect_revert('claim evidence needs at least 1 entry'):
        court.file_claim(checkout_id, items(('it1', 'Broken door', 'damage', GEN)), '[]', 'Reasonable note')


CLAIM_TOTAL = 1100000000000000000


def test_accept_claim_settles_the_whole_claim(court, claimed_id, direct_vm, direct_owner, direct_alice):
    lease = court.get_lease(claimed_id)
    assert lease['status'] == 'claimed'
    assert lease['claim_total_atto'] == str(CLAIM_TOTAL)
    assert int(lease['deadlines']['respond_by']) > 0

    direct_vm.sender = direct_alice
    court.accept_claim(claimed_id)

    lease = court.get_lease(claimed_id)
    assert lease['status'] == 'final'
    assert lease['award_total_atto'] == str(CLAIM_TOTAL)
    assert lease['refund_atto'] == str(DEPOSIT - CLAIM_TOTAL)
    assert lease['ruling_flags'] == ['TENANT_ACCEPTED']
    assert len(lease['ruling_items']) == 3
    assert lease['ruling_items'][0]['percent'] == 100


def test_accept_claim_is_tenant_only(court, claimed_id, direct_vm, direct_owner, direct_alice):
    direct_vm.sender = direct_owner
    with direct_vm.expect_revert('only the tenant can accept the claim'):
        court.accept_claim(claimed_id)

    direct_vm.sender = direct_alice
    court.accept_claim(claimed_id)
    with direct_vm.expect_revert('which does not allow this action'):
        court.accept_claim(claimed_id)


def test_withdraw_pays_both_parties_once(court, claimed_id, direct_vm, direct_owner, direct_alice):
    direct_vm.sender = direct_alice
    court.accept_claim(claimed_id)

    direct_vm.sender = direct_alice
    court.withdraw(claimed_id)
    direct_vm.sender = direct_owner
    court.withdraw(claimed_id)

    lease = court.get_lease(claimed_id)
    assert lease['tenant_withdrawn'] is True
    assert lease['landlord_withdrawn'] is True

    direct_vm.sender = direct_alice
    with direct_vm.expect_revert('the tenant already withdrew'):
        court.withdraw(claimed_id)
    direct_vm.sender = direct_owner
    with direct_vm.expect_revert('the landlord already withdrew'):
        court.withdraw(claimed_id)

    stats = court.get_court_stats()
    assert stats['closed_count'] == 1
    assert stats['withdrawn_total_atto'] == str(DEPOSIT)


def test_withdraw_requires_final_and_party(court, claimed_id, direct_vm, direct_alice, direct_bob):
    direct_vm.sender = direct_alice
    with direct_vm.expect_revert('which does not allow this action'):
        court.withdraw(claimed_id)

    direct_vm.sender = direct_alice
    court.accept_claim(claimed_id)
    direct_vm.sender = direct_bob
    with direct_vm.expect_revert('only a party to this lease may withdraw'):
        court.withdraw(claimed_id)


def test_party_records_track_settlement(court, claimed_id, direct_vm, direct_owner, direct_alice, direct_bob):
    direct_vm.sender = direct_alice
    court.accept_claim(claimed_id)
    direct_vm.sender = direct_alice
    court.withdraw(claimed_id)

    landlord = court.get_party_record('landlord', direct_owner.as_hex)
    assert landlord['cases'] == '1'
    assert landlord['filed_atto'] == str(CLAIM_TOTAL)
    assert landlord['payout_atto'] == str(CLAIM_TOTAL)

    tenant = court.get_party_record('tenant', direct_alice.as_hex)
    assert tenant['cases'] == '1'
    assert tenant['filed_atto'] == str(DEPOSIT)
    assert tenant['payout_atto'] == str(DEPOSIT - CLAIM_TOTAL)

    empty = court.get_party_record('tenant', direct_bob.as_hex)
    assert empty['cases'] == '0'

    with direct_vm.expect_revert('role must be landlord or tenant'):
        court.get_party_record('judge', direct_alice.as_hex)


def test_contest_moves_the_case_to_disputed(court, claimed_id, direct_vm, direct_alice):
    rebuttal = 'The cabinet door was already loose when I moved in and the wall scuffs are fair wear and tear.'
    direct_vm.sender = direct_alice
    court.contest_claim(claimed_id, rebuttal, json.dumps(evidence(MOVE_OUT_URL)))

    lease = court.get_lease(claimed_id)
    assert lease['status'] == 'disputed'
    assert lease['rebuttal'] == rebuttal
    assert 'appeal_by' not in lease['deadlines']

    direct_vm.sender = direct_alice
    with direct_vm.expect_revert('which does not allow this action'):
        court.contest_claim(claimed_id, rebuttal, json.dumps(evidence(MOVE_OUT_URL)))


def test_contest_rejects_short_rebuttal(court, claimed_id, direct_vm, direct_alice):
    direct_vm.sender = direct_alice
    with direct_vm.expect_revert('the rebuttal needs at least 20 characters'):
        court.contest_claim(claimed_id, 'Nope.', json.dumps(evidence(MOVE_OUT_URL)))


def test_default_claim_after_response_window(court, claimed_id, direct_vm, direct_owner, direct_alice):
    with direct_vm.expect_revert('the response window is still open'):
        court.default_claim(claimed_id)

    advance(direct_vm, 14 * 24 * 3600 + 10)
    direct_vm.sender = direct_owner
    court.default_claim(claimed_id)

    lease = court.get_lease(claimed_id)
    assert lease['status'] == 'final'
    assert lease['award_total_atto'] == str(CLAIM_TOTAL)
    assert lease['refund_atto'] == str(DEPOSIT - CLAIM_TOTAL)
    assert lease['ruling_flags'] == ['TENANT_DEFAULT']

    direct_vm.sender = direct_alice
    with direct_vm.expect_revert('which does not allow this action'):
        court.contest_claim(claimed_id, 'I was travelling and could not answer in time.', '[]')


def test_refund_expired_returns_the_deposit(court, checkout_id, direct_vm, direct_alice, direct_owner):
    direct_vm.sender = direct_alice
    with direct_vm.expect_revert('the claim window is still open'):
        court.refund_expired(checkout_id)

    advance(direct_vm, 30 * 24 * 3600 + 10)

    direct_vm.sender = direct_owner
    with direct_vm.expect_revert('the claim window has closed'):
        file_claim(court, direct_vm, direct_owner, checkout_id)

    direct_vm.sender = direct_owner
    with direct_vm.expect_revert('only the tenant can take the expired-window refund'):
        court.refund_expired(checkout_id)

    direct_vm.sender = direct_alice
    court.refund_expired(checkout_id)

    lease = court.get_lease(checkout_id)
    assert lease['status'] == 'final'
    assert lease['award_total_atto'] == '0'
    assert lease['refund_atto'] == str(DEPOSIT)
    assert lease['ruling_flags'] == ['NO_CLAIM_FILED']

    direct_vm.sender = direct_alice
    court.withdraw(checkout_id)
    assert court.get_court_stats()['withdrawn_total_atto'] == str(DEPOSIT)

def test_idle_lease_cannot_be_closed_before_the_window(court, funded_id, direct_vm, direct_alice):
    direct_vm.sender = direct_alice
    with direct_vm.expect_revert('the idle window is still open'):
        court.refund_idle(funded_id)


def test_idle_lease_rejects_outsiders(court, funded_id, direct_vm, direct_bob):
    window = int(court.get_policy()['idle_window_seconds'])
    advance(direct_vm, window + 10)

    direct_vm.sender = direct_bob
    with direct_vm.expect_revert('only a party to this lease'):
        court.refund_idle(funded_id)


def test_idle_lease_returns_the_full_deposit(court, funded_id, direct_vm, direct_owner, direct_alice):
    window = int(court.get_policy()['idle_window_seconds'])
    advance(direct_vm, window + 10)

    direct_vm.sender = direct_owner
    court.refund_idle(funded_id)

    lease = court.get_lease(funded_id)
    assert lease['status'] == 'final'
    assert lease['ruling_flags'] == ['NO_CHECKOUT']
    assert int(lease['award_total_atto']) == 0
    assert int(lease['refund_atto']) == DEPOSIT
    assert 'idle_by' not in lease['deadlines']

    direct_vm.sender = direct_alice
    court.withdraw(funded_id)
    tenant = court.get_party_record('tenant', direct_alice)
    assert int(tenant['payout_atto']) == DEPOSIT

    with direct_vm.expect_revert('which does not allow this action'):
        court.refund_idle(funded_id)
