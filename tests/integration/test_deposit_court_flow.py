"""Consensus tests: every call goes through leader + validators on a real network.

Run with:
    gltest tests/integration -v -s --network localnet
    gltest tests/integration/test_deposit_court_flow.py -v -s --network studionet

Studio networks charge fees; the helpers below quote them per transaction and
assert that each transaction actually executed successfully.
"""

from __future__ import annotations

import json

import pytest

from gltest import get_contract_factory
from gltest.assertions import tx_execution_succeeded

pytestmark = pytest.mark.integration

GEN = 10 ** 18
DEPOSIT = 10 * GEN
APPEAL_FEE = GEN // 1000
MAX_ATTEMPTS = 3
# Methods that emit an external transfer need a message-fee budget during
# estimation, otherwise the child message is quoted below the network minimum.
MESSAGE_METHODS = ("withdraw", "appeal")
# External messages need an explicit allocation: GenVM rejects a quote whose
# allocation has no fee params and enforces a minimum gas limit for the child.
MESSAGE_GAS_LIMIT = 10 ** 6
MESSAGE_MAX_GAS_PRICE = 10 ** 9
MESSAGE_FEE_BUDGET = str(10 ** 16)


def _message_allocations(recipients):
    from genlayer_py.transactions.fees import (
        CALL_KEY_UNNAMED,
        MESSAGE_ALLOCATION_ROOT_PARENT_INDEX,
        encode_external_message_fee_params,
    )

    return [
        {
            "messageType": 0,
            "onAcceptance": False,
            "parentIndex": MESSAGE_ALLOCATION_ROOT_PARENT_INDEX,
            "recipient": recipient,
            "callKey": CALL_KEY_UNNAMED,
            "budget": MESSAGE_FEE_BUDGET,
            "feeParams": encode_external_message_fee_params(
                {
                    "gasLimit": MESSAGE_GAS_LIMIT,
                    "maxGasPrice": MESSAGE_MAX_GAS_PRICE,
                }
            ),
        }
        for recipient in recipients
    ]

STANDARD = (
    "Tenant returns the property clean and undamaged, normal wear and tear excepted. "
    "Cleaning is chargeable only where the property is materially dirtier than at move-in. "
    "Damage is chargeable only where a written move-in record or a dated photograph shows "
    "the condition was sound before the tenancy. Unpaid rent and utilities are chargeable "
    "in full when a ledger shows the amount outstanding. Fair wear and tear, fading paint, "
    "minor scuffs, small nail holes and carpet compression are never chargeable."
)

MOVE_IN_URL = "https://evidence.depositcourt.example/move-in/12-harbour-street"
MOVE_OUT_URL = "https://evidence.depositcourt.example/move-out/12-harbour-street"
CLAIM_URL = "https://evidence.depositcourt.example/claim/12-harbour-street"

