<div align="center">

# DepositCourt

**Rental deposits, judged on-chain.**

A small-claims court for rental security deposits. Both sides file evidence, GenLayer
validators rule on every claimed item, and GEN moves only after the case is final.

[**Live app**](https://deposit-court-frontend.vercel.app/) ·
[**Contract**](https://explorer-studio.genlayer.com/address/0x56a95BE5983dc099aACBD3AB06adDF71D7DbeAd6) ·
[**Architecture**](docs/ARCHITECTURE.md) ·
[**Live verification**](docs/LIVE_VERIFICATION.md)

[![Live app](https://img.shields.io/badge/live-deposit--court--frontend.vercel.app-0b5d3b?style=flat-square)](https://deposit-court-frontend.vercel.app/)
[![GenLayer](https://img.shields.io/badge/GenLayer-studio_testnet-1f6feb?style=flat-square)](https://genlayer.com/)
[![Contract](https://img.shields.io/badge/contract-0x56a9...beAd6-c9a24a?style=flat-square)](https://explorer-studio.genlayer.com/address/0x56a95BE5983dc099aACBD3AB06adDF71D7DbeAd6)
[![Tests](https://img.shields.io/badge/tests-54_direct_%2B_4_live-2e7d32?style=flat-square)](tests/)
[![License](https://img.shields.io/badge/license-MIT-2e7d32?style=flat-square)](LICENSE)

</div>

> [!IMPORTANT]
> **Canonical deployment:** GenLayer Studio testnet (`studionet`, chain ID `61999`)<br>
> **Contract:** [`0x56a95BE5983dc099aACBD3AB06adDF71D7DbeAd6`](https://explorer-studio.genlayer.com/address/0x56a95BE5983dc099aACBD3AB06adDF71D7DbeAd6)<br>
> **App:** [deposit-court-frontend.vercel.app](https://deposit-court-frontend.vercel.app/)

## The problem

Security deposits are held by the party with the strongest incentive to keep them. A tenant
who disagrees with a deduction usually has three options: accept it, argue in a chat where
the landlord controls the record, or spend more than the deposit to pursue it. A normal smart
contract cannot help because the disagreement is about messy evidence: condition reports,
photos, invoices, a written standard, and a rebuttal.

DepositCourt turns that dispute into a bounded on-chain process. The money is escrowed, both
sides publish their evidence, and independent GenLayer validators produce an itemized ruling.
Deterministic contract code, not the model, turns that ruling into money.

## Live deployment

| Deployment | Details |
| --- | --- |
| **App** | [deposit-court-frontend.vercel.app](https://deposit-court-frontend.vercel.app/) |
| **Network** | GenLayer Studio testnet (`studionet`, chain ID `61999`) |
| **RPC** | `https://studio.genlayer.com/api` |
| **Contract** | [`0x56a95BE5983dc099aACBD3AB06adDF71D7DbeAd6`](https://explorer-studio.genlayer.com/address/0x56a95BE5983dc099aACBD3AB06adDF71D7DbeAd6) |
| **Deploy tx** | [`0x5825…3f00`](https://explorer-studio.genlayer.com/tx/0x5825452bced77b7de6f3c91c70adc67001c275504af5d23d451c75a674533f00) |
| **Appeal bond** | `0.001 GEN` (`1000000000000000` atto) |
| **Source** | [github.com/rizqhika29/deposit-court](https://github.com/rizqhika29/deposit-court) |

The frontend reads the canonical contract by default. You can read the docket without a
wallet; connect one only when you want to fund, claim, contest, adjudicate, appeal, or withdraw.

## At a glance

- **Both sides are heard.** Move-in evidence, move-out evidence, the claim, and the rebuttal
  are anchored on-chain and fetched by the validators themselves.
- **Consensus on facts, code on money.** Validators agree on evidence digests, item ids,
  verdicts, and percentages; integer arithmetic computes the award and refund.
- **No unilateral release.** The model cannot invent an item, exceed the claim, or pay itself.
  The contract only credits balances and each party pulls its own payout.
- **No dead ends.** Claim, response, appeal, stall, and idle windows are all enforced with a
  deterministic exit, so a silent counterparty cannot lock the deposit forever.
- **No backend.** A static frontend talks directly to Studio; every case, ruling, and payout
  is auditable on-chain.

## How a case moves

```mermaid
flowchart TD
    OPEN([open]) -->|tenant funds| ACTIVE([active])
    OPEN -->|landlord cancels| CANCELLED([cancelled])
    ACTIVE -->|tenant checks out| CHECKOUT([checkout])
    ACTIVE -->|365-day idle release| FINAL([final])
    CHECKOUT -->|landlord files claim| CLAIMED([claimed])
    CHECKOUT -->|30 days, no claim| FINAL
    CLAIMED -->|tenant accepts| FINAL
    CLAIMED -->|14 days, no response| FINAL
    CLAIMED -->|tenant contests| DISPUTED([disputed])
    DISPUTED -->|adjudicates to a stable ruling| RESOLVED([resolved])
    DISPUTED -->|60-day stall fallback| FINAL
    RESOLVED -->|appeal within 7 days, re-adjudicates| RESOLVED
    RESOLVED -->|finalize| FINAL
    FINAL -->|each party withdraws| PAYOUT([payout])
```

Payout is a per-party withdrawal flag, not another court status.

| Status | Meaning |
| --- | --- |
| `open` | The landlord published the standard and move-in evidence. The designated tenant can fund it. |
| `active` | The tenant funded the exact deposit. The tenant can record checkout. |
| `checkout` | Move-out evidence is on-chain. The landlord has 30 days to file a claim. |
| `claimed` | The landlord filed up to 12 itemized deductions. The tenant has 14 days to accept or contest. |
| `disputed` | The tenant contested. Anyone can request adjudication, repeatedly if needed. |
| `resolved` | An itemized ruling is stored. A party can appeal once within 7 days with the bond. |
| `final` | The case is closed. Any credited party can withdraw its own payout. |
| `cancelled` | An unfunded lease was cancelled by its landlord. |

Missing the claim window returns the full deposit to the tenant. Missing the response window
lets the landlord take the filed claim. If adjudication never stabilizes, the 60-day stall
fallback splits every claimed item 50/50. A funded lease with no checkout can be released
after 365 idle days. A one-year idle window is a safety valve, not a way to end a tenancy
early: the contract has no on-chain lease term.

## Why GenLayer

Deposit disputes are judgment calls over unstructured evidence. An ordinary smart contract
cannot read a condition report or a photo, and a conventional oracle would only move the
trust problem somewhere else.

GenLayer gives the contract an adjudication layer:

- `gl.nondet.web.render` fetches the evidence pages contract-side;
- an LLM applies an explicit rubric to the fetched sources;
- independent validators re-run the review and must agree on stable fields;
- deterministic code turns the agreed percentages into an itemized award.

## What consensus checks

The leader proposes a ruling. Validators re-run the same review and must agree on:

- the evidence digest: SHA-256 over each source's group, url, admission decision and read result;
- the prompt-injection flag;
- how many stored sources were admitted, and how many claim-evidence pages were reachable;
- the exact list and order of item ids;
- every verdict (`NONE`, `PARTIAL`, `FULL`);
- every percentage within ±10 points.

Prose, reasoning, and money are never compared. Only the stable fields above are
consensus-bound. Money is computed from the agreed percentages with integer arithmetic, so
`award_total + refund == deposit` holds by construction.

Evidence is added in stages: move-in at creation, move-out at checkout, claim evidence with
the claim, and contest evidence with the rebuttal. All four groups are admitted into the
primary review and into an appeal under the same round-robin fetch budget, so no group can
starve another; a source that misses the budget is marked in the prompt and flagged
`EVIDENCE_BUDGET` instead of disappearing. An appeal re-runs the same review from the stored
sources and never reads the earlier ruling prose.

## What the contract enforces

- The model returns percentages in 5% steps, never amounts.
- An unknown, duplicated, or missing item id is 0%.
- A prompt-injection signal caps every item at 50%.
- If no claim-evidence page can be read, physical items are forced to 0%.
- The total award can never exceed the filed claim or the deposit.
- Only the recorded landlord or tenant can act on their side of a case.
- Windows are evaluated from the transaction timestamp, so every validator agrees.
- An appeal bond is refunded only when the appeal moves the award by at least 1% of the
  deposit in the appellant's favor; otherwise it goes to the other party.
- Settlements never transfer on their own: they credit balances, and each party pulls.

## Quickstart

Requires Python 3.12+ and the `genlayer` CLI (`npm install -g genlayer`).

```powershell
git clone https://github.com/rizqhika29/deposit-court.git
cd deposit-court
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

Run the deterministic suite with mocked web and model calls:

```powershell
.\.venv\Scripts\python.exe -m pytest tests/direct -q
```

## Run the frontend

The frontend is a static SPA with no build step:

```powershell
python -m http.server 8080 --directory frontend
```

Open <http://localhost:8080>. The canonical address and Studio testnet are prefilled; use
**Court settings** to target another deployment. The live build is at
[deposit-court-frontend.vercel.app](https://deposit-court-frontend.vercel.app/). See
[frontend/README.md](frontend/README.md) for wallet and case-action details.

## Deploy the contract

Copy `.env.example` to `.env` and add a funded key, then:

```powershell
.\.venv\Scripts\python.exe deploy/deploy_deposit_court.py --network studionet --json
```

The script quotes current Studio fees, deploys with `args=[appeal_fee_atto]`, waits for
finalization, and prints the address. Each deployment gets a fresh address; update
`DEFAULT_CONFIG.contract` in `frontend/js/chain.js` when you want the deployed app to use it.

## Testing

| Suite | What it covers |
| --- | --- |
| **Direct** | 54 deterministic tests: full lifecycle, every rejection path, adjudication, injection capping, unreadable evidence, contest-source admission, exhausted evidence budgets, quantization, validator agreement, appeals, defaults, expiry, idle release, stall fallback, and payouts. |
| **Integration** | The money flows through real consensus on a fresh localnet or Studio deployment. |
| **Canonical live** | The same flows against the deployed contract, without redeploying it. |

```powershell
# Direct tests, no network
.\.venv\Scripts\python.exe -m pytest tests/direct -q

# Integration on localnet (Docker Desktop + WSL2; five validators)
genlayer up --headless --numValidators 5
.\.venv\Scripts\python.exe -m pytest tests/integration -v -s --network localnet

# Live canonical studionet instance
.\.venv\Scripts\gltest.exe tests/integration/test_canonical_onchain.py -v -s `
    --network studionet --default-wait-interval=8000 --default-wait-retries=60
```

On Studio networks, each write quotes fees through `estimate_transaction_fees_for_write`.
Methods that emit a GEN transfer (`withdraw` and `appeal`) also need `messageAllocations`:
one entry per possible recipient with a `budget` and `feeParams` encoding a child gas limit
of at least 1,000,000 and a max gas price. A quote with only `totalMessageFees` is rejected
by GenVM (`fee below_minimum`); a gas limit that is too low returns
`ExternalAllocationInvalid`. The tests and frontend build these allocations.

The live suite attaches to the canonical contract instead of deploying a fresh one. Set
`DEPOSIT_COURT_ADDRESS` to target another deployment with the same policy. It paces RPC calls
(Studio allows 30 requests/minute) and retries transient timeouts. All six views and all
fifteen writes were exercised; the time-locked happy paths are covered by the direct suite
because a live network cannot be warped. Full evidence:
[docs/LIVE_VERIFICATION.md](docs/LIVE_VERIFICATION.md).

## Deploy the frontend

The repository ships a static `vercel.json`. Import the GitHub repository into Vercel, keep
the project root at the repository root, choose **Other** if Vercel asks, and deploy. There is
no npm install and no build step.

If the project uses `frontend` as its **Root Directory**, that also works:
`frontend/vercel.json` sets the output to the folder itself. Do not also set the Output
Directory to `frontend`; that resolves to `frontend/frontend` and fails with
`STATIC_BUILD_NO_OUT_DIR`.

From a logged-in Vercel CLI:

```powershell
vercel --prod
```

Studio allows browser CORS from `https://studio.genlayer.com/api`, so no proxy is needed. The
site runs over HTTPS, which lets EIP-6963 browser wallets connect normally.

## Contract API

All amounts are integers in **atto GEN** (`1 GEN = 10^18` atto). Pass them as strings. JSON
arguments are strings containing JSON arrays.

<details>
<summary><strong>15 writes, 6 views, and JSON shapes</strong></summary>

### Writes

| Method | Who | What |
| --- | --- | --- |
| `create_lease(tenant, property_ref, standards, move_in_evidence, deposit_atto) -> str` | anyone | Opens a lease and returns its id (`L0`, `L1`, ...). The caller becomes the landlord. |
| `cancel_lease(lease_id)` | landlord | Cancels an unfunded lease. |
| `join_lease(lease_id)` **payable** | designated tenant | Funds the lease with the exact deposit. |
| `submit_checkout(lease_id, evidence, note)` | tenant | Records move-out condition and starts the 30-day claim window. |
| `file_claim(lease_id, items, evidence, note)` | landlord | Files up to 12 itemized deduction items. |
| `accept_claim(lease_id)` | tenant | Accepts the filed claim in full and settles at `final`. |
| `contest_claim(lease_id, rebuttal, evidence)` | tenant | Escalates the case to `disputed`. |
| `adjudicate(lease_id)` | anyone | Runs the nondeterministic adjudication and records the ruling. |
| `appeal(lease_id)` **payable** | landlord or tenant | Re-adjudicates once inside the 7-day window; requires exactly the appeal fee. |
| `finalize(lease_id)` | anyone | Closes a `resolved` lease after its appeal window. |
| `settle_stalled(lease_id)` | anyone | After the 60-day stall window, splits every claimed item 50/50 and finalizes a `disputed` case whose adjudication never stabilized. |
| `refund_expired(lease_id)` | tenant | Takes the full deposit when no claim was filed within 30 days. |
| `refund_idle(lease_id)` | either party | After the 365-day idle window, closes a funded lease whose tenant never recorded a checkout and returns the full deposit to the tenant. |
| `default_claim(lease_id)` | landlord | Takes the filed claim when the tenant did not respond within 14 days. |
| `withdraw(lease_id)` | both parties | Transfers the caller party payout, once. |

### Views

| View | Returns |
| --- | --- |
| `get_lease(lease_id)` | The full lease record, including evidence, claim items, ruling items, and withdrawal flags. |
| `get_lease_ids(offset, limit)` | A page of lease ids (`limit` 1..50). |
| `get_leases(offset, limit)` | A page of lease summaries. |
| `get_court_stats()` | Lease counts by status, closed count, total withdrawn, and policy constants. |
| `get_party_record(role, address)` | Cases, filed value, and payout for a landlord or tenant. |
| `get_policy()` | The immutable rules: categories, limits, windows (including `idle_window_seconds` and `stall_window_seconds`), percent step and tolerance, and fallback percent. |

### JSON shapes

```json
// evidence
[{"url": "https://example.com/move-in", "kind": "page", "label": "Move-in report"}]

// claim items
[
  {"id": "cabinet", "label": "Cracked kitchen cabinet door",
   "category": "damage", "amount_atto": "500000000000000000"},
  {"id": "rent", "label": "April rent outstanding",
   "category": "unpaid_rent", "amount_atto": "400000000000000000"}
]
```

Categories: `cleaning`, `damage`, `missing_item`, `unpaid_rent`, `utilities`, `other`.
`cleaning`, `damage`, and `missing_item` are physical and cannot survive a case where no
claim-evidence page could be read.

Expected failures revert with `[EXPECTED] ...` for a court rule or `[LLM_ERROR] ...` when the
adjudication model returned unusable output. The frontend strips the prefix and shows the
rest verbatim.

</details>

## Project layout

```text
deposit-court/
  contracts/deposit_court.py        the Intelligent Contract (v0.4 runner pin)
  tests/direct/                     deterministic tests with mocked web + LLM
  tests/integration/                consensus tests against a GenLayer network
  deploy/deploy_deposit_court.py    deployment script (localnet/studionet/testnets)
  scripts/localnet.py               localnet helper (start/stop/status/integration)
  frontend/                         static SPA built on genlayer-js
  frontend/vercel.json              Vercel config when frontend is the Root Directory
  docs/ARCHITECTURE.md              design, threat model, determinism checklist
  docs/LIVE_VERIFICATION.md         evidence from the canonical studionet run
  vercel.json                       Vercel config for a repository-root deployment
  gltest.config.yaml                network configuration for gltest
```

## Security notes

- Evidence is untrusted data. It is fenced in the prompt and scanned deterministically for
  hostile phrases; the scan can only reduce an award, never increase it.
- The model cannot invent an item, mint an award above the claim, or pay itself.
- The contract holds no approval-based allowance, so a hostile address cannot drain it.
- There is no admin override of a ruling. The deployer sets only the appeal fee.
- Payouts are pull-based and quoted with explicit `messageAllocations`, so a withdraw cannot
  be rejected for a missing child fee. GenVM has no delivery acknowledgement: if a child
  transfer were to bounce, the value returns to the contract but the paid flag is already set.
  The contract deliberately offers no blind retry, because a retry after a successful
  transfer would double-pay from the pooled balance.

The residual limitation is documented in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## License

MIT
