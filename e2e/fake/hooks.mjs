import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { fakeError } from './errors.mjs';
import { DAY_MS } from './util.mjs';

/**
 * The fake's request hooks, in the order they run: faults, rate limit,
 * idempotency. Each is `(ctx, next) => FakeResponse | Promise<FakeResponse>`
 * (see `fake.hooks` in engine.mjs).
 */

const WINDOW_MS = 1000;
/**
 * The limit reported without a configured `rateLimit`: generous, never
 * enforced, and never shown as used up.
 */
export const DEFAULT_PER_SECOND = 1000;
const MAX_IDEMPOTENCY_KEY = 256;

/**
 * What a fault without a `body` answers with, by status. Each name is one
 * Resend's errors page gives that status, except 422's, the fake's own
 * `validation_error`. A 500 or 503 carries the page's message; any other
 * says which fault answered (`Injected fault (GET /topics 401)`). A status
 * not listed answers as a 500 does if it is a 5xx, and as a 400 if not.
 */
const FAULT_ERRORS = {
  400: { name: 'validation_error' },
  401: { name: 'missing_api_key' },
  403: { name: 'validation_error' },
  404: { name: 'not_found' },
  409: { name: 'invalid_idempotent_request' },
  422: { name: 'validation_error' },
  429: { name: 'rate_limit_exceeded' },
  500: { name: 'application_error', message: 'An unexpected error occurred.' },
  503: {
    name: 'service_unavailable',
    message: 'API is temporarily unavailable',
  },
};

/**
 * Resend's errors page's `rate_limit_exceeded` message, its "contact
 * support" link as text.
 */
const RATE_LIMITED =
  'Too many requests. Please limit the number of requests per second. Or contact support to increase rate limit.';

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
  const floor = rateLimit === undefined ? 1 : 0;
  const rate = {
    limit,
    remaining: Math.max(floor, limit - window.count),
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

const isCount = (value) =>
  value === undefined || (Number.isInteger(value) && value > 0);

const FAULT_KEYS = new Set([
  'match',
  'nth',
  'times',
  'status',
  'body',
  'headers',
  'delayMs',
]);

/**
 * Throws, naming the fault, unless it is an object with only known fault
 * keys, its `match` is a RegExp or the key of a route in `routes`, `nth` is
 * a positive count and `times` a positive count or `Infinity`. No request
 * is ever the `Infinity`-th, so such an `nth` would turn the fault off.
 */
export function checkFault(fault, routes) {
  const name = (() => {
    try {
      return JSON.stringify(fault, (_, v) =>
        v instanceof RegExp ? String(v) : v,
      );
    } catch {
      return String(fault);
    }
  })();
  const fail = (why) => {
    throw new Error(`Invalid fault ${name}: ${why}`);
  };
  if (typeof fault !== 'object' || fault === null) fail('not an object');
  const unknown = Object.keys(fault).filter((k) => !FAULT_KEYS.has(k));
  if (unknown.length) {
    fail(
      `unknown key${unknown.length > 1 ? 's' : ''} ${unknown.join(', ')} (allowed: ${[...FAULT_KEYS].join(', ')})`,
    );
  }
  const { match } = fault;
  if (typeof match === 'string') {
    if (!routes.some((route) => route.key === match)) {
      fail(`"${match}" is not an operation in the spec (use "METHOD /path")`);
    }
  } else if (!(match instanceof RegExp)) {
    fail('match must be a string or RegExp');
  }
  if (!isCount(fault.nth)) fail('nth must be a positive integer');
  if (!isCount(fault.times) && fault.times !== Number.POSITIVE_INFINITY) {
    fail('times must be a positive integer or Infinity');
  }
}

function faultMatches(fault, ctx) {
  if (typeof fault.match === 'string') return fault.match === ctx.route.key;
  fault.match.lastIndex = 0;
  return fault.match.test(`${ctx.record.method} ${ctx.record.path}`);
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
  // Per account, keyed by fault object: shared setups don't share counts,
  // and faults pushed after setup are checked the first time they're seen.
  const counts = ctx.account.faultCounts;
  let active;
  for (const fault of ctx.account.config.faults) {
    if (!counts.has(fault)) {
      checkFault(fault, ctx.fake.routes);
      counts.set(fault, 0);
    }
    if (!faultMatches(fault, ctx)) continue;
    const count = counts.get(fault) + 1;
    counts.set(fault, count);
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
  const { name, message = `Injected fault (${ctx.record.fault})` } =
    FAULT_ERRORS[status] ?? FAULT_ERRORS[status >= 500 ? 500 : 400];
  const body =
    active.body !== undefined
      ? structuredClone(active.body)
      : status >= 400
        ? fakeError(status, name, message).body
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
  const response = fakeError(429, 'rate_limit_exceeded', RATE_LIMITED);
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

/** The contact an event send names, as its idempotency scope has it. */
const sendScope = ({ event, contact_id, email }) =>
  `${event} ${
    contact_id === undefined
      ? `email:${String(email).toLowerCase()}`
      : `contact_id:${String(contact_id).toLowerCase()}`
  }`;

/**
 * Operations whose key Resend scopes to part of the body, by route key:
 * the scope of a request's body. Such a key isn't checked against the
 * payload, and every successful response says whether it was replayed.
 * Resend's docs for `POST /events/send`: a key is scoped to the event name
 * and the contact (`contact_id` or `email`, ignoring case; one contact by
 * id and by email is two requests); a retry returns the first successful
 * response, "even if the `payload` changed"; `Idempotent-Replayed` is
 * `false` when the request is processed.
 */
const SCOPED = { 'POST /events/send': sendScope };

/**
 * POST requests with an `idempotency-key` header: per account, keyed by
 * key + method + path (or the route's `SCOPED` scope), kept for 24 hours
 * on the account's fake clock. Only 2xx responses are kept, so a failed
 * request can be retried with the same key (// unverified: for the
 * operations whose docs don't say so, Resend may also keep error
 * responses). A replay marks its record `replayed`.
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
  const scope = SCOPED[ctx.route.key];
  const storeKey = scope
    ? `${key} ${ctx.route.key} ${scope(ctx.body)}`
    : `${key} ${ctx.record.method} ${ctx.record.path}`;
  const hash = scope ? 'scoped' : hashBody(ctx.body);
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
    // Resend's docs name the header for `POST /events/send`.
    // unverified: that other operations send it.
    replay.headers = { ...replay.headers, 'idempotent-replayed': 'true' };
    ctx.record.replayed = true;
    return replay;
  }
  const pending = { hash, at: now, response: undefined };
  store.set(storeKey, pending);
  const forget = () => {
    if (store.get(storeKey) === pending) store.delete(storeKey);
  };
  try {
    let response = await next();
    if (response?.status >= 200 && response.status < 300) {
      if (scope) {
        response = {
          ...response,
          headers: { ...response.headers, 'idempotent-replayed': 'false' },
        };
      }
      pending.response = structuredClone(response);
    } else {
      forget();
    }
    return response;
  } catch (error) {
    forget();
    throw error;
  }
}

export const defaultHooks = () => [faults, rateLimit, idempotency];
