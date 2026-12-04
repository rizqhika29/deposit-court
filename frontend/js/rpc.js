// Read caching + rate-limit gate for GenLayer Studio RPC.

const LIMITS = {
  minGapMs: 1200,
  backoffMs: 4000,
  maxRetries: 3,
  maxCacheKeys: 128
};

export const READ_TTL_MS = 8000;
const RATE_LIMIT = /\b429\b|rate.?limit|too many requests|quota|limit exceeded/i;

export function isRateLimitError(err) {
  const msg = err && err.message ? err.message : String(err || '');
  return RATE_LIMIT.test(msg);
}

function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }

let nextSlot = 0;
function reserveSlot() {
  const start = Math.max(Date.now(), nextSlot);
  nextSlot = start + LIMITS.minGapMs;
  const wait = start - Date.now();
  return wait <= 0 ? Promise.resolve() : sleep(wait);
}

export async function rpcGate(run) {
  for (let attempt = 0; ; attempt += 1) {
    await reserveSlot();
    try {
      return await run();
    } catch (err) {
      if (attempt >= LIMITS.maxRetries || !isRateLimitError(err)) throw err;
      await sleep(LIMITS.backoffMs * Math.pow(2, attempt) + Math.random() * 400);
    }
  }
}

const cache = new Map();
const inFlight = new Map();

function prune(now) {
  if (cache.size <= LIMITS.maxCacheKeys) return;
  for (const entry of cache.entries()) {
    const key = entry[0];
    const value = entry[1];
    if (value.expires <= now) cache.delete(key);
  }
  for (const key of cache.keys()) {
    if (cache.size <= LIMITS.maxCacheKeys) break;
    cache.delete(key);
  }
}

export function readKey(functionName, args) {
  return functionName + '(' + (args || []).map(function (a) { return String(a); }).join(',') + ')';
}

export function rpcRead(key, ttlMs, run) {
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expires > now) return Promise.resolve(hit.value);
  const pending = inFlight.get(key);
  if (pending) return pending;
  const call = rpcGate(run)
    .then(function (value) {
      if (ttlMs > 0) {
        cache.set(key, { expires: Date.now() + ttlMs, value: value });
        prune(Date.now());
      }
      return value;
    })
    .finally(function () { inFlight.delete(key); });
  inFlight.set(key, call);
  return call;
}

export function rpcClear() { cache.clear(); }
