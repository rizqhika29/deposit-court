"""Shared fixtures and builders for DepositCourt direct-mode tests."""

import json
from datetime import datetime, timedelta

DEPOSIT_COURT_PATH = "contracts/deposit_court.py"
GEN = 10 ** 18
DEPOSIT = 10 * GEN
APPEAL_FEE = GEN // 1000

# Prompt sentinels. Primary and appeal prompts share no sentinel text, so a
# mock registered for one never shadows the other.
PRIMARY_PROMPT = r"DEPOSITCOURT ADJUDICATION"
APPEAL_PROMPT = r"DEPOSITCOURT APPEAL"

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
LEDGER_URL = "https://evidence.depositcourt.example/ledger/12-harbour-street"

PAGE_BODY = (
    "Move-in condition report for 12 Harbour Street, Unit 4. The kitchen cabinets were "
    "sound and the walls were freshly painted. The tenant signed this report on the day "
    "the keys were handed over."
)

OUT_BODY = (
    "Move-out photographs: the kitchen cabinet door is cracked and hangs loose. The walls "
    "show minor scuffs from furniture. The oven was left reasonably clean."
)

CLAIM_BODY = (
    "Repair quote for 12 Harbour Street, Unit 4: replace the cracked cabinet door and "
    "realign the hinge, 0.5 GEN. The walls were repainted at the landlord expenses."
)

LEDGER_BODY = (
    "Rent ledger for 12 Harbour Street, Unit 4. March rent was received in full. April rent "
    "of 0.4 GEN remains outstanding as of the move-out date."
)


def evidence(url, kind="page", label="Condition record"):
    return [{"url": url, "kind": kind, "label": label}]


def items(*entries):
    payload = []
    for item_id, label, category, amount in entries:
        payload.append({
            "id": item_id,
            "label": label,
            "category": category,
            "amount_atto": str(amount),
        })
    return json.dumps(payload)


def default_items():
    return items(
        ("cabinet", "Cracked kitchen cabinet door", "damage", 500000000000000000),
        ("walls", "Wall scuffs from furniture", "cleaning", 200000000000000000),
        ("rent", "April rent outstanding", "unpaid_rent", 400000000000000000),
    )


def llm_json(obj):
    """Double-encode a JSON mock the way genlayer-test 0.30 expects it."""
    return json.dumps(json.dumps(obj, sort_keys=True))


def ruling(percent_by_id, summary=None, injection=False):
    entries = []
    for item_id, percent in percent_by_id.items():
        entries.append({
            "id": item_id,
            "percent": percent,
            "basis": "The written standard and the readable sources support this share.",
        })
    if summary is None:
        summary = ("The landlord proved part of the cabinet damage and the unpaid rent. The wall "
                   "scuffs are fair wear and tear, so no deduction is justified there.")
    return {
        "items": entries,
        "summary": summary,
        "injection_detected": injection,
    }


def mock_pages(vm, body=PAGE_BODY, status=200):
    vm.mock_web(r".*evidence\.depositcourt\.example.*", {"status": status, "body": body})


def mock_scenario(vm, percents, injection=False, status=200):
    mock_pages(vm, PAGE_BODY, status)
    vm.mock_llm(PRIMARY_PROMPT, llm_json(ruling(percents, injection=injection)))


def mock_appeal(vm, percents, injection=False, status=200):
    mock_pages(vm, PAGE_BODY, status)
    vm.mock_llm(APPEAL_PROMPT, llm_json(ruling(percents, injection=injection)))


def advance(vm, seconds):
    """Move the VM clock forward from the current warped time."""
    base = datetime.fromisoformat(str(vm._datetime).replace("Z", "+00:00"))
    vm.warp((base + timedelta(seconds=seconds)).isoformat())


def make_lease(court, vm, landlord, tenant, deposit=DEPOSIT, standard=STANDARD):
    vm.sender = landlord
    return court.create_lease(
        tenant.as_hex,
        "12 Harbour Street, Unit 4",
        standard,
        json.dumps(evidence(MOVE_IN_URL, label="Move-in report")),
        str(deposit),
    )


def fund_lease(court, vm, tenant, lease_id, deposit=DEPOSIT):
    vm.sender = tenant
    vm.value = deposit
    court.join_lease(lease_id)
    vm.value = 0


def move_out(court, vm, tenant, lease_id):
    vm.sender = tenant
    court.submit_checkout(
        lease_id,
        json.dumps(evidence(MOVE_OUT_URL, label="Move-out photographs")),
        "I returned the keys on the agreed date. The cabinet door was already loose when I moved in.",
    )


def file_claim(court, vm, landlord, lease_id, claim_items=None):
    if claim_items is None:
        claim_items = default_items()
    vm.sender = landlord
    court.file_claim(
        lease_id,
        claim_items,
        json.dumps(evidence(CLAIM_URL, label="Repair quote")),
        "Itemized deduction claim with a repair quote and the rent ledger.",
    )


def contested_case(court, vm, landlord, tenant, deposit=DEPOSIT):
    """Drive a lease all the way to the disputed state and return its id."""
    lease_id = make_lease(court, vm, landlord, tenant, deposit)
    fund_lease(court, vm, tenant, lease_id, deposit)
    move_out(court, vm, tenant, lease_id)
    file_claim(court, vm, landlord, lease_id)
    vm.sender = tenant
    court.contest_claim(
        lease_id,
        "The cabinet door was already loose at move-in and the walls only show fair wear and tear.",
        json.dumps(evidence(MOVE_OUT_URL, label="Tenant photographs")),
    )
    return lease_id