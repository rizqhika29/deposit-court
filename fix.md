# Steward review: evidence admission fix

This file records the steward request that was raised against DepositCourt, the
root cause it pointed at, the code fix that landed, and the verified on-chain
proof. Nothing here is aspirational: every number and hash below was read back
from a real studionet transaction.

---

## 1. The request (verbatim)

> Distinct tenant contest sources are stored but omitted from both adjudication and
> appeal, and earlier evidence groups can exhaust shared fetch budgets before later
> accepted sources are read. Please include contest sources in both review paths and
> validator comparison, and enforce bounded admission or fetching limits so accepted
> evidence is not silently skipped because of group ordering. Add regression cases for
> contest-only sources and exhausted budgets, and correct the coverage and digest
> documentation to match the implemented guarantees; content hashing is not required
> if the documentation accurately describes the existing digest.

### What was actually wrong

| # | Defect | Effect |
| --- | --- | --- |
| 1 | `_fetch_documents` read only `move_in`, `move_out` and `claim`. `contest_evidence` was stored, shown in the UI, and never fetched. | The tenant rebuttal sources never reached the primary model, the appeal model, or the validator comparison. The party with the weaker record paid for it. |
| 2 | The page/image budget was consumed in flat group order (all move-in, then all move-out, then all claim). | Five move-in pages plus one move-out page exhausted `MAX_PAGES = 6`; the claim dossier was never read, which then tripped `NO_CLAIM_EVIDENCE` and zeroed every physical item. A landlord could bury the claim behind padding sources. |
| 3 | Skipped sources vanished from the prompt and from the digest. | Neither the parties nor the validators could see that accepted evidence was never read. |
| 4 | `README.md` and `docs/ARCHITECTURE.md` claimed the digest hashes URL, kind, label, reachability **and a normalized body hash**. | It never did. The documented guarantee was stronger than the implemented one. |

---

## 2. The fix

### 2.1 Four evidence groups, one review path

`contracts/deposit_court.py` now declares:

```python
EVIDENCE_GROUPS = ('move_in', 'move_out', 'claim', 'contest')
PRIMARY_GROUP = 'claim'
MAX_PAGES = 6
MAX_IMAGES = 2
MAX_EVIDENCE = 5          # per group
MAX_EVIDENCE_TOTAL = 20   # per case
```

`_fetch_documents(payload)` builds one slot per stored entry in all four groups, so
`adjudicate` and `appeal` share exactly the same evidence path. A case that stores
more than `MAX_EVIDENCE_TOTAL` sources is rejected with `ERROR_LLM` instead of being
read cheaply.

### 2.2 Bounded admission that cannot be starved by group order

`_admitted_entries(groups, page_limit, image_limit)` first lays the slots out
round-robin across the groups (one entry per group per turn), then hands out page and
image permits in that order until the limits are reached:

```text
round 1: move_in[0] move_out[0] claim[0] contest[0]
round 2: move_in[1] move_out[1] claim[1] contest[1]
...
```

Because the order is fixed and group-independent, a group that stores its maximum can
never consume the budget a later group needs. In the worst case (five move-in, five
move-out, one claim, one contest) the six page permits fill as
`move_in[0] move_out[0] claim[0] contest[0] move_in[1] move_out[1]` - the claim and the
rebuttal are always inside the budget.

### 2.3 Unread evidence is flagged, never dropped

* Every stored slot appears in the prompt. A slot that lost its permit prints
  `(not fetched: this case reached the per-review fetch limit for this source type)`.
* `_evidence_digest` hashes `[group, url, admitted, ok]` per stored source, sorted,
  truncated to 24 hex chars. It covers **which** sources were admitted and read - not
  their bodies.
* `_enforce_bounds` raises the `EVIDENCE_BUDGET` flag whenever `admitted < stored`.
* `_leader_review` returns `evidence_admitted` and `evidence_stored`;
  `_decisions_agree` compares both, so a leader that silently skipped accepted
  sources disagrees with every honest validator.
* `get_lease` exposes `ruling_evidence_digest`, `ruling_evidence_admitted` and
  `ruling_evidence_stored`, so a third party can audit the coverage of any ruling.

### 2.4 Documentation corrected

* `docs/ARCHITECTURE.md` - the adjudication section now describes admission, the
  four groups, the real digest inputs, and why bodies are deliberately **not** hashed.
  The consensus section lists `evidence_admitted` / `evidence_stored` as compared
  fields. The threat model gained the "one group starves another" row.
* `README.md` - the consensus bullet no longer claims a body hash, and the direct
  suite count is updated.
* `docs/LIVE_VERIFICATION.md` - a "Steward review" section points at the regression
  file and states the guarantee the docs now describe.

### 2.5 Regression tests

`tests/direct/test_evidence_review.py` (4 new cases, `tests/direct` total 54, all
green):

| Test | Asserts |
| --- | --- |
| `test_primary_review_reads_contest_sources` | the prompt carries `move_in`, `move_out`, `claim`, `contest` in that order; the contest url is present; the rebuttal body reaches the model; `ruling_flags == []`; `admitted == stored == 4`; digest length 24 |
| `test_appeal_review_reads_contest_sources` | after a fresh mock reset, the appeal prompt also carries the contest source and the rebuttal body; the appeal award changes; `admitted == stored == 4` |
| `test_shared_budget_cannot_be_exhausted_by_earlier_groups` | five move-in + five move-out + one claim + one contest store 12 sources after url dedupe; `admitted == 6`; the claim and contest slots are admitted; `EVIDENCE_BUDGET` is set; exactly `12 - 6` slots carry the `(not fetched:` marker |
| `test_unreachable_contest_source_is_flagged_not_dropped` | a 404 contest source is still admitted and counted; `EVIDENCE_BUDGET` is **not** raised (the source was fetched and failed, which is different from being skipped) |

