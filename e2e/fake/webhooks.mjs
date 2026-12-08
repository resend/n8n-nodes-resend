import { createHmac, randomBytes } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { isIPv4 } from 'node:net';

/**
 * Webhook delivery, as Resend does it through Svix: each event the fake
 * emits goes to every enabled webhook subscribed to its type, as a POST of
 * `{ type, created_at, data }` with `svix-id`, `svix-timestamp` and
 * `svix-signature`. Each delivery is recorded per webhook as an event with
 * its attempts, which the webhooks area's list, get, attempts and replay
 * operations read.
 *
 * - An emit never waits: deliveries go through a queue per account, one at
 *   a time in emit order; `whenDelivered(account)` resolves once it is
 *   empty.
 * - Times: the payload's `created_at`, an attempt's `sent_at` and the retry
 *   schedule are on the account's fake clock; `svix-timestamp` is real
 *   time, as receivers check it against their own clock.
 * - It only ever connects to loopback (`loopbackTarget`); any other
 *   endpoint gets a failed attempt and no connection.
 * - A throw while delivering is a bug in the fake: the event fails with an
 *   attempt saying so, and the error goes to `account.fakeErrors`, which
 *   fails the case.
 *
 * Layout in the account store: `/webhooks` holds the webhooks by id,
 * `/webhooks/<id>/events` that webhook's events by event id.
 */

export const WEBHOOKS = '/webhooks';
export const eventsPath = (webhookId) => `${WEBHOOKS}/${webhookId}/events`;

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/**
 * Resend's retry schedule after the first attempt fails, each wait starting
 * when the attempt before it failed (Resend's retries docs).
 */
export const RETRY_DELAYS = [
  5 * SECOND,
  5 * MINUTE,
  30 * MINUTE,
  2 * HOUR,
  5 * HOUR,
  10 * HOUR,
  10 * HOUR,
];

/**
 * How long a rotated-out secret still signs (Resend's rotate docs: both
 * secrets sign for 24 hours).
 */
export const PREVIOUS_SECRET_MS = 24 * HOUR;

// unverified: Svix waits 15 s for an endpoint; the fake waits less, so a
// hung n8n can't hold up a run for long.
const TIMEOUT_MS = 5 * SECOND;
// unverified: how much of an endpoint's reply Resend keeps.
const MAX_RESPONSE = 2048;

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const base62 = (length) =>
  [...randomBytes(length)].map((byte) => BASE62[byte % 62]).join('');

/** An event id as Resend's docs show them: `msg_` and 27 characters. */
export const newEventId = () => `msg_${base62(27)}`;
/** An attempt id as Resend's docs show them: `atmpt_` and 27 characters. */
export const newAttemptId = () => `atmpt_${base62(27)}`;
/** `whsec_` and 24 random bytes in base64, as Svix makes them. */
export const newSigningSecret = () =>
  `whsec_${randomBytes(24).toString('base64')}`;

/**
 * Svix's signature of `payload`: `v1,` and the base64 HMAC-SHA256 of
 * `${id}.${timestampSeconds}.${payload}`, keyed with the base64-decoded
 * part of `secret` after `whsec_`.
 */
export function signSvix(secret, id, timestampSeconds, payload) {
  const key = Buffer.from(String(secret).replace(/^whsec_/, ''), 'base64');
  const signature = createHmac('sha256', key)
    .update(`${id}.${timestampSeconds}.${payload}`)
    .digest('base64');
  return `v1,${signature}`;
}

/**
 * The secrets that sign a delivery at `at` (ms on the fake clock): the
 * webhook's own, then any it rotated out less than 24 hours before.
 */
export function signingSecrets(webhook, at) {
  const previous = (webhook.previous_secrets ?? [])
    .filter((p) => Date.parse(p.until) > at)
    .map((p) => p.secret);
  return [webhook.signing_secret, ...previous];
}

/**
 * Where to connect for `endpoint`, or undefined when that would leave the
 * machine. The URL's host must be literally `localhost`, an IPv4 address in
 * 127.0.0.0/8 or `[::1]`: the fake does no DNS lookup, so a name that
 * resolves to loopback (or claims to) doesn't count. `localhost` connects
 * to 127.0.0.1, where the runner's n8n listens.
 */
