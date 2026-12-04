"""Lease creation, funding and move-out lifecycle."""

import json

import pytest

from helpers import (
    APPEAL_FEE,
    DEPOSIT,
    GEN,
    MOVE_IN_URL,
    STANDARD,
    default_items,
    evidence,
    file_claim,
    fund_lease,
    make_lease,
    move_out,
)


def test_create_records_the_lease(court, direct_vm, direct_owner, direct_alice):
    lease_id = make_lease(court, direct_vm, direct_owner, direct_alice)
    assert lease_id == 'L0'

    lease = court.get_lease(lease_id)
    assert lease['status'] == 'open'
    assert lease['landlord'] == direct_owner.as_hex
    assert lease['tenant'] == direct_alice.as_hex
    assert lease['deposit_atto'] == str(DEPOSIT)
    assert lease['property_ref'] == '12 Harbour Street, Unit 4'
    assert lease['standards'] == STANDARD
    assert len(lease['move_in_evidence']) == 1
    assert lease['move_in_evidence'][0]['url'] == MOVE_IN_URL
    assert lease['claim_items'] == []
    assert lease['ruling_items'] == []
    assert lease['appeal_fee_atto'] == str(APPEAL_FEE)

    stats = court.get_court_stats()
    assert stats['lease_count'] == 1
    assert stats['closed_count'] == 0
    assert stats['statuses']['open'] == 1


def test_create_rejects_self_lease(court, direct_vm, direct_owner):
    with direct_vm.expect_revert('must be different addresses'):
        make_lease(court, direct_vm, direct_owner, direct_owner)


def test_create_rejects_short_standard(court, direct_vm, direct_owner, direct_alice):
    with direct_vm.expect_revert('needs at least 80 characters'):
        make_lease(
            court, direct_vm, direct_owner, direct_alice,
            standard='No damages please.',
        )


def test_create_rejects_invalid_evidence(court, direct_vm, direct_owner, direct_alice):
    direct_vm.sender = direct_owner
    with direct_vm.expect_revert('must be valid JSON'):
        court.create_lease(direct_alice.as_hex, 'A flat', STANDARD, 'not json', str(DEPOSIT))

    with direct_vm.expect_revert('entries need an http(s) url'):
        direct_vm.sender = direct_owner
        court.create_lease(
            direct_alice.as_hex,
            'A flat',
            STANDARD,
            json.dumps([{'url': 'ftp://example.org/photo', 'kind': 'page', 'label': 'Move-in report'}]),
            str(DEPOSIT),
        )


def test_create_rejects_bad_deposit(court, direct_vm, direct_owner, direct_alice):
    with direct_vm.expect_revert('the deposit must be positive'):
        make_lease(court, direct_vm, direct_owner, direct_alice, deposit=0)

    with direct_vm.expect_revert('non-negative integer'):
        make_lease(court, direct_vm, direct_owner, direct_alice, deposit=-1)


def test_cancel_lease(court, direct_vm, direct_owner, direct_alice):
    lease_id = make_lease(court, direct_vm, direct_owner, direct_alice)
    direct_vm.sender = direct_owner
    court.cancel_lease(lease_id)
    assert court.get_lease(lease_id)['status'] == 'cancelled'


def test_cancel_requires_landlord(court, direct_vm, direct_owner, direct_alice):
    lease_id = make_lease(court, direct_vm, direct_owner, direct_alice)
    direct_vm.sender = direct_alice
    with direct_vm.expect_revert('only the landlord can cancel'):
        court.cancel_lease(lease_id)


def test_join_requires_exact_deposit(court, direct_vm, direct_owner, direct_alice):
    lease_id = make_lease(court, direct_vm, direct_owner, direct_alice)
    direct_vm.sender = direct_alice
    direct_vm.value = DEPOSIT - 1
    with direct_vm.expect_revert('exactly the deposit amount'):
        court.join_lease(lease_id)
    direct_vm.value = 0


def test_join_requires_the_tenant(court, direct_vm, direct_owner, direct_alice, direct_bob):
    lease_id = make_lease(court, direct_vm, direct_owner, direct_alice)
    direct_vm.sender = direct_bob
    direct_vm.value = DEPOSIT
    with direct_vm.expect_revert('only the designated tenant'):
        court.join_lease(lease_id)
    direct_vm.value = 0


def test_join_then_checkout_moves_to_checkout(court, lease_id, direct_vm, direct_alice):
    fund_lease(court, direct_vm, direct_alice, lease_id)
    assert court.get_lease(lease_id)['status'] == 'active'
    move_out(court, direct_vm, direct_alice, lease_id)
    lease = court.get_lease(lease_id)
    assert lease['status'] == 'checkout'
    assert len(lease['move_out_evidence']) == 1
    assert lease['deadlines']['claim_by'] > 0


def test_checkout_requires_active_lease(court, lease_id, direct_vm, direct_alice):
    with direct_vm.expect_revert('which does not allow this action'):
        move_out(court, direct_vm, direct_alice, lease_id)


def test_claim_requires_checkout(court, lease_id, direct_vm, direct_owner, direct_alice):
    fund_lease(court, direct_vm, direct_alice, lease_id)
    with direct_vm.expect_revert('which does not allow this action'):
        file_claim(court, direct_vm, direct_owner, lease_id)


def test_pagination_reports_leases(court, direct_vm, direct_owner, direct_alice):
    first = make_lease(court, direct_vm, direct_owner, direct_alice)
    second = make_lease(court, direct_vm, direct_owner, direct_alice)

    assert court.get_lease_ids(0, 10) == [first, second]
    listed = court.get_leases(0, 10)
    assert len(listed) == 2
    assert listed[0]['id'] == first
    assert listed[1]['status'] == 'open'
    assert court.get_leases(2, 10) == []

    with direct_vm.expect_revert('limit must be between 1 and 50'):
        court.get_leases(0, 51)


def test_unknown_lease_reverts(court):
    with pytest.raises(Exception) as info:
        court.get_lease('missing')
    assert 'unknown lease' in str(info.value)
