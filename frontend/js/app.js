/* DepositCourt SPA: hash router, top bar, wallet picker and court settings. */

import { CHAINS, connectWallet, disconnectWallet, ensureWalletChain, getAccount, getChainMeta, getConfig, getNetworkLabel, hasContract, isConnected, listWallets, readContract, restoreWallet, setConfig, shortAddress, walletState } from './chain.js';
import { formField } from './forms.js';
import { copyText, el, link, toast, toastError } from './ui.js';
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

function paintNetwork() {
  const label = document.getElementById('network-label');
  if (label) {
    label.textContent = getNetworkLabel();
    label.title = 'Court network: ' + getNetworkLabel() + '. The wallet must match it to send transactions.';
  }
}

function paintWallet() {
  if (!walletButton) return;
  const state = walletState();
  walletButton.classList.toggle('connected', state.connected);
  walletButton.classList.toggle('warn', state.connected && !state.chainOk);
  if (!state.connected) {
    walletButton.textContent = 'Connect wallet';
    walletButton.title = 'Choose an installed EIP-1193 wallet';
    return;
  }
  walletButton.textContent = shortAddress(state.account) + (state.chainOk ? '' : ' \u00b7 wrong network');
  walletButton.title = (state.walletName || 'Browser wallet') + ' \u00b7 ' + state.account + (state.chainOk ? '' : ' \u00b7 switch to ' + getNetworkLabel());
}

function makeModal(children) {
  const host = document.getElementById('modal-root');
  if (host.querySelector('.modal-backdrop')) return null;
  const backdrop = el('div', {
    class: 'modal-backdrop',
    role: 'dialog',
    'aria-modal': 'true',
    onClick: function (event) { if (event.target === backdrop) close(); }
  });
  const panel = el('div', { class: 'modal' }, children);
  backdrop.appendChild(panel);
  host.appendChild(backdrop);
  function close() { backdrop.remove(); document.removeEventListener('keydown', onKey); }
  function onKey(event) { if (event.key === 'Escape') close(); }
  document.addEventListener('keydown', onKey);
  return { backdrop: backdrop, panel: panel, close: close };
}

function walletIcon(wallet, size) {
  if (wallet.icon && /^data:image\//.test(wallet.icon)) {
    return el('img', { class: 'wallet-icon', src: wallet.icon, alt: '', width: size || 28, height: size || 28 });
  }
  const letter = String(wallet.name || '?').trim().charAt(0).toUpperCase() || '?';
  return el('span', { class: 'wallet-icon wallet-icon-fallback', 'aria-hidden': 'true' }, letter);
}

function openNoWallet() {
  const dialog = makeModal([
    el('h3', null, 'No wallet installed'),
    el('p', { class: 'muted' }, 'DepositCourt connects through EIP-1193 browser wallets. Install MetaMask, Rabby, Coinbase Wallet or another wallet that announces itself to the page, then reload.'),
    el('div', { class: 'notice' }, 'Reading cases needs no wallet. You only need one to fund, claim, contest, adjudicate or withdraw.'),
    el('div', { class: 'modal-actions' }, [
      el('button', { class: 'btn btn-ghost', type: 'button', onClick: function () { if (dialog) dialog.close(); } }, 'Close'),
      el('a', { class: 'btn btn-primary', href: 'https://metamask.io/download/', target: '_blank', rel: 'noopener noreferrer' }, 'Get MetaMask')
    ])
  ]);
}

function openWalletPicker(wallets) {
  const state = walletState();
  const rows = wallets.map(function (wallet) {
    const button = el('button', {
      class: 'wallet-choice',
      type: 'button',
      'aria-label': 'Connect ' + wallet.name
    }, [
      walletIcon(wallet, 32),
      el('span', { class: 'wallet-choice-name' }, wallet.name),
      state.walletId === wallet.id ? el('span', { class: 'wallet-choice-tag' }, 'last used') : null
    ]);
    button.addEventListener('click', function () {
      const all = rows.map(function (row) { return row.button; });
      all.forEach(function (node) { node.disabled = true; });
      button.classList.add('busy');
      const label = button.querySelector('.wallet-choice-name');
      if (label) label.textContent = 'Waiting for ' + wallet.name + '\u2026';
      connectWallet(wallet.id)
        .then(function () {
          if (dialog) dialog.close();
          toast('Connected as ' + shortAddress(getAccount()), 'ok');
        })
        .catch(function (err) {
          all.forEach(function (node) { node.disabled = false; });
          button.classList.remove('busy');
          if (label) label.textContent = wallet.name;
          toastError(err);
        });
    });
    return { button: button, wallet: wallet };
  });

  const dialog = makeModal([
    el('h3', null, 'Choose a wallet'),
    el('p', { class: 'muted' }, 'Each wallet announces itself to the page. You pick the one that signs \u2014 the app never silently jumps between installed wallets.'),
    el('div', { class: 'wallet-list' }, rows.map(function (row) { return row.button; })),
    el('p', { class: 'faint small', style: 'margin:16px 0 0' }, 'Wallet connection is handled by EIP-6963 discovery. A previous session reconnects without a prompt; a new connection always asks your wallet.')
  ]);
}

