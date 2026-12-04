/* GenLayer onchain client for DepositCourt: config, EIP-6963 wallets, reads, writes. */

import { createClient } from 'genlayer-js';
import { localnet, studionet, testnetBradbury } from 'genlayer-js/chains';
import { TransactionStatus } from 'genlayer-js/types';
import { rpcClear, rpcRead, readKey, READ_TTL_MS } from './rpc.js';

const CHAINS = {
  studionet: { key: 'studionet', label: 'Studio testnet', chain: studionet },
  localnet: { key: 'localnet', label: 'Localnet', chain: localnet },
  testnet_bradbury: { key: 'testnet_bradbury', label: 'Bradbury testnet', chain: testnetBradbury }
};

const STORAGE_KEY = 'depositcourt.config.v1';
const WALLET_STORAGE_KEY = 'depositcourt.wallet.v1';
const DEFAULT_CONFIG = { network: 'studionet', contract: '0x56a95BE5983dc099aACBD3AB06adDF71D7DbeAd6' };

function loadConfig() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return Object.assign({}, DEFAULT_CONFIG);
    const parsed = JSON.parse(raw);
    const network = CHAINS[parsed.network] ? parsed.network : DEFAULT_CONFIG.network;
    return { network: network, contract: typeof parsed.contract === 'string' ? parsed.contract : '' };
  } catch (err) {
    return Object.assign({}, DEFAULT_CONFIG);
  }
}

let config = loadConfig();
let account = '';
let readClient = null;
let writeClient = null;
let listeners = [];

// -- wallet state ------------------------------------------------------------

// EIP-6963 lets several installed wallets announce themselves instead of all
// fighting over window.ethereum. We remember every announcement, then let the
// user pick one. Only one provider is ever attached at a time, so account and
// chain events cannot race each other.
const announced = new Map();
let activeWallet = null;
let chainId = '';
let connecting = null;
let restoring = null;
let walletEpoch = 0;
let boundProvider = null;
let boundHandlers = null;

function emit(event, detail) {
  window.dispatchEvent(new CustomEvent(event, { detail: detail || {} }));
  listeners.forEach(function (fn) {
    try { fn(event, detail); } catch (err) { /* one bad listener must not break the app */ }
  });
}

function announce(event) {
  const detail = event && event.detail;
  if (!detail || !detail.info || !detail.provider) return;
  const info = detail.info;
  if (!info.rdns || !info.name) return;
  if (announced.has(info.rdns)) return;
  announced.set(info.rdns, { id: info.rdns, name: String(info.name), icon: String(info.icon || ''), provider: detail.provider });
  emit('court:providers', { wallets: listWallets() });
}

function requestAnnouncements() {
  try { window.dispatchEvent(new Event('eip6963:requestProvider')); } catch (err) { /* older browsers */ }
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('eip6963:announceProvider', announce);
  requestAnnouncements();
}

function legacyWallet() {
  const injected = typeof window !== 'undefined' ? window.ethereum : null;
  if (!injected) return null;
  return { id: 'injected', name: 'Browser wallet', icon: '', provider: injected };
}

export function listWallets() {
  const wallets = Array.from(announced.values()).sort(function (a, b) { return a.name.localeCompare(b.name); });
  if (!wallets.length) {
    const legacy = legacyWallet();
    if (legacy) wallets.push({ id: legacy.id, name: legacy.name, icon: legacy.icon });
  }
  return wallets.map(function (wallet) { return { id: wallet.id, name: wallet.name, icon: wallet.icon }; });
}

function walletFor(id) {
  if (id && announced.has(id)) return announced.get(id);
  if (id === 'injected') return legacyWallet();
  return null;
}