export function loopbackTarget(endpoint) {
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  const host = url.hostname;
  let address;
  if (host === 'localhost') address = '127.0.0.1';
  else if (host === '[::1]') address = '::1';
  else if (isIPv4(host) && host.startsWith('127.')) address = host;
  else return undefined;
  // The URL parser leaves `port` empty for none or the default; an
  // explicit 0 stays 0.
  const port =
    url.port === '' ? (url.protocol === 'https:' ? 443 : 80) : Number(url.port);
  return { url, address, port };
}

/**
 * One HTTP request to a loopback `target` (from `loopbackTarget`): no
 * proxy, no redirect followed, no name looked up. Resolves with
 * `{ status, headers, body }` (body a Buffer, cut at `maxBody` bytes);
 * rejects on a network error, after `timeoutMs`, or once `signal` aborts.
 */
export function sendLoopback(
  target,
  {
    method = 'GET',
    headers = {},
    body,
    timeoutMs = TIMEOUT_MS,
    maxBody,
    signal,
  } = {},
) {
  const { url, address, port } = target;
  if (port === 0) {
    // Nothing listens on port 0, so it refuses, as a closed port does.
    // Node's http takes 0 for no port and would connect to 80 or 443.
    const refused = Object.assign(
      new Error(`connect ECONNREFUSED ${address}:0`),
      { code: 'ECONNREFUSED', syscall: 'connect', address, port },
    );
    return Promise.reject(refused);
  }
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = transport.request({
      host: address,
      port,
      method,
      path: `${url.pathname}${url.search}`,
      headers: {
        host: url.host,
        ...headers,
        ...(body === undefined
          ? {}
          : { 'content-length': Buffer.byteLength(body) }),
      },
      // A fresh agent, so no proxy settings apply.
      agent: false,
      // The address is already an IP; never resolve anything.
      lookup: (hostname, _options, callback) =>
        callback(new Error(`the fake does no DNS lookups (${hostname})`)),
      ...(url.protocol === 'https:' && url.hostname === 'localhost'
        ? { servername: 'localhost' }
        : {}),
      ...(signal ? { signal } : {}),
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`no response within ${timeoutMs} ms`));
    });
    req.on('error', reject);
    req.on('response', (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        if (maxBody !== undefined && size >= maxBody) return;
        chunks.push(chunk);
        size += chunk.length;
      });
      res.on('error', reject);
      res.on('end', () => {
        let out = Buffer.concat(chunks);
        if (maxBody !== undefined) out = out.subarray(0, maxBody);
        resolve({ status: res.statusCode, headers: res.headers, body: out });
      });
    });
    req.end(body);
  });
}

// ---------- the queue ----------

/** Per account: `{ tail, size }`, the last queued job and how many wait. */
const queues = new WeakMap();

const messageOf = (error) => error?.message ?? String(error);

/**
 * Records a failure inside the fake while it delivered for `account` (a
 * bug in the fake, not the endpoint's doing) in `account.fakeErrors`. The
 * runner fails the case that set the delivery off with it (expect.mjs).
 */
function recordFakeError(account, message) {
  account.fakeErrors ??= [];
  account.fakeErrors.push({ where: 'webhook delivery', message });
}

function enqueue(account, job) {
  let queue = queues.get(account);
  if (!queue) {
    queue = { tail: Promise.resolve(), size: 0 };
    queues.set(account, queue);
  }
  queue.size++;
  const done = queue.tail
    .then(job)
    // An attempt records its own failures (`attempt`); anything else a job
    // throws is a bug in the fake, which must not vanish with the job.
    .catch((error) =>
      recordFakeError(account, `a delivery job threw: ${messageOf(error)}`),
    )
    .finally(() => {
      queue.size--;
    });
  queue.tail = done;
  return done;
}

/** Whether the account has deliveries queued or under way. */
export const deliveriesPending = (account) =>
  (queues.get(account)?.size ?? 0) > 0;

/**
 * Resolves once the account's queue is empty, including deliveries queued
 * while it waits (an endpoint's reply can lead to more events).
 */
export async function whenDelivered(account) {
  for (;;) {
    const queue = queues.get(account);
    if (!queue || queue.size === 0) return;
    await queue.tail;
  }
}

// ---------- emitting and delivering ----------

/** Per account while `holdingDeliveries` runs: the events it held back. */
const holds = new WeakMap();

