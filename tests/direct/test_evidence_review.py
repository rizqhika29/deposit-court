"""Evidence admission: contest sources reach both review paths and budgets stay fair."""

import json
import re

from helpers import (
    APPEAL_PROMPT,
    CLAIM_URL,
    DEPOSIT,
    MOVE_IN_URL,
    MOVE_OUT_URL,
    PAGE_BODY,
    PRIMARY_PROMPT,
    STANDARD,
    contested_case,
    evidence,
    file_claim,
    fund_lease,
    llm_json,
    mock_pages,
    ruling,
)

RENT = 400000000000000000
CONTEST_URL = MOVE_OUT_URL

MOVE_IN_BODY = "Tenant move-in report: the kitchen was clean and the cabinet door was sound."
MOVE_OUT_BODY = "Tenant move-out report: the unit was left reasonably clean and the keys were returned."
CLAIM_BODY_TEXT = "Landlord repair quote: replace the cracked kitchen cabinet door, 0.5 GEN."

PARTIAL = {"cabinet": 50, "walls": 0, "rent": 100}


def capture_prompts(direct_vm, monkeypatch):
    """Record every adjudication prompt the contract hands to the model."""
    captured = []
    original = direct_vm._match_llm_mock

    def spy(prompt):
        captured.append(prompt)
        return original(prompt)

    monkeypatch.setattr(direct_vm, "_match_llm_mock", spy)
    return captured


def source_urls(prompt):
    return re.findall(r"\[([a-z_]+)\] kind=\w+ label=.*? url=(\S+)", prompt)


def mock_bodies(direct_vm):
    direct_vm.mock_web(r".*move-in.*", {"status": 200, "body": MOVE_IN_BODY})
    direct_vm.mock_web(r".*move-out.*", {"status": 200, "body": MOVE_OUT_BODY})
    direct_vm.mock_web(r".*claim.*", {"status": 200, "body": CLAIM_BODY_TEXT})


def test_primary_review_reads_contest_sources(court, direct_vm, direct_owner, direct_alice, monkeypatch):
    case = contested_case(court, direct_vm, direct_owner, direct_alice)
    mock_bodies(direct_vm)
    direct_vm.mock_llm(PRIMARY_PROMPT, llm_json(ruling(PARTIAL)))
    prompts = capture_prompts(direct_vm, monkeypatch)

    direct_vm.sender = direct_owner
    court.adjudicate(case)

    sources = source_urls(prompts[0])
    assert [group for group, _ in sources] == ["move_in", "move_out", "claim", "contest"]
    assert ("contest", CONTEST_URL) in sources
    # The tenant rebuttal source is fetched and its body reaches the model.
    assert MOVE_OUT_BODY in prompts[0]
    assert "(not fetched:" not in prompts[0]

    lease = court.get_lease(case)
    assert lease["ruling_flags"] == []
    assert lease["ruling_evidence_admitted"] == 4
    assert lease["ruling_evidence_stored"] == 4
    assert len(lease["ruling_evidence_digest"]) == 24


def test_appeal_review_reads_contest_sources(court, direct_vm, direct_owner, direct_alice, monkeypatch):
    case = contested_case(court, direct_vm, direct_owner, direct_alice)
    mock_bodies(direct_vm)
    direct_vm.mock_llm(PRIMARY_PROMPT, llm_json(ruling(PARTIAL)))
    direct_vm.sender = direct_owner
    court.adjudicate(case)

    direct_vm.clear_mocks()
    mock_bodies(direct_vm)
    direct_vm.mock_llm(APPEAL_PROMPT, llm_json(ruling({"cabinet": 0, "walls": 0, "rent": 100})))
    prompts = capture_prompts(direct_vm, monkeypatch)

    direct_vm.sender = direct_alice
    direct_vm.value = 10 ** 15
    court.appeal(case)
    direct_vm.value = 0

    sources = source_urls(prompts[0])
    assert ("contest", CONTEST_URL) in sources
    assert MOVE_OUT_BODY in prompts[0]
    lease = court.get_lease(case)
    assert lease["appealed"] is True
    assert lease["appeal_new_award_atto"] == str(RENT)
    assert lease["ruling_evidence_admitted"] == 4
    assert lease["ruling_evidence_stored"] == 4


