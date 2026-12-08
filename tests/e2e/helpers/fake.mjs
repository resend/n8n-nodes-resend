/**
 * The shared harness for the fake Resend API's unit tests: one account behind
 * one key, request helpers, and the check for Resend's error body.
 */
import { expect } from 'vitest';
import { createFake } from '../../../e2e/fake/engine.mjs';
import { loadSpec } from '../../../e2e/spec/load.mjs';

/** The pinned spec, loaded once. */
export const { spec } = loadSpec();

/** The API key `fakeAccount` registers. */
export const KEY = 're_full_0001';

/**
 * A fake with one account, set up with `accountSetup`, and request helpers.
 * `options.fake` is passed on to `createFake` (`overrides`, `wallClock`, ...),
 * `options.key` adds fields to the registration of `KEY` (`step`, ...), and
 * `options.headers` are sent on every call.
 *
 * Returns `{ fake, account, call, ok, importCsv }`:
 * - `call(method, url, body?, { key = KEY, headers = {} })` → the response.
 *   A body that is not `undefined` is sent as JSON. `key: null` sends no
 *   `Authorization` header.
 * - `ok(...callArgs)` calls, expects a status below 300 and returns the body.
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

  return { fake, account, call, ok, importCsv };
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
  const { name, message } =
    expected instanceof RegExp ? { message: expected } : (expected ?? {});
  const messageOk =
    message === undefined ||
    typeof message === 'string' ||
    message instanceof RegExp;
  const nameOk = name === undefined || typeof name === 'string';
  if (typeof (expected ?? {}) !== 'object' || !nameOk || !messageOk) {
    throw new TypeError(
      'expectError: expected is a RegExp or { name?, message? }',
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
