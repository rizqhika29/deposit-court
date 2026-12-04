/* Single case view: lease record, evidence, claim, ruling and actions. */

import { connectWallet, getAccount, hasContract, isConnected, normalizeError, readContract, writeContract } from '../chain.js';
import { claimItemsEditor, evidenceEditor, formField } from '../forms.js';
import { busy, confirmDialog, copyText, el, emptyState, flagChips, link, spinner, statusBadge, toast, toastError, verdictBadge } from '../ui.js';
import { categoryLabel, formatDate, formatGen, formatTs, myRole, relativeTime, shortAddress } from '../store.js';

const ZERO = '0x0000000000000000000000000000000000000000';

function evidenceEntries(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw) {
    try { const parsed = JSON.parse(raw); return Array.isArray(parsed) ? parsed : []; } catch (err) { return []; }
  }
  return [];
}

function evidenceItems(raw) {
  const entries = evidenceEntries(raw);
  if (!entries.length) return el('div', { class: 'faint small' }, 'No evidence recorded.');
  return el('ul', { class: 'ev-list' }, entries.map(function (entry) {
    const url = String(entry.url || '');
    const label = String(entry.label || url);
    return el('li', null, [
      el('span', { class: 'ev-kind' }, entry.kind === 'image' ? 'img' : 'page'),
      el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', title: url }, label)
    ]);
  }));
}

function claimItems(raw) {
  return evidenceEntries(raw);
}

function sumItems(items) {
  return items.reduce(function (total, item) {
    try { return total + BigInt(String(item.amount_atto || '0')); } catch (err) { return total; }
  }, 0n);
}

function money(label, value) {
  return el('div', { class: 'money-cell' }, [
    el('small', null, label),
    el('strong', { class: 'mono' }, formatGen(value || '0', { places: 3 }))
  ]);
}

function deadlineRow(name, ts, now) {
  const rel = relativeTime(ts, now);
  return el('div', { class: 'deadline ' + rel.state }, [
    el('span', { class: 'dl-name' }, name),
    el('span', { class: 'dl-value' }, rel.text || '\u2014')
  ]);
}

function timelineRow(label, when, note, done) {
  return el('li', { class: done ? 'done' : '' }, [
    el('div', { class: 't-label' }, label),
    el('div', { class: 't-when' }, when ? formatDate(when) : 'pending'),
    note ? el('div', { class: 't-note' }, note) : null
  ]);
}

