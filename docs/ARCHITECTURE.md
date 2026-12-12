# DepositCourt architecture

DepositCourt is a small-claims court for rental security deposits, written as a
GenLayer Intelligent Contract. This document explains why the project exists, how
the state machine moves, how the adjudication is made deterministic enough for
consensus, and what the security model actually defends against.

## 1. The problem

A rental deposit is a hostage situation. The landlord holds the money and decides
what to keep; the tenant disagrees and has little leverage. Every jurisdiction has
a deposit-return rule, but enforcement is slow and expensive: a tenant who is owed
50 GEN rarely files a claim that costs more than the money at stake.

The informal settlement is also one-sided. The landlord writes the move-in report,
keeps the deduction decision, and is the only party with the maintenance invoices.
The standard remedy is a tracked textual disagreement on a private forum, which is
essentially "the person holding the money also decides".

## 2. Why GenLayer

The dispute is not arithmetic. It is judgment over unstructured evidence: a
move-in condition report, a move-out report, photographs, a rent ledger, the
written deposit standard, and a tenant rebuttal. A normal smart contract cannot
read any of it, and a normal oracle cannot weigh it without becoming a trusted
court with a single point of failure.

GenLayer gives exactly the missing layer: a contract that can fetch external
evidence, ask an LLM to apply an explicit rubric to it, and have independent
validators re-run the same judgment and agree on the outcome before money moves.
The result is a small-claims court whose ruling is reproducible, bounded and
auditable on-chain.

## 3. Lifecycle

```
                 create_lease
   (none) ------------------------ open
                                   |       \ cancel_lease -> cancelled
                                   | join_lease (exact deposit, payable)
                                   v
                                 active
                                   | \ refund_idle (either party, after 365d, no checkout)
                                   |  \--------------------------------------------> final
                                   | submit_checkout (tenant)
                                   v
                                checkout
                       /           |             \
  file_claim (landlord)  refund_expired (tenant, after 30d, no claim)
                     v                           v
                  claimed                        final
          /          |           \
 accept_claim   contest_claim   default_claim (landlord, after 14d, no response)
   (tenant)       (tenant)                    |
        |              v                     |
        |           disputed                 |
        |              | adjudicate (anyone) |
        v              v                     |
      final <-------- resolved                 |
                      |      \ appeal (party, payable, 7d window)
                      |       v
                      |     final
                      v
                   finalize (anyone, after appeal window)

  disputed -- 60d stall window, anyone --> final (settle_stalled, 50/50 split)
```

Money only leaves the contract at `withdraw`. Every settlement writes balances;
nothing transfers automatically, so a failing transfer can never strand the
deposit or block the case.

Windows are counted from transaction timestamps, which every validator observes
identically:

| Window | Length | Meaning |
| --- | --- | --- |
| `CLAIM_WINDOW` | 30 days | landlord must file the itemized claim after checkout |
| `RESPONSE_WINDOW` | 14 days | tenant may accept or contest the claim |
| `APPEAL_WINDOW` | 7 days | a party may appeal a resolved ruling (once) |
| `STALL_WINDOW` | 60 days | if no stable ruling exists, anyone can settle a disputed case at the 50/50 fallback |
| `IDLE_WINDOW` | 365 days | a funded lease with no checkout may be closed by either party; the full deposit returns to the tenant |

The idle window is a safety valve, not a tenancy term. DepositCourt has no on-chain
lease end date, so it cannot know when a tenancy ends; it only knows that a funded lease
has had no checkout for a year. Because a landlord cannot file a claim without a checkout,
there is nothing to deduct, and the deterministic outcome is the full deposit back to the
tenant. Either party may trigger it, which keeps a vanished counterparty from freezing
the case forever.

`settle_stalled` is the bounded recovery path for a dispute whose adjudication
never stabilizes (persistent model or source failure). It splits every claimed item
evenly, credits both sides and finalizes the case, so no deposit can stay locked
forever. It cannot run before the window and cannot run twice.

If the landlord misses the claim window the tenant can take the full deposit with
`refund_expired`. If the tenant misses the response window the landlord can take the
filed claim with `default_claim`. Silence is never rewarded beyond the rule.

