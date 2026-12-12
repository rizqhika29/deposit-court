# Live studionet verification

DepositCourt was verified against the canonical studionet deployment, not only
against local mocks. The suite attaches to the deployed address, reads live state
through consensus and sends real transactions.

| Item | Value |
| --- | --- |
| Date (UTC) | 2026-12-04 |
| Network | `studionet` (chain id 61999) |
| RPC | `https://studio.genlayer.com/api` |
| Contract | `0x56a95BE5983dc099aACBD3AB06adDF71D7DbeAd6` |
| Deploy tx | `0x5825452bced77b7de6f3c91c70adc67001c275504af5d23d451c75a674533f00` |
| Appeal fee | `1000000000000000` atto (0.001 GEN) |
| Suite | `tests/integration/test_canonical_onchain.py` |

## Command

```powershell
.\.venv\Scripts\gltest.exe tests/integration/test_canonical_onchain.py -v -s `
    --network studionet --default-wait-interval=8000 --default-wait-retries=60
```

Set `DEPOSIT_COURT_ADDRESS` to target another deployment. The canonical address is
the default. Studio allows 30 RPC requests per minute, so the suite paces calls and
retries transient rate-limit and gateway failures.

## Results

All three flows were executed against the live contract and passed:

| Test | Result | Final run |
| --- | --- | --- |
| `test_canonical_views_expose_live_policy_and_docket` | passed | 75.4 s |
| `test_canonical_accept_flow_permissions_and_cancel` | passed | 353.8 s |
| `test_canonical_dispute_adjudicate_and_appeal` | passed | 225.8 s |

The six views were read from live state and every one of the fifteen write methods
was exercised against the live deployment. State-changing happy paths completed as
real transactions for create, fund, checkout, claim, accept, contest, adjudicate,
appeal, withdraw and cancel. A method that is expected to reject is checked through
Studio's fee-estimation simulation against current state, so no knowingly invalid
transaction is broadcast. The time-locked methods were exercised against their live
guard because a real network cannot be warped forward by 7, 14, 30, 60 or 365 days.

## Read coverage

| View | Asserted |
| --- | --- |
| `get_policy` | every policy constant, category and window |
| `get_court_stats` | name, deployer, counters, all eight status buckets, fees |
| `get_lease_ids` | bounds, pagination and unknown/invalid offsets revert |
| `get_leases` | docket summaries match ids, pagination bounds |
| `get_lease` | full record, parties, amounts, deadlines, ruling consistency |
| `get_party_record` | role, address, counters, unknown role and zero record |

## Write coverage

| Method | On-chain path |
| --- | --- |
| `create_lease` | success, unit bound, self-dealing, short standards, oversized evidence |
| `cancel_lease` | success, tenant/outsider rejected, duplicate cancel rejected |
| `join_lease` | success, outsider and wrong value rejected, cancelled lease rejected |
| `submit_checkout` | success, landlord/outsider rejected, wrong state rejected |
| `file_claim` | success, tenant rejected, duplicate and wrong state rejected |
| `accept_claim` | success, outsider and wrong state rejected |
| `contest_claim` | success, short rebuttal and wrong state rejected |
| `adjudicate` | success with a real consensus ruling |
| `appeal` | success with the exact bond, outsider/wrong bond/duplicate rejected |
| `finalize` | live early guard rejected; happy path covered by the direct suite |
| `refund_expired` | live early guard rejected; happy path covered by the direct suite |
| `default_claim` | live early guard rejected; happy path covered by the direct suite |
| `settle_stalled` | live early guard rejected; happy path covered by the direct suite |
| `refund_idle` | live early guard rejected; happy path covered by the direct suite |
| `withdraw` | success for both parties, outsider and replay rejected |

## Adversarial coverage

* Third-party and wrong-role callers for every party-only action.
* Zero, short, oversized and malformed evidence and item payloads.
* Deposit and appeal-bond amounts that are one unit below the required value.
* Duplicate claims, duplicate contests and repeated withdrawals.
* Early calls to every time-locked method.
* Unknown leases, negative offsets, zero limits and limits above the policy maximum.
* Unknown party roles and unknown lease ids on read-only methods.

## Adjudication assertion

The live model returned a ruling for every claimed item. The test asserted identical
item ids and order, a verdict in `FULL | PARTIAL | NONE`, a percentage in 5-point
steps between 0 and 100, an award equal to `amount * percent // 100`, and
`award_total_atto + refund_atto == deposit_atto` before and after appeal.

## Steward review: evidence admission

Steward review identified two evidence defects, both fixed in the contract and in
this repository:

* The tenant contest sources were stored but never fetched, so neither the primary
  review nor an appeal could see the tenant rebuttal evidence. `contest` is now the
  fourth `EVIDENCE_GROUPS` member and is fetched in both review paths.
* Earlier evidence groups could exhaust the shared page budget before later
  accepted sources were read. Admission is now round-robin across the four groups
  under a fixed budget of 6 pages and 2 images, and every unfetched slot is kept in
  the prompt and the digest with an explicit marker, so accepted evidence is never
  silently skipped. Unfetched slots also raise the `EVIDENCE_BUDGET` ruling flag.

Regression coverage lives in `tests/direct/test_evidence_review.py`: the primary
review and the appeal both see the contest source, a case that stores five move-in
and five move-out pages still admits its claim and contest sources, and an
unreachable contest source is still listed as admitted and read-failed.

The digest and coverage documentation in [ARCHITECTURE.md](ARCHITECTURE.md) now
describe the implemented guarantee (group, url, admission decision and read result
per stored source; bodies are not hashed), instead of the earlier body-hash claim.

## Limitation

The elapsed-time happy paths for `finalize` (7-day appeal window), `refund_expired`
(30 days), `default_claim` (14 days), `settle_stalled` (60 days) and `refund_idle`
(365 days) cannot be reached in real time on studionet. Their live guards were
verified on chain, and their post-deadline behavior is covered deterministically by
`tests/direct` with warped timestamps.