/**
 * Adds an event to `account.events`, stamped now or at `at` (ISO or ms) for
 * one that happened earlier, and delivers it to the subscribed webhooks
 * without waiting. Areas emit through their override's `ctx.emit`.
 */
export function emitEvent(account, type, data, { at } = {}) {
  const created = at === undefined ? account.clock.now() : at;
  const time = new Date(created).getTime();
  if (Number.isNaN(time)) {
    throw new Error(`emit ${type}: at ${JSON.stringify(at)} is no date`);
  }
  const event = { type, created_at: new Date(time).toISOString(), data };
  account.events.push(event);
  const held = holds.get(account);
  if (held) held.push(event);
  else deliver(account, type, data, { at: time });
  return event;
}

/**
 * Runs `fn`, holding back the deliveries of the events it emits, then
 * queues them oldest first (in emit order at the same instant): settling
 * several areas at once emits each area's events in its own order, and
 * webhooks get them in time order.
 */
export function holdingDeliveries(account, fn) {
  if (holds.has(account)) return fn();
  const held = [];
  holds.set(account, held);
  try {
    return fn();
  } finally {
    holds.delete(account);
    const ordered = held
      .map((event, i) => ({ event, i }))
      .sort(
        (a, b) =>
          Date.parse(a.event.created_at) - Date.parse(b.event.created_at) ||
          a.i - b.i,
      );
    for (const { event } of ordered) {
      deliver(account, event.type, event.data, { at: event.created_at });
    }
  }
}

let seq = 0;

/**
 * Delivers one event to every webhook that is enabled, subscribed to
 * `eventType` and created by the event's time (`at`, ISO or ms; now by
 * default): records it as `pending` for each at once, and queues the
 * attempts. Resolves when they are done (retries come later, on the
 * clock); never rejects.
 */
export function deliver(account, eventType, data, { at } = {}) {
  const time = at === undefined ? account.clock.now() : new Date(at).getTime();
  const webhooks = [...account.store.collection(WEBHOOKS).values()].filter(
    (w) =>
      w.status === 'enabled' &&
      w.events.includes(eventType) &&
      // unverified: a webhook gets the events from its creation on, which
      // an event the fake settles late (stamped earlier) must respect.
      Date.parse(w.created_at) <= time,
  );
  if (webhooks.length === 0) return Promise.resolve();
  const id = newEventId();
  const created_at = new Date(time).toISOString();
  const body = JSON.stringify({ type: eventType, created_at, data });
  const records = webhooks.map((webhook) => {
    const record = {
      id,
      type: eventType,
      created_at,
      // A copy: the emitter's object may change later.
      payload: JSON.parse(body),
      body,
      status: 'pending',
      next_attempt_at: null,
      attempts: [],
      retries: 0,
      seq: ++seq,
    };
    account.store.collection(eventsPath(webhook.id)).set(id, record);
    return { webhookId: webhook.id, record };
  });
  return enqueue(account, async () => {
    for (const { webhookId, record } of records) {
      await play(account, webhookId, record, time);
    }
  });
}

/**
 * The automatic attempts of `record` that are due: the first at `first`
 * (ms) when given, then each retry whose time the account's clock has
 * passed, unless the event succeeded meanwhile (a replay).
 */
async function play(account, webhookId, record, first) {
  record.busy = true;
  try {
    if (first !== undefined) {
      await attempt(account, webhookId, record, { at: first, automatic: true });
    }
    while (record.status === 'attempting') {
      const at = Date.parse(record.next_attempt_at);
      if (at > account.clock.now()) return;
      await attempt(account, webhookId, record, { at, automatic: true });
    }
  } finally {
    record.busy = false;
  }
}

/** What an attempt to an endpoint off loopback answers instead. */
const notSent = (endpoint) =>
  `fake: not delivered, the fake only delivers to loopback endpoints (${endpoint})`;

/**
 * One attempt to deliver `record` to webhook `webhookId` as it is now, at
 * `at` (ms on the fake clock). An automatic attempt that fails schedules
 * the next retry, or ends `failed`; a replay (`automatic: false`) only
 * turns the event `success` when it succeeds. An endpoint's failure is the
 * attempt's result; a throw is a bug in the fake (`failedInFake`).
 */
async function attempt(account, webhookId, record, options) {
  try {
    await tryAttempt(account, webhookId, record, options);
  } catch (error) {
    failedInFake(account, webhookId, record, options.at, error);
  }
}