CLAIM_ITEMS = [
    {
        "id": "cabinet",
        "label": "Cracked kitchen cabinet door",
        "category": "damage",
        "amount_atto": str(GEN // 2),
    },
    {
        "id": "walls",
        "label": "Wall scuffs from furniture",
        "category": "cleaning",
        "amount_atto": str(GEN // 5),
    },
    {
        "id": "rent",
        "label": "April rent outstanding",
        "category": "unpaid_rent",
        "amount_atto": str(GEN * 2 // 5),
    },
]
def _fees(estimate: dict) -> dict:
    keys = ("distribution", "messageAllocations", "feeValue")
    return {key: estimate[key] for key in keys if key in estimate}


def _deploy(gl_client):
    factory = get_contract_factory("DepositCourt")
    fees = _fees(gl_client.estimate_transaction_fees())
    contract = factory.deploy(
        args=[str(APPEAL_FEE)], fees=fees, wait_until="finalized"
    )
    assert contract.address
    return contract


def _transact(
    gl_client,
    contract,
    method: str,
    args: list,
    account,
    value: int = 0,
    assert_ok: bool = True,
):
    fee_options = None
    if method in MESSAGE_METHODS:
        recipients = [account.address]
        if method == "appeal":
            lease = contract.get_lease(args=[args[0]]).call()
            known = {str(party).lower() for party in recipients}
            for party in (str(lease["landlord"]), str(lease["tenant"])):
                if party.lower() not in known:
                    known.add(party.lower())
                    recipients.append(party)
        fee_options = {
            "totalMessageFees": str(len(recipients) * int(MESSAGE_FEE_BUDGET)),
            "messageAllocations": _message_allocations(recipients),
        }
    try:
        estimate = gl_client.estimate_transaction_fees_for_write(
            address=contract.address,
            function_name=method,
            account=account,
            args=args,
            value=value,
            options=fee_options,
        )
    except Exception as exc:
        # A simulation of a transaction that is expected to revert fails during
        # fee estimation, before the real transaction is ever submitted.
        if not assert_ok:
            return None
        raise
    bound = contract.connect(account)
    receipt = getattr(bound, method)(args=args).transact(
        value=value, fees=_fees(estimate), wait_until="finalized"
    )
    if assert_ok:
        assert tx_execution_succeeded(receipt), f"{method} failed: {receipt}"
    return receipt


def _pick_tenant(accounts, default_account):
    for account in accounts:
        if account.address.lower() != default_account.address.lower():
            return account
    raise AssertionError("the test needs a second account for the tenant")


def _open_lease(gl_client, court, landlord, tenant) -> str:
    _transact(
        gl_client,
        court,
        "create_lease",
        [
            tenant.address,
            "12 Harbour Street, Unit 4",
            STANDARD,
            json.dumps(
                [
                    {
                        "url": MOVE_IN_URL,
                        "kind": "page",
                        "label": "Move-in condition report",
                    }
                ]
            ),
            str(DEPOSIT),
        ],
        landlord,
    )
    lease_id = court.get_lease_ids(args=[0, 10]).call()[-1]
    _transact(gl_client, court, "join_lease", [lease_id], tenant, value=DEPOSIT)
    return lease_id


def test_deploy_records_the_policy(gl_client, default_account):
    court = _deploy(gl_client)
    policy = court.get_policy().call()
    assert policy["max_items"] == 12
    assert policy["max_evidence"] == 5
    assert policy["percent_step"] == 5
    assert int(policy["claim_window_seconds"]) == 30 * 24 * 3600
    assert int(policy["appeal_fee_atto"]) == APPEAL_FEE

    stats = court.get_court_stats().call()
    assert stats["name"] == "DepositCourt"
    assert stats["formed_by"].lower() == default_account.address.lower()
    assert int(stats["lease_count"]) == 0


def test_accept_claim_then_withdraw(gl_client, default_account, accounts):
    court = _deploy(gl_client)
    tenant = _pick_tenant(accounts, default_account)
    lease_id = _open_lease(gl_client, court, default_account, tenant)

    _transact(
        gl_client,
        court,
        "submit_checkout",
        [
            lease_id,
            json.dumps([{"url": MOVE_OUT_URL, "kind": "page", "label": "Move-out report"}]),
            "the flat was handed back clean",
        ],
        tenant,
    )
    _transact(
        gl_client,
        court,
        "file_claim",
        [
            lease_id,
            json.dumps(CLAIM_ITEMS),
            json.dumps([{"url": CLAIM_URL, "kind": "page", "label": "Landlord claim dossier"}]),
            "cabinet, walls and April rent",
        ],
        default_account,
    )

    _transact(gl_client, court, "accept_claim", [lease_id], tenant)
    lease = court.get_lease(args=[lease_id]).call()
    assert lease["status"] == "final"
    assert len(lease["ruling_items"]) == len(CLAIM_ITEMS)
    assert [item["id"] for item in lease["ruling_items"]] == ["cabinet", "walls", "rent"]
    expected = sum(int(item["amount_atto"]) for item in CLAIM_ITEMS)
    assert int(lease["award_total_atto"]) == expected
    assert int(lease["refund_atto"]) == DEPOSIT - expected

    _transact(gl_client, court, "withdraw", [lease_id], tenant)
    _transact(gl_client, court, "withdraw", [lease_id], default_account)

    stats = court.get_court_stats().call()
    assert int(stats["withdrawn_total_atto"]) == DEPOSIT
    assert int(stats["closed_count"]) == 1


def test_full_dispute_reaches_a_ruling(gl_client, default_account, accounts):
    court = _deploy(gl_client)
    tenant = _pick_tenant(accounts, default_account)
    lease_id = _open_lease(gl_client, court, default_account, tenant)

    _transact(
        gl_client,
        court,
        "submit_checkout",
        [
            lease_id,
            json.dumps([{"url": MOVE_OUT_URL, "kind": "page", "label": "Move-out report"}]),
            "the flat was handed back clean",
        ],
        tenant,
    )
    _transact(
        gl_client,
        court,
        "file_claim",
        [
            lease_id,
            json.dumps(CLAIM_ITEMS),
            json.dumps([{"url": CLAIM_URL, "kind": "page", "label": "Landlord claim dossier"}]),
            "cabinet, walls and April rent",
        ],
        default_account,
    )
    _transact(
        gl_client,
        court,
        "contest_claim",
        [
            lease_id,
            "The cabinet was already cracked at move-in and the scuffs are fair wear and tear.",
            json.dumps([{"url": MOVE_IN_URL, "kind": "page", "label": "Move-in report"}]),
        ],
        tenant,
    )

    for attempt in range(MAX_ATTEMPTS):
        receipt = _transact(
            gl_client, court, "adjudicate", [lease_id], default_account, assert_ok=False
        )
        if receipt is not None and tx_execution_succeeded(receipt):
            break
        if attempt == MAX_ATTEMPTS - 1:
            raise AssertionError(f"adjudicate failed after {MAX_ATTEMPTS} attempts: {receipt}")

    lease = court.get_lease(args=[lease_id]).call()
    assert lease["status"] == "resolved"
    assert [item["id"] for item in lease["ruling_items"]] == ["cabinet", "walls", "rent"]
    for item in lease["ruling_items"]:
        assert item["percent"] % 5 == 0
        assert 0 <= item["percent"] <= 100
        expected_verdict = (
            "FULL" if item["percent"] == 100 else "NONE" if item["percent"] == 0 else "PARTIAL"
        )
        assert item["verdict"] == expected_verdict
        assert int(item["award_atto"]) == int(item["amount_atto"]) * item["percent"] // 100

    award = int(lease["award_total_atto"])
    refund = int(lease["refund_atto"])
    assert award + refund == DEPOSIT
    assert 0 <= award <= DEPOSIT
    assert len(lease["ruling_summary"]) > 0
    assert int(lease["deadlines"]["appeal_by"]) > 0


def test_third_party_cannot_join(gl_client, default_account, accounts):
    others = [
        account
        for account in accounts
        if account.address.lower() != default_account.address.lower()
    ]
    if len(others) < 2:
        pytest.skip("the test network exposes fewer than three accounts")

    court = _deploy(gl_client)
    lease_id = _open_lease(gl_client, court, default_account, others[0])
    receipt = _transact(
        gl_client,
        court,
        "join_lease",
        [lease_id],
        others[1],
        value=DEPOSIT,
        assert_ok=False,
    )
    assert receipt is None or not tx_execution_succeeded(receipt)