def test_shared_budget_cannot_be_exhausted_by_earlier_groups(court, direct_vm, direct_owner, direct_alice, monkeypatch):
    # Move-in and move-out each store the maximum of five entries, so the later
    # claim and contest groups would be last in line under a first-come budget.
    many_move_in = []
    many_move_out = []
    for index in range(5):
        many_move_in.append({
            "url": MOVE_IN_URL + "?copy=" + str(index),
            "kind": "page",
            "label": "Move-in page " + str(index),
        })
        many_move_out.append({
            "url": MOVE_OUT_URL + "?copy=" + str(index),
            "kind": "page",
            "label": "Move-out page " + str(index),
        })
    direct_vm.sender = direct_owner
    lease_id = court.create_lease(
        direct_alice.as_hex,
        "12 Harbour Street, Unit 4",
        STANDARD,
        json.dumps(many_move_in),
        str(DEPOSIT),
    )
    fund_lease(court, direct_vm, direct_alice, lease_id, DEPOSIT)
    direct_vm.sender = direct_alice
    court.submit_checkout(lease_id, json.dumps(many_move_out), "Keys returned.")
    file_claim(court, direct_vm, direct_owner, lease_id)
    direct_vm.sender = direct_alice
    court.contest_claim(
        lease_id,
        "The cabinet door was already loose at move-in.",
        json.dumps(evidence(CONTEST_URL, label="Tenant photographs")),
    )

    mock_pages(direct_vm)
    direct_vm.mock_llm(PRIMARY_PROMPT, llm_json(ruling(PARTIAL)))
    prompts = capture_prompts(direct_vm, monkeypatch)

    direct_vm.sender = direct_owner
    court.adjudicate(lease_id)

    prompt = prompts[0]
    sources = source_urls(prompt)
    # Five move-in, five move-out, one claim and one contest page are stored. The
    # contract stores evidence as normalized JSON, so identical urls inside one
    # group collapse: the contest source shrank from a unique url to the move-out
    # url and only four move-out slots remain.
    assert len(sources) == 12
    # Six page permits, filled round-robin: the claim and contest slots are
    # admitted instead of being starved by the move-in and move-out groups.
    assert ("claim", CLAIM_URL) in sources
    assert ("contest", CONTEST_URL) in sources

    lease = court.get_lease(lease_id)
    assert lease["ruling_evidence_stored"] == 12
    assert lease["ruling_evidence_admitted"] == 6
    assert "EVIDENCE_BUDGET" in lease["ruling_flags"]
    # Every slot that lost its fetch permit keeps an explicit placeholder.
    assert prompt.count("(not fetched:") == 12 - 6


def test_unreachable_contest_source_is_flagged_not_dropped(court, direct_vm, direct_owner, direct_alice, monkeypatch):
    case = contested_case(court, direct_vm, direct_owner, direct_alice)
    direct_vm.mock_web(r".*move-out.*", {"status": 404, "body": ""})
    direct_vm.mock_web(r".*", {"status": 200, "body": PAGE_BODY})
    direct_vm.mock_llm(PRIMARY_PROMPT, llm_json(ruling(PARTIAL)))
    prompts = capture_prompts(direct_vm, monkeypatch)

    direct_vm.sender = direct_owner
    court.adjudicate(case)

    assert ("contest", CONTEST_URL) in source_urls(prompts[0])
    lease = court.get_lease(case)
    assert lease["ruling_evidence_admitted"] == 4
    assert "EVIDENCE_BUDGET" not in lease["ruling_flags"]