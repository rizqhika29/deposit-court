/* Formatting, parsing and display metadata for DepositCourt. */

export const CATEGORIES = [
  { value: 'cleaning', label: 'Cleaning', physical: true },
  { value: 'damage', label: 'Damage', physical: true },
  { value: 'missing_item', label: 'Missing item', physical: true },
  { value: 'unpaid_rent', label: 'Unpaid rent', physical: false },
  { value: 'utilities', label: 'Utilities', physical: false },
  { value: 'other', label: 'Other', physical: false }
];

export const STATUS_META = {
  open: { label: 'Open', className: 'open' },
  active: { label: 'Active', className: 'active' },
  checkout: { label: 'Checkout', className: 'checkout' },
  claimed: { label: 'Claimed', className: 'claimed' },
  disputed: { label: 'Disputed', className: 'disputed' },
  resolved: { label: 'Resolved', className: 'resolved' },
  final: { label: 'Final', className: 'final' },
  cancelled: { label: 'Cancelled', className: 'cancelled' }
};

export function statusMeta(status) {
  return STATUS_META[status] || { label: status || 'Unknown', className: '' };
}

export function formatGen(atto, options) {
  const opts = options || {};
  let value;
  try { value = BigInt(atto == null ? 0 : atto); } catch (err) { return '0 GEN'; }
  const negative = value < 0;
  if (negative) value = -value;
  const whole = value / 1000000000000000000n;
  const fraction = value % 1000000000000000000n;
  let digits = fraction.toString().padStart(18, '0');
  const places = opts.places == null ? 2 : opts.places;
  if (places <= 0) {
    digits = '';
  } else {
    digits = opts.trim === false ? digits.slice(0, places) : digits.slice(0, places).replace(/0+$/, '');
  }
  const number = whole.toLocaleString('en-US') + (digits ? '.' + digits : '');
  return (negative ? '-' : '') + number + (opts.suffix === false ? '' : ' GEN');
}

export function parseGenToAtto(input) {
  const text = String(input == null ? '' : input).trim().replace(/,/g, '');
  if (!text) throw new Error('Enter an amount in GEN.');
  const match = text.match(/^([0-9]+)(?:\.([0-9]{0,18}))?$/);
  if (!match) throw new Error('Amounts use digits and at most 18 decimals, for example 10.5.');
  const whole = match[1];
  const fraction = (match[2] || '').padEnd(18, '0');
  const atto = BigInt(whole) * 1000000000000000000n + BigInt(fraction || '0');
  if (atto <= 0n) throw new Error('The amount must be positive.');
  return atto.toString();
}

export function shortHash(hash) {
  const text = String(hash || '');
  if (text.length <= 16) return text;
  return text.slice(0, 10) + '...' + text.slice(-6);
}

export function shortAddress(value) {
  const text = String(value || '');
  if (text.length <= 12) return text;
  return text.slice(0, 6) + '...' + text.slice(-4);
}

export function formatDate(iso) {
  if (!iso) return 'not yet';
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return String(iso);
  return when.toLocaleString('en-US', {
    year: 'numeric', month: 'short', day: '2-digit',
    hour: '2-digit', minute: '2-digit', timeZoneName: 'short'
  });
}

export function formatTs(seconds) {
  const value = Number(seconds);
  if (!value || value <= 0) return 'not yet';
  return formatDate(new Date(value * 1000).toISOString());
}

export function relativeTime(targetSeconds, nowSeconds) {
  const target = Number(targetSeconds) || 0;
  const now = Number(nowSeconds) || Math.floor(Date.now() / 1000);
  if (target <= 0) return { text: '', state: 'none' };
  let delta = Math.floor(target - now);
  if (delta <= 0) {
    const past = Math.abs(delta);
    return { text: 'closed ' + humanDuration(past) + ' ago', state: 'expired' };
  }
  const state = delta < 86400 ? 'soon' : 'open';
  return { text: 'in ' + humanDuration(delta), state: state };
}

