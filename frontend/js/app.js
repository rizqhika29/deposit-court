/* DepositCourt SPA: hash router, top bar, wallet and court settings. */

import { CHAINS, connectWallet, getAccount, getConfig, hasContract, isConnected, readContract, setConfig, shortAddress } from './chain.js';
import { formField } from './forms.js';
import { el, link, toast, toastError } from './ui.js';
import { renderLanding } from './pages/landing.js';
import { renderCourt } from './pages/dashboard.js';
import { renderLease } from './pages/lease.js';

const appRoot = document.getElementById('app');
const navLinks = {
  home: document.getElementById('nav-home'),
  court: document.getElementById('nav-court')
};
const walletButton = document.getElementById('wallet-button');
const settingsButton = document.getElementById('settings-button');

let route = { name: 'home', leaseId: '' };
let landingCache = { at: 0, stats: null, policy: null };

function parseRoute() {
  const hash = String(window.location.hash || '#/').replace(/^#\/?/, '');
  const parts = hash.split('/').filter(Boolean);
  if (!parts.length) return { name: 'home', leaseId: '' };
  if (parts[0] === 'court') return { name: 'court', leaseId: '' };
  if (parts[0] === 'lease' && parts[1]) {
    return { name: 'lease', leaseId: parts[1].toUpperCase() };
  }
  return { name: 'missing', leaseId: '' };
}

function navigate(hash) {
  if (String(window.location.hash) === hash) { render(); return; }
  window.location.hash = hash;
}

function paintNav() {
  Object.keys(navLinks).forEach(function (key) {
    const node = navLinks[key];
    if (!node) return;
    node.classList.toggle('active', (key === 'court' && route.name === 'court') || (key === 'home' && route.name === 'home'));
  });
}

function paintWallet() {
  if (!walletButton) return;
  if (isConnected()) {
    walletButton.textContent = shortAddress(getAccount());
    walletButton.title = 'Connected: ' + getAccount();
    walletButton.classList.add('connected');
  } else {
    walletButton.textContent = 'Connect wallet';
    walletButton.title = 'Connect an EIP-1193 wallet';
    walletButton.classList.remove('connected');
  }
}

function openSettings() {
  const host = document.getElementById('modal-root');
  if (host.querySelector('.modal-backdrop')) return;
  const config = getConfig();
  const networkSelect = el('select', null, Object.keys(CHAINS).map(function (key) {
    return el('option', { value: key }, CHAINS[key].label);
  }));
  networkSelect.value = config.network;
  const contractInput = el('input', { type: 'text', placeholder: '0x...', value: config.contract || '' });
  const message = el('div', { class: 'notice warn', style: 'display:none' });

  const backdrop = el('div', {
    class: 'modal-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    onClick: function (event) { if (event.target === backdrop) close(); }
  });
  const panel = el('div', { class: 'modal' }, [
    el('h3', null, 'Court settings'),
    el('p', { class: 'muted' }, 'The app keeps the address in this browser. Pick the network the contract was deployed to; the wallet must be on the same network to send transactions.'),
    formField('Network', networkSelect),
    formField('DepositCourt address', contractInput, 'The deployed contract, 0x followed by 40 hex characters. Leave empty for read-only demo mode.'),
    message,
    el('div', { class: 'modal-actions' }, [
      el('button', { class: 'btn btn-ghost', type: 'button', onClick: function () { close(); } }, 'Cancel'),
      el('button', {
        class: 'btn btn-primary',
        type: 'button',
        onClick: function (event) {
          const address = contractInput.value.replace(/\s+/g, '');
          if (address && !/^0x[0-9a-fA-F]{40}$/.test(address)) {
            message.className = 'notice danger';
            message.textContent = 'That address is not 0x followed by 40 hex characters.';
            message.style.display = '';
            return;
          }
          setConfig({ network: networkSelect.value, contract: address });
          toast(address ? 'Court configured.' : 'Contract address cleared. Read-only mode.', 'ok');
          close();
          landingCache = { at: 0, stats: null, policy: null };
        }
      }, 'Save settings')
    ])
  ]);
  backdrop.appendChild(panel);
  host.appendChild(backdrop);
  contractInput.focus();

  function close() { backdrop.remove(); document.removeEventListener('keydown', onKey); }
  function onKey(event) { if (event.key === 'Escape') close(); }
  document.addEventListener('keydown', onKey);
}

const ctx = {
  navigate: navigate,
  openSettings: openSettings,
  connect: function () { connectWallet().catch(toastError); }
};

async function ensureLandingStats() {
  const fresh = Date.now() - landingCache.at < 20000 && landingCache.stats;
  if (fresh || !hasContract()) return landingCache;
  try {
    const results = await Promise.all([
      readContract('get_court_stats', []),
      readContract('get_policy', [])
    ]);
    landingCache = { at: Date.now(), stats: results[0], policy: results[1] };
  } catch (err) {
    return landingCache;
  }
  return landingCache;
}

function render() {
  const previous = route;
  route = parseRoute();
  paintNav();
  paintWallet();
  appRoot.replaceChildren();

  if (route.name === 'court') {
    appRoot.appendChild(renderCourt(ctx));
    return;
  }
  if (route.name === 'lease') {
    if (!/^L[0-9]{1,9}$/.test(route.leaseId)) {
      appRoot.appendChild(notFound('That case id is not shaped like L0, L1, ...'));
      return;
    }
    appRoot.appendChild(renderLease(ctx, route.leaseId));
    return;
  }
  if (route.name === 'missing') {
    appRoot.appendChild(notFound('That route does not exist on this court.'));
    return;
  }

  const fresh = Date.now() - landingCache.at < 20000 && landingCache.stats;
  appRoot.appendChild(renderLanding({
    navigate: navigate,
    openSettings: openSettings,
    stats: landingCache.stats,
    policy: landingCache.policy
  }));
  if (hasContract() && !fresh) {
    ensureLandingStats().then(function () {
      if (route.name === 'home' && previous.name === 'home' && landingCache.stats) render();
    });
  }
}

function notFound(message) {
  return el('div', { class: 'wrap page' }, el('div', { class: 'card empty' }, [
    el('h1', { style: 'font-size:30px' }, 'Not on this docket'),
    el('p', { class: 'muted' }, message),
    el('div', { class: 'btn-row', style: 'justify-content:center' }, [
      link('#/court', 'Go to the docket', { class: 'btn btn-sm' }),
      link('#/', 'Back to the landing page', { class: 'btn btn-ghost btn-sm' })
    ])
  ]));
}

if (walletButton) {
  walletButton.addEventListener('click', function () {
    if (isConnected()) {
      toast('Connected as ' + getAccount(), 'ok');
    } else {
      connectWallet().catch(toastError);
    }
  });
}
if (settingsButton) settingsButton.addEventListener('click', openSettings);

window.addEventListener('court:wallet', function () { paintWallet(); render(); });
window.addEventListener('court:config', function () { render(); });
window.addEventListener('hashchange', render);

window.addEventListener('error', function (event) {
  if (event && event.message) toast(String(event.message), 'error');
});
window.addEventListener('unhandledrejection', function (event) {
  if (event && event.reason) toastError(event.reason);
});

async function restoreWallet() {
  const injected = window.ethereum;
  if (!injected) return;
  try {
    const accounts = await injected.request({ method: 'eth_accounts' });
    if (Array.isArray(accounts) && accounts.length) await connectWallet(injected);
  } catch (err) { /* a locked wallet is not an error */ }
}

const networkLabel = document.getElementById('network-label');
if (networkLabel) networkLabel.textContent = CHAINS[getConfig().network].label;

paintWallet();
render();
restoreWallet();
