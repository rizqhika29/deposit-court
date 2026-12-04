/* Landing page: what DepositCourt is and how a case moves. */

import { el, scrollToId } from '../ui.js';
import { formatGen } from '../store.js';

function seal() {
  return el('div', { class: 'seal' }, el('div', { class: 'seal-inner' }, [
    el('div', { class: 'seal-kicker' }, 'GenLayer adjudication'),
    el('div', { class: 'seal-title' }, 'Deposit Court'),
    el('div', { class: 'seal-rule' }),
    el('p', null, 'Itemized claims. Evidence-bound rulings. Pull-model payouts.')
  ]));
}

function step(number, title, body) {
  return el('div', { class: 'land-card' }, [
    el('div', { class: 'step' }, 'STEP ' + number),
    el('h3', null, title),
    el('p', null, body)
  ]);
}

function feature(tag, title, body) {
  return el('div', { class: 'feature' }, [
    el('div', { class: 'tag' }, tag),
    el('h3', null, title),
    el('p', null, body)
  ]);
}

export function renderLanding(ctx) {
  const stats = ctx.stats || null;
  const policy = ctx.policy || null;
  const leaseCount = stats ? Number(stats.lease_count || 0) : null;
  const closed = stats ? Number(stats.closed_count || 0) : null;
  const withdrawn = stats ? formatGen(stats.withdrawn_total_atto || '0', { places: 1 }) : '—';
  const fee = policy ? formatGen(policy.appeal_fee_atto || '0', { places: 3 }) : '—';

  const strip = el('div', { class: 'stats-strip' }, [
    el('div', { class: 'stat' }, [
      el('div', { class: 'stat-num' }, leaseCount == null ? '—' : String(leaseCount)),
      el('div', { class: 'stat-label' }, 'Cases on this court')
    ]),
    el('div', { class: 'stat' }, [
      el('div', { class: 'stat-num' }, closed == null ? '—' : String(closed)),
      el('div', { class: 'stat-label' }, 'Closed cases')
    ]),
    el('div', { class: 'stat' }, [
      el('div', { class: 'stat-num' }, withdrawn),
      el('div', { class: 'stat-label' }, 'Deposits settled')
    ]),
    el('div', { class: 'stat' }, [
      el('div', { class: 'stat-num' }, fee),
      el('div', { class: 'stat-label' }, 'Appeal bond')
    ])
  ]);

  const hero = el('section', { class: 'hero' }, el('div', { class: 'hero-grid' }, [
    el('div', null, [
      el('div', { class: 'eyebrow' }, 'A small-claims court on GenLayer'),
      el('h1', null, ['Deposits should not be decided by ', el('em', null, 'the party holding them'), '.']),
      el('p', { class: 'lead' }, [
        'Landlords publish the deposit standard and the move-in evidence. Tenants fund the deposit. ',
        'At move-out both sides record evidence, the landlord files itemized deductions, and if the ',
        'parties disagree, independent GenLayer validators rule on every item before any money moves.'
      ]),
      el('div', { class: 'btn-row' }, [
        el('button', { class: 'btn btn-primary', type: 'button', onClick: function () { ctx.navigate('#/court'); } }, 'Open the court'),
        el('button', { class: 'btn btn-ghost', type: 'button', onClick: function () { scrollToId('how'); } }, 'How a case works')
      ])
    ]),
    seal()
  ]));

  const steps = el('section', { class: 'section', id: 'how' }, [
    el('div', { class: 'section-title' }, [
      el('div', null, [
        el('div', { class: 'eyebrow' }, 'The case'),
        el('h2', null, 'Three written moments, then a ruling')
      ]),
      el('p', null, 'Every step is on-chain and time-boxed. Silence has a defined outcome, so no side can stall the deposit forever.')
    ]),
    el('div', { class: 'land-cards' }, [
      step('01', 'The lease opens with a standard', 'The landlord publishes a written standard, a property reference, the tenant address and move-in evidence. The tenant funds the exact deposit to activate the case.'),
      step('02', 'Move-out becomes evidence', 'The tenant records the condition with photos or reports. The landlord then has 30 days to file itemized deductions with readable evidence; if none is filed, the tenant takes the deposit back.'),
      step('03', 'Validators rule, item by item', 'On contest, GenLayer validators fetch both dossiers, apply the rubric and return a bounded percentage per item. Deterministic code turns percentages into money, and the parties withdraw.')
    ])
  ]);

  const features = el('section', { class: 'section' }, [
    el('div', { class: 'section-title' }, [
      el('div', null, [
        el('div', { class: 'eyebrow' }, 'Why it holds'),
        el('h2', null, 'The model advises. The contract decides.')
      ]),
      el('p', null, 'The LLM never writes an amount and never touches a balance. Percentages are clamped, quantized and capped by rules that run deterministically on every validator.')
    ]),
    el('div', { class: 'feature-row' }, [
      feature('BOUNDED', 'Percentages, not bills', 'The model returns a 0-100 responsibility share per claimed item in 5% steps. Amounts are computed by integer arithmetic and can never exceed the claim or the deposit.'),
      feature('BURDEN OF PROOF', 'Claimant must produce evidence', 'Physical deductions need a readable source. If no claim page can be fetched, cleaning, damage and missing-item claims collapse to zero automatically.'),
      feature('ADVERSARIAL', 'Injection cannot seize the deposit', 'Evidence is fenced as untrusted data and scanned for hostile phrases. A hit caps every item at 50% so a poisoned page can only shrink an award.'),
      feature('CONSENSUS', 'Validators re-run, not echo', 'Each validator fetches the evidence and re-asks the rubric. Consensus compares the digest, verdicts and percentages within a tolerance; prose is never compared.'),
      feature('APPEAL', 'One bonded second look', 'Either party may appeal once within seven days by posting the bond. A material correction refunds the bond; an immaterial one pays the other side.'),
      feature('NO CUSTODY', 'Pull payments only', 'Settlement credits each party and money leaves only on an explicit withdraw. A failed transfer cannot strand the deposit or block the case.')
    ])
  ]);

  const closing = el('section', { class: 'section' }, el('div', { class: 'card', style: 'padding:32px' }, [
    el('div', { class: 'hero-grid', style: 'gap:28px' }, [
      el('div', null, [
        el('div', { class: 'eyebrow' }, 'Start a case'),
        el('h2', null, 'Open a lease, or join one with its case id.'),
        el('p', { class: 'muted', style: 'margin-top:10px' }, 'The court dashboard reads every case from the contract. Connect a wallet to fund, claim, contest, appeal or withdraw.')
      ]),
      el('div', { class: 'btn-row', style: 'justify-content:flex-start' }, [
        el('button', { class: 'btn btn-primary', type: 'button', onClick: function () { ctx.navigate('#/court'); } }, 'Go to the court'),
        el('button', { class: 'btn btn-ghost', type: 'button', onClick: function () { scrollToId('how'); } }, 'Read the process')
      ])
    ])
  ]));

  return el('div', { class: 'wrap' }, [hero, strip, steps, features, closing]);
}
