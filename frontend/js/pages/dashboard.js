/* Court dashboard: docket, stats, open-a-lease and join-a-lease. */

import { getAccount, hasContract, isConnected, readContract, writeContract } from '../chain.js';
import { evidenceEditor, formField } from '../forms.js';
import { el, emptyState, busy, scrollToId, spinner, statusBadge, toast, toastError } from '../ui.js';
import { formatGen, parseGenToAtto, shortAddress } from '../store.js';

const STATUS_FILTERS = ['all', 'open', 'active', 'checkout', 'claimed', 'disputed', 'resolved', 'final'];

function statCard(label, value) {
  return el('div', { class: 'card stat-card' }, [
    el('div', { class: 'stat-num' }, value),
    el('div', { class: 'stat-label' }, label)
  ]);
}

function docketRow(summary, navigate) {
  const status = summary.status || 'open';
  const claim = String(summary.claim_total_atto || '0');
  const award = String(summary.award_total_atto || '0');
  const settled = status === 'resolved' || status === 'final';
  const money = settled
    ? formatGen(award, { places: 2 })
    : (claim !== '0' ? formatGen(claim, { places: 2 }) : formatGen(summary.deposit_atto || '0', { places: 2 }));
  const moneyLabel = settled ? 'award' : (claim !== '0' ? 'claim' : 'deposit');
  const showDeposit = settled || claim !== '0';
  return el('div', {
    class: 'lease-row',
    role: 'button',
    tabindex: '0',
    onClick: function () { navigate('#/lease/' + summary.id); },
    onKeydown: function (event) {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); navigate('#/lease/' + summary.id); }
    }
  }, [
    el('div', null, [
      el('div', { class: 'l-id' }, summary.id),
      el('div', { class: 'l-prop' }, summary.property_ref || 'Untitled property'),
      el('div', { class: 'l-meta' }, 'Landlord ' + shortAddress(summary.landlord))
    ]),
    el('div', null, statusBadge(status)),
    el('div', { class: 'l-money' }, [
      el('div', { class: 'mono' }, money),
      el('div', { class: 'l-meta' }, moneyLabel)
    ]),
    showDeposit
      ? el('div', { class: 'l-money claim' }, [
          el('div', { class: 'mono' }, formatGen(summary.deposit_atto || '0', { places: 2 })),
          el('div', { class: 'l-meta' }, 'deposit')
        ])
      : el('div', { class: 'l-money claim', 'aria-hidden': 'true' }),
    el('div', { class: 'l-arrow' }, '\u2192')
  ]);
}

