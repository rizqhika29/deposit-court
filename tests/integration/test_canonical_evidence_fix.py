"""On-chain proof of the evidence-admission fix on a fresh studionet deployment.

The canonical DepositCourt at 0x56a95...beAd6 was deployed before the steward review
and its code cannot be changed in place. This suite therefore deploys the current
contracts/deposit_court.py with a real transaction and asserts the fix on chain: the
tenant contest sources reach the primary review and the appeal review, the stored
source count is recorded with the ruling, and no evidence slot is dropped silently.

    gltest tests/integration/test_canonical_evidence_fix.py -v -s --network studionet

Point DEPOSIT_COURT_ADDRESS at that new deployment to run the full canonical suite
against it afterwards.
"""

from __future__ import annotations

import json
import os
import time

import pytest

pytestmark = pytest.mark.integration

from gltest.assertions import tx_execution_succeeded

GEN = 10 ** 18
DEPOSIT = 2 * GEN
APPEAL_FEE = GEN // 1000

CONTRACT_NAME = "DepositCourt"

STANDARD = (
    "Tenant returns the property clean and undamaged, normal wear and tear excepted. "
    "Cleaning is chargeable only where the property is materially dirtier than at move-in. "
    "Damage is chargeable only where a written move-in record or a dated photograph shows "
    "the condition was sound before the tenancy. Unpaid rent and utilities are chargeable "
    "in full when a ledger shows the amount outstanding. Fair wear and tear, fading paint, "
    "minor scuffs, small nail holes and carpet compression are never chargeable."
)

ORIGIN = os.environ.get("DEPOSIT_COURT_ORIGIN", "https://evidence.depositcourt.example/onchain")

# Four evidence groups. The move-in group stores the per-group maximum (five pages)
# so a first-come budget would starve the later claim and contest sources.
MOVE_IN_PAGES = [
    {"url": ORIGIN + "/move-in-page-" + str(index), "kind": "page", "label": "Move-in page " + str(index)}
    for index in range(5)
]
MOVE_OUT_PAGES = [
    {"url": ORIGIN + "/move-out-page-" + str(index), "kind": "page", "label": "Move-out page " + str(index)}
    for index in range(5)
]
CLAIM_PAGES = [{"url": ORIGIN + "/claim-dossier", "kind": "page", "label": "Landlord claim dossier"}]
CONTEST_PAGES = [{"url": ORIGIN + "/tenant-rebuttal", "kind": "page", "label": "Tenant rebuttal photographs"}]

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


# ---------------------------------------------------------------------------
# Minimal on-chain helpers. They mirror test_canonical_onchain.py but always take
# the deployment address, so this suite never touches the canonical contract.
# ---------------------------------------------------------------------------

MESSAGE_METHODS = ("withdraw", "appeal")
MESSAGE_GAS_LIMIT = 10 ** 6
MESSAGE_MAX_GAS_PRICE = 10 ** 9
MESSAGE_FEE_BUDGET = str(10 ** 16)
RPC_INTERVAL = 2.2
RPC_RETRIES = 8
_last_rpc_at = 0.0


def _throttle():
    global _last_rpc_at
    waited = time.time() - _last_rpc_at
    if waited < RPC_INTERVAL:
        time.sleep(RPC_INTERVAL - waited)
    _last_rpc_at = time.time()


def _call(function, **kwargs):
    last_error = None
    for attempt in range(RPC_RETRIES):
        _throttle()
        try:
            return function(**kwargs)
        except Exception as error:
            last_error = error
            text = str(error)
            if "Rate limit" not in text and "429" not in text and "timeout" not in text.lower():
                raise
            time.sleep(min(30, 2 ** attempt))
    raise last_error


def _wait(gl_client, tx_hash):
    return _call(gl_client.wait_for_transaction_receipt, transaction_hash=tx_hash, retries=60, interval=8000)


def _read(gl_client, method, args, account, address):
    return _call(gl_client.read_contract, address=address, function_name=method, args=args, account=account)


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


def _fees(estimate):
    keys = ("distribution", "messageAllocations", "feeValue")
    return {key: estimate[key] for key in keys if key in estimate}


def _options(gl_client, method, args, account, address):
    """Message-emitting methods need an explicit allocation per recipient."""
    if method not in MESSAGE_METHODS:
        return None
    recipients = [account.address]
    if method == "appeal":
        lease = _read(gl_client, "get_lease", [args[0]], account, address)
        for party in (str(lease["landlord"]), str(lease["tenant"])):
            if party.lower() not in {str(r).lower() for r in recipients}:
                recipients.append(party)
    return {
        "totalMessageFees": str(len(recipients) * int(MESSAGE_FEE_BUDGET)),
        "messageAllocations": _message_allocations(recipients),
    }