function beginConnect() {
  if (isConnected()) { openWalletMenu(); return; }
  const wallets = listWallets();
  if (!wallets.length) { openNoWallet(); return; }
  if (wallets.length === 1) {
    connectWallet(wallets[0].id)
      .then(function () { toast('Connected as ' + shortAddress(getAccount()), 'ok'); })
      .catch(toastError);
    return;
  }
  openWalletPicker(wallets);
}

function openWalletMenu() {
  const state = walletState();
  if (!state.connected) { beginConnect(); return; }
  const meta = getChainMeta();
  const copy = el('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, 'Copy address');
  const switchButton = el('button', {
    class: 'btn btn-primary btn-sm',
    type: 'button'
  }, state.chainOk ? 'Network is ready' : 'Switch to ' + meta.label);
  if (state.chainOk) switchButton.disabled = true;

  copy.addEventListener('click', function () {
    copyText(state.account, 'Address copied.');
  });

  switchButton.addEventListener('click', function () {
    switchButton.disabled = true;
    switchButton.textContent = 'Switching\u2026';
    ensureWalletChain()
      .then(function (target) {
        toast('Wallet is on ' + target.label + '.', 'ok');
        if (dialog) dialog.close();
      })
      .catch(function (err) {
        switchButton.disabled = false;
        switchButton.textContent = 'Switch to ' + meta.label;
        toastError(err);
      });
  });

  const disconnect = el('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, 'Disconnect');
  disconnect.addEventListener('click', function () {
    disconnectWallet();
    if (dialog) dialog.close();
    toast('Wallet disconnected.', 'ok');
  });

  const dialog = makeModal([
    el('h3', null, 'Your wallet'),
    el('div', { class: 'wallet-account' }, [
      walletIcon({ name: state.walletName, icon: '' }, 36),
      el('div', null, [
        el('div', { class: 'wallet-account-name' }, state.walletName || 'Browser wallet'),
        el('div', { class: 'mono small muted' }, state.account)
      ])
    ]),
    el('dl', { class: 'kv', style: 'margin-top:18px' }, [
      el('div', { class: 'kv-row' }, [el('dt', null, 'Court network'), el('dd', null, meta.label)]),
      el('div', { class: 'kv-row' }, [el('dt', null, 'Wallet chain'), el('dd', null, state.chainOk ? 'Matches court network' : 'Different network')])
    ]),
    state.chainOk ? null : el('div', { class: 'notice warn' }, 'The court is configured for ' + meta.label + '. Switch networks before sending a transaction; reads still work.'),
    el('div', { class: 'modal-actions', style: 'justify-content:flex-start;flex-wrap:wrap' }, [
      copy,
      switchButton,
      disconnect
    ])
  ]);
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
  connect: beginConnect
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
  paintNetwork();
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
    if (isConnected()) openWalletMenu();
    else beginConnect();
  });
}
if (settingsButton) settingsButton.addEventListener('click', openSettings);

window.addEventListener('court:wallet', function () { paintWallet(); render(); });
window.addEventListener('court:config', function () { paintNetwork(); paintWallet(); render(); });
window.addEventListener('court:providers', function () { paintWallet(); });
window.addEventListener('hashchange', render);

window.addEventListener('error', function (event) {
  if (event && event.message) toast(String(event.message), 'error');
});
window.addEventListener('unhandledrejection', function (event) {
  if (event && event.reason) toastError(event.reason);
});

paintNetwork();
paintWallet();
render();
restoreWallet().catch(function () { /* a locked or absent wallet is not an error */ });