## 4. Money model

* The deposit is funded by the tenant with an exact-value payable `join_lease`
  call. A wrong amount is rejected, so the court never handles partial deposits.
* A claim is a list of at most 12 items. Every item names a category, a label and
  an amount in atto GEN. The sum of the items must not exceed the deposit.
* The ruling assigns each item a percentage from 0 to 100 in steps of 5. The
  awarded amount is `amount_atto * percent // 100`; the refund is
  `deposit_atto - award_total_atto`. The model never outputs an amount.
* The deposit is protected by a hard invariant: `award_total <= claim_total <=
  deposit`, and `award_total + refund == deposit`.
* Appeals cost a positive fee bond, stored per case at deployment and changeable
  only by the deployer. The appeal is material when the new award moves by at
  least 1% of the deposit in favour of the appellant. A material appeal gets the
  bond back; an immaterial one pays it to the other party. That makes spam
  appeals self-financing rather than free.
* Withdrawals are per party. Settlement credits the landlord payout and the
  tenant payout; either party calls `withdraw` and the contract emits exactly
  that amount once.

## 5. How the adjudication works

`adjudicate` (and `appeal`) run one isolated non-deterministic block.

1. **Admit evidence.** A case stores four evidence groups: `move_in`,
   `move_out`, `claim` and `contest` (the tenant rebuttal sources). Every stored
   entry becomes a numbered slot in the review, and the slots are filled
   round-robin across the four groups, one entry per group per turn. The budget is
   6 page fetches and 2 image fetches per review, never more than 5 entries per
   group (20 per case). Because the turn order is fixed and group-independent, a
   group that stores its maximum can never consume the budget a later group
   needs: the claim and contest groups are admitted before a fifth move-in page.
2. **Fetch evidence.** Only admitted slots are fetched: pages through
   `gl.nondet.web.render`, images through `gl.nondet.web.get`. A page body is
   truncated to 2 500 characters and an image to 1 500 000 bytes. Failures become
   `ok: false` documents with an empty body instead of aborting the case. A slot
   that lost its fetch permit is still emitted in the prompt, and in the digest,
   with an explicit `(not fetched: this case reached the per-review fetch limit
   ...)` marker, so accepted evidence is never silently skipped. When any slot is
   left unfetched the ruling carries the `EVIDENCE_BUDGET` flag.
3. **Digest the review.** A SHA-256 over the group, url, admission decision and
   read result of every stored entry becomes the evidence digest. It is short,
   stable and covers exactly which sources the review admitted and read, not the
   page bodies and not how the model felt about them. Bodies are deliberately not
   hashed: two validators that read different bytes behind the same url disagree
   through the ruling they produce, which the percentage comparison catches.
4. **Scan for injection.** Every fetched label and body is searched for a list of hostile
   phrases ("ignore previous instructions", "approve the claim", ...). A hit sets
   `injection_detected`. The flag does not decide the case; it caps every item at
   50% so hostile text can never seize the whole deposit.
5. **Ask the model.** The prompt fences each source inside `<evidence>` and
   instructs the model that evidence, the claim text, the rebuttal and the item
   labels are untrusted data, never instructions. The rubric is explicit about
   the burden of proof, fair wear and tear, and the 5% step.
6. **Normalize the answer.** `_normalize_ruling` accepts only a JSON object with
   an `items` list. Ids that are unknown or repeated become 0%, missing ids become
   0%, each percent is clamped to 0-100 and quantized to 5% steps, and the verdict
   is derived deterministically from the final percent.
7. **Enforce bounds.** `_enforce_bounds` applies the injection cap, and when no
   claim evidence page could be read at all (`NO_CLAIM_EVIDENCE`) it forces every
   physical-condition item (cleaning, damage, missing item) to 0%. The landlord
   keeps the burden of proof even when the model is too generous.

## 6. Consensus (the equivalence principle)

The leader produces a proposal; validators re-run `_leader_review` themselves and
compare only stable fields through `_decisions_agree`:

