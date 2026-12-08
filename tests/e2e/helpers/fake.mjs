/**
 * The shared harness for the fake Resend API's unit tests: one account behind
 * one key, request helpers, and the check for Resend's error body. It also
 * gives the pinned `spec`, its `operations` and `op(key)`, the id and time
 * constants (`KEY`, `MISSING`, `UUID`, `START`, `at` and the durations) and
 * `expectSpecEvents`.
 */
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { expect } from 'vitest';
import { createFake } from '../../../e2e/fake/engine.mjs';
import { loadSpec } from '../../../e2e/spec/load.mjs';

/** The pinned spec and its operations, loaded once. */
export const { spec, operations } = loadSpec();

/** The operation called `key` (`'POST /emails'`); throws if there is none. */
export function op(key) {
  const found = operations.find((o) => o.key === key);
  if (!found) throw new Error(`no operation ${key}`);
  return found;
}

/** The API key `fakeAccount` registers. */
export const KEY = 're_full_0001';

/** An id no store holds. */
export const MISSING = '00000000-0000-4000-8000-000000000000';

/** A version 4 UUID. */
export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** When a fake's clock starts, in ms, and `at(ms)`: the ISO time `ms` later. */
export const START = Date.parse('2026-01-15T10:00:00.000Z');
export const at = (ms) => new Date(START + ms).toISOString();

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/**
 * A fake with one account, set up with `accountSetup`, and request helpers.
 * `options.fake` is passed on to `createFake` (`overrides`, `wallClock`, ...),
 * `options.key` adds fields to the registration of `KEY` (`step`, ...), and
 * `options.headers` are sent on every call.
 *
 * Returns `{ fake, account, call, ok, created, importCsv }`:
 * - `call(method, url, body?, { key = KEY, headers = {} })` → the response.
 *   A body that is not `undefined` is sent as JSON. `key: null` sends no
 *   `Authorization` header.
 * - `ok(...callArgs)` calls, expects a status below 300 and returns the body.
 * - `created(...callArgs)` calls, expects status 201 and returns the body.
 * - `importCsv(csv, fields = {}, { key = KEY })` → the response to
 *   `POST /contacts/imports`, with `csv` as the file `c.csv` and each field as
 *   text (strings as they are, other values as JSON).
 */
export function fakeAccount(accountSetup, options = {}) {
  const { fake: fakeOptions, key: keyFields, headers: defaults } = options;
  const fake = createFake({ spec, ...fakeOptions });
  const account = fake.createAccount(accountSetup);
  fake.registerKey(KEY, { account, ...keyFields });

  const send = (method, url, headers, body) =>
    fake.handle({ method, url, headers: { ...defaults, ...headers }, body });

  const authorization = (key) =>
    key === null ? {} : { authorization: `Bearer ${key}` };

  const call = (method, url, body, { key = KEY, headers = {} } = {}) =>
    send(
      method,
      url,
      {
        ...authorization(key),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body === undefined ? undefined : Buffer.from(JSON.stringify(body)),
    );

  const ok = async (...callArgs) => {
    const res = await call(...callArgs);
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    return res.body;
  };

  const created = async (...callArgs) => {
    const res = await call(...callArgs);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body;
  };

  const importCsv = async (csv, fields = {}, { key = KEY } = {}) => {
    const form = new FormData();
    form.append('file', new Blob([csv], { type: 'text/csv' }), 'c.csv');
    for (const [name, value] of Object.entries(fields)) {
      form.append(
        name,
        typeof value === 'string' ? value : JSON.stringify(value),
      );
    }
    const request = new Request('http://x/', { method: 'POST', body: form });
    return send(
      'POST',
      '/contacts/imports',
      {
        ...authorization(key),
        'content-type': request.headers.get('content-type'),
      },
      Buffer.from(await request.arrayBuffer()),
    );
  };

  return { fake, account, call, ok, created, importCsv };
}

const DEFAULT_NAMES = {
  403: 'validation_error',
  404: 'not_found',
  422: 'validation_error',
};

/**
 * Expects `res` to be Resend's error body for `status`: exactly
 * `{ statusCode, name, message }`. `expected` is a RegExp the message must
 * match, or `{ name?, message? }` where `message` is a string (exact) or a
 * RegExp. Without a `name`, it is the usual one for the status (403 and 422
 * `validation_error`, 404 `not_found`), or any string for other statuses.
 */
export function expectError(res, status, expected) {
  const isObject =
    typeof expected === 'object' &&
    expected !== null &&
    !Array.isArray(expected) &&
    !(expected instanceof RegExp);
  if (expected !== undefined && !isObject && !(expected instanceof RegExp)) {
    throw new TypeError(
      'expectError: expected is a RegExp or { name?, message? }',
    );
  }
  const { name, message } =
    expected instanceof RegExp ? { message: expected } : (expected ?? {});
  const messageOk =
    message === undefined ||
    typeof message === 'string' ||
    message instanceof RegExp;
  if (!(name === undefined || typeof name === 'string') || !messageOk) {
    throw new TypeError(
      'expectError: name is a string, message a string or a RegExp',
    );
  }
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body).toEqual({
    statusCode: status,
    name: name ?? DEFAULT_NAMES[status] ?? expect.any(String),
    message:
      message instanceof RegExp
        ? expect.stringMatching(message)
        : (message ?? expect.any(String)),
  });
}

const EVENT_SCHEMAS = {
  'email.scheduled': 'EmailScheduledEvent',
  'email.sent': 'EmailSentEvent',
  'email.delivered': 'EmailDeliveredEvent',
  'email.bounced': 'EmailBouncedEvent',
  'email.complained': 'EmailComplainedEvent',
  'email.suppressed': 'EmailSuppressedEvent',
  'domain.created': 'DomainCreatedEvent',
  'domain.updated': 'DomainUpdatedEvent',
  'domain.deleted': 'DomainDeletedEvent',
};

const eventSchema = (() => {
  const ajv = new Ajv2020({ strict: false, validateSchema: false });
  addFormats(ajv);
  ajv.addSchema({ ...spec, $id: 'resend' });
  return (type) =>
    ajv.getSchema(`resend#/components/schemas/${EVENT_SCHEMAS[type]}`);
})();

/**
 * Expects the account to hold events, and each one (of a type that starts
 * with `prefix`, if given) to match the spec's schema for its type.
 */
export function expectSpecEvents(account, prefix = '') {
  const events = account.events.filter((e) => e.type.startsWith(prefix));
  expect(events.length).toBeGreaterThan(0);
  for (const event of events) {
    const validate = eventSchema(event.type);
    expect(validate, event.type).toBeTypeOf('function');
    expect(validate(event), JSON.stringify(validate.errors)).toBe(true);
  }
}