export function renderCourt(ctx) {
  const state = {
    loading: true,
    error: '',
    leases: [],
    stats: null,
    policy: null,
    search: '',
    status: 'all'
  };

  const root = el('div', { class: 'wrap page' });
  const statsRow = el('div', { class: 'stats-grid' });
  const docketBody = el('div', null, spinner('Reading the docket...'));
  const docketCount = el('span', { class: 'faint small' }, '');
  const recordsRow = el('div', { class: 'record-grid', style: 'display:none' });

  const searchInput = el('input', {
    type: 'text',
    placeholder: 'Search by case id, property or address',
    'aria-label': 'Search cases',
    onInput: function (event) { state.search = String(event.target.value || '').toLowerCase(); paintDocket(); }
  });

  const filterSeg = el('div', { class: 'seg' });
  STATUS_FILTERS.forEach(function (value) {
    const button = el('button', {
      type: 'button',
      class: value === state.status ? 'active' : '',
      onClick: function (event) {
        state.status = value;
        Array.from(filterSeg.children).forEach(function (child) { child.classList.remove('active'); });
        event.currentTarget.classList.add('active');
        paintDocket();
      }
    }, value === 'all' ? 'All' : value);
    filterSeg.appendChild(button);
  });

  const settingsNotice = el('div', { class: 'notice warn', style: 'margin-bottom:18px' }, [
    el('strong', null, 'No contract configured. '),
    'Open ', el('em', null, 'Court settings'), ' in the top bar, paste the DepositCourt address and pick the network the contract lives on.',
    el('div', { class: 'row-actions' }, [
      el('span', { class: 'faint small' }, 'Reads stay disabled until an address is set.'),
      el('button', { class: 'btn btn-sm', type: 'button', onClick: function () { ctx.openSettings(); } }, 'Court settings')
    ])
  ]);

  const head = el('div', { class: 'page-head' }, [
    el('div', null, [
      el('div', { class: 'eyebrow' }, 'Court docket'),
      el('h1', null, 'DepositCourt'),
      el('p', null, 'Every case is a lease with a written standard, evidence on both sides, and an itemized ruling that moves money only after consensus.')
    ]),
    el('div', { class: 'btn-row' }, [
      el('button', { class: 'btn btn-ghost', type: 'button', onClick: function () { load2(); } }, 'Refresh'),
      el('button', { class: 'btn btn-primary', type: 'button', onClick: function () { scrollToId('open'); } }, 'Open a lease')
    ])
  ]);

  const docketCard = el('div', { class: 'card' }, [
    el('div', { class: 'card-head' }, [
      el('div', null, [
        el('div', { class: 'card-title' }, 'Docket'),
        el('div', { class: 'card-sub' }, 'Read from the contract. Click a case to open it.')
      ]),
      docketCount
    ]),
    el('div', { class: 'toolbar' }, [searchInput, filterSeg]),
    docketBody
  ]);

  root.appendChild(head);
  if (!hasContract()) root.appendChild(settingsNotice);
  root.appendChild(statsRow);
  root.appendChild(docketCard);
  root.appendChild(recordsRow);

  function paintStats() {
    const stats = state.stats;
    statsRow.replaceChildren(
      statCard('Cases on this court', stats ? String(Number(stats.lease_count || 0)) : '\u2014'),
      statCard('Closed cases', stats ? String(Number(stats.closed_count || 0)) : '\u2014'),
      statCard('Deposits settled', stats ? formatGen(stats.withdrawn_total_atto || '0', { places: 2 }) : '\u2014'),
      statCard('Appeal bond', stats ? formatGen(stats.appeal_fee_atto || '0', { places: 3 }) : '\u2014')
    );
  }

  function matches(summary) {
    if (state.status !== 'all' && summary.status !== state.status) return false;
    if (!state.search) return true;
    const haystack = [summary.id, summary.property_ref, summary.landlord, summary.tenant].join(' ').toLowerCase();
    return haystack.indexOf(state.search) !== -1;
  }

  function paintDocket() {
    if (state.loading) {
      docketBody.replaceChildren(spinner('Reading the docket...'));
      docketCount.textContent = '';
      return;
    }
    if (state.error) {
      docketBody.replaceChildren(el('div', { class: 'notice danger' }, state.error));
      docketCount.textContent = '';
      return;
    }
    if (!hasContract()) {
      docketBody.replaceChildren(emptyState({
        title: 'The court is not connected',
        body: 'Set the contract address in Court settings to read the docket.',
        actions: el('div', { class: 'btn-row center', style: 'justify-content:center' }, el('button', {
          class: 'btn btn-sm', type: 'button', onClick: function () { ctx.openSettings(); }
        }, 'Court settings'))
      }));
      docketCount.textContent = '';
      return;
    }
    const list = state.leases.filter(matches);
    docketCount.textContent = list.length + ' of ' + state.leases.length + ' cases';
    if (!state.leases.length) {
      docketBody.replaceChildren(emptyState({
        title: 'No cases yet',
        body: 'The first lease opens the docket. Create one below, or join one with a case id.',
        actions: el('div', { class: 'btn-row', style: 'justify-content:center' }, el('button', { class: 'btn btn-sm', type: 'button', onClick: function () { scrollToId('open'); } }, 'Open a lease'))
      }));
      return;
    }
    if (!list.length) {
      docketBody.replaceChildren(emptyState({
        title: 'No matching cases',
        body: 'Try a different search or status filter.'
      }));
      return;
    }
    docketBody.replaceChildren.apply(docketBody, list.map(function (summary) { return docketRow(summary, ctx.navigate); }));
  }

  function recordCard(role, record) {
    const found = record && record.cases && String(record.cases) !== '0';
    return el('div', { class: 'record' }, [
      el('h3', null, role === 'landlord' ? 'As landlord' : 'As tenant'),
      el('div', { class: 'record-addr' }, getAccount() || ''),
      found
        ? el('div', { class: 'record-stats' }, [
            el('div', null, [el('small', null, 'Cases'), el('strong', null, String(record.cases))]),
            el('div', null, [el('small', null, 'Filed'), el('strong', null, formatGen(record.filed_atto, { places: 2 }))]),
            el('div', null, [el('small', null, 'Payout'), el('strong', null, formatGen(record.payout_atto, { places: 2 }))])
          ])
        : el('p', { class: 'muted small', style: 'margin:10px 0 0' }, 'No cases in this role yet.')
    ]);
  }

  function paintRecords(landlord, tenant) {
    if (!isConnected() || !hasContract()) {
      recordsRow.style.display = 'none';
      return;
    }
    recordsRow.style.display = '';
    recordsRow.replaceChildren(recordCard('landlord', landlord), recordCard('tenant', tenant));
  }

  async function loadRecords() {
    if (!isConnected() || !hasContract()) { paintRecords(null, null); return; }
    const account = getAccount();
    try {
      const results = await Promise.all([
        readContract('get_party_record', ['landlord', account]),
        readContract('get_party_record', ['tenant', account])
      ]);
      paintRecords(results[0], results[1]);
    } catch (err) {
      paintRecords(null, null);
    }
  }

  async function load2() {
    if (!hasContract()) {
      state.loading = false;
      state.error = '';
      paintStats();
      paintDocket();
      loadRecords();
      return;
    }
    state.loading = true;
    state.error = '';
    paintDocket();
    try {
      const results = await Promise.all([
        readContract('get_court_stats', []),
        readContract('get_policy', []),
        readContract('get_leases', [0, 50])
      ]);
      state.stats = results[0];
      state.policy = results[1];
      state.leases = Array.isArray(results[2]) ? results[2] : [];
    } catch (err) {
      state.error = err && err.message ? err.message : String(err);
    }
    state.loading = false;
    paintStats();
    paintDocket();
    loadRecords();
  }

  // ----- open a lease -----
  const tenantInput = el('input', { type: 'text', placeholder: '0x...' });
  const propertyInput = el('input', { type: 'text', placeholder: '12 Harbour Street, Unit 4' });
  const depositInput = el('input', { type: 'text', inputmode: 'decimal', placeholder: '10' });
  const standardsInput = el('textarea', {
    placeholder: 'Write the deposit standard: what may be charged, what is fair wear and tear, and what evidence is required.',
    rows: '6'
  });
  const standardsCount = el('div', { class: 'hint' }, '0 / 4000 characters (minimum 80)');
  standardsInput.addEventListener('input', function () {
    standardsCount.textContent = standardsInput.value.length + ' / 4000 characters (minimum 80)';
  });
  const moveInEditor = evidenceEditor(null);

  const createButton = el('button', { class: 'btn btn-primary', type: 'button' }, 'Create lease');
  const createStatus = el('div', { class: 'notice', style: 'display:none' });

  createButton.addEventListener('click', async function () {
    createStatus.style.display = 'none';
    let args;
    try {
      const tenant = tenantInput.value.replace(/\s+/g, '');
      if (!/^0x[0-9a-fA-F]{40}$/.test(tenant)) throw new Error('Tenant address must be 0x followed by 40 hex characters.');
      if (isConnected() && tenant.toLowerCase() === String(getAccount()).toLowerCase()) {
        throw new Error('The tenant must be a different address from the landlord.');
      }
      const property = propertyInput.value.replace(/\s+/g, ' ').trim();
      if (property.length < 3 || property.length > 120) throw new Error('Property reference needs 3 to 120 characters.');
      const standards = standardsInput.value.replace(/\s+/g, ' ').trim();
      if (standards.length < 80) throw new Error('The written deposit standard needs at least 80 characters.');
      if (standards.length > 4000) throw new Error('The written deposit standard is limited to 4000 characters.');
      const deposit = parseGenToAtto(depositInput.value);
      if (BigInt(deposit) > 1000000000000000000000000000n) throw new Error('The deposit exceeds the supported maximum.');
      args = [tenant, property, standards, moveInEditor.read(), deposit];
    } catch (err) {
      toastError(err);
      return;
    }
    busy(createButton, true, 'Opening...');
    try {
      await writeContract('create_lease', args);
      toast('Lease opened. The tenant can now fund it.', 'ok');
      createStatus.className = 'notice ok';
      createStatus.style.display = '';
      createStatus.textContent = 'Lease opened. Share the case id with the tenant; the deposit is funded from their side.';
      await load2();
      const ids = await readContract('get_lease_ids', [0, 50]);
      if (Array.isArray(ids) && ids.length) ctx.navigate('#/lease/' + ids[ids.length - 1]);
    } catch (err) {
      toastError(err);
    } finally {
      busy(createButton, false);
    }
  });

  const openCard = el('div', { class: 'card', id: 'open' }, [
    el('div', { class: 'card-head' }, el('div', null, [
      el('div', { class: 'card-title' }, 'Open a lease'),
      el('div', { class: 'card-sub' }, 'You become the landlord. Publish the standard and move-in evidence before the tenant funds anything.')
    ])),
    el('div', { class: 'form-grid' }, [
      el('div', { class: 'span-2' }, formField('Tenant address', tenantInput, 'The only address allowed to fund this deposit.')),
      formField('Property reference', propertyInput, 'Short address or unit label. 3 to 120 characters.'),
      formField('Deposit (GEN)', depositInput, 'The tenant must fund exactly this amount.'),
      el('div', { class: 'span-2' }, formField('Written deposit standard', standardsInput)),
      el('div', { class: 'span-2' }, standardsCount),
      el('div', { class: 'span-2' }, formField('Move-in evidence', moveInEditor.node, 'Condition report, dated photos, inspection notes. Up to 5 sources.'))
    ]),
    el('div', { class: 'row-actions' }, [
      el('span', { class: 'faint small' }, 'The contract checks every limit again.'),
      createButton
    ]),
    createStatus
  ]);

  // ----- join a lease -----
  const joinIdInput = el('input', { type: 'text', placeholder: 'L0' });
  const joinLookup = el('button', { class: 'btn btn-ghost', type: 'button' }, 'Look up');
  const joinDetails = el('div', { style: 'margin-top:14px' }, el('div', { class: 'muted small' }, 'Enter the case id the landlord shared with you.'));

  async function lookupJoin() {
    const leaseId = joinIdInput.value.trim().toUpperCase();
    joinDetails.replaceChildren(spinner('Looking up the lease...'));
    if (!/^L[0-9]{1,9}$/.test(leaseId)) {
      joinDetails.replaceChildren(el('div', { class: 'notice warn' }, 'Case ids look like L0, L1, ...'));
      return;
    }
    if (!hasContract()) {
      joinDetails.replaceChildren(el('div', { class: 'notice warn' }, 'Set the contract address in Court settings first.'));
      return;
    }
    try {
      const lease = await readContract('get_lease', [leaseId]);
      lease.id = lease.id || leaseId;
      const rows = [
        el('div', { class: 'kv-row' }, [el('dt', null, 'Property'), el('dd', null, lease.property_ref)]),
        el('div', { class: 'kv-row' }, [el('dt', null, 'Status'), el('dd', null, statusBadge(lease.status))]),
        el('div', { class: 'kv-row' }, [el('dt', null, 'Deposit'), el('dd', { class: 'mono' }, formatGen(lease.deposit_atto, { places: 3 }))]),
        el('div', { class: 'kv-row' }, [el('dt', null, 'Landlord'), el('dd', { class: 'mono' }, shortAddress(lease.landlord))]),
        el('div', { class: 'kv-row' }, [el('dt', null, 'Tenant'), el('dd', { class: 'mono' }, shortAddress(lease.tenant))])
      ];
      const card = el('div', { class: 'doc-block' }, [el('dl', { class: 'kv' }, rows)]);
      if (lease.status !== 'open') {
        joinDetails.replaceChildren(card, el('div', { class: 'notice warn', style: 'margin-top:12px' }, 'This lease is already ' + lease.status + ', so it cannot be funded again.'));
        return;
      }
      if (!isConnected()) {
        joinDetails.replaceChildren(card, el('div', { class: 'notice warn', style: 'margin-top:12px' }, 'Connect the tenant wallet to fund this deposit.'));
        return;
      }
      if (String(getAccount()).toLowerCase() !== String(lease.tenant).toLowerCase()) {
        joinDetails.replaceChildren(card, el('div', { class: 'notice danger', style: 'margin-top:12px' }, 'Only the designated tenant can fund this lease.'));
        return;
      }
      const fundButton = el('button', { class: 'btn btn-primary btn-block', type: 'button' }, 'Fund ' + formatGen(lease.deposit_atto, { places: 3 }));
      fundButton.addEventListener('click', async function () {
        busy(fundButton, true, 'Funding...');
        try {
          await writeContract('join_lease', [lease.id], lease.deposit_atto);
          toast('Deposit funded. The lease is now active.', 'ok');
          ctx.navigate('#/lease/' + lease.id);
        } catch (err) {
          toastError(err);
        } finally {
          busy(fundButton, false);
        }
      });
      joinDetails.replaceChildren(card, el('div', { style: 'margin-top:12px' }, fundButton));
    } catch (err) {
      joinDetails.replaceChildren(el('div', { class: 'notice danger' }, err && err.message ? err.message : String(err)));
    }
  }

  joinLookup.addEventListener('click', lookupJoin);
  joinIdInput.addEventListener('keydown', function (event) { if (event.key === 'Enter') lookupJoin(); });

  const joinCard = el('div', { class: 'card' }, [
    el('div', { class: 'card-head' }, el('div', null, [
      el('div', { class: 'card-title' }, 'Join a lease'),
      el('div', { class: 'card-sub' }, 'The designated tenant funds the exact deposit to activate the case.')
    ])),
    el('div', { class: 'row-actions' }, [joinIdInput, joinLookup]),
    joinDetails
  ]);

  root.appendChild(el('div', { class: 'section' }, [
    el('div', { class: 'section-title' }, [
      el('div', null, [el('div', { class: 'eyebrow' }, 'Act as a party'), el('h2', null, 'Open or join a case')]),
      el('p', null, 'A lease needs a written standard and a funded deposit before it can move. Nothing else can move money.')
    ]),
    el('div', { class: 'panel-grid cols-2' }, [openCard, joinCard])
  ]));

  load2();
  return root;
}
