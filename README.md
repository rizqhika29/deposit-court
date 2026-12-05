# DepositCourt

**A small-claims court for rental security deposits, enforced by GenLayer consensus.**

A landlord opens a lease with the written deposit standard and move-in evidence. The
tenant funds the deposit. At move-out the tenant records the condition, the landlord
files an itemized deduction claim, and the tenant either accepts or contests it. When
the parties cannot agree, GenLayer validators adjudicate every claimed item against
the standard and the evidence, and the contract settles a bounded, itemized award.

No landlord can unilaterally keep a deposit, and no tenant can stonewall a justified
claim: the ruling is produced by independent validators, capped by deterministic rules
that the model cannot override, paid out through a pull model, and a bounded stall
fallback stops a permanently undecidable dispute from locking the deposit, and a funded lease
that is never checked out can be released after a long idle window.

## Why GenLayer

Deposit disputes are judgment calls over messy evidence: condition reports, photographs,
rent ledgers, a written standard, a rebuttal. No ordinary smart contract can read any of
it, and an ordinary oracle would just move the trust problem somewhere else.

DepositCourt uses the GenLayer adjudication layer for exactly that judgment:
`gl.nondet.web.render` fetches the evidence, an LLM applies an explicit rubric to it, and
independently re-running validators must agree on stable fields before the ruling is
accepted. Deterministic code then converts the ruling into money with hard caps.

## How a case moves

```
open -> active -> checkout -> claimed -> disputed -> resolved -> final
          |          |          |                     |
          |          |          |                     +-- appeal (once, bonded)
          |          |          |                     +-- settle_stalled (after stall window) --> final
          |          |          +-- accept_claim / default_claim --> final
          |          +-- refund_expired (no claim filed) --> final
          +-- refund_idle (no checkout after idle window) --> final
          +-- cancel_lease --> cancelled
```

* **open**: landlord created the lease and published the standard.
* **active**: tenant funded the exact deposit.
* **checkout**: tenant recorded move-out evidence; the landlord has 30 days to claim.
* **claimed**: landlord filed itemized items and evidence; the tenant has 14 days to respond.
* **disputed**: tenant contested; anyone may trigger `adjudicate` as often as needed.
  If no stable ruling exists 60 days after the contest, anyone may settle deterministically
  with `settle_stalled`: every claimed item is split 50/50.
* **resolved**: the ruling is stored; a party may appeal once within 7 days with a bond.
* **final**: no further appeals; each party withdraws its payout.

Missing the claim window lets the tenant take the full deposit (`refund_expired`).
Missing the response window lets the landlord take the filed claim (`default_claim`).
A disputed case that never receives a stable ruling is not locked forever: after the
60-day stall window, `settle_stalled` splits the claimed amount evenly and finalizes.
A funded lease where the tenant never records a checkout is also a dead end; after the
365-day idle window either party may call `refund_idle`, which closes the case and returns
the full deposit to the tenant. This is a one-year safety valve, not a way to end a tenancy
early: the contract has no on-chain lease term, so it cannot know when a tenancy ends.

## Project layout

```
deposit-court/
  contracts/deposit_court.py        the Intelligent Contract (v0.4 runner pin)
  tests/direct/                     deterministic tests with mocked web + LLM
  tests/integration/                consensus tests against a GenLayer network
  deploy/deploy_deposit_court.py    deployment script (localnet/studionet/testnets)
  scripts/localnet.py               localnet helper (start/stop/status/integration)
  frontend/                         static SPA built on genlayer-js
  docs/ARCHITECTURE.md              design, threat model, determinism checklist
  docs/LIVE_VERIFICATION.md         evidence from the canonical studionet run
  vercel.json                       static deployment configuration
  gltest.config.yaml                network configuration for gltest
```

## Quickstart

Requires Python 3.12+ and the `genlayer` CLI (`npm install -g genlayer`).