export function renderLease(ctx, leaseId) {
  const state = {
    loading: true,
    error: '',
    errorDetail: '',
    lease: null,
    policy: null,
    noticing: '',
    form: null
  };

  const root = el('div', { class: 'wrap page' }, spinner('Reading case ' + leaseId + '...'));

  function runWrite(button, label, action) {
    busy(button, true, label);
    return Promise.resolve()
      .then(action)
      .then(function (result) {
        toast('Confirmed on GenLayer.', 'ok');
        return load();
      })
      .catch(function (err) { toastError(err); })
      .finally(function () { busy(button, false); });
  }

  async function fund(button, lease) {
    await runWrite(button, 'Funding...', function () {
      return writeContract('join_lease', [lease.id], lease.deposit_atto);
    });
  }

  async function load() {
    if (!hasContract()) {
      state.loading = false;
      state.error = 'Set the DepositCourt contract address in Court settings first.';
      paint();
      return;
    }
    state.loading = true;
    paint();
    try {
      const results = await Promise.all([
        readContract('get_lease', [leaseId]),
        readContract('get_policy', [])
      ]);
      state.lease = results[0];
      state.policy = results[1];
      state.error = '';
      state.errorDetail = '';
    } catch (err) {
      const raw = err && err.message ? err.message : String(err);
      if (/execution failed|Missing or invalid parameters|Invalid params/i.test(raw)) {
        state.error = 'Case ' + leaseId + ' could not be read from this court. It may not be opened yet, or the contract address and network in Court settings may point somewhere else.';
        state.errorDetail = normalizeError(err);
      } else {
        state.error = normalizeError(err);
        state.errorDetail = '';
      }
    }
    state.loading = false;
    paint();
  }

  function paint() {
    root.replaceChildren();
    if (!hasContract()) {
      root.appendChild(el('div', { class: 'notice warn' }, [
        el('strong', null, 'No contract configured. '),
        'Open Court settings in the top bar to paste the DepositCourt address.',
        el('div', { class: 'row-actions' }, [
          el('span', null, ''),
          el('button', { class: 'btn btn-sm', type: 'button', onClick: function () { ctx.openSettings(); } }, 'Court settings')
        ])
      ]));
      return;
    }
    if (state.loading) { root.appendChild(spinner('Reading case ' + leaseId + '...')); return; }
    if (state.error) {
      root.appendChild(el('div', { class: 'notice danger' }, [
        el('div', null, state.error),
        state.errorDetail ? el('div', { class: 'mono faint small', style: 'margin-top:8px;word-break:break-word' }, state.errorDetail) : null
      ]));
      root.appendChild(el('div', { class: 'row-actions' }, [
        link('#/court', 'Back to the docket', { class: 'btn btn-sm btn-ghost' }),
        el('button', { class: 'btn btn-sm', type: 'button', onClick: load }, 'Retry')
      ]));
      return;
    }
    const lease = state.lease;
    if (!lease) return;
    const role = myRole(lease, getAccount());
    const now = Number(lease.now_ts || Math.floor(Date.now() / 1000));
    const items = claimItems(lease.claim_items);
    const ruling = claimItems(lease.ruling_items);
    const flags = Array.isArray(lease.ruling_flags) ? lease.ruling_flags : [];

    root.appendChild(el('div', { class: 'crumbs' }, [
      link('#/', 'Home'), el('span', null, '/'), link('#/court', 'Docket'), el('span', null, '/'), el('span', { class: 'mono' }, lease.id)
    ]));

    const actions = el('div', { class: 'btn-row' }, [
      el('button', { class: 'btn btn-sm btn-ghost', type: 'button', onClick: function () { copyText(lease.id, 'Case id copied.'); } }, 'Copy case id'),
      el('button', { class: 'btn btn-sm btn-ghost', type: 'button', onClick: load }, 'Refresh')
    ]);

    root.appendChild(el('div', { class: 'lease-head' }, [
      el('div', null, [
        el('div', { class: 'eyebrow' }, 'Case ' + lease.id + (role ? ' \u00b7 you are ' + role : '')),
        el('h1', null, lease.property_ref || 'Untitled property'),
        el('div', { class: 'lease-sub' }, [statusBadge(lease.status), ' ', el('span', { class: 'faint small' }, 'Landlord ' + shortAddress(lease.landlord) + ' \u00b7 Tenant ' + shortAddress(lease.tenant))])
      ]),
      actions
    ]));

    root.appendChild(el('div', { class: 'money-bar' }, [
      money('Deposit', lease.deposit_atto),
      money('Claim total', lease.claim_total_atto),
      money(lease.status === 'resolved' || lease.status === 'final' ? 'Award to landlord' : 'Award (not yet)', lease.award_total_atto)
    ]));

    root.appendChild(el('div', { class: 'detail-grid' }, [
      el('div', { class: 'stack' }, [leaseCard(lease, null), moveOutCard(lease, null), claimCard(lease, items, null), rulingCard(lease, ruling, flags, null)]),
      el('div', { class: 'stack' }, [actionsCard(lease, role), deadlinesCard(lease, now), moneyCard(lease, role), policyCard(lease, state.policy), timelineCard(lease)])
    ]));

    if (state.noticing) root.appendChild(el('div', { class: 'toast-stack' }, el('div', { class: 'toast' }, state.noticing)));
  }

function kv(label, value) {
  return el('div', { class: 'kv-row' }, [el('dt', null, label), el('dd', null, value)]);
}

function mono(value) {
  return el('span', { class: 'mono' }, value == null || value === '' ? '\u2014' : String(value));
}

function leaseCard(lease, ops) {
  return el('div', { class: 'card' }, [
    el('div', { class: 'card-head' }, el('div', null, [
      el('div', { class: 'card-title' }, 'The lease'),
      el('div', { class: 'card-sub' }, 'The written standard and move-in record were filed before the tenant funded anything.')
    ])),
    el('dl', { class: 'kv' }, [
      kv('Landlord', mono(lease.landlord)),
      kv('Tenant', mono(lease.tenant)),
      kv('Deposit', mono(formatGen(lease.deposit_atto, { places: 3 }))),
      kv('Created', formatDate(lease.created_at)),
      kv('Funded', lease.funded_at ? formatDate(lease.funded_at) : 'not yet')
    ]),
    el('div', { class: 'doc-block', style: 'margin-top:14px' }, [
      el('h4', null, 'Written deposit standard'),
      el('p', null, lease.standards)
    ]),
    el('div', { class: 'doc-block' }, [
      el('h4', null, 'Move-in evidence'),
      evidenceItems(lease.move_in_evidence)
    ]),
    ops
  ]);
}

function moveOutCard(lease, ops) {
  const done = Boolean(lease.checkout_at) && evidenceEntries(lease.move_out_evidence).length > 0;
  return el('div', { class: 'card' }, [
    el('div', { class: 'card-head' }, el('div', null, [
      el('div', { class: 'card-title' }, 'Move-out'),
      el('div', { class: 'card-sub' }, done ? 'Recorded ' + formatDate(lease.checkout_at) : 'The tenant records the condition of the property at handback.')
    ])),
    done
      ? el('div', null, [
          el('div', { class: 'doc-block' }, [el('h4', null, 'Move-out evidence'), evidenceItems(lease.move_out_evidence)]),
          lease.checkout_note ? el('div', { class: 'doc-block' }, [el('h4', null, 'Note'), el('p', null, lease.checkout_note)]) : null
        ])
      : el('div', { class: 'faint small' }, lease.status === 'open' ? 'Waiting for the tenant to fund the deposit first.' : 'No move-out record yet.'),
    ops
  ]);
}

function claimCard(lease, items, ops) {
  const total = sumItems(items);
  const hasClaim = items.length > 0;
  return el('div', { class: 'card' }, [
    el('div', { class: 'card-head' }, el('div', null, [
      el('div', { class: 'card-title' }, 'Deduction claim'),
      el('div', { class: 'card-sub' }, hasClaim ? 'Filed ' + formatDate(lease.claim_at) : 'The landlord files itemized deductions inside the claim window.')
    ])),
    hasClaim
      ? el('div', null, [
          el('div', { class: 'table-wrap' }, el('table', null, [
            el('thead', null, el('tr', null, [
              el('th', null, 'Item'), el('th', null, 'Category'), el('th', { class: 'num' }, 'Amount')
            ])),
            el('tbody', null, items.map(function (item) {
              return el('tr', null, [
                el('td', null, [el('div', null, item.label), el('div', { class: 'faint small mono' }, item.id)]),
                el('td', null, categoryLabel(item.category)),
                el('td', { class: 'num mono' }, formatGen(item.amount_atto, { places: 3 }))
              ]);
            }))
          ])),
          el('div', { class: 'row-actions', style: 'margin-top:6px' }, [
            el('span', { class: 'faint small' }, 'Claimed across ' + items.length + ' item' + (items.length === 1 ? '' : 's')),
            el('strong', { class: 'mono' }, formatGen(total, { places: 3 }))
          ]),
          lease.claim_note ? el('div', { class: 'doc-block' }, [el('h4', null, 'Note'), el('p', null, lease.claim_note)]) : null,
          el('div', { class: 'doc-block' }, [el('h4', null, 'Claim evidence'), evidenceItems(lease.claim_evidence)]),
          String(lease.rebuttal || '').length > 0
            ? el('div', { class: 'doc-block', style: 'border-color:rgba(255,148,148,0.35)' }, [
                el('h4', null, 'Tenant contest \u00b7 ' + formatDate(lease.contested_at)),
                el('p', null, lease.rebuttal),
                el('h4', { style: 'margin-top:12px' }, 'Contest evidence'),
                evidenceItems(lease.contest_evidence)
              ])
            : null
        ])
      : el('div', { class: 'faint small' }, 'No claim has been filed.'),
    ops
  ]);
}

function rulingCard(lease, rulings, flags, ops) {
  const decided = rulings.length > 0;
  return el('div', { class: 'card' }, [
    el('div', { class: 'card-head' }, el('div', null, [
      el('div', { class: 'card-title' }, 'Ruling'),
      el('div', { class: 'card-sub' }, decided ? 'Decided ' + formatDate(lease.resolved_at) : 'GenLayer validators decide disputed cases, item by item.')
    ])),
    decided
      ? el('div', null, [
          flags.length ? flagChips(flags) : null,
          el('div', { class: 'doc-block', style: 'margin-top:10px' }, [
            el('h4', null, 'Summary'),
            el('p', null, lease.ruling_summary)
          ]),
          el('div', { style: 'margin-top:12px' }, rulings.map(function (item) {
            const percent = Number(item.percent || 0);
            return el('div', { class: 'ruling-item' }, [
              el('div', { class: 'ruling-item-top' }, [
                el('div', null, [el('div', { class: 'ri-label' }, item.label || item.id), el('div', { class: 'ri-id' }, item.id + ' \u00b7 ' + categoryLabel(item.category))]),
                el('div', { style: 'text-align:right' }, [el('div', { class: 'percent-mark' }, percent + '%'), verdictBadge(item.verdict)])
              ]),
              el('div', { class: 'bar', style: 'margin-top:10px' }, el('span', { style: 'width:' + percent + '%' })),
              el('p', { class: 'ri-basis' }, item.basis),
              el('div', { class: 'ruling-meta' }, [
                el('span', { class: 'chip' }, 'claim ' + formatGen(item.amount_atto, { places: 3 })),
                el('span', { class: 'chip ok' }, 'award ' + formatGen(item.award_atto, { places: 3 }))
              ])
            ]);
          })),
          lease.appealed
            ? el('div', { class: 'notice info', style: 'margin-top:12px' }, [
                el('strong', null, 'This award came from an appeal. '),
                'The first ruling was ' + formatGen(lease.appeal_previous_award_atto, { places: 3 }) + ', the appeal changed it to ' + formatGen(lease.appeal_new_award_atto, { places: 3 }) + '. The appeal bond was ' + String(lease.appeal_fee_outcome || 'settled') + '.'
              ])
            : null
        ])
      : el('div', { class: 'faint small' }, lease.status === 'disputed' ? 'The case is ready for adjudication. Any wallet can trigger the ruling.' : 'No ruling yet.'),
    ops
  ]);
}

  function smallButton(label, onClick, primary) {
    const button = el('button', { class: 'btn ' + (primary ? 'btn-primary' : 'btn-ghost') + ' btn-sm btn-block', type: 'button' }, label);
    button.addEventListener('click', onClick);
    return button;
  }

  function cancelRow() {
    return el('div', { class: 'row-actions' }, [
      el('span', null, ''),
      el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: function () { state.form = null; paint(); } }, 'Cancel')
    ]);
  }

  function confirmRun(button, label, message, action) {
    confirmDialog({ title: label, body: message, confirmLabel: label, danger: /withdraw|cancel|accept/i.test(label) }).then(function (ok) {
      if (ok) runWrite(button, label + '...', action);
    });
  }

  function checkoutForm(lease) {
    const editor = evidenceEditor(null);
    const note = el('textarea', { rows: '3', placeholder: 'Optionally describe the handback, the walkthrough, or anything missing from the photos.' });
    const submit = el('button', { class: 'btn btn-primary btn-sm', type: 'button' }, 'Record move-out');
    submit.addEventListener('click', function () {
      let args;
      try { args = [lease.id, editor.read(), note.value.trim()]; } catch (err) { toastError(err); return; }
      runWrite(submit, 'Recording...', function () { return writeContract('submit_checkout', args); });
    });
    return el('div', { class: 'doc-block' }, [
      el('h4', null, 'Move-out evidence'),
      formField('Evidence', editor.node, 'Dated photos, a walkthrough report, a signed handback note. Up to 5 sources.'),
      formField('Note (optional)', note),
      el('div', { class: 'row-actions' }, [
        el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: function () { state.form = null; paint(); } }, 'Cancel'),
        submit
      ])
    ]);
  }

  function claimForm(lease) {
    const items = claimItemsEditor(null);
    const editor = evidenceEditor(null);
    const note = el('textarea', { rows: '3', placeholder: 'Optionally explain the deductions and what the evidence shows.' });
    const submit = el('button', { class: 'btn btn-primary btn-sm', type: 'button' }, 'File claim');
    submit.addEventListener('click', function () {
      let args;
      try { args = [lease.id, items.read({ depositAtto: lease.deposit_atto }), editor.read(), note.value.trim()]; } catch (err) { toastError(err); return; }
      runWrite(submit, 'Filing...', function () { return writeContract('file_claim', args); });
    });
    return el('div', { class: 'doc-block' }, [
      el('h4', null, 'Deduction items'),
      items.node,
      formField('Claim evidence', editor.node, 'Receipts, quotes, dated photos, the checkout inspection. Up to 5 sources.'),
      formField('Note (optional)', note),
      el('div', { class: 'row-actions' }, [
        el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: function () { state.form = null; paint(); } }, 'Cancel'),
        submit
      ])
    ]);
  }

  function contestForm(lease) {
    const rebuttal = el('textarea', { rows: '4', placeholder: 'Explain what the claim gets wrong: what was pre-existing, what is normal wear, what the evidence actually shows.' });
    const editor = evidenceEditor(null);
    const submit = el('button', { class: 'btn btn-primary btn-sm', type: 'button' }, 'Contest claim');
    submit.addEventListener('click', function () {
      let args;
      try {
        const text = rebuttal.value.replace(/\s+/g, ' ').trim();
        if (text.length < 20) throw new Error('The rebuttal needs at least 20 characters.');
        args = [lease.id, text, editor.read()];
      } catch (err) { toastError(err); return; }
      runWrite(submit, 'Contesting...', function () { return writeContract('contest_claim', args); });
    });
    return el('div', { class: 'doc-block' }, [
      el('h4', null, 'Your rebuttal'),
      formField('Rebuttal', rebuttal, 'At least 20 characters. Add evidence below if you have it.'),
      formField('Contest evidence', editor.node),
      el('div', { class: 'row-actions' }, [
        el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: function () { state.form = null; paint(); } }, 'Cancel'),
        submit
      ])
    ]);
  }

  function actionsCard(lease, role) {
    const now = Number(lease.now_ts || Math.floor(Date.now() / 1000));
    const status = lease.status;
    const children = [];
    const deposit = formatGen(lease.deposit_atto, { places: 3 });

    if (!isConnected()) {
      children.push(el('p', { class: 'muted small' }, 'Connect the wallet that is party to this lease to act on it.'));
      children.push(smallButton('Connect wallet', function () { connectWallet().catch(toastError); }, true));
    } else if (!role) {
      children.push(el('div', { class: 'notice' }, 'You are not a party to this lease. You can still trigger adjudication when the case is disputed.'));
    }

    if (status === 'open') {
      if (role === 'tenant') {
        children.push(smallButton('Fund ' + deposit, function (event) { runWrite(event.currentTarget, 'Funding...', function () { return writeContract('join_lease', [lease.id], lease.deposit_atto); }); }, true));
      }
      if (role === 'landlord') {
        children.push(smallButton('Cancel lease', function (event) {
          confirmRun(event.currentTarget, 'Cancel lease', 'Cancelling closes the case before any deposit is funded. This cannot be undone.', function () { return writeContract('cancel_lease', [lease.id]); });
        }));
      }
    }

    if (status === 'active' && role === 'tenant') {
      children.push(smallButton(state.form === 'checkout' ? 'Hide move-out form' : 'Record move-out', function () { state.form = state.form === 'checkout' ? null : 'checkout'; paint(); }, state.form !== 'checkout'));
    }

    if (status === 'active') {
      const idleBy = Number((lease.deadlines && lease.deadlines.idle_by) || 0);
      if (idleBy > 0) {
        children.push(el('p', { class: 'muted small' }, now > idleBy
          ? 'No checkout was recorded inside the idle window. Either party can close the lease and return the full deposit to the tenant; this is a safety valve, not a tenancy termination.'
          : 'If no checkout is recorded by ' + formatTs(idleBy) + ', either party may close the lease and return the full deposit to the tenant. This is a last-resort release for a funded lease that was left untouched.'));
        if (now > idleBy && role) {
          children.push(smallButton('Close the idle lease', function (event) {
            confirmRun(event.currentTarget, 'Close the idle lease', 'A year passed without a move-out record. The lease is closed and the full deposit returns to the tenant. This does not terminate a tenancy and cannot be undone.', function () { return writeContract('refund_idle', [lease.id]); });
          }, true));
        }
      }
    }

    if (status === 'checkout') {
      const claimBy = Number((lease.deadlines && lease.deadlines.claim_by) || 0);
      if (role === 'landlord' && (claimBy === 0 || now <= claimBy)) {
        children.push(smallButton(state.form === 'claim' ? 'Hide claim form' : 'File a deduction claim', function () { state.form = state.form === 'claim' ? null : 'claim'; paint(); }, state.form !== 'claim'));
      }
      if (role === 'tenant' && claimBy > 0) {
        children.push(el('p', { class: 'muted small' }, relativeTime(claimBy, now).state === 'expired'
          ? 'The claim window has closed. No claim was filed, so you can take the full deposit back.'
          : 'The landlord has until ' + formatTs(claimBy) + ' to file a claim.'));
        if (now > claimBy) {
          children.push(smallButton('Take the full refund', function (event) {
            confirmRun(event.currentTarget, 'Take the refund', 'The claim window closed without a claim. The full deposit goes back to the tenant.', function () { return writeContract('refund_expired', [lease.id]); });
          }, true));
        }
      }
    }

    if (status === 'claimed') {
      const respondBy = Number((lease.deadlines && lease.deadlines.respond_by) || 0);
      if (role === 'tenant' && (respondBy === 0 || now <= respondBy)) {
        if (state.form === 'contest') {
          children.push(contestForm(lease));
        } else {
          children.push(smallButton('Accept the claim', function (event) {
            confirmRun(event.currentTarget, 'Accept claim', 'Accepting pays the whole itemized claim from the deposit and closes the case.', function () { return writeContract('accept_claim', [lease.id]); });
          }, true));
          children.push(smallButton('Contest the claim', function () { state.form = 'contest'; paint(); }));
        }
      }
      if (respondBy > 0) {
        children.push(el('p', { class: 'muted small' }, now > respondBy ? 'The response window has closed. Anyone may enforce the claim by default.' : 'The tenant has until ' + formatTs(respondBy) + ' to respond.'));
      }
      if (now > respondBy && respondBy > 0) {
        children.push(smallButton('Enforce the claim by default', function (event) {
          confirmRun(event.currentTarget, 'Enforce by default', 'The tenant did not respond in time, so the itemized claim is paid and the case is closed.', function () { return writeContract('default_claim', [lease.id]); });
        }, true));
      }
    }

    if (status === 'disputed') {
      children.push(el('p', { class: 'muted small' }, 'Both dossiers are on-chain. Any wallet can ask GenLayer validators for the itemized ruling; the model only advises, the contract moves the money.'));
      const stallBy = Number((lease.deadlines && lease.deadlines.stall_by) || 0);
      if (isConnected()) {
        children.push(smallButton('Request the ruling', function (event) {
          confirmRun(event.currentTarget, 'Request ruling', 'Validators will fetch the evidence, apply the written standard and return a bounded percentage per item.', function () { return writeContract('adjudicate', [lease.id]); });
        }, true));
      }
      if (isConnected() && stallBy > 0 && now > stallBy) {
        children.push(smallButton('Settle the stalled dispute', function (event) {
          confirmRun(event.currentTarget, 'Settle stalled dispute', 'Validators never produced a stable ruling inside the stall window. The claimed amount is split evenly so the deposit is not locked forever.', function () { return writeContract('settle_stalled', [lease.id]); });
        }, true));
      }
      if (stallBy > 0) {
        children.push(el('p', { class: 'muted small' }, now > stallBy ? 'The stall window has closed; anyone may settle the case at the deterministic fallback.' : 'If no stable ruling is reached by ' + formatTs(stallBy) + ', anyone may settle at the deterministic fallback.'));
      }
    }

    if (status === 'resolved') {
      const appealBy = Number((lease.deadlines && lease.deadlines.appeal_by) || 0);
      if (role && !lease.appealed && (appealBy === 0 || now <= appealBy)) {
        children.push(smallButton('Appeal (' + formatGen(lease.appeal_fee_atto, { places: 3 }) + ')', function (event) {
          const me = String(getAccount() || '').toLowerCase();
      const other = String(lease.landlord || '').toLowerCase() === me ? lease.tenant : lease.landlord;
      confirmRun(event.currentTarget, 'Appeal the ruling', 'Appealing costs ' + formatGen(lease.appeal_fee_atto, { places: 3 }) + ' and the bond is refunded only if the award moves materially. One appeal per case.', function () { return writeContract('appeal', [lease.id], lease.appeal_fee_atto, { recipients: [other] }); });
        }, true));
      }
      if (appealBy > 0 && now > appealBy) {
        children.push(smallButton('Finalize case', function (event) {
          confirmRun(event.currentTarget, 'Finalize', 'The appeal window has closed, so this ruling becomes final and the deposit is credited to both parties.', function () { return writeContract('finalize', [lease.id]); });
        }, true));
      }
      children.push(el('p', { class: 'muted small' }, appealBy > 0 ? 'Appeal window closes ' + formatTs(appealBy) + '.' : ''));
    }

    if (status === 'final') {
      const me = String(getAccount() || '').toLowerCase();
      const isLandlord = String(lease.landlord || '').toLowerCase() === me;
      const isTenant = String(lease.tenant || '').toLowerCase() === me;
      const already = isLandlord ? lease.landlord_withdrawn : lease.tenant_withdrawn;
      const credit = isLandlord ? lease.award_total_atto : lease.refund_atto;
      if ((isLandlord || isTenant) && !already && BigInt(credit || 0) > 0n) {
        children.push(smallButton('Withdraw ' + formatGen(credit, { places: 3 }), function (event) {
          confirmRun(event.currentTarget, 'Withdraw', 'This transfers the balance credited to your side. Your side of the case then closes.', function () { return writeContract('withdraw', [lease.id]); });
        }, true));
      } else {
        children.push(el('p', { class: 'muted small' }, 'The case is final. Withdraw the balance credited to your side.'));
      }
    }

    if (status === 'cancelled') {
      children.push(el('div', { class: 'notice' }, 'This lease was cancelled by the landlord before the deposit was funded.'));
    }

    if (state.form === 'checkout' && status === 'active' && role === 'tenant') children.push(checkoutForm(lease));
    if (state.form === 'claim' && status === 'checkout' && role === 'landlord') children.push(claimForm(lease));

    if (!children.length) children.push(el('p', { class: 'muted small' }, 'No action is available for you at this stage.'));

    return el('div', { class: 'card action-card' }, [
      el('div', { class: 'card-head' }, el('div', null, [
        el('div', { class: 'card-title' }, 'Your move'),
        el('div', { class: 'card-sub' }, role ? 'Acting as ' + role + '.' : 'Read-only view.')
      ])),
      el('div', { class: 'stack', style: 'gap:8px' }, children)
    ]);
  }

  function deadlinesCard(lease, now) {
    const deadlines = lease.deadlines || {};
    const rows = [];
    if (Number(deadlines.idle_by || 0) > 0) rows.push(deadlineRow('Idle lease closes after', deadlines.idle_by, now));
    if (Number(deadlines.claim_by || 0) > 0) rows.push(deadlineRow('Landlord files a claim by', deadlines.claim_by, now));
    if (Number(deadlines.respond_by || 0) > 0) rows.push(deadlineRow('Tenant responds by', deadlines.respond_by, now));
    if (Number(deadlines.appeal_by || 0) > 0) rows.push(deadlineRow('Appeal window closes', deadlines.appeal_by, now));
    return el('div', { class: 'card' }, [
      el('div', { class: 'card-head' }, el('div', null, [
        el('div', { class: 'card-title' }, 'Deadlines'),
        el('div', { class: 'card-sub' }, 'Time is measured on-chain, not by the browser clock.')
      ])),
      rows.length ? el('div', null, rows) : el('div', { class: 'faint small' }, 'No deadline is running right now.')
    ]);
  }

  function moneyCard(lease, role) {
    const final = lease.status === 'final';
    const tenantAmount = BigInt(String(lease.refund_atto || '0'));
    const landlordAmount = BigInt(String(lease.award_total_atto || '0'));
    const rows = [
      el('div', { class: 'kv-row' }, [el('dt', null, 'Held deposit'), el('dd', { class: 'mono' }, formatGen(lease.deposit_atto, { places: 3 }))]),
      el('div', { class: 'kv-row' }, [el('dt', null, 'Award (landlord)'), el('dd', { class: 'mono' }, formatGen(lease.award_total_atto, { places: 3 }))]),
      el('div', { class: 'kv-row' }, [el('dt', null, 'Refund (tenant)'), el('dd', { class: 'mono' }, formatGen(lease.refund_atto, { places: 3 }))]),
      el('div', { class: 'kv-row' }, [el('dt', null, 'Tenant withdrew'), el('dd', null, lease.tenant_withdrawn ? 'yes' : 'no')]),
      el('div', { class: 'kv-row' }, [el('dt', null, 'Landlord withdrew'), el('dd', null, lease.landlord_withdrawn ? 'yes' : 'no')])
    ];
    const children = [el('div', { class: 'card-head' }, el('div', null, [
      el('div', { class: 'card-title' }, 'Money'),
      el('div', { class: 'card-sub' }, final ? 'Settlement is credited, not pushed. Each side withdraws its own balance.' : 'Nothing moves until a ruling is final.')
    ])), el('dl', { class: 'kv' }, rows)];

    if (final && role) {
      const amount = role === 'tenant' ? tenantAmount : landlordAmount;
      const already = role === 'tenant' ? lease.tenant_withdrawn : lease.landlord_withdrawn;
      if (!already && amount > 0n) {
        const button = el('button', { class: 'btn btn-primary btn-sm btn-block', type: 'button', style: 'margin-top:14px' }, 'Withdraw ' + formatGen(amount, { places: 3 }));
        button.addEventListener('click', function () {
          confirmRun(button, 'Withdraw', 'Withdraw the balance credited to you by the final ruling.', function () { return writeContract('withdraw', [lease.id]); });
        });
        children.push(button);
      } else if (!already) {
        children.push(el('p', { class: 'faint small', style: 'margin-top:12px' }, 'Nothing is credited to your side in this ruling.'));
      } else {
        children.push(el('p', { class: 'faint small', style: 'margin-top:12px' }, 'You already withdrew your balance.'));
      }
    }
    return el('div', { class: 'card' }, children);
  }

  function timelineCard(lease) {
    const steps = [
      timelineRow('Lease opened', lease.created_at, '', true),
      timelineRow('Deposit funded', lease.funded_at, '', Boolean(lease.funded_at)),
      timelineRow('Move-out recorded', lease.checkout_at, '', Boolean(lease.checkout_at)),
      timelineRow('Deduction claim filed', lease.claim_at, '', Boolean(lease.claim_at)),
      timelineRow('Claim contested', lease.contested_at, '', Boolean(lease.contested_at)),
      timelineRow('Ruling issued', lease.resolved_at, '', Boolean(lease.resolved_at)),
      timelineRow('Final', lease.final_at, '', Boolean(lease.final_at))
    ];
    return el('div', { class: 'card' }, [
      el('div', { class: 'card-head' }, el('div', null, [
        el('div', { class: 'card-title' }, 'Case history'),
        el('div', { class: 'card-sub' }, 'Recorded by the contract, in order.')
      ])),
      el('ul', { class: 'timeline' }, steps)
    ]);
  }

  function policyCard(lease, policy) {
    const categories = policy && Array.isArray(policy.categories) ? policy.categories : [];
    return el('div', { class: 'card' }, [
      el('div', { class: 'card-head' }, el('div', null, [
        el('div', { class: 'card-title' }, 'Policy'),
        el('div', { class: 'card-sub' }, 'The contract bounds that every ruling must respect.')
      ])),
      el('dl', { class: 'kv' }, [
        kv('Deposit', formatGen(lease.deposit_atto, { places: 3 })),
        kv('Idle window', policy ? String(Math.round(Number(policy.idle_window_seconds || 0) / 86400)) + ' days' : '365 days'),
        kv('Claim window', policy ? String(Math.round(Number(policy.claim_window_seconds || 0) / 86400)) + ' days' : '30 days'),
        kv('Response window', policy ? String(Math.round(Number(policy.response_window_seconds || 0) / 86400)) + ' days' : '14 days'),
        kv('Appeal window', policy ? String(Math.round(Number(policy.appeal_window_seconds || 0) / 86400)) + ' days' : '7 days'),
        kv('Appeal bond', formatGen(lease.appeal_fee_atto, { places: 3 })),
        kv('Categories', categories.length ? categories.join(', ') : 'cleaning, damage, missing_item, unpaid_rent, utilities, other')
      ])
    ]);
  }

  load();
  return root;
}