export function humanDuration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (days > 0) return days + 'd ' + hours + 'h';
  if (hours > 0) return hours + 'h ' + minutes + 'm';
  if (minutes > 0) return minutes + 'm';
  return total + 's';
}

export function cleanText(value, limit) {
  const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  return limit ? text.slice(0, limit) : text;
}

export function parseJsonArray(text, what) {
  let parsed;
  try { parsed = JSON.parse(String(text || '[]')); } catch (err) { throw new Error(what + ' must be valid JSON.'); }
  if (!Array.isArray(parsed)) throw new Error(what + ' must be a JSON array.');
  return parsed;
}

export function parseEvidenceText(text) {
  const parsed = parseJsonArray(text, 'Evidence');
  return parsed.map(function (entry, index) {
    if (!entry || typeof entry !== 'object') throw new Error('Evidence entry ' + (index + 1) + ' must be an object.');
    const url = cleanText(entry.url);
    if (!url) throw new Error('Evidence entry ' + (index + 1) + ' needs a URL.');
    const kind = entry.kind === 'image' ? 'image' : 'page';
    return { url: url, kind: kind, label: cleanText(entry.label) || url };
  });
}

export function parseClaimItemsText(text) {
  const parsed = parseJsonArray(text, 'Claim items');
  return parsed.map(function (entry, index) {
    if (!entry || typeof entry !== 'object') throw new Error('Claim item ' + (index + 1) + ' must be an object.');
    const id = cleanText(entry.id, 16);
    const label = cleanText(entry.label, 140);
    const category = cleanText(entry.category);
    if (!id) throw new Error('Claim item ' + (index + 1) + ' needs an id.');
    if (!label) throw new Error('Claim item ' + (index + 1) + ' needs a label.');
    if (!CATEGORIES.some(function (item) { return item.value === category; })) {
      throw new Error('Claim item ' + (index + 1) + ' has an unknown category.');
    }
    let amount;
    try { amount = BigInt(String(entry.amount_atto)); } catch (err) { throw new Error('Claim item ' + (index + 1) + ' needs an integer amount.'); }
    if (amount <= 0n) throw new Error('Claim item ' + (index + 1) + ' must be positive.');
    return { id: id, label: label, category: category, amount_atto: amount.toString() };
  });
}

export function itemsTotalAtto(items) {
  return (items || []).reduce(function (sum, item) {
    try { return sum + BigInt(item.amount_atto || item.amount || 0); } catch (err) { return sum; }
  }, 0n);
}

export function flagLabel(flag) {
  const map = {
    INJECTION_FLAG: 'Prompt injection detected',
    NO_CLAIM_EVIDENCE: 'No claim evidence readable',
    EVIDENCE_PARTIAL: 'Some evidence unreadable',
    APPEAL: 'Decided on appeal',
    TENANT_ACCEPTED: 'Tenant accepted the claim',
    TENANT_DEFAULT: 'Tenant did not respond',
    NO_CLAIM_FILED: 'No claim filed in time'
  };
  return map[flag] || flag;
}

export function flagTone(flag) {
  if (flag === 'INJECTION_FLAG' || flag === 'NO_CLAIM_EVIDENCE') return 'danger';
  if (flag === 'EVIDENCE_PARTIAL') return 'warn';
  return '';
}

export function verdictTone(verdict) {
  if (verdict === 'FULL') return 'full';
  if (verdict === 'PARTIAL') return 'partial';
  return 'none';
}

export function isZeroAddress(address) {
  return /^0x0{40}$/i.test(String(address || ''));
}

export function myRole(lease, account) {
  if (!lease || !account) return '';
  const me = String(account).toLowerCase();
  if (String(lease.landlord || '').toLowerCase() === me) return 'landlord';
  if (String(lease.tenant || '').toLowerCase() === me) return 'tenant';
  return '';
}

export function categoryLabel(value) {
  const found = CATEGORIES.find(function (item) { return item.value === value; });
  return found ? found.label : String(value || 'other');
}