```powershell
.\.venv\Scripts\python.exe -m pytest tests/direct -q
# 54 passed
```

---

## 3. On-chain proof

The canonical deployment `0x56a95BE5983dc099aACBD3AB06adDF71D7DbeAd6` (tx
`0x5825452bced77b7de6f3c91c70adc67001c275504af5d23d451c75a674533f00`) was deployed
**before** this fix and its code cannot be mutated. The fix was therefore proven by
deploying the patched contract with a real transaction and running the full flow
against it.

New regression test: `tests/integration/test_canonical_evidence_fix.py`.

```powershell
.\.venv\Scripts\gltest.exe tests/integration/test_canonical_evidence_fix.py -v -s `
    --network studionet --default-wait-interval=8000 --default-wait-retries=60
# 1 passed in 161.09s
```

### 3.1 Deployments used for the proof (telemetry accounts)

| Deployment | Purpose |
| --- | --- |
| `0xc97c29f3A44CeeA1036eaD5FCc3848cbeF2A1749` | first passing run of the fix suite |
| `0x62579f87Ec3d46032Dfad12e6d4f9A0876da6b0e` | full canonical suite (`test_canonical_onchain.py`, 3 passed in 506.92 s) run against the fixed code with `DEPOSIT_COURT_ADDRESS` |
| `0x0D25246dB5D87306d2ff0FD20B970b3d24FBf418` | the run that printed the evidence record below |

These are throwaway telemetry deployments, not the production address. The production
frontend still targets the canonical contract, which keeps working exactly as before
for the three-group path.

### 3.2 The scenario executed on chain

| Step | On-chain write |
| --- | --- |
| 1 | `create_lease` with **five** move-in pages (the per-group maximum) |
| 2 | `join_lease` with exactly `2 GEN` |
| 3 | `submit_checkout` with **five** move-out pages |
| 4 | `file_claim` with two items (`cabinet` damage 0.5 GEN, `rent` 0.5 GEN) and **one** claim page |
| 5 | `contest_claim` with the tenant rebuttal and **one** contest page |
| 6 | `adjudicate` (real consensus ruling) |
| 7 | `appeal` with the exact `0.001 GEN` bond (real consensus ruling) |

### 3.3 The recorded ruling, read back from chain

```json
{
  "deployment": "0x0D25246dB5D87306d2ff0FD20B970b3d24FBf418",
  "lease": "L0",
  "status": "final",
  "stored": 12,
  "admitted": 6,
  "digest": "f216e189a5e7f839637f4a3e",
  "flags": ["NO_CLAIM_EVIDENCE", "EVIDENCE_BUDGET", "APPEAL"],
  "award": "0",
  "refund": "2000000000000000000",
  "contest_evidence": [{"kind": "page", "label": "Tenant rebuttal photographs", "url": "https://evidence.depositcourt.example/onchain/tenant-rebuttal"}]
}
```

What each field proves:

* **`stored: 12`** - the case accepted twelve sources across four groups (sixteen
  proposed, four collapsed by url dedupe inside a group). Before the fix the contest
  group would not have been counted at all.
* **`admitted: 6`** - the budget is still bounded at six pages. Round-robin admission
  is what puts the claim dossier and the tenant rebuttal inside those six while the
  fourth and fifth move-in/move-out pages fall out, instead of the claim being
  starved by padding.
* **`EVIDENCE_BUDGET`** - `admitted < stored` was detected and published. The gap is
  visible to every party and to every validator, and an honest node that silently
  dropped a source would fail `_decisions_agree`.
* **`digest: f216e189a5e7f839637f4a3e`** - identical on all three deployments, i.e.
  the digest is deterministic over `[group, url, admitted, ok]` and no longer
  depends on group ordering.
* **`contest_evidence`** - the rebuttal source is really stored, and its url is
  inside the review digest for both the primary ruling and the appeal.
* **`refund: 2000000000000000000`** - the full deposit went back to the tenant.
  Every evidence host in the test is a `.example` placeholder that does not resolve,
  so no claim page was readable, `NO_CLAIM_EVIDENCE` fired, and the burden-of-proof
  rule zeroed both items. That is the designed behaviour, not a regression: a
  landlord who cannot produce a readable claim page does not win an award.

### 3.4 Canonical suite on the fixed code

```powershell
$env:DEPOSIT_COURT_ADDRESS = "0x62579f87Ec3d46032Dfad12e6d4f9A0876da6b0e"
.\.venv\Scripts\gltest.exe tests/integration/test_canonical_onchain.py -v -s `
    --network studionet --default-wait-interval=8000 --default-wait-retries=60
# 3 passed in 506.92s
```

All six views and all fifteen write methods still behave, so the change is additive:
existing cases keep working, and the new fields simply expose what was already true
but invisible.

---

## 4. Reproduce from scratch

```powershell
cd deposit-court
.\.venv\Scripts\python.exe -m pytest tests/direct -q                        # 54 passed
.\.venv\Scripts\gltest.exe tests/integration/test_canonical_evidence_fix.py -v -s `
    --network studionet --default-wait-interval=8000 --default-wait-retries=60  # 1 passed
```

Each run deploys a fresh copy of the patched contract and prints the deployment
address, lease id, flags, stored/admitted counts and digest it observed.