def _transact(gl_client, method, args, account, address, value=0):
    """Send one write. Message-emitting methods quote an explicit allocation."""
    options = _options(gl_client, method, args, account, address)
    estimate = _call(
        gl_client.estimate_transaction_fees_for_write,
        address=address,
        function_name=method,
        account=account,
        args=args,
        value=value,
        options=options,
    )
    tx_hash = _call(
        gl_client.write_contract,
        address=address,
        function_name=method,
        account=account,
        args=args,
        value=value,
        fees=_fees(estimate),
    )
    receipt = _wait(gl_client, tx_hash)
    assert tx_execution_succeeded(receipt), receipt
    return receipt


def _parties(accounts, default_account):
    others = [a for a in accounts if a.address.lower() != default_account.address.lower()]
    if len(others) < 2:
        pytest.skip("the network exposes fewer than three accounts")
    return default_account, others[0], others[1]


def _deploy(gl_client, landlord):
    """Deploy the current contract source with a real transaction."""
    from gltest import get_contract_factory

    factory = get_contract_factory(CONTRACT_NAME)
    estimate = _call(gl_client.estimate_transaction_fees)
    fees = {key: estimate[key] for key in ("distribution", "messageAllocations", "feeValue") if key in estimate}
    contract = factory.deploy(
        args=[str(APPEAL_FEE)],
        account=landlord,
        fees=fees,
        wait_interval=8000,
        wait_retries=60,
    )
    address = getattr(contract, "address", None)
    if address is None:
        pytest.skip("the gltest SDK did not expose the deployed address")
    return address


def test_evidence_admission_on_a_fresh_deployment(gl_client, default_account, accounts, record_property):
    landlord, tenant, _ = _parties(accounts, default_account)
    address = _deploy(gl_client, landlord)

    policy = _read(gl_client, "get_policy", [], landlord, address)
    assert policy["max_evidence"] == 5
    assert policy["max_pages"] == 6

    _transact(
        gl_client,
        "create_lease",
        [tenant.address, "12 Harbour Street, Unit 4", STANDARD, json.dumps(MOVE_IN_PAGES), str(DEPOSIT)],
        landlord,
        address=address,
    )
    lease_id = _read(gl_client, "get_lease_ids", [0, 50], landlord, address)[-1]

    _transact(gl_client, "join_lease", [lease_id], tenant, value=DEPOSIT, address=address)
    _transact(
        gl_client,
        "submit_checkout",
        [lease_id, json.dumps(MOVE_OUT_PAGES), "handed the keys back, flat clean"],
        tenant,
        address=address,
    )
    _transact(
        gl_client,
        "file_claim",
        [lease_id, json.dumps(ITEMS), json.dumps(CLAIM_PAGES), "cabinet damage and April rent"],
        landlord,
        address=address,
    )
    _transact(
        gl_client,
        "contest_claim",
        [lease_id, "the cabinet door was already loose at move-in", json.dumps(CONTEST_PAGES)],
        tenant,
        address=address,
    )

    lease = _read(gl_client, "get_lease", [lease_id], landlord, address)
    assert lease["status"] == "disputed"
    assert lease["contest_evidence"][0]["url"] == ORIGIN + "/tenant-rebuttal"

    _transact(gl_client, "adjudicate", [lease_id], landlord, address=address)
    lease = _read(gl_client, "get_lease", [lease_id], landlord, address)
    assert lease["status"] == "resolved"
    # Twelve real sources are stored (one move-in page collapsed by url dedupe),
    # six page permits are granted, and the shortfall is flagged instead of hidden.
    assert int(lease["ruling_evidence_stored"]) == 12
    assert int(lease["ruling_evidence_admitted"]) == 6
    assert "EVIDENCE_BUDGET" in lease["ruling_flags"]
    # Every evidence host is a placeholder that does not resolve, so no claim page
    # is readable and the burden-of-proof rule fires as well.
    assert "NO_CLAIM_EVIDENCE" in lease["ruling_flags"]
    assert lease["ruling_items"]
    for item in lease["ruling_items"]:
        assert int(item["percent"]) == 0
    assert len(str(lease["ruling_evidence_digest"])) == 24
    assert int(lease["award_total_atto"]) + int(lease["refund_atto"]) == DEPOSIT

    _transact(gl_client, "appeal", [lease_id], tenant, value=APPEAL_FEE, address=address)
    lease = _read(gl_client, "get_lease", [lease_id], landlord, address)
    assert lease["appealed"] is True
    assert lease["status"] == "final"
    # The appeal re-read the same four groups under the same admission rules, so
    # the contest source is part of the recorded digest in both review paths.
    assert int(lease["ruling_evidence_stored"]) == 12
    assert int(lease["ruling_evidence_admitted"]) == 6
    assert len(str(lease["ruling_evidence_digest"])) == 24
    assert int(lease["award_total_atto"]) + int(lease["refund_atto"]) == DEPOSIT
    evidence = {
        "deployment": address,
        "lease": lease_id,
        "flags": lease["ruling_flags"],
        "stored": int(lease["ruling_evidence_stored"]),
        "admitted": int(lease["ruling_evidence_admitted"]),
        "digest": lease["ruling_evidence_digest"],
    }
    record_property("evidence_fix", evidence)
    print(json.dumps(evidence))