```powershell
git clone https://github.com/rizqhika29/deposit-court.git
cd deposit-court
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

### Direct tests (no network)

Direct mode executes the contract inside the GenVM simulator with mocked web pages
and a mocked adjudication model, so the whole state machine runs in milliseconds:

```powershell
.\.venv\Scripts\python.exe -m pytest tests/direct -q
```

### Deploy

Copy `.env.example` to `.env`, add a funded key, then:

```powershell
.\.venv\Scripts\python.exe deploy/deploy_deposit_court.py --network studionet --json
```

The script quotes the current Studio fees, deploys with `args=[appeal_fee_atto]`, waits
for finalization and prints the contract address.

A live instance is deployed on **studionet** at
`0x56a95BE5983dc099aACBD3AB06adDF71D7DbeAd6` (deploy tx
`0x5825452bced77b7de6f3c91c70adc67001c275504af5d23d451c75a674533f00`) with an appeal
fee of `1000000000000000` atto (0.001 GEN). The frontend defaults to that address, so
the deployed app works without pasting anything; each deployment gets a fresh address, so
re-run the command whenever the contract changes and update the default.

### Integration tests (consensus)

```powershell
genlayer up --headless --numValidators 5     # localnet needs Docker Desktop + WSL2
.\.venv\Scripts\python.exe -m pytest tests/integration -v -s --network localnet
```

On Studio networks use `--network studionet`. Each write quotes fees through
`estimate_transaction_fees_for_write`, because Studio charges for execution. Methods
that emit a GEN transfer (`withdraw` and `appeal`) also need `messageAllocations`:
one entry per possible recipient with a `budget` and `feeParams` encoding a child gas
limit of at least 1,000,000 and a max gas price. A quote with only `totalMessageFees`
is rejected by GenVM (`fee below_minimum`) and a gas limit that is too low returns
`ExternalAllocationInvalid`. The tests and the frontend build these allocations.

### Live on-chain tests (canonical studionet instance)

`tests/integration/test_canonical_onchain.py` attaches to the deployed canonical
contract instead of deploying a fresh one, so it proves the live instance itself:

```powershell
.\.venv\Scripts\gltest.exe tests/integration/test_canonical_onchain.py -v -s `
    --network studionet --default-wait-interval=8000 --default-wait-retries=60
```

Set `DEPOSIT_COURT_ADDRESS` to target another deployment with the same policy.
The file paces RPC calls (Studio allows 30 requests/minute) and retries transient
timeouts. Full evidence is in [docs/LIVE_VERIFICATION.md](docs/LIVE_VERIFICATION.md).
The three live flows passed against
`0x56a95BE5983dc099aACBD3AB06adDF71D7DbeAd6` with all six views and all fifteen
write methods exercised. State-changing paths cover create, fund, checkout, claim,
accept, contest, adjudicate, appeal, withdraw and cancel. Adversarial probes cover
outsiders, wrong roles, wrong deposit and bond amounts, early unlocks, duplicate
actions, unknown leases, bad pagination and oversized evidence. The time-locked
unlocks (`finalize`, `refund_expired`, `default_claim`, `settle_stalled`,
`refund_idle`) are invoked against their live guard, while their elapsed-time happy
paths are covered by the direct suite because a live network cannot be warped.

### Frontend

`frontend/` is a static SPA with no build step:

```powershell
python -m http.server 8080 --directory frontend
```

Open <http://localhost:8080>. The canonical studionet address is prefilled and the
network defaults to Studio testnet; use **Court settings** to target another deployment.
The UI covers lease creation, joining, checkout, claims, rebuttal, adjudication, appeals,
finalization and withdrawals, and shows each claimed item with its ruled percentage and
awarded amount. See [frontend/README.md](frontend/README.md) for the wallet and case-action
details.

### Deploy the frontend

The repository ships `vercel.json` for a static deployment. Import
<https://github.com/rizqhika29/deposit-court> into Vercel, keep the project root at the
repository root, choose **Other** as the framework if Vercel asks, and deploy. Vercel uses
`frontend/` as the output directory; there is no npm install and no build step.

If the project was created with **Root Directory** set to `frontend`, that layout is also
supported: `frontend/vercel.json` sets the output directory to the folder itself. Do not
set both Root Directory and Output Directory to `frontend`; that resolves to
`frontend/frontend` and fails with `STATIC_BUILD_NO_OUT_DIR`. In that case, clear the
explicit Output Directory override in **Project Settings → Build and Deployment** and redeploy.

From a logged-in Vercel CLI, the same deployment is:

```powershell
vercel --prod
```

The site runs on HTTPS, so EIP-6963 browser wallets connect normally, and the frontend
reads Studio through `https://studio.genlayer.com/api` directly (the RPC allows browser
CORS). To point the deployed app at a different court, change `DEFAULT_CONFIG.contract`
in `frontend/js/chain.js` and redeploy.

## Contract API