function pickWallet(id) {
  if (id) {
    const chosen = walletFor(id);
    if (!chosen) throw new Error('That wallet is no longer available. Pick another one.');
    return chosen;
  }
  if (activeWallet) return activeWallet;
  const stored = readStoredWalletId();
  if (stored) {
    const remembered = walletFor(stored);
    if (remembered) return remembered;
  }
  const wallets = Array.from(announced.values());
  if (wallets.length === 1) return wallets[0];
  if (!wallets.length) {
    const legacy = legacyWallet();
    if (legacy) return legacy;
    throw new Error('No EIP-1193 wallet found. Install MetaMask, Rabby, or another browser wallet.');
  }
  throw new Error('Several wallets are available. Choose one to connect.');
}

function readStoredWalletId() {
  try { return window.localStorage.getItem(WALLET_STORAGE_KEY) || ''; } catch (err) { return ''; }
}

function storeWalletId(id) {
  try {
    if (id) window.localStorage.setItem(WALLET_STORAGE_KEY, id);
    else window.localStorage.removeItem(WALLET_STORAGE_KEY);
  } catch (err) { /* storage may be disabled */ }
}

function unbindProvider() {
  if (boundProvider && boundHandlers) {
    if (typeof boundProvider.removeListener === 'function') {
      try {
        boundProvider.removeListener('accountsChanged', boundHandlers.onAccounts);
        boundProvider.removeListener('chainChanged', boundHandlers.onChain);
      } catch (err) { /* some wallets throw on detach */ }
    }
  }
  boundProvider = null;
  boundHandlers = null;
}

function bindProvider(wallet) {
  if (boundProvider === wallet.provider) return;
  unbindProvider();
  const onAccounts = function (next) {
    const list = Array.isArray(next) ? next : [];
    account = list.length ? String(list[0]) : '';
    writeClient = null;
    emit('court:wallet', walletState());
  };
  const onChain = function (next) {
    chainId = String(next || '').toLowerCase();
    writeClient = null;
    emit('court:wallet', walletState());
  };
  if (typeof wallet.provider.on === 'function') {
    wallet.provider.on('accountsChanged', onAccounts);
    wallet.provider.on('chainChanged', onChain);
    boundProvider = wallet.provider;
    boundHandlers = { onAccounts: onAccounts, onChain: onChain };
  }
}

async function providerChainId(provider) {
  try {
    const value = await provider.request({ method: 'eth_chainId' });
    return String(value || '').toLowerCase();
  } catch (err) {
    return '';
  }
}

export function getExpectedChainId() {
  return chainMeta(config.network).chainIdHex;
}

export function walletState() {
  const expected = getExpectedChainId();
  return {
    account: account,
    connected: Boolean(account),
    walletId: activeWallet ? activeWallet.id : '',
    walletName: activeWallet ? activeWallet.name : '',
    chainId: chainId,
    expectedChainId: expected,
    chainOk: Boolean(account) && (chainId === expected || chainId === ''),
    network: config.network,
    networkLabel: CHAINS[config.network].label
  };
}

async function activate(wallet, nextAccount) {
  activeWallet = wallet;
  account = String(nextAccount || '');
  storeWalletId(wallet.id);
  bindProvider(wallet);
  chainId = await providerChainId(wallet.provider);
  writeClient = null;
  emit('court:wallet', walletState());
}

export function connectWallet(walletId) {
  if (connecting) return connecting;
  walletEpoch = walletEpoch + 1;
  const epoch = walletEpoch;
  connecting = Promise.resolve()
    .then(async function () {
      const wallet = pickWallet(walletId);
      const accounts = await wallet.provider.request({ method: 'eth_requestAccounts' });
      const list = Array.isArray(accounts) ? accounts : [];
      if (epoch !== walletEpoch) throw new Error('The wallet request was superseded.');
      if (!list.length) throw new Error('The wallet returned no account.');
      await activate(wallet, list[0]);
      try {
        await ensureWalletChain();
      } catch (err) {
        // Staying connected on the wrong chain is fine: the app shows the
        // mismatch and retries the switch when a transaction is sent.
      }
      return account;
    })
    .finally(function () { connecting = null; });
  return connecting;
}

