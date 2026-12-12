"""On-chain verification of the live DepositCourt instance on studionet.

Unlike test_deposit_court_flow.py, these tests do NOT deploy a fresh contract.
They attach to the canonical address and exercise every write method and every
view against the real network:

    gltest tests/integration/test_canonical_onchain.py -v -s --network studionet         --default-wait-interval=8000 --default-wait-retries=60

Negative cases are adversarial probes: whoever is not the recorded party, or
whoever acts outside a window, must be rejected. A probe that the network's fee
simulation rejects before submission is still a rejection; if the quote passes,
the submitted receipt must fail.

Set DEPOSIT_COURT_ADDRESS to test another deployment.
"""

from __future__ import annotations

import json
import os
import time

import pytest

from gltest.assertions import tx_execution_succeeded

pytestmark = pytest.mark.integration

CANONICAL = os.environ.get(
    "DEPOSIT_COURT_ADDRESS", "0x56a95BE5983dc099aACBD3AB06adDF71D7DbeAd6"
)
GEN = 10 ** 18
DEPOSIT = 2 * GEN
APPEAL_FEE = GEN // 1000
MAX_ATTEMPTS = 3

MESSAGE_METHODS = ("withdraw", "appeal")
# Studio enforces a 30 requests/minute bucket. Every RPC helper is paced and
# rate-limit failures are retried, so a multi-minute flow does not die midway.
RPC_INTERVAL = 2.2
RPC_RETRIES = 8
_last_rpc_at = 0.0
MESSAGE_GAS_LIMIT = 10 ** 6
MESSAGE_MAX_GAS_PRICE = 10 ** 9
MESSAGE_FEE_BUDGET = str(10 ** 16)

STANDARD = (
    "Tenant returns the property clean and undamaged, normal wear and tear excepted. "
    "Cleaning is chargeable only where the property is materially dirtier than at move-in. "
    "Damage is chargeable only where a written move-in record or a dated photograph shows "
    "the condition was sound before the tenancy. Unpaid rent and utilities are chargeable "
    "in full when a ledger shows the amount outstanding. Fair wear and tear, fading paint, "
    "minor scuffs, small nail holes and carpet compression are never chargeable."
)

MOVE_IN_URL = "https://evidence.depositcourt.example/onchain/move-in"
MOVE_OUT_URL = "https://evidence.depositcourt.example/onchain/move-out"
CLAIM_URL = "https://evidence.depositcourt.example/onchain/claim"

CONTEST_URL = "https://evidence.depositcourt.example/onchain/tenant-rebuttal"

MOVE_IN = [{"url": MOVE_IN_URL, "kind": "page", "label": "Move-in condition report"}]
MOVE_OUT = [{"url": MOVE_OUT_URL, "kind": "page", "label": "Move-out condition report"}]
CLAIM_PAGES = [{"url": CLAIM_URL, "kind": "page", "label": "Landlord claim dossier"}]
CONTEST_PAGES = [{"url": CONTEST_URL, "kind": "page", "label": "Tenant rebuttal photographs"}]

