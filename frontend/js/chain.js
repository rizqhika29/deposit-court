/* GenLayer onchain client for DepositCourt: config, wallet, reads, writes. */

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
const DEFAULT_CONFIG = { network: 'studionet', contract: '0x248408ea876Ceecac5AD428332022b5993C89E6D' };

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
let account = null;
let provider = null;
let readClient = null;
let writeClient = null;
let listeners = [];

function emit(event, detail) {
  window.dispatchEvent(new CustomEvent(event, { detail: detail || {} }));
  listeners.forEach(function (fn) {
    try { fn(event, detail); } catch (err) { /* one bad listener must not break the app */ }
  });
}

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

export function isConnected() { return !!account; }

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
  if (!writeClient) {
    writeClient = createClient({
      chain: getChain(),
      account: account,
      provider: provider || window.ethereum
    });
  }
  return writeClient;
}

export function onWalletChange(fn) {
  listeners.push(fn);
  return function () { listeners = listeners.filter(function (item) { return item !== fn; }); };
}

export async function connectWallet(explicitProvider) {
  const p = explicitProvider || window.ethereum;
  if (!p) throw new Error('No wallet provider found. Install MetaMask or another EIP-1193 wallet.');
  const accounts = await p.request({ method: 'eth_requestAccounts' });
  const list = Array.isArray(accounts) ? accounts : [];
  if (!list.length) throw new Error('The wallet returned no account.');
  account = list[0];
  provider = p;
  writeClient = null;
  if (typeof p.on === 'function') {
    p.on('accountsChanged', function (next) {
      const nextAccounts = Array.isArray(next) ? next : [];
      account = nextAccounts.length ? nextAccounts[0] : null;
      writeClient = null;
      emit('court:wallet', { account: account, connected: !!account });
    });
    p.on('chainChanged', function () {
      writeClient = null;
      emit('court:wallet', { account: account, connected: !!account });
    });
  }
  emit('court:wallet', { account: account, connected: true });
  return account;
}

export async function disconnectWallet() {
  account = null;
  provider = null;
  writeClient = null;
  emit('court:wallet', { account: null, connected: false });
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