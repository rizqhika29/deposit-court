"""Appeal, finalization and payout flows."""

import json

from helpers import (
    APPEAL_FEE,
    APPEAL_PROMPT,
    DEPOSIT,
    GEN,
    PRIMARY_PROMPT,
    advance,
    contested_case,
    llm_json,
    mock_pages,
    ruling,
)

CABINET = 500000000000000000
MATERIAL = DEPOSIT * 1 // 100


def adjudicate(court, vm, owner, tenant, percents):
    case = contested_case(court, vm, owner, tenant)
    mock_pages(vm)
    vm.mock_llm(PRIMARY_PROMPT, llm_json(ruling(percents)))
    vm.sender = owner
    court.adjudicate(case)
    return case


def test_appeal_needs_the_exact_fee(court, direct_vm, direct_owner, direct_alice):
    case = adjudicate(court, direct_vm, direct_owner, direct_alice, {'cabinet': 0, 'walls': 0, 'rent': 0})
    direct_vm.sender = direct_alice
    direct_vm.value = APPEAL_FEE - 1
    with direct_vm.expect_revert('the appellant must send exactly the appeal fee'):
        court.appeal(case)
    direct_vm.value = 0

    assert court.get_lease(case)['status'] == 'resolved'


def test_appeal_is_a_party_only_action(court, direct_vm, direct_owner, direct_alice, direct_bob):
    case = adjudicate(court, direct_vm, direct_owner, direct_alice, {'cabinet': 0, 'walls': 0, 'rent': 0})
    direct_vm.sender = direct_bob
    direct_vm.value = APPEAL_FEE
    with direct_vm.expect_revert('only a party to this lease may do that'):
        court.appeal(case)
    direct_vm.value = 0


def test_material_appeal_refunds_the_fee(court, direct_vm, direct_owner, direct_alice):
    case = adjudicate(court, direct_vm, direct_owner, direct_alice, {'cabinet': 0, 'walls': 0, 'rent': 0})
    assert court.get_lease(case)['award_total_atto'] == '0'

    direct_vm.mock_llm(APPEAL_PROMPT, llm_json(ruling({'cabinet': 100, 'walls': 0, 'rent': 0})))
    direct_vm.sender = direct_owner
    direct_vm.value = APPEAL_FEE
    court.appeal(case)
    direct_vm.value = 0

    lease = court.get_lease(case)
    assert lease['status'] == 'final'
    assert lease['appealed'] is True
    assert lease['appeal_fee_outcome'] == 'refunded'
    assert lease['appeal_previous_award_atto'] == '0'
    assert lease['appeal_new_award_atto'] == str(CABINET)
    assert int(lease['award_total_atto']) == CABINET
    assert lease['ruling_flags'] == ['APPEAL']


def test_immaterial_appeal_forfeits_the_fee(court, direct_vm, direct_owner, direct_alice):
    case = adjudicate(court, direct_vm, direct_owner, direct_alice, {'cabinet': 100, 'walls': 0, 'rent': 0})

    direct_vm.mock_llm(APPEAL_PROMPT, llm_json(ruling({'cabinet': 100, 'walls': 0, 'rent': 0})))
    direct_vm.sender = direct_alice
    direct_vm.value = APPEAL_FEE
    court.appeal(case)
    direct_vm.value = 0

    lease = court.get_lease(case)
    assert lease['appeal_fee_outcome'] == 'forfeited'
    assert lease['appeal_previous_award_atto'] == str(CABINET)
    assert lease['appeal_new_award_atto'] == str(CABINET)
    assert lease['status'] == 'final'


def test_appeal_window_then_finalize(court, direct_vm, direct_owner, direct_alice):
    case = adjudicate(court, direct_vm, direct_owner, direct_alice, {'cabinet': 100, 'walls': 0, 'rent': 0})

    direct_vm.sender = direct_alice
    direct_vm.value = APPEAL_FEE
    with direct_vm.expect_revert('the appeal window is still open'):
        court.finalize(case)
    direct_vm.value = 0

    advance(direct_vm, 7 * 24 * 3600 + 10)

    direct_vm.sender = direct_alice
    direct_vm.value = APPEAL_FEE
    with direct_vm.expect_revert('the appeal window has closed'):
        court.appeal(case)
    direct_vm.value = 0

    direct_vm.sender = direct_alice
    court.finalize(case)

    lease = court.get_lease(case)
    assert lease['status'] == 'final'
    assert len(lease['final_at']) > 0
    assert lease['final_at'] >= lease['resolved_at']


def test_second_appeal_is_rejected(court, direct_vm, direct_owner, direct_alice):
    case = adjudicate(court, direct_vm, direct_owner, direct_alice, {'cabinet': 0, 'walls': 0, 'rent': 0})
    direct_vm.mock_llm(APPEAL_PROMPT, llm_json(ruling({'cabinet': 100, 'walls': 0, 'rent': 0})))

    direct_vm.sender = direct_owner
    direct_vm.value = APPEAL_FEE
    court.appeal(case)

    with direct_vm.expect_revert('which does not allow this action'):
        court.appeal(case)
    direct_vm.value = 0


def test_finalize_then_withdraw(court, direct_vm, direct_owner, direct_alice):
    case = adjudicate(court, direct_vm, direct_owner, direct_alice, {'cabinet': 100, 'walls': 0, 'rent': 0})
    advance(direct_vm, 7 * 24 * 3600 + 10)

    direct_vm.sender = direct_alice
    court.finalize(case)

    direct_vm.sender = direct_owner
    court.withdraw(case)
    direct_vm.sender = direct_alice
    court.withdraw(case)

    lease = court.get_lease(case)
    assert lease['landlord_withdrawn'] is True
    assert lease['tenant_withdrawn'] is True
    assert court.get_court_stats()['withdrawn_total_atto'] == str(DEPOSIT)

    landlord = court.get_party_record('landlord', direct_owner.as_hex)
    assert landlord['payout_atto'] == str(CABINET)