All amounts are integers in **atto GEN** (`1 GEN = 10^18` atto). Pass them as strings.
JSON arguments are strings containing JSON arrays.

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
| `get_lease(lease_id)` | The full lease record, including evidence, claim items, ruling items and withdrawal flags. |
| `get_lease_ids(offset, limit)` | A page of lease ids (`limit` 1..50). |
| `get_leases(offset, limit)` | A page of lease summaries. |
| `get_court_stats()` | Lease counts by status, closed count, total withdrawn, policy constants. |
| `get_party_record(role, address)` | Cases, filed value and payout for a landlord or tenant. |
| `get_policy()` | The immutable rules: categories, limits, windows (including `idle_window_seconds` and `stall_window_seconds`), percent step and tolerance, fallback percent. |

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
`cleaning`, `damage` and `missing_item` are physical and cannot survive a case where no
claim evidence page could be read.

## What consensus actually checks

The leader proposes a ruling; validators re-run the same review and must agree on:

* the evidence digest (SHA-256 over URL, kind, label, reachability, body hash);
* the prompt-injection flag;
* how many claim-evidence pages were reachable;
* the exact list and order of item ids;
* every verdict (`NONE`, `PARTIAL`, `FULL`);
* every percentage within ±10 points.

Prose and money are never compared, and validators never compare the model's reasoning
text: only the stable fields above are consensus-bound. Money is computed from the agreed
percentages by integer arithmetic, so `award_total + refund == deposit` holds by
construction.

Evidence is added in stages — move-in at lease creation, move-out at checkout, claim
evidence with the claim, and contest evidence with the rebuttal. Every stage is included
in the digest and in the prompt, so a party may introduce new URLs after funding; the
validator pass fetches all of them contract-side. An appeal re-runs the same review from
those stored sources and never reads the earlier ruling's prose.

## Deterministic guarantees

* The model only returns percentages per claimed item, in 5% steps, never amounts.
* An unknown or duplicated id is 0%; a missing id is 0%.
* A prompt-injection signal caps every item at 50%.
* If no claim-evidence page can be read, physical items are forced to 0%.
* If adjudication never stabilizes, `settle_stalled` finalizes 60 days after the contest
  with a deterministic 50/50 split of every claimed item, so funds cannot be locked forever.
* A funded lease that never records a checkout is closed after 365 idle days by either
  party, returning the full deposit to the tenant (no claim could exist without a checkout).
* The total award can never exceed the filed claim or the deposit.
* Only the recorded landlord or tenant can act on their side of a case.
* Windows are enforced from the transaction timestamp, so every validator agrees.
* Appeal bonds are refunded only when the appeal moves the award by at least 1% of the
  deposit in the appellant favour; otherwise the bond goes to the other party.
* Settlement never transfers on its own: it credits balances, and each party pulls.

## Error handling

Expected failures revert with a prefixed message:

* `[EXPECTED] ...` for a court rule (invalid input, wrong party, closed window).
* `[LLM_ERROR] ...` when the adjudication model returned unusable output.

The frontend strips the prefix and shows the rest verbatim.

## Testing

```powershell
.\.venv\Scripts\python.exe -m pytest tests/direct -q            # 50 deterministic tests
.\.venv\Scripts\python.exe -m pytest tests/integration -v -s --network localnet
.\.venv\Scripts\gltest.exe tests/integration/test_canonical_onchain.py -v -s --network studionet
```

The direct suite covers the full lifecycle, every rejection path, the adjudication
happy path, injection capping, unreadable evidence, quantization, validator agreement
(including a ±10-point boundary), appeals, defaults, expiry, the idle safety valve, stall fallback and payouts. The integration suite repeats
the money flows through real consensus on a fresh Studio deployment, and the live
suite repeats them against the canonical deployment without redeploying.

## Security notes

* Evidence is untrusted data. It is fenced in the prompt and scanned deterministically
  for hostile phrases; the scan can only reduce an award, never increase it.
* The model can never invent an item, mint an award above the claim, or pay itself.
* The contract holds no approval-based allowance, so a hostile address cannot drain it.
* There is no admin override of a ruling. The deployer sets only the appeal fee.
* Payouts are pull-based and quoted with explicit `messageAllocations`, so a withdraw
  cannot be rejected for a missing child fee. GenVM has no delivery acknowledgement:
  if a child transfer were to bounce, the value returns to the contract but the paid flag
  is already set. The contract deliberately offers no blind retry, because a retry after a
  successful transfer would double-pay from the pooled balance. This is the residual
  limitation documented in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

More detail, including the threat model table, is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## License

MIT.