export function disconnectWallet() {
  walletEpoch = walletEpoch + 1;
  unbindProvider();
  activeWallet = null;
  account = '';
  chainId = '';
  writeClient = null;
  storeWalletId('');
  emit('court:wallet', walletState());
}

export function restoreWallet() {
  if (restoring) return restoring;
  restoring = Promise.resolve()
    .then(async function () {
      requestAnnouncements();
      await new Promise(function (resolve) { setTimeout(resolve, 90); });
      const stored = readStoredWalletId();
      let wallet = stored ? walletFor(stored) : null;
      if (!wallet) {
        const wallets = Array.from(announced.values());
        if (wallets.length === 1) wallet = wallets[0];
      }
      if (!wallet) return null;
      const epoch = walletEpoch;
      let accounts;
      try {
        // eth_accounts is the silent path: no prompt, no competing request.
        accounts = await wallet.provider.request({ method: 'eth_accounts' });
      } catch (err) {
        return null;
      }
      if (epoch !== walletEpoch) return null;
      const list = Array.isArray(accounts) ? accounts : [];
      if (!list.length) return null;
      await activate(wallet, list[0]);
      return account;
    })
    .finally(function () { restoring = null; });
  return restoring;
}

export function getChainMeta(name) {
  const entry = CHAINS[name || config.network] || CHAINS.studionet;
  const chain = entry.chain;
  const rpcUrls = chain.rpcUrls && chain.rpcUrls.default && chain.rpcUrls.default.http;
  const explorer = chain.blockExplorers && chain.blockExplorers.default ? chain.blockExplorers.default.url : '';
  const native = chain.nativeCurrency || { name: 'GEN', symbol: 'GEN', decimals: 18 };
  return {
    key: entry.key,
    label: entry.label,
    chainId: Number(chain.id),
    chainIdHex: '0x' + Number(chain.id).toString(16),
    name: String(chain.name || entry.label),
    rpcUrl: rpcUrls && rpcUrls.length ? String(rpcUrls[0]) : '',
    explorer: explorer ? String(explorer) : '',
    nativeCurrency: { name: native.name, symbol: native.symbol, decimals: native.decimals }
  };
}

function chainMeta(name) {
  return getChainMeta(name);
}

function sameChain(a, b) {
  return String(a || '').toLowerCase() === String(b || '').toLowerCase();
}

function chainSwitchError(meta, err) {
  const code = err && err.code;
  if (code === 4001 || code === '4001') {
    return new Error('You rejected the network switch. Switch your wallet to ' + meta.name + ' to send this transaction.');
  }
  return new Error('Could not switch the wallet to ' + meta.name + '. Add the network manually and try again.');
}

export async function ensureWalletChain() {
  if (!activeWallet) throw new Error('Connect a wallet first.');
  const meta = getChainMeta(config.network);
  const current = await providerChainId(activeWallet.provider);
  chainId = current;
  if (sameChain(current, meta.chainIdHex)) {
    emit('court:wallet', walletState());
    return meta;
  }
  try {
    await activeWallet.provider.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: meta.chainIdHex }]
    });
  } catch (err) {
    const unknown = err && (err.code === 4902 || err.code === '4902' || /unrecognized|not added|unknown chain/i.test(String((err.data && err.data.originalError && err.data.originalError.message) || err.message || '')));
    if (!unknown) throw chainSwitchError(meta, err);
    try {
      await activeWallet.provider.request({
        method: 'wallet_addEthereumChain',
        params: [{
          chainId: meta.chainIdHex,
          chainName: meta.name,
          nativeCurrency: meta.nativeCurrency,
          rpcUrls: [meta.rpcUrl],
          blockExplorerUrls: meta.explorer ? [meta.explorer] : []
        }]
      });
      await activeWallet.provider.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: meta.chainIdHex }]
      });
    } catch (addErr) {
      throw chainSwitchError(meta, addErr);
    }
  }
  const after = await providerChainId(activeWallet.provider);
  chainId = after;
  if (!sameChain(after, meta.chainIdHex)) throw new Error('Your wallet did not switch to ' + meta.name + '.');
  writeClient = null;
  emit('court:wallet', walletState());
  return meta;
}

