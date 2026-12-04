/* Reusable evidence and claim-item editors. */

import { el } from './ui.js';
import { CATEGORIES, parseGenToAtto } from './store.js';

export const MAX_EVIDENCE = 5;
export const MAX_ITEMS = 12;

export function evidenceEditor(initial) {
  const rows = el('div', { class: 'editor' });
  const list = Array.isArray(initial) && initial.length ? initial.slice() : [];
  const addButton = el('button', { class: 'btn btn-ghost btn-sm editor-add', type: 'button' }, '+ Add evidence');

  function addRow(entry) {
    if (rows.children.length >= MAX_EVIDENCE) {
      addButton.disabled = true;
      return;
    }
    const url = el('input', { type: 'text', placeholder: 'https://...', value: entry && entry.url ? entry.url : '' });
    const kind = el('select', null, [
      el('option', { value: 'page' }, 'page'),
      el('option', { value: 'image' }, 'image')
    ]);
    kind.value = entry && entry.kind === 'image' ? 'image' : 'page';
    const label = el('input', { type: 'text', placeholder: 'Short label', class: 'ev-label', value: entry && entry.label ? entry.label : '' });
    const remove = el('button', { class: 'icon-btn', type: 'button', title: 'Remove evidence', 'aria-label': 'Remove evidence' }, '\u00d7');
    remove.addEventListener('click', function () {
      row.remove();
      addButton.disabled = rows.children.length >= MAX_EVIDENCE;
    });
    const row = el('div', { class: 'editor-row' }, [url, kind, label, remove]);
    rows.appendChild(row);
    addButton.disabled = rows.children.length >= MAX_EVIDENCE;
  }

  addButton.addEventListener('click', function () { addRow(null); });
  if (!list.length) addRow(null);
  list.forEach(addRow);

  const node = el('div', null, [rows, addButton]);

  function read() {
    const result = [];
    const seen = new Set();
    Array.from(rows.children).forEach(function (row) {
      const url = String(row.querySelector('input[type=\"text\"]') && row.querySelector('input[type=\"text\"]').value || '').trim();
      const label = String(row.querySelector('.ev-label') && row.querySelector('.ev-label').value || '').trim();
      const kindSelect = row.querySelector('select');
      if (!url && !label) return;
      if (!url) throw new Error('Every evidence row needs a URL.');
      if (!/^https?:\/\//i.test(url)) throw new Error('Evidence URLs must start with http:// or https://.');
      if (url.length > 400) throw new Error('Evidence URLs are limited to 400 characters.');
      if (seen.has(url)) throw new Error('Duplicate evidence URL: ' + url);
      seen.add(url);
      result.push({
        url: url,
        kind: kindSelect && kindSelect.value === 'image' ? 'image' : 'page',
        label: (label || url).slice(0, 140)
      });
    });
    if (!result.length) throw new Error('Add at least one evidence source.');
    if (result.length > MAX_EVIDENCE) throw new Error('At most ' + MAX_EVIDENCE + ' evidence sources are allowed.');
    return JSON.stringify(result);
  }

  return { node: node, read: read };
}

export function claimItemsEditor(initial) {
  const rows = el('div', { class: 'editor' });
  const head = el('div', { class: 'editor-head items' }, [
    el('span', null, 'Id'),
    el('span', null, 'Label'),
    el('span', null, 'Category'),
    el('span', null, 'Amount (GEN)'),
    el('span', null, '')
  ]);
  const list = Array.isArray(initial) && initial.length ? initial.slice() : [];
  const addButton = el('button', { class: 'btn btn-ghost btn-sm editor-add', type: 'button' }, '+ Add item');
  const summary = el('div', { class: 'muted small' }, '0 items');

  function amountInput(entry) {
    let text = '';
    if (entry && entry.amount_atto) {
      try {
        const atto = BigInt(String(entry.amount_atto));
        const whole = atto / 1000000000000000000n;
        const fraction = (atto % 1000000000000000000n).toString().padStart(18, '0').replace(/0+$/, '');
        text = whole.toString() + (fraction ? '.' + fraction : '');
      } catch (err) { text = ''; }
    }
    return el('input', { type: 'text', inputmode: 'decimal', placeholder: '0.5', value: text });
  }

  function addRow(entry) {
    if (rows.children.length >= MAX_ITEMS) {
      addButton.disabled = true;
      return;
    }
    const id = el('input', { type: 'text', placeholder: 'cabinet', value: entry && entry.id ? entry.id : '' });
    const label = el('input', { type: 'text', placeholder: 'Cracked cabinet door', class: 'it-label-input', value: entry && entry.label ? entry.label : '' });
    const category = el('select', null, CATEGORIES.map(function (item) {
      return el('option', { value: item.value }, item.label);
    }));
    category.value = entry && entry.category ? entry.category : 'damage';
    const amount = amountInput(entry);
    const remove = el('button', { class: 'icon-btn', type: 'button', title: 'Remove item', 'aria-label': 'Remove item' }, '\u00d7');
    remove.addEventListener('click', function () {
      row.remove();
      updateSummary();
      addButton.disabled = rows.children.length >= MAX_ITEMS;
    });
    const row = el('div', { class: 'editor-row items' }, [id, label, category, amount, remove]);
    rows.appendChild(row);
    updateSummary();
    addButton.disabled = rows.children.length >= MAX_ITEMS;
  }

  function readRaw() {
    const result = [];
    Array.from(rows.children).forEach(function (row, index) {
      const inputs = row.querySelectorAll('input[type=\"text\"]');
      const id = String(inputs[0] ? inputs[0].value : '').trim();
      const label = String(inputs[1] ? inputs[1].value : '').trim();
      const category = row.querySelector('select').value;
      const amountText = String(inputs[2] ? inputs[2].value : '').trim();
      if (!id && !label && !amountText) return;
      if (!id) throw new Error('Item ' + (index + 1) + ' needs an id.');
      if (id.length > 16) throw new Error('Item ids are limited to 16 characters.');
      if (!label) throw new Error('Item ' + (index + 1) + ' needs a label.');
      if (label.length > 140) throw new Error('Item labels are limited to 140 characters.');
      const amountAtto = parseGenToAtto(amountText);
      result.push({ id: id, label: label, category: category, amount_atto: amountAtto });
    });
    return result;
  }

  function total() {
    let sum = 0n;
    try {
      readRaw().forEach(function (item) { sum += BigInt(item.amount_atto); });
    } catch (err) { /* invalid rows are reported on submit */ }
    return sum;
  }

  function updateSummary() {
    const count = rows.children.length;
    summary.textContent = count + ' item' + (count === 1 ? '' : 's');
  }

  addButton.addEventListener('click', function () { addRow(null); });
  if (!list.length) addRow(null);
  list.forEach(addRow);
  updateSummary();

  const node = el('div', null, [head, rows, el('div', { class: 'row-actions' }, [summary, addButton])]);

  function read(options) {
    const items = readRaw();
    if (!items.length) throw new Error('Add at least one claim item.');
    if (items.length > MAX_ITEMS) throw new Error('At most ' + MAX_ITEMS + ' claim items are allowed.');
    const seen = new Set();
    items.forEach(function (item) {
      const key = item.id.toLowerCase();
      if (seen.has(key)) throw new Error('Duplicate item id: ' + item.id);
      seen.add(key);
    });
    const sum = items.reduce(function (acc, item) { return acc + BigInt(item.amount_atto); }, 0n);
    if (options && options.depositAtto && sum > BigInt(options.depositAtto)) {
      throw new Error('The claim total exceeds the deposit.');
    }
    return JSON.stringify(items);
  }

  return { node: node, read: read, total: total };
}

export function formField(labelText, input, hint) {
  return el('div', { class: 'field' }, [
    el('label', null, labelText),
    input,
    hint ? el('div', { class: 'hint' }, hint) : null
  ]);
}