ITEMS = [
    {
        "id": "cabinet",
        "label": "Cracked kitchen cabinet door",
        "category": "damage",
        "amount_atto": str(GEN // 2),
    },
    {
        "id": "rent",
        "label": "April rent outstanding",
        "category": "unpaid_rent",
        "amount_atto": str(GEN // 2),
    },
]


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


def _fees(estimate: dict) -> dict:
    keys = ("distribution", "messageAllocations", "feeValue")
    return {key: estimate[key] for key in keys if key in estimate}


def _throttle():
    global _last_rpc_at
    wait_for = _last_rpc_at + RPC_INTERVAL - time.time()
    if wait_for > 0:
        time.sleep(wait_for)
    _last_rpc_at = time.time()


def _call_with_retry(function, retry_send=False, **kwargs):
    transient = (
        "Rate limit exceeded",
        "Gateway",
        "Bad Gateway",
        "Service Unavailable",
        "timed out",
        "Connection",
        " 502",
        " 503",
        " 504",
    )
    for attempt in range(RPC_RETRIES):
        _throttle()
        try:
            return function(**kwargs)
        except Exception as exc:
            text = str(exc)
            retryable = any(marker in text for marker in transient)
            if retry_send and "eth_estimateGas" not in text and "Rate limit" not in text:
                retryable = False
            if not retryable or attempt == RPC_RETRIES - 1:
                raise
            time.sleep(20 + attempt * 10)
    raise AssertionError("unreachable")


def _wait(gl_client, tx_hash):
    return _call_with_retry(
        gl_client.wait_for_transaction_receipt,
        transaction_hash=tx_hash,
        wait_until="decided",
        interval=8000,
        retries=60,
    )


def _read(gl_client, method: str, args=None, account=None):
    return _call_with_retry(
        gl_client.read_contract,
        address=CANONICAL,
        function_name=method,
        account=account,
        args=args or [],
    )


def _fee_options(gl_client, method: str, args, account, value: int):
    if method not in MESSAGE_METHODS:
        return None
    recipients = [account.address]
    if method == "appeal":
        lease = _read(gl_client, "get_lease", [args[0]], account)
        for party in (str(lease["landlord"]), str(lease["tenant"])):
            if party.lower() not in {str(r).lower() for r in recipients}:
                recipients.append(party)
    return {
        "totalMessageFees": str(len(recipients) * int(MESSAGE_FEE_BUDGET)),
        "messageAllocations": _message_allocations(recipients),
    }


def _transact(
    gl_client,
    method: str,
    args: list,
    account,
    value: int = 0,
    assert_ok: bool = True,
):
    options = _fee_options(gl_client, method, args, account, value)
    try:
        estimate = _call_with_retry(
            gl_client.estimate_transaction_fees_for_write,
            address=CANONICAL,
            function_name=method,
            account=account,
            args=args,
            value=value,
            options=options,
        )
    except Exception:
        if not assert_ok:
            return None
        raise
    tx_hash = _call_with_retry(
        gl_client.write_contract,
        retry_send=True,
        address=CANONICAL,
        function_name=method,
        account=account,
        args=args,
        value=value,
        fees=_fees(estimate),
    )
    receipt = _wait(gl_client, tx_hash)
    if assert_ok:
        assert tx_execution_succeeded(receipt), f"{method} failed: {receipt}"
    return receipt


def _expect_revert(gl_client, method: str, args: list, account, value: int = 0):
    receipt = _transact(gl_client, method, args, account, value, assert_ok=False)
    assert receipt is None or not tx_execution_succeeded(receipt), (
        f"{method} unexpectedly succeeded as {account.address}"
    )


def _open(gl_client, landlord, tenant) -> str:
    before = _read(gl_client, "get_court_stats", [], landlord)
    _transact(
        gl_client,
        "create_lease",
        [
            tenant.address,
            "On-chain verification flat",
            STANDARD,
            json.dumps(MOVE_IN),
            str(DEPOSIT),
        ],
        landlord,
    )
    after = _read(gl_client, "get_court_stats", [], landlord)
    assert int(after["lease_count"]) == int(before["lease_count"]) + 1
    lease_id = _read(gl_client, "get_lease_ids", [0, 50], landlord)[-1]
    lease = _read(gl_client, "get_lease", [lease_id], landlord)
    assert lease["status"] == "open"
    assert lease["landlord"].lower() == landlord.address.lower()
    assert lease["tenant"].lower() == tenant.address.lower()
    assert int(lease["deposit_atto"]) == DEPOSIT
    assert lease["property_ref"] == "On-chain verification flat"
    return lease_id


def _fund(gl_client, lease_id, tenant):
    _transact(gl_client, "join_lease", [lease_id], tenant, value=DEPOSIT)
    lease = _read(gl_client, "get_lease", [lease_id], tenant)
    assert lease["status"] == "active"
    assert lease["funded_at"]
    assert int(lease["deadlines"]["idle_by"]) > 0
    return lease


def _checkout(gl_client, lease_id, tenant):
    _transact(
        gl_client,
        "submit_checkout",
        [lease_id, json.dumps(MOVE_OUT), "handed the keys back, flat clean"],
        tenant,
    )
    lease = _read(gl_client, "get_lease", [lease_id], tenant)
    assert lease["status"] == "checkout"
    return lease


def _claim(gl_client, lease_id, landlord):
    _transact(
        gl_client,
        "file_claim",
        [
            lease_id,
            json.dumps(ITEMS),
            json.dumps(CLAIM_PAGES),
            "cabinet damage and April rent",
        ],
        landlord,
    )
    lease = _read(gl_client, "get_lease", [lease_id], landlord)
    assert lease["status"] == "claimed"
    assert int(lease["claim_total_atto"]) == sum(int(i["amount_atto"]) for i in ITEMS)
    return lease


def _parties(accounts, default_account):
    others = [
        a
        for a in accounts
        if a.address.lower() != default_account.address.lower()
    ]
    if len(others) < 2:
        pytest.skip("the network exposes fewer than three accounts")
    return default_account, others[0], others[1]


# ---------------------------------------------------------------------------
# Views and policy
# ---------------------------------------------------------------------------


def test_canonical_views_expose_live_policy_and_docket(gl_client, default_account, accounts):
    landlord, tenant, _ = _parties(accounts, default_account)

    policy = _read(gl_client, "get_policy", [], landlord)
    assert policy["max_items"] == 12
    assert policy["max_evidence"] == 5
    assert policy["max_pages"] == 6
    assert policy["max_images"] == 2
    assert policy["percent_step"] == 5
    assert policy["percent_tolerance"] == 10
    assert policy["stall_fallback_percent"] == 50
    assert policy["injection_cap_bps"] == 5000
    assert int(policy["claim_window_seconds"]) == 30 * 24 * 3600
    assert int(policy["response_window_seconds"]) == 14 * 24 * 3600
    assert int(policy["appeal_window_seconds"]) == 7 * 24 * 3600
    assert int(policy["stall_window_seconds"]) == 60 * 24 * 3600
    assert int(policy["idle_window_seconds"]) == 365 * 24 * 3600
    assert int(policy["appeal_fee_atto"]) == APPEAL_FEE
    assert "cleaning" in policy["categories"]
    assert "damage" in policy["physical_categories"]

    stats = _read(gl_client, "get_court_stats", [], landlord)
    assert stats["name"] == "DepositCourt"
    assert set(stats["statuses"]) == {
        "open",
        "active",
        "checkout",
        "claimed",
        "disputed",
        "resolved",
        "final",
        "cancelled",
    }
    assert int(stats["lease_count"]) >= 0
    assert int(stats["closed_count"]) >= 0
    assert int(stats["withdrawn_total_atto"]) >= 0

    ids = _read(gl_client, "get_lease_ids", [0, 50], landlord)
    assert isinstance(ids, list)
    assert len(ids) <= 50
    assert len(ids) <= int(stats["lease_count"])

    summaries = _read(gl_client, "get_leases", [0, min(5, max(1, len(ids)))], landlord)
    assert len(summaries) == min(5, len(ids))
    for summary in summaries:
        assert summary["id"] in ids
        assert "status" in summary
        assert "award_total_atto" in summary

    if ids:
        lease = _read(gl_client, "get_lease", [ids[0]], landlord)
        assert lease["id"] == ids[0]
        assert int(lease["award_total_atto"]) + int(lease["refund_atto"]) <= int(
            lease["deposit_atto"]
        )

    record = _read(gl_client, "get_party_record", ["landlord", landlord.address], landlord)
    assert record["role"] == "landlord"
    assert record["address"].lower() == landlord.address.lower()
    assert set(record) == {"role", "address", "cases", "payout_atto", "filed_atto"}

    tenant_record = _read(gl_client, "get_party_record", ["tenant", tenant.address], landlord)
    assert tenant_record["role"] == "tenant"

    # Adversarial view probes.
    _expect_revert(gl_client, "get_lease", ["L999999"], landlord)
    _expect_revert(gl_client, "get_lease_ids", [-1, 10], landlord)
    _expect_revert(gl_client, "get_lease_ids", [0, 0], landlord)
    _expect_revert(gl_client, "get_lease_ids", [0, 51], landlord)
    _expect_revert(gl_client, "get_leases", [0, 51], landlord)
    _expect_revert(gl_client, "get_party_record", ["owner", landlord.address], landlord)


# ---------------------------------------------------------------------------
# Accept path, permissions and money
# ---------------------------------------------------------------------------


def test_canonical_accept_flow_permissions_and_cancel(gl_client, default_account, accounts):
    landlord, tenant, outsider = _parties(accounts, default_account)

    # Input validation, before any lease exists.
    _expect_revert(
        gl_client,
        "create_lease",
        [tenant.address, "Flat", STANDARD, json.dumps(MOVE_IN), "0"],
        landlord,
    )
    _expect_revert(
        gl_client,
        "create_lease",
        [landlord.address, "Flat", STANDARD, json.dumps(MOVE_IN), str(DEPOSIT)],
        landlord,
    )
    _expect_revert(
        gl_client,
        "create_lease",
        [tenant.address, "Flat", "too short", json.dumps(MOVE_IN), str(DEPOSIT)],
        landlord,
    )
    _expect_revert(
        gl_client,
        "create_lease",
        [
            tenant.address,
            "Flat",
            STANDARD,
            json.dumps(MOVE_IN * 6),
            str(DEPOSIT),
        ],
        landlord,
    )
    _expect_revert(
        gl_client,
        "create_lease",
        [tenant.address, "Flat", STANDARD, "not-json", str(DEPOSIT)],
        landlord,
    )
    _expect_revert(
        gl_client,
        "create_lease",
        [tenant.address, "Flat", STANDARD, "[]", str(DEPOSIT)],
        landlord,
    )
    _expect_revert(
        gl_client,
        "create_lease",
        ["not-an-address", "Flat", STANDARD, json.dumps(MOVE_IN), str(DEPOSIT)],
        landlord,
    )

    lease_id = _open(gl_client, landlord, tenant)

    # The docket, list and party records must observe the new case.
    assert lease_id in _read(gl_client, "get_lease_ids", [0, 50], landlord)
    assert lease_id in [
        summary["id"] for summary in _read(gl_client, "get_leases", [0, 50], landlord)
    ]
    # Nobody but the tenant may fund it, and the exact deposit is required.
    _expect_revert(gl_client, "join_lease", [lease_id], outsider, value=DEPOSIT)
    _expect_revert(gl_client, "join_lease", [lease_id], tenant, value=DEPOSIT - 1)
    _expect_revert(gl_client, "submit_checkout", [lease_id, json.dumps(MOVE_OUT), "x"], landlord)

    active = _fund(gl_client, lease_id, tenant)
    assert int(active["deadlines"]["idle_by"]) > 0

    # Time-locked and wrong-role actions must fail while the lease is active.
    _expect_revert(gl_client, "refund_idle", [lease_id], tenant)
    _expect_revert(gl_client, "cancel_lease", [lease_id], tenant)
    _expect_revert(gl_client, "cancel_lease", [lease_id], outsider)
    _expect_revert(gl_client, "submit_checkout", [lease_id, json.dumps(MOVE_OUT), "x"], outsider)

    checkout = _checkout(gl_client, lease_id, tenant)
    assert int(checkout["deadlines"]["claim_by"]) > 0

    oversized = [
        {
            "id": "oversized",
            "label": "Claim above the whole deposit",
            "category": "damage",
            "amount_atto": str(DEPOSIT + 1),
        }
    ]
    _expect_revert(gl_client, "refund_expired", [lease_id], tenant)
    _expect_revert(gl_client, "file_claim", [lease_id, "not-json", json.dumps(CLAIM_PAGES), "x"], landlord)
    _expect_revert(gl_client, "file_claim", [lease_id, json.dumps([ITEMS[0], ITEMS[0]]), json.dumps(CLAIM_PAGES), "x"], landlord)
    _expect_revert(gl_client, "file_claim", [lease_id, json.dumps(oversized), json.dumps(CLAIM_PAGES), "x"], landlord)
    _expect_revert(gl_client, "file_claim", [lease_id, json.dumps(ITEMS), "not-json", "x"], landlord)
    _expect_revert(gl_client, "file_claim", [lease_id, json.dumps(ITEMS), json.dumps(MOVE_IN * 6), "x"], landlord)
    _expect_revert(gl_client, "file_claim", [lease_id, json.dumps(ITEMS), json.dumps(CLAIM_PAGES), "x"], tenant)
    _expect_revert(gl_client, "accept_claim", [lease_id], tenant)

    claimed = _claim(gl_client, lease_id, landlord)
    assert int(claimed["deadlines"]["respond_by"]) > 0
    _expect_revert(gl_client, "file_claim", [lease_id, json.dumps(ITEMS), json.dumps(CLAIM_PAGES), "x"], landlord)
    _expect_revert(gl_client, "default_claim", [lease_id], landlord)
    _expect_revert(gl_client, "accept_claim", [lease_id], outsider)
    _expect_revert(gl_client, "accept_claim", [lease_id], landlord)
    _expect_revert(gl_client, "contest_claim", [lease_id, "too short", json.dumps(MOVE_IN)], tenant)
    _expect_revert(gl_client, "finalize", [lease_id], landlord)

    _transact(gl_client, "accept_claim", [lease_id], tenant)
    final = _read(gl_client, "get_lease", [lease_id], tenant)
    assert final["status"] == "final"
    award = int(final["award_total_atto"])
    refund = int(final["refund_atto"])
    assert award + refund == DEPOSIT
    assert award == int(ITEMS[0]["amount_atto"]) + int(ITEMS[1]["amount_atto"])
    assert [item["percent"] for item in final["ruling_items"]] == [100, 100]

    # Only the two parties may pull, and only once each.
    _expect_revert(gl_client, "withdraw", [lease_id], outsider)
    _transact(gl_client, "withdraw", [lease_id], tenant)
    _expect_revert(gl_client, "withdraw", [lease_id], tenant)
    _transact(gl_client, "withdraw", [lease_id], landlord)
    _expect_revert(gl_client, "withdraw", [lease_id], landlord)

    stats = _read(gl_client, "get_court_stats", [], landlord)
    assert int(stats["closed_count"]) >= 1
    tenant_record = _read(gl_client, "get_party_record", ["tenant", tenant.address], landlord)
    assert int(tenant_record["payout_atto"]) >= refund
    landlord_record = _read(gl_client, "get_party_record", ["landlord", landlord.address], landlord)
    assert int(landlord_record["payout_atto"]) >= award

    # Cancel is the landlord's escape hatch, only while the lease is open.
    cancelled_id = _open(gl_client, landlord, tenant)
    _expect_revert(gl_client, "cancel_lease", [cancelled_id], tenant)
    _transact(gl_client, "cancel_lease", [cancelled_id], landlord)
    cancelled = _read(gl_client, "get_lease", [cancelled_id], landlord)
    assert cancelled["status"] == "cancelled"
    _expect_revert(gl_client, "cancel_lease", [cancelled_id], landlord)
    _expect_revert(gl_client, "join_lease", [cancelled_id], tenant, value=DEPOSIT)


# ---------------------------------------------------------------------------
# Dispute, consensus ruling, appeal
# ---------------------------------------------------------------------------


def test_canonical_dispute_adjudicate_and_appeal(gl_client, default_account, accounts):
    landlord, tenant, outsider = _parties(accounts, default_account)

    lease_id = _open(gl_client, landlord, tenant)
    _fund(gl_client, lease_id, tenant)
    _checkout(gl_client, lease_id, tenant)
    _claim(gl_client, lease_id, landlord)
    _expect_revert(gl_client, "adjudicate", [lease_id], outsider)

    _transact(
        gl_client,
        "contest_claim",
        [
            lease_id,
            "The cabinet was already cracked at move-in and the rent ledger is missing a payment.",
            json.dumps(MOVE_IN),
        ],
        tenant,
    )
    disputed = _read(gl_client, "get_lease", [lease_id], tenant)
    assert disputed["status"] == "disputed"
    assert int(disputed["deadlines"]["stall_by"]) > 0
    _expect_revert(
        gl_client,
        "contest_claim",
        [
            lease_id,
            "A second contest after the case is already disputed must be rejected.",
            json.dumps(MOVE_IN),
        ],
        tenant,
    )

    _expect_revert(gl_client, "settle_stalled", [lease_id], outsider)
    _expect_revert(gl_client, "default_claim", [lease_id], landlord)
    _expect_revert(gl_client, "refund_expired", [lease_id], tenant)

    for attempt in range(MAX_ATTEMPTS):
        receipt = _transact(gl_client, "adjudicate", [lease_id], outsider, assert_ok=False)
        if receipt is not None and tx_execution_succeeded(receipt):
            break
        if attempt == MAX_ATTEMPTS - 1:
            raise AssertionError(f"adjudicate failed after {MAX_ATTEMPTS} attempts: {receipt}")

    resolved = _read(gl_client, "get_lease", [lease_id], tenant)
    assert resolved["status"] == "resolved"
    assert [item["id"] for item in resolved["ruling_items"]] == [item["id"] for item in ITEMS]
    for item in resolved["ruling_items"]:
        assert item["verdict"] in ("FULL", "PARTIAL", "NONE")
        assert item["percent"] % 5 == 0
        assert 0 <= item["percent"] <= 100
        assert int(item["award_atto"]) == int(item["amount_atto"]) * item["percent"] // 100
    assert int(resolved["award_total_atto"]) + int(resolved["refund_atto"]) == DEPOSIT
    assert int(resolved["deadlines"]["appeal_by"]) > 0
    _expect_revert(gl_client, "adjudicate", [lease_id], outsider)

    _expect_revert(gl_client, "finalize", [lease_id], landlord)
    _expect_revert(gl_client, "refund_idle", [lease_id], tenant)
    _expect_revert(gl_client, "appeal", [lease_id], outsider, value=APPEAL_FEE)
    _expect_revert(gl_client, "appeal", [lease_id], tenant, value=APPEAL_FEE - 1)

    _transact(gl_client, "appeal", [lease_id], tenant, value=APPEAL_FEE)
    final = _read(gl_client, "get_lease", [lease_id], tenant)
    assert final["status"] == "final"
    assert final["appealed"] is True
    assert int(final["appeal_previous_award_atto"]) == int(resolved["award_total_atto"])
    assert int(final["appeal_new_award_atto"]) == int(final["award_total_atto"])
    assert final["appeal_fee_outcome"] in ("refunded", "forfeited")
    assert int(final["award_total_atto"]) + int(final["refund_atto"]) == DEPOSIT

    _expect_revert(gl_client, "appeal", [lease_id], tenant, value=APPEAL_FEE)
    _expect_revert(gl_client, "finalize", [lease_id], outsider)
    _expect_revert(gl_client, "settle_stalled", [lease_id], outsider)
    _expect_revert(gl_client, "refund_expired", [lease_id], tenant)