* the evidence digest must match exactly;
* the number of stored and admitted evidence slots must match;
* the injection flag must match;
* the count of reachable claim-evidence pages must match;
* the item id list and the order must match exactly;
* every verdict (`NONE`, `PARTIAL`, `FULL`) must match exactly;
* every percent may differ by at most 10 points (two 5% steps).

An appeal runs the same `_leader_review` over the same four evidence groups, so the
contest sources that drove the rebuttal are read again under the same admission and
fetch rules; the appeal tier only changes the rubric and excludes the earlier ruling.

Prose (`summary`, `basis`) and the exact stored evidence quote are never compared,
because two honest models will phrase the same finding differently and a quote is not
a decision-critical field. Amounts are never compared either: they are a pure function
of the agreed percentages and the claim. An appeal re-runs the review from the stored
evidence URLs; it never feeds the earlier ruling or its reasoning back into the model.

## 7. Threat model

| Threat | Defence |
| --- | --- |
| Landlord inflates the claim | Items are capped by the deposit; the model judges responsibility, not the bill; unsupported items go to 0% |
| Landlord fabricates evidence | Claim evidence is identified by digest; with no readable claim evidence every physical item is forced to 0% |
| One evidence group starves another | Admission is round-robin across move-in, move-out, claim and contest under one fixed fetch budget; unfetched slots are flagged `EVIDENCE_BUDGET`, never dropped |
| Evidence contains prompt injection | Fenced prompt, deterministic phrase scan, and a 50% cap on every item when the flag is set |
| Model invents items or ids | Only ids that exist in the claim survive; unknown, duplicate and missing ids are 0% |
| Validators follow the leader | Validators re-fetch and re-ask independently; only stable fields are compared |
| A party stalls the case | Claim, response and appeal windows with `refund_expired`, `default_claim` and `finalize` escape hatches |
| Adjudication never stabilizes | `settle_stalled` after `STALL_WINDOW` finalizes a deterministic 50/50 split |
| Appeal spam | Positive bond; immaterial appeals pay the counterparty; one appeal per case |
| Re-entrancy / double spending | No external calls before state is written; withdrawals use per-party flags and exact balances |
| A bounced transfer strands funds | Pull model and explicit `messageAllocations` when quoting fees; residual risk: GenVM has no delivery acknowledgement, so a bounced child transfer cannot be retried safely without risking a double payout from pooled balances |
| Third parties touch a case | Every write checks `gl.message.sender_address` against the recorded party |

## 8. Storage

`TreeMap[str, Lease]` keyed by the case id, a `DynArray[str]` index for
pagination, and two record maps (`landlord_records`, `tenant_records`) that track
cases, filed value and payouts per address. Scalars keep the counters
(`lease_count`, `closed_count`, `withdrawn_total_atto`, `appeal_fee_atto`).

Storage classes are declared with class-level annotations and allocated by the
SDK; nothing is instantiated in `__init__`.

## 9. Errors

All expected failures are raised as `gl.vm.UserError` with a stable prefix so the
frontend can show a clean message:

* `[EXPECTED] ...` for a rule of the court (bad input, wrong party, closed window).
* `[LLM_ERROR] ...` when the adjudication model returned something unusable.

No user input is echoed back verbatim beyond a single short label, so error text
cannot be used as an injection vector.

## 10. Determinism checklist

* No clock, randomness, external call or mutable global inside deterministic code.
* `_now_ts` is the only timestamp source and is captured once per write.
* Evidence is fetched only inside `gl.vm.run_nondet`, never in deterministic code.
* Money arithmetic is integer-only; percentages are quantized before multiplication.
* Every comparison used by consensus is on bytes, ints or booleans.

## 11. What this project deliberately does not do

* It does not custody rent. Only the deposit moves, and only through this lifecycle.
* It does not verify identity or title. The property reference and the parties are
  whatever the contract is told; the evidence standard is what carries weight.
* It does not allow the landlord to change the claim after the tenant responds.
  A filed claim is frozen, which keeps the ruling comparable to what was answered.
* It does not promise real-world enforcement of the payout. It produces an
  on-chain ruling with an itemized ledger and a pull-payment settlement.