/**
 * An attempt that threw inside the fake. The event gets an attempt saying
 * so and ends `failed`, with no retries that would hide it, and the error
 * goes to `account.fakeErrors`, which fails the case.
 */
function failedInFake(account, webhookId, record, at, error) {
  const message = messageOf(error);
  const when = new Date(at);
  record.attempts.push({
    id: newAttemptId(),
    http_status_code: 0,
    response: `fake: ${message}`,
    sent_at: Number.isNaN(when.getTime())
      ? account.clock.iso()
      : when.toISOString(),
    seq: ++seq,
  });
  record.status = 'failed';
  record.next_attempt_at = null;
  recordFakeError(
    account,
    `delivering ${record.type} ${record.id} to webhook ${webhookId} threw: ${message}`,
  );
}

async function tryAttempt(account, webhookId, record, { at, automatic }) {
  const webhook = account.store.collection(WEBHOOKS).get(webhookId);
  if (webhook?.status !== 'enabled') {
    // Resend's retries docs: a removed or disabled endpoint gets no more
    // attempts. unverified: the event then shows `failed`.
    if (automatic) {
      record.status = 'failed';
      record.next_attempt_at = null;
    }
    return;
  }
  const target = loopbackTarget(webhook.endpoint);
  let status = 0;
  let response;
  if (!target) {
    // fake: never leaves loopback. Any other endpoint (cases create ones
    // such as https://example.com/hook) gets a failed attempt and no
    // connection. unverified: Resend's status code and text for an
    // endpoint it can't reach.
    response = notSent(webhook.endpoint);
  } else {
    // Real time: receivers check it against their own clock.
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = signingSecrets(webhook, at)
      .map((secret) => signSvix(secret, record.id, timestamp, record.body))
      .join(' ');
    try {
      const res = await sendLoopback(target, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'svix-id': record.id,
          'svix-timestamp': String(timestamp),
          'svix-signature': signature,
        },
        body: record.body,
        maxBody: MAX_RESPONSE,
      });
      status = res.status;
      response = res.body.toString('utf8');
    } catch (error) {
      // unverified: an unreachable endpoint shows status 0 and the error.
      response = `fake: ${error.code ?? error.message}`;
    }
  }
  record.attempts.push({
    id: newAttemptId(),
    http_status_code: status,
    response,
    sent_at: new Date(at).toISOString(),
    seq: ++seq,
  });
  // Svix counts any 2xx as delivered and follows no redirect.
  if (status >= 200 && status < 300) {
    record.status = 'success';
    record.next_attempt_at = null;
    return;
  }
  // The spec: a manual replay schedules no retries. unverified: a failed
  // replay leaves the event's status as it was.
  if (!automatic) return;
  const wait = RETRY_DELAYS[record.retries];
  if (wait === undefined) {
    record.status = 'failed';
    record.next_attempt_at = null;
    return;
  }
  record.retries++;
  record.status = 'attempting';
  record.next_attempt_at = new Date(at + wait).toISOString();
}

/**
 * Queues the retries the account's clock has come to, oldest first, each
 * at its own time (later ones follow while their time has passed too).
 * `settleAccount` (overrides/settle.mjs) calls it.
 */
export function settleDeliveries(account) {
  const now = account.clock.now();
  const due = [];
  for (const webhook of account.store.collection(WEBHOOKS).values()) {
    for (const record of account.store
      .collection(eventsPath(webhook.id))
      .values()) {
      if (
        record.status === 'attempting' &&
        !record.busy &&
        Date.parse(record.next_attempt_at) <= now
      ) {
        due.push({ webhookId: webhook.id, record });
      }
    }
  }
  due.sort(
    (a, b) =>
      Date.parse(a.record.next_attempt_at) -
        Date.parse(b.record.next_attempt_at) || a.record.seq - b.record.seq,
  );
  for (const { webhookId, record } of due) {
    record.busy = true;
    enqueue(account, () => play(account, webhookId, record));
  }
}

/**
 * Queues one more delivery of `record` to webhook `webhookId` now, apart
 * from its retries (Resend's replay docs). Resolves when it is done.
 */
export function replay(account, webhookId, record) {
  const at = account.clock.now();
  return enqueue(account, () =>
    attempt(account, webhookId, record, { at, automatic: false }),
  );
}
