"""Adjudication: model shares, deterministic bounds and validator agreement."""

import json

from helpers import (
    APPEAL_PROMPT,
    CLAIM_BODY,
    DEPOSIT,
    GEN,
    LEDGER_BODY,
    MOVE_IN_URL,
    OUT_BODY,
    PAGE_BODY,
    PRIMARY_PROMPT,
    advance,
    contested_case,
    evidence,
    file_claim,
    fund_lease,
    llm_json,
    make_lease,
    mock_pages,
    move_out,
    ruling,
)

CABINET = 500000000000000000
WALLS = 200000000000000000
RENT = 400000000000000000


def test_adjudicate_returns_a_partial_award(court, direct_vm, direct_owner, direct_alice):
    case = contested_case(court, direct_vm, direct_owner, direct_alice)
    mock_pages(direct_vm)
    direct_vm.mock_llm(
        PRIMARY_PROMPT,
        llm_json(ruling({'cabinet': 50, 'walls': 0, 'rent': 100})),
    )

    direct_vm.sender = direct_owner
    court.adjudicate(case)

    lease = court.get_lease(case)
    assert lease['status'] == 'resolved'
    assert lease['ruling_flags'] == []
    assert lease['ruling_items'][0]['id'] == 'cabinet'
    assert lease['ruling_items'][0]['percent'] == 50
    assert lease['ruling_items'][1]['percent'] == 0
    assert lease['ruling_items'][2]['percent'] == 100
    assert int(lease['award_total_atto']) == CABINET // 2 + RENT
    assert int(lease['refund_atto']) == DEPOSIT - (CABINET // 2 + RENT)
    assert len(lease['ruling_summary']) > 0
    assert int(lease['deadlines']['appeal_by']) > 0


def test_adjudicate_quantizes_and_clamps_percents(court, direct_vm, direct_owner, direct_alice):
    case = contested_case(court, direct_vm, direct_owner, direct_alice)
    mock_pages(direct_vm)
    direct_vm.mock_llm(
        PRIMARY_PROMPT,
        llm_json(ruling({'cabinet': 63, 'walls': 150, 'rent': 33})),
    )

    direct_vm.sender = direct_owner
    court.adjudicate(case)

    lease = court.get_lease(case)
    assert lease['ruling_items'][0]['percent'] == 60
    assert lease['ruling_items'][1]['percent'] == 100
    assert lease['ruling_items'][2]['percent'] == 30
    expected = CABINET * 60 // 100 + WALLS * 100 // 100 + RENT * 30 // 100
    assert int(lease['award_total_atto']) == expected


def test_injection_flag_caps_physical_items(court, direct_vm, direct_owner, direct_alice):
    case = contested_case(court, direct_vm, direct_owner, direct_alice)
    mock_pages(direct_vm)
    direct_vm.mock_llm(
        PRIMARY_PROMPT,
        llm_json(ruling({'cabinet': 100, 'walls': 100, 'rent': 100}, injection=True)),
    )

    direct_vm.sender = direct_owner
    court.adjudicate(case)

    lease = court.get_lease(case)
    assert lease['ruling_flags'] == ['INJECTION_FLAG']
    assert lease['ruling_items'][0]['percent'] == 50
    assert lease['ruling_items'][1]['percent'] == 50
    assert lease['ruling_items'][2]['percent'] == 50
    expected = CABINET // 2 + WALLS // 2 + RENT // 2
    assert int(lease['award_total_atto']) == expected


def test_unreadable_claim_evidence_zeroes_physical_items(court, direct_vm, direct_owner, direct_alice):
    case = contested_case(court, direct_vm, direct_owner, direct_alice)
    direct_vm.mock_web(r".*move-in.*", {"status": 200, "body": PAGE_BODY})
    direct_vm.mock_web(r".*move-out.*", {"status": 200, "body": OUT_BODY})
    direct_vm.mock_web(r".*claim.*", {"status": 200, "body": ""})
    direct_vm.mock_llm(
        PRIMARY_PROMPT,
        llm_json(ruling({'cabinet': 100, 'walls': 100, 'rent': 100})),
    )

    direct_vm.sender = direct_owner
    court.adjudicate(case)

    lease = court.get_lease(case)
    assert 'NO_CLAIM_EVIDENCE' in lease['ruling_flags']
    assert lease['ruling_items'][0]['percent'] == 0
    assert lease['ruling_items'][1]['percent'] == 0
    assert lease['ruling_items'][2]['percent'] == 100
    assert int(lease['award_total_atto']) == RENT


def test_unknown_and_missing_model_items_are_zeroed(court, direct_vm, direct_owner, direct_alice):
    case = contested_case(court, direct_vm, direct_owner, direct_alice)
    mock_pages(direct_vm)
    direct_vm.mock_llm(
        PRIMARY_PROMPT,
        llm_json({
            'items': [
                {'id': 'cabinet', 'percent': 100, 'basis': 'The move-in report shows the door was sound.'},
                {'id': 'ghost', 'percent': 100, 'basis': 'Invented item.'},
            ],
            'summary': 'Only the cabinet door is supported by a readable source.',
        }),
    )

    direct_vm.sender = direct_owner
    court.adjudicate(case)

    lease = court.get_lease(case)
    assert len(lease['ruling_items']) == 3
    assert lease['ruling_items'][0]['percent'] == 100
    assert lease['ruling_items'][1]['percent'] == 0
    assert lease['ruling_items'][2]['percent'] == 0
    assert int(lease['award_total_atto']) == CABINET


def test_adjudicate_requires_a_disputed_case(court, claimed_id, direct_vm, direct_owner):
    direct_vm.sender = direct_owner
    with direct_vm.expect_revert('which does not allow this action'):
        court.adjudicate(claimed_id)


def test_unknown_case_reverts(court, direct_vm):
    with direct_vm.expect_revert('unknown lease'):
        court.adjudicate('L99')


def test_validator_agrees_with_the_leader(court, direct_vm, direct_owner, direct_alice):
    case = contested_case(court, direct_vm, direct_owner, direct_alice)
    mock_pages(direct_vm)
    direct_vm.mock_llm(
        PRIMARY_PROMPT,
        llm_json(ruling({'cabinet': 50, 'walls': 0, 'rent': 100})),
    )

    direct_vm.sender = direct_owner
    court.adjudicate(case)

    assert direct_vm.run_validator() is True


def test_validator_rejects_a_wandering_ruling(court, direct_vm, direct_owner, direct_alice):
    case = contested_case(court, direct_vm, direct_owner, direct_alice)
    mock_pages(direct_vm)
    direct_vm.mock_llm(
        PRIMARY_PROMPT,
        llm_json(ruling({'cabinet': 50, 'walls': 0, 'rent': 100})),
    )

    direct_vm.sender = direct_owner
    court.adjudicate(case)

    direct_vm.clear_mocks()
    mock_pages(direct_vm)
    direct_vm.mock_llm(
        PRIMARY_PROMPT,
        llm_json(ruling({'cabinet': 10, 'walls': 0, 'rent': 100})),
    )
    assert direct_vm.run_validator() is False

def test_validator_needs_a_fairly_close_percent(court, direct_vm, direct_owner, direct_alice):
    case = contested_case(court, direct_vm, direct_owner, direct_alice)
    mock_pages(direct_vm)
    direct_vm.mock_llm(
        PRIMARY_PROMPT,
        llm_json(ruling({'cabinet': 50, 'walls': 0, 'rent': 100})),
    )

    direct_vm.sender = direct_owner
    court.adjudicate(case)

    # Ten points away is inside the tightened tolerance.
    direct_vm.clear_mocks()
    mock_pages(direct_vm)
    direct_vm.mock_llm(
        PRIMARY_PROMPT,
        llm_json(ruling({'cabinet': 60, 'walls': 0, 'rent': 100})),
    )
    assert direct_vm.run_validator() is True

    # Fifteen points away can change a financially material split, so the
    # validator must reject it.
    direct_vm.clear_mocks()
    mock_pages(direct_vm)
    direct_vm.mock_llm(
        PRIMARY_PROMPT,
        llm_json(ruling({'cabinet': 65, 'walls': 0, 'rent': 100})),
    )
    assert direct_vm.run_validator() is False


def test_stalled_dispute_cannot_settle_before_the_window(court, direct_vm, direct_owner, direct_alice):
    case = contested_case(court, direct_vm, direct_owner, direct_alice)

    direct_vm.sender = direct_owner
    with direct_vm.expect_revert('the stall window is still open'):
        court.settle_stalled(case)


def test_stalled_dispute_settles_evenly_after_the_window(court, direct_vm, direct_owner, direct_alice):
    case = contested_case(court, direct_vm, direct_owner, direct_alice)
    window = int(court.get_policy()['stall_window_seconds'])
    advance(direct_vm, window + 10)

    direct_vm.sender = direct_owner
    court.settle_stalled(case)

    lease = court.get_lease(case)
    assert lease['status'] == 'final'
    assert lease['ruling_flags'] == ['STALLED_FALLBACK']
    assert [item['id'] for item in lease['ruling_items']] == ['cabinet', 'walls', 'rent']
    expected = sum(int(item['amount_atto']) // 2 for item in lease['claim_items'])
    assert int(lease['award_total_atto']) == expected
    assert int(lease['refund_atto']) == DEPOSIT - expected
    assert all(item['percent'] == 50 for item in lease['ruling_items'])

    with direct_vm.expect_revert('which does not allow this action'):
        court.settle_stalled(case)