// -- config ------------------------------------------------------------------

export function getConfig() { return Object.assign({}, config); }

export function setConfig(patch) {
  const next = Object.assign({}, config, patch || {});
  if (!CHAINS[next.network]) next.network = DEFAULT_CONFIG.network;
  next.contract = String(next.contract || '').trim();
  config = next;
  try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config)); } catch (err) { /* storage may be disabled */ }
  readClient = null;
  writeClient = null;
  rpcClear();
  emit('court:config', config);
  emit('court:wallet', walletState());
  return getConfig();
}

export function getNetworkLabel(name) {
  return (CHAINS[name || config.network] || CHAINS.studionet).label;
}

export function getChain() {
  return (CHAINS[config.network] || CHAINS.studionet).chain;
}

export function hasContract() { return /^0x[0-9a-fA-F]{40}$/.test(config.contract); }

export function getAccount() { return account; }

export function isConnected() { return Boolean(account); }

export function shortAddress(value) {
  const text = String(value || '');
  if (text.length <= 12) return text;
  return text.slice(0, 6) + '...' + text.slice(-4);
}

export function getReadClient() {
  if (readClient) return readClient;
  readClient = createClient({
    chain: getChain(),
    provider: {
      request: async function () {
        throw new Error('The read-only client has no wallet provider.');
      }
    }
  });
  return readClient;
}

export function getWriteClient() {
  if (!account) throw new Error('Connect a wallet first.');
  if (!activeWallet) throw new Error('Connect a wallet first.');
  if (!writeClient) {
    writeClient = createClient({
      chain: getChain(),
      account: account,
      provider: activeWallet.provider
    });
  }
  return writeClient;
}

export function onWalletChange(fn) {
  listeners.push(fn);
  return function () { listeners = listeners.filter(function (item) { return item !== fn; }); };
}

export async function readContract(functionName, args) {
  if (!hasContract()) throw new Error('Set the DepositCourt contract address first.');
  const client = getReadClient();
  const callArgs = args || [];
  return rpcRead(readKey(functionName, callArgs), READ_TTL_MS, function () {
    return client.readContract({
      address: config.contract,
      functionName: functionName,
      args: callArgs
    });
  });
}

export function normalizeError(err) {
  if (!err) return 'Unknown error.';
  const code = err && err.code;
  if (code === 4001 || code === '4001') return 'You rejected the request in your wallet.';
  const message = err.message || String(err);
  const expected = message.match(/\[EXPECTED\]\s*([\s\S]*)/);
  if (expected) return expected[1].trim();
  const llm = message.match(/\[LLM_ERROR\]\s*([\s\S]*)/);
  if (llm) return 'The adjudication model failed: ' + llm[1].trim();
  const json = message.match(/message\s*[:=]\s*"?([^"\n]+)/i);
  const text = (json && json[1]) || message;
  return text.replace(/^Error:\s*/i, '').slice(0, 320);
}

function receiptOutcome(receipt) {
  if (!receipt || typeof receipt !== 'object') return { ok: false, status: 'UNKNOWN', exec: '' };
  const lifecycle = receipt.lifecycle;
  if (lifecycle && typeof lifecycle === 'object' && lifecycle.state === 'finalized') {
    const outcome = String(lifecycle.outcome || '').toUpperCase();
    return { ok: outcome === 'ACCEPTED' || outcome === 'SUCCESS' || outcome === '', status: 'FINALIZED', exec: outcome };
  }
  const status = String(receipt.statusName || receipt.status || '').toUpperCase();
  const exec = String(receipt.txExecutionResultName || receipt.tx_execution_result_name || receipt.resultName || '').toUpperCase();
  const ok = status === 'FINALIZED' && (exec === 'FINISHED_WITH_RETURN' || exec === 'SUCCESS' || exec === '');
  return { ok: ok, status: status, exec: exec };
}

