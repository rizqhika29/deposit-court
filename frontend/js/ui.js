/* Small DOM toolkit: elements, badges, modals, toasts, busy states. */

import { normalizeError } from './chain.js';
import { flagLabel, flagTone, statusMeta, verdictTone } from './store.js';

export function el(tag, attrs, children) {
  const node = document.createElement(tag);
  if (attrs) {
    Object.keys(attrs).forEach(function (key) {
      const value = attrs[key];
      if (value == null || value === false) return;
      if (key === 'class' || key === 'className') node.className = value;
      else if (key === 'dataset') Object.assign(node.dataset, value);
      else if (key === 'value') node.value = value;
      else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'readOnly') node[key] = !!value;
      else if (key.slice(0, 2) === 'on' && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
      else node.setAttribute(key, value);
    });
  }
  append(node, children);
  return node;
}

export function append(node, children) {
  if (children == null || children === false) return node;
  if (Array.isArray(children)) {
    children.forEach(function (child) { append(node, child); });
    return node;
  }
  if (children instanceof Node) { node.appendChild(children); return node; }
  node.appendChild(document.createTextNode(String(children)));
  return node;
}

export function link(href, label, attrs) {
  return el('a', Object.assign({ href: href }, attrs || {}), label);
}

export function statusBadge(status) {
  const meta = statusMeta(status);
  return el('span', { class: 'badge ' + meta.className }, meta.label);
}

export function verdictBadge(verdict) {
  return el('span', { class: 'badge ' + verdictTone(verdict) }, verdict || 'NONE');
}

export function flagChips(flags) {
  const list = Array.isArray(flags) ? flags : [];
  if (!list.length) return el('span', { class: 'faint small' }, 'no flags');
  return el('div', { class: 'ruling-meta' }, list.map(function (flag) {
    return el('span', { class: 'chip ' + flagTone(flag) }, flagLabel(flag));
  }));
}

export function scrollToId(id) {
  const target = document.getElementById(String(id).replace(/^#/, ''));
  if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

export function spinner(label) {
  return el('div', { class: 'loading-block' }, [el('span', { class: 'spinner' }), el('span', null, label || 'Loading...')]);
}

export function emptyState(opts) {
  return el('div', { class: 'empty' }, [
    el('h3', null, opts.title || 'Nothing here yet'),
    el('p', { class: 'muted' }, opts.body || ''),
    opts.actions || null
  ]);
}

export function toast(message, tone) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const node = el('div', { class: 'toast ' + (tone || ''), role: 'status' }, message);
  root.appendChild(node);
  window.setTimeout(function () {
    node.style.opacity = '0';
    node.style.transition = 'opacity 0.2s ease';
    window.setTimeout(function () { node.remove(); }, 220);
  }, 5200);
}

export function errorMessage(err) {
  return normalizeError(err);
}

export function toastError(err) {
  toast(errorMessage(err), 'error');
}

export function confirmDialog(opts) {
  return new Promise(function (resolve) {
    const root = document.getElementById('modal-root');
    const done = function (value) { backdrop.remove(); document.removeEventListener('keydown', onKey); resolve(value); };
    const confirmLabel = opts.confirmLabel || 'Confirm';
    const confirmButton = el('button', {
      class: 'btn ' + (opts.danger ? 'btn-danger' : 'btn-primary'),
      type: 'button',
      onClick: function () { done(true); }
    }, confirmLabel);
    const cancelButton = el('button', { class: 'btn btn-ghost', type: 'button', onClick: function () { done(false); } }, 'Cancel');
    const onKey = function (event) { if (event.key === 'Escape') done(false); };
    const backdrop = el('div', {
      class: 'modal-backdrop',
      role: 'dialog',
      'aria-modal': 'true',
      onClick: function (event) { if (event.target === backdrop) done(false); }
    }, el('div', { class: 'modal' }, [
      el('h3', null, opts.title || 'Confirm'),
      el('p', { class: 'muted' }, opts.body || ''),
      opts.detail || null,
      el('div', { class: 'modal-actions' }, [cancelButton, confirmButton])
    ]));
    root.appendChild(backdrop);
    document.addEventListener('keydown', onKey);
    confirmButton.focus();
  });
}

export function busy(button, isBusy, busyLabel) {
  if (isBusy) {
    if (!button.dataset.label) button.dataset.label = button.textContent;
    button.disabled = true;
    button.textContent = busyLabel || 'Sending...';
  } else {
    button.disabled = false;
    if (button.dataset.label) button.textContent = button.dataset.label;
  }
}

export async function copyText(value, message) {
  try {
    await navigator.clipboard.writeText(String(value));
    toast(message || 'Copied to clipboard.', 'ok');
  } catch (err) {
    toast('Copy failed: select the text manually.', 'error');
  }
}

export function txRow(name, hash) {
  return el('div', { class: 'tx-line' }, [
    el('span', { class: 'tx-name' }, name),
    el('span', { class: 'tx-hash' }, hash ? hash.slice(0, 12) + '...' : 'waiting')
  ]);
}

export function twoCol(primary, secondary) {
  return el('div', { class: 'detail-grid' }, [
    el('div', { class: 'stack' }, primary),
    el('div', { class: 'stack' }, secondary)
  ]);
}

export function kvRow(label, value) {
  return el('div', { class: 'kv-row' }, [el('dt', null, label), el('dd', null, value)]);
}

export function kvStack(label, value) {
  return el('div', { class: 'kv-stack' }, [el('dt', null, label), el('dd', null, value)]);
}
