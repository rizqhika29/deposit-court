# DepositCourt frontend

A static single-page app for the DepositCourt contract. There is no build step: the browser fetches
`genlayer-js` from esm.sh through an import map, so the folder can be served by any static file server.

## Run it

```powershell
# from the repository root
python -m http.server 8080 --directory frontend
# open http://localhost:8080/
```

Any other static server works too (for example `npx serve frontend`). Opening `index.html` from
the filesystem mostly works, but a local server is recommended so module imports and clipboard
access behave normally.

## Deploy

The repository root contains `vercel.json`, which publishes this folder as a static site with
no build step. Import the GitHub repository into Vercel and deploy with the project root at the
repository root; see the root [README](../README.md#deploy-the-frontend). This folder also
has its own `vercel.json` for the case where Vercel uses `frontend` as the project Root
Directory. The app is a hash router, so no rewrite rules are needed.

## Configure the court

1. Connect an EIP-1193 wallet (MetaMask, Rabby, ...).
2. Open **Court settings** and pick the network the contract lives on: `Studio testnet` (studionet)
   or `Localnet`.
3. The canonical studionet instance is prefilled (`0x56a95BE5983dc099aACBD3AB06adDF71D7DbeAd6`);
   replace it with any other deployed DepositCourt address (`0x` + 40 hex characters) and save.

Both values are stored in `localStorage` under `depositcourt.config.v1`; nothing is sent to a
backend.

### Wallets

The app discovers browser wallets through **EIP-6963**: each installed wallet announces its own
provider, and the connection dialog lists them so you choose which one signs. It never silently
picks one wallet over another when more than one is installed. A remembered wallet reconnects
silently with `eth_accounts` (no prompt); a fresh connection always calls
`eth_requestAccounts`. Connect clicks share one in-flight promise and the provider listener is
attached once, so two wallets cannot race for the same session. Writes switch the wallet to the
selected GenLayer network (adding studionet 61999 through `wallet_addEthereumChain` when the
wallet does not know it) before quoting fees. Without an address the app runs in a read-only demo mode that explains how to connect a
court. Sending a transaction always uses the connected wallet on the selected chain; the fee quote
comes from `estimateTransactionFeesForWrite`.

## What the app does

- **Overview** (`#/`): what a case is, the three written moments, the consensus and money rules,
  and live court stats when a contract is configured.
- **Docket** (`#/court`): every lease read from `get_leases`, filterable by status and searchable by
  case id, property or address. Includes the create-lease form (landlord) and the lookup + fund flow
  for a tenant, plus the connected wallet's landlord and tenant records.
- **Case** (`#/lease/<id>`): the full record - written standard, move-in and move-out evidence, the
  itemized deduction claim, the tenant's contest, and the per-item ruling with percentages, bases and
  flags. The right column shows the pending deadline, the money that is credited but not yet
  withdrawn, and the actions available to the connected party.

### Case actions by status

| Status | Landlord | Tenant | Anyone |
| --- | --- | --- | --- |
| `open` | cancel | fund the exact deposit | - |
| `active` | close an idle lease after the idle window | record move-out evidence; close an idle lease after the idle window | - |
| `checkout` | file itemized claim (inside window) | take the refund after the window | - |
| `claimed` | - | accept or contest the claim | enforce by default after the window |
| `disputed` | - | - | request the ruling; settle at the 50/50 fallback after the stall window |
| `resolved` | appeal (bond), finalize after window | appeal (bond), finalize after window | finalize after window |
| `final` | withdraw award | withdraw refund | - |

A funded lease where no checkout is ever recorded can be closed after the 365-day idle window
with `refund_idle`; the full deposit returns to the tenant. It is a safety valve for an
abandoned case, not a way to end a tenancy early, and it needs no model call.

Amounts are displayed from on-chain `atto` strings with integer math; input amounts are converted
with the same 18-decimal rule the contract enforces. Every form validates locally for a readable
error, but the contract remains the source of truth.

## Layout

```
frontend/
  index.html          shell, import map, top bar, modal and toast mounts
  favicon.svg         brass seal mark
  css/base.css        tokens, reset, buttons, forms, cards, tables, modal, toast
  css/app.css         shell, landing, docket and case layouts
  js/app.js           hash router, wallet chip, court settings modal, landing stats
  js/chain.js         genlayer-js clients, reads, writes, fee quoting, error normalisation
  js/rpc.js           read cache and rate-limit gate
  js/store.js         formatting, parsing and display metadata
  js/ui.js            DOM helpers, badges, modals, toasts
  js/forms.js         evidence and claim-item editors
  js/pages/landing.js overview page
  js/pages/dashboard.js docket page
  js/pages/lease.js   single case page
```

## Notes

- Reads are cached briefly and pass through a small rate-limit gate; a write clears the cache.
- `withdraw` (payout) and `appeal` (bond) emit an external GEN transfer, so their fee quote
  carries `totalMessageFees` plus one `messageAllocations` entry per possible recipient
  (0.01 GEN budget, 1,000,000 child gas limit, 1 gwei max price). GenVM rejects a quote with
  no allocation (`fee below_minimum`) or with a child gas limit that is too low
  (`ExternalAllocationInvalid`); ordinary writes skip both fields. The appeal action adds the
  counterparty as a second possible recipient because the bond can go either way.
- The UI never derives an award locally. Percentages shown are the values returned by the contract;
  validator agreement allows at most a 10-point spread per item.
- An `active` case shows its idle deadline. After it closes, either party may call `refund_idle`;
  the full deposit is credited to the tenant and the case goes to `final`.
- The palette, type and surfaces are deliberately a paper court record: parchment, pine, oxblood,
  antique brass, Fraunces display, Inter body and IBM Plex Mono for on-chain data. States are
  stamp-like badges rather than generic neon pills.
- A `disputed` case shows the stall deadline. `settle_stalled` becomes available to anyone once
  that deadline passes and splits every claimed item 50/50, so a case that never stabilizes cannot
  lock the deposit forever.
- Evidence links open in a new tab with `rel="noopener noreferrer"`; the app never renders
  evidence HTML, only text.
- Error text is unwrapped from the contract's `[EXPECTED]` and `[LLM_ERROR]` prefixes so the UI
  shows the actionable message instead of the raw trace.
