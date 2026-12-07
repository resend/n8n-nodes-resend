import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { fakeError } from './errors.mjs';

/**
 * The fake's request hooks, in the order they run: faults, rate limit,
 * idempotency. Each is `(ctx, next) => FakeResponse | Promise<FakeResponse>`
 * (see `fake.hooks` in engine.mjs).
 */

const WINDOW_MS = 1000;
/** Resend's default of 10 requests per second; only reported, never enforced. */
const DEFAULT_PER_SECOND = 10;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_IDEMPOTENCY_KEY = 256;

/** The error name a fault without a `body` answers with. */
const FAULT_NAMES = {
  400: 'validation_error',
  401: 'missing_api_key',
  403: 'invalid_api_key',
  404: 'not_found',
  409: 'invalid_idempotent_request',
  422: 'validation_error',
  429: 'rate_limit_exceeded',
};

/** A fresh rate window for an account (or for requests without one). */
export const createRateWindow = () => ({
  start: Number.NEGATIVE_INFINITY,
  count: 0,
});

/** The rate result of each request, so it takes one slot only once. */
const taken = new WeakMap();

/**
 * Takes the request's slot in a fixed one-second window on the real clock and
 * returns `{ limit, remaining, reset, blocked }` (reset in seconds). Only a
 * configured `rateLimit` can block; otherwise the limit is reported only.
 */
export function takeRate(record, window, rateLimit, now) {
  const done = taken.get(record);
  if (done) return done;
  if (now < window.start || now - window.start >= WINDOW_MS) {
    window.start = now;
    window.count = 0;
  }
  window.count++;
  const limit = rateLimit?.perSecond ?? DEFAULT_PER_SECOND;
  const rate = {
    limit,
    remaining: Math.max(0, limit - window.count),
    reset: Math.max(1, Math.ceil((window.start + WINDOW_MS - now) / 1000)),
    blocked: rateLimit !== undefined && window.count > limit,
  };
  taken.set(record, rate);
  return rate;
}

export const rateHeaders = (rate) => ({
  'ratelimit-limit': String(rate.limit),
  'ratelimit-remaining': String(rate.remaining),
  'ratelimit-reset': String(rate.reset),
});

/** How many matching requests each fault has seen. */
const seen = new WeakMap();

function faultMatches(fault, ctx) {
  if (typeof fault.match === 'string') return fault.match === ctx.route.key;
  if (fault.match instanceof RegExp) {
    fault.match.lastIndex = 0;
    return fault.match.test(`${ctx.record.method} ${ctx.record.path}`);
  }
  throw new Error(`Fault match must be a string or RegExp: ${fault.match}`);
}

const answers = (fault) =>
  fault.status !== undefined || fault.body !== undefined;

function describeFault(fault) {
  const parts = [String(fault.match)];
  if (answers(fault)) parts.push(String(fault.status ?? 500));
  if (fault.delayMs) parts.push(`delay ${fault.delayMs}ms`);
  return parts.join(' ');
}

/**
 * Applies the first fault whose matching request count is in
 * `[nth, nth + times)`. A string `match` is the route key (`GET /contacts`);
 * a RegExp is tested against the method and concrete path (`GET /contacts/1`).
 * A fault with `status` or `body` answers itself (status 500 by default);
 * one with only `delayMs` and `headers` lets the request through.
 */
export async function faults(ctx, next) {
  let active;
  for (const fault of ctx.account.config.faults) {
    if (!faultMatches(fault, ctx)) continue;
    const count = (seen.get(fault) ?? 0) + 1;
    seen.set(fault, count);
    const nth = fault.nth ?? 1;
    const times = fault.times ?? 1;
    if (!active && count >= nth && count < nth + times) active = fault;
  }
  if (!active) return next();
  ctx.record.fault = describeFault(active);
  if (active.delayMs) await sleep(active.delayMs);
  if (!answers(active)) {
    const response = await next();
    return {
      ...response,
      headers: { ...response.headers, ...active.headers },
    };
  }
  const status = active.status ?? 500;
  const name =
    FAULT_NAMES[status] ??
    (status >= 500 ? 'internal_server_error' : 'validation_error');
  const body =
    active.body !== undefined
      ? structuredClone(active.body)
      : status >= 400
        ? fakeError(status, name, `Injected fault (${ctx.record.fault})`).body
        : undefined;
  return { status, headers: { ...active.headers }, body };
}

/** 429 once the account's configured per-second limit is used up. */
export async function rateLimit(ctx, next) {
  const rate = takeRate(
    ctx.record,
    ctx.account.rateWindow,
    ctx.account.config.rateLimit,
    ctx.fake.wallClock(),
  );
  if (!rate.blocked) return next();
  const response = fakeError(
    429,
    'rate_limit_exceeded',
    `Too many requests. You can only make ${rate.limit} requests per second.`,
  );
  return { ...response, headers: { 'retry-after': String(rate.reset) } };
}

/** JSON with object keys sorted, so key order doesn't change the hash. */
function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const keys = Object.keys(value).sort();
    return `{${keys
      .filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

const hashBody = (body) =>
  createHash('sha256').update(stableJson(body)).digest('hex');

/**
 * POST requests with an `idempotency-key` header: per account, keyed by
 * key + method + path, kept for 24 hours on the account's fake clock. Only
 * 2xx responses are kept, so a failed request can be retried with the same
 * key (// unverified: Resend may also keep error responses).
 */
export async function idempotency(ctx, next) {
  const key = ctx.headers['idempotency-key'];
  if (ctx.record.method !== 'POST' || key === undefined) return next();
  if (
    typeof key !== 'string' ||
    key.length < 1 ||
    key.length > MAX_IDEMPOTENCY_KEY
  ) {
    return fakeError(
      400,
      'invalid_idempotency_key',
      `The idempotency key must be between 1 and ${MAX_IDEMPOTENCY_KEY} characters.`,
    );
  }
  const store = ctx.account.idempotency;
  const storeKey = `${key} ${ctx.record.method} ${ctx.record.path}`;
  const hash = hashBody(ctx.body);
  const now = ctx.clock.now();
  const entry = store.get(storeKey);
  if (entry && now - entry.at < DAY_MS) {
    if (entry.hash !== hash) {
      return fakeError(
        409,
        'invalid_idempotent_request',
        'Same idempotency key used with a different request payload.',
      );
    }
    if (!entry.response) {
      return fakeError(
        409,
        'concurrent_idempotent_requests',
        'Same idempotency key used while the original request is still in progress.',
      );
    }
    const replay = structuredClone(entry.response);
    // unverified: Resend's replay header name is not confirmed by its docs.
    replay.headers = { ...replay.headers, 'idempotent-replayed': 'true' };
    return replay;
  }
  const pending = { hash, at: now, response: undefined };
  store.set(storeKey, pending);
  const forget = () => {
    if (store.get(storeKey) === pending) store.delete(storeKey);
  };
  let response;
  try {
    response = await next();
  } catch (error) {
    forget();
    throw error;
  }
  if (response?.status >= 200 && response.status < 300) {
    pending.response = structuredClone(response);
  } else {
    forget();
  }
  return response;
}

export const defaultHooks = () => [faults, rateLimit, idempotency];