export const MESSAGE_METHODS = ['withdraw', 'appeal'];
export const MESSAGE_FEE_BUDGET = 10000000000000000n;
const MESSAGE_GAS_LIMIT = 1000000n;
const MESSAGE_MAX_GAS_PRICE = 1000000000n;
const ROOT_PARENT_INDEX = (1n << 256n) - 1n;
const CALL_KEY_UNNAMED = '0x' + '0'.repeat(64);

// GenVM requires one explicit allocation per external transfer: a fee-params
// blob with a child gas limit at or above the network minimum, and a budget.
function externalFeeParams() {
  return '0x' + MESSAGE_GAS_LIMIT.toString(16).padStart(64, '0') + MESSAGE_MAX_GAS_PRICE.toString(16).padStart(64, '0');
}

function messageAllocations(recipients) {
  return recipients.map(function (recipient) {
    return {
      messageType: 0,
      onAcceptance: false,
      parentIndex: ROOT_PARENT_INDEX.toString(),
      recipient: recipient,
      callKey: CALL_KEY_UNNAMED,
      budget: MESSAGE_FEE_BUDGET.toString(),
      feeParams: externalFeeParams()
    };
  });
}

export async function writeContract(functionName, args, value, options) {
  if (!hasContract()) throw new Error('Set the DepositCourt contract address first.');
  if (!isConnected()) throw new Error('Connect a wallet before sending a transaction.');
  await ensureWalletChain();
  const client = getWriteClient();
  const amount = value == null ? BigInt(0) : BigInt(value);
  const write = {
    address: config.contract,
    functionName: functionName,
    args: args || [],
    value: amount
  };
  let fees;
  try {
    // `withdraw` emits an external GEN transfer to the claim winner. The fee
    // estimator needs a positive message-fee budget or the child message is
    // quoted below the network minimum and the write is rejected.
    let estimateOptions = {};
    if (MESSAGE_METHODS.includes(functionName)) {
      const recipients = [];
      const extra = (options && options.recipients) || [];
      [getAccount()].concat(extra).forEach(function (address) {
        if (!address) return;
        const text = String(address);
        if (!recipients.some(function (seen) { return seen.toLowerCase() === text.toLowerCase(); })) recipients.push(text);
      });
      estimateOptions = {
        totalMessageFees: (MESSAGE_FEE_BUDGET * BigInt(recipients.length)).toString(),
        messageAllocations: messageAllocations(recipients)
      };
    }
    const estimate = await client.estimateTransactionFeesForWrite(Object.assign({}, write, estimateOptions));
    fees = { distribution: estimate.distribution, feeValue: estimate.feeValue };
    if (estimate.messageAllocations) fees.messageAllocations = estimate.messageAllocations;
  } catch (err) {
    throw new Error('Could not estimate the network fee: ' + normalizeError(err));
  }
  emit('court:tx', { functionName: functionName, status: 'submitted' });
  const txHash = await client.writeContract(Object.assign({}, write, { fees: fees }));
  emit('court:tx', { hash: txHash, functionName: functionName, status: 'pending' });
  let receipt;
  try {
    receipt = await client.waitForTransactionReceipt({
      hash: txHash,
      status: TransactionStatus.FINALIZED
    });
  } catch (err) {
    emit('court:tx', { hash: txHash, functionName: functionName, status: 'error', error: normalizeError(err) });
    throw err;
  }
  const outcome = receiptOutcome(receipt);
  emit('court:tx', {
    hash: txHash,
    functionName: functionName,
    status: outcome.ok ? 'finalized' : 'failed',
    receipt: receipt
  });
  if (!outcome.ok) {
    throw new Error('Transaction ' + outcome.status + (outcome.exec ? ' / ' + outcome.exec : '') + '.');
  }
  rpcClear();
  return { hash: txHash, receipt: receipt };
}

export { CHAINS };
