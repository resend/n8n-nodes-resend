import { describe, expect, it } from 'vitest';
import { createFake } from '../../e2e/fake/engine.mjs';
import { createRateWindow, takeRate } from '../../e2e/fake/hooks.mjs';
import { loadSpec } from '../../e2e/spec/load.mjs';

const { spec } = loadSpec();

/**
 * A fake with one account (set up with `accountSetup`) behind `re_full_0001`.
 * `wall.now` is the real clock the rate windows see; tests move it by hand.
 */
function setup({ accountSetup, overrides } = {}) {
  const wall = { now: 1_000_000 };
  const fake = createFake({
    spec,
    ...(overrides ? { overrides } : {}),
    wallClock: () => wall.now,
  });
  const account = fake.createAccount(accountSetup);
  fake.registerKey('re_full_0001', { account });
  const call = (method, url, body, headers = {}, key = 're_full_0001') =>
    fake.handle({
      method,
      url,
      headers: {
        authorization: `Bearer ${key}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: body ? Buffer.from(JSON.stringify(body)) : undefined,
    });
  return { fake, account, call, wall };
}

const expectError = (res, status, name) => {
  expect(res.status).toBe(status);
  expect(res.body).toEqual({
    statusCode: status,
    name,
    message: expect.any(String),
  });
};

const email = (subject = 'Hi') => ({
  from: 'Acme <me@example.com>',
  to: ['you@example.com'],
  subject,
  html: '<p>Hi</p>',
});

/** A `POST /emails` override that counts how often it really ran. */
function countingSend() {
  const counter = { sends: 0 };
  const overrides = {
    'POST /emails': (ctx) => {
      counter.sends++;
      return ctx.generic();
    },
  };
  return { counter, overrides };
}

it('runs the hooks in order: faults, rate limit, idempotency', () => {
  const fake = createFake({ spec });
  expect(fake.hooks.map((hook) => hook.name)).toEqual([
    'faults',
    'rateLimit',
    'idempotency',
  ]);
});

describe('idempotency', () => {
  it('replays the same key and body', async () => {
    const { counter, overrides } = countingSend();
    const { call } = setup({ overrides });
    const key = { 'idempotency-key': 'send-1' };
    const first = await call('POST', '/emails', email(), key);
    const second = await call('POST', '/emails', email(), key);
    expect(first.status).toBe(200);
    expect(first.headers['idempotent-replayed']).toBeUndefined();
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(counter.sends).toBe(1);
  });

  it('hashes the body independent of key order', async () => {
    const { counter, overrides } = countingSend();
    const { call } = setup({ overrides });
    const key = { 'idempotency-key': 'send-1' };
    const { html, subject, to, from } = email();
    await call('POST', '/emails', { from, to, subject, html }, key);
    const second = await call(
      'POST',
      '/emails',
      { html, subject, to, from },
      key,
    );
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(counter.sends).toBe(1);
  });

  it('rejects the same key with a different body', async () => {
    const { call } = setup();
    const key = { 'idempotency-key': 'send-1' };
    await call('POST', '/emails', email('One'), key);
    expectError(
      await call('POST', '/emails', email('Two'), key),
      409,
      'invalid_idempotent_request',
    );
  });

  it('rejects a key longer than 256 characters', async () => {
    const { call } = setup();
    expectError(
      await call('POST', '/emails', email(), {
        'idempotency-key': 'k'.repeat(257),
      }),
      400,
      'invalid_idempotency_key',
    );
    const ok = await call('POST', '/emails', email(), {
      'idempotency-key': 'k'.repeat(256),
    });
    expect(ok.status).toBe(200);
  });

  it('sends twice without a key', async () => {
    const { counter, overrides } = countingSend();
    const { call } = setup({ overrides });
    const a = await call('POST', '/emails', email());
    const b = await call('POST', '/emails', email());
    expect(a.body.id).not.toBe(b.body.id);
    expect(counter.sends).toBe(2);
  });

  it('keeps keys per account and per path', async () => {
    const { fake, call } = setup();
    const other = fake.createAccount();
    fake.registerKey('re_other_0002', { account: other });
    const key = { 'idempotency-key': 'shared' };
    await call('POST', '/emails', email('One'), key);
    const elsewhere = await call(
      'POST',
      '/emails',
      email('Two'),
      key,
      're_other_0002',
    );
    expect(elsewhere.status).toBe(200);
    expect(elsewhere.headers['idempotent-replayed']).toBeUndefined();
    const topic = await call(
      'POST',
      '/topics',
      { name: 'News', default_subscription: 'opt_in' },
      key,
    );
    expect(topic.status).toBe(201);
  });

  it('does not keep a failed response', async () => {
    let fail = true;
    const { call } = setup({
      overrides: {
        'POST /emails': (ctx) =>
          fail ? ctx.fakeError(422, 'validation_error', 'nope') : ctx.generic(),
      },
    });
    const key = { 'idempotency-key': 'retry-me' };
    expect((await call('POST', '/emails', email(), key)).status).toBe(422);
    fail = false;
    const retried = await call('POST', '/emails', email(), key);
    expect(retried.status).toBe(200);
    expect(retried.headers['idempotent-replayed']).toBeUndefined();
  });

  it('forgets a key after 24 hours on the fake clock', async () => {
    const { account, call } = setup();
    const key = { 'idempotency-key': 'daily' };
    await call('POST', '/emails', email('One'), key);
    account.clock.advance(24 * 60 * 60 * 1000);
    const later = await call('POST', '/emails', email('Two'), key);
    expect(later.status).toBe(200);
    expect(later.headers['idempotent-replayed']).toBeUndefined();
  });
});

describe('rate limit', () => {
  it('gives the third request within a second a 429', async () => {
    const { call, wall } = setup({
      accountSetup: { rateLimit: { perSecond: 2 } },
    });
    const responses = [
      await call('GET', '/topics'),
      await call('GET', '/topics'),
      await call('GET', '/topics'),
    ];
    expect(responses.map((r) => r.status)).toEqual([200, 200, 429]);
    const limited = responses[2];
    expectError(limited, 429, 'rate_limit_exceeded');
    // Resend's errors page, its "contact support" link as text.
    expect(limited.body.message).toBe(
      'Too many requests. Please limit the number of requests per second. Or contact support to increase rate limit.',
    );
    expect(limited.headers['retry-after']).toMatch(/^[1-9]\d*$/);
    expect(responses.map((r) => r.headers['ratelimit-remaining'])).toEqual([
      '1',
      '0',
      '0',
    ]);
    for (const res of responses) {
      expect(res.headers).toMatchObject({
        'ratelimit-limit': '2',
        'ratelimit-reset': expect.stringMatching(/^\d+$/),
      });
    }
    wall.now += 1000;
    expect((await call('GET', '/topics')).status).toBe(200);
  });

  it('counts early errors toward the window', async () => {
    const { call } = setup({ accountSetup: { rateLimit: { perSecond: 2 } } });
    expect((await call('GET', '/nothing-here')).status).toBe(404);
    expect((await call('GET', '/topics')).status).toBe(200);
    expect((await call('GET', '/topics')).status).toBe(429);
  });
});

describe('faults', () => {
  it('fails the first two calls, then lets the third through', async () => {
    const { fake, call } = setup({
      accountSetup: {
        faults: [{ match: 'GET /contacts', status: 500, times: 2 }],
      },
    });
    expectError(await call('GET', '/contacts'), 500, 'application_error');
    expectError(await call('GET', '/contacts'), 500, 'application_error');
    expect((await call('GET', '/contacts')).status).toBe(200);
    expect(fake.records.map((r) => r.fault)).toEqual([
      expect.any(String),
      expect.any(String),
      undefined,
    ]);
    expect(fake.records[0].fault).toContain('GET /contacts');
  });

  it("answers a fault without a body as Resend's errors page names its status", async () => {
    const injected = (status) => `Injected fault (GET /topics ${status})`;
    const unexpected = 'An unexpected error occurred.';
    const answers = [
      [400, 'validation_error', injected(400)],
      [401, 'missing_api_key', injected(401)],
      [403, 'validation_error', injected(403)],
      [404, 'not_found', injected(404)],
      [409, 'invalid_idempotent_request', injected(409)],
      [422, 'validation_error', injected(422)],
      [429, 'rate_limit_exceeded', injected(429)],
      [500, 'application_error', unexpected],
      [503, 'service_unavailable', 'API is temporarily unavailable'],
      // A status the table lacks: a 5xx answers as a 500 does, any other
      // as a validation error.
      [502, 'application_error', unexpected],
      [418, 'validation_error', injected(418)],
    ];
    const { call } = setup({
      accountSetup: {
        faults: answers.map(([status], i) => ({
          match: 'GET /topics',
          status,
          nth: i + 1,
        })),
      },
    });
    for (const [status, name, message] of answers) {
      const res = await call('GET', '/topics');
      expect(res.status).toBe(status);
      expect(res.body, String(status)).toEqual({
        statusCode: status,
        name,
        message,
      });
    }
  });

  it('starts at the nth matching request with its own headers', async () => {
    const { call } = setup({
      accountSetup: {
        faults: [
          {
            match: 'GET /topics',
            nth: 2,
            status: 429,
            headers: { 'retry-after': '1' },
          },
        ],
      },
    });
    expect((await call('GET', '/topics')).status).toBe(200);
    const limited = await call('GET', '/topics');
    expectError(limited, 429, 'rate_limit_exceeded');
    expect(limited.headers['retry-after']).toBe('1');
    expect(limited.headers['ratelimit-limit']).toBe('1000');
    expect((await call('GET', '/topics')).status).toBe(200);
  });

  it('matches a RegExp against the concrete path, with a custom body', async () => {
    const { account, call } = setup();
    account.config.faults.push({
      match: /^GET \/topics\/[^/]+$/,
      status: 502,
      body: '<html>Bad gateway</html>',
      headers: { 'content-type': 'text/html' },
    });
    expect((await call('GET', '/topics')).status).toBe(200);
    const res = await call('GET', '/topics/abc');
    expect(res.status).toBe(502);
    expect(res.body).toBe('<html>Bad gateway</html>');
    expect(res.headers['content-type']).toBe('text/html');
  });

  it('delays a request and lets it through', async () => {
    const { fake, call } = setup({
      accountSetup: { faults: [{ match: 'GET /topics', delayMs: 50 }] },
    });
    const started = Date.now();
    const res = await call('GET', '/topics');
    expect(Date.now() - started).toBeGreaterThanOrEqual(45);
    expect(res.status).toBe(200);
    expect(fake.records[0].fault).toContain('GET /topics');
  });

  it('runs before the rate limit, which runs before idempotency', async () => {
    const { call, wall } = setup({
      accountSetup: {
        rateLimit: { perSecond: 1 },
        faults: [{ match: 'POST /emails', nth: 2, status: 500 }],
      },
    });
    const k1 = { 'idempotency-key': 'k1' };
    expect((await call('POST', '/emails', email(), k1)).status).toBe(200);
    // Over the limit, but the fault answers first.
    expectError(
      await call('POST', '/emails', email(), { 'idempotency-key': 'k2' }),
      500,
      'application_error',
    );
    // A replay still counts toward the limit.
    expectError(
      await call('POST', '/emails', email(), k1),
      429,
      'rate_limit_exceeded',
    );
    wall.now += 1000;
    const replayed = await call('POST', '/emails', email(), k1);
    expect(replayed.headers['idempotent-replayed']).toBe('true');
  });
});

describe('review fixes', () => {
  it('counts faults per account, even from one shared setup', async () => {
    const shared = { faults: [{ match: 'GET /contacts', status: 500 }] };
    const get = (fake, key) =>
      fake.handle({
        method: 'GET',
        url: '/contacts',
        headers: { authorization: `Bearer ${key}` },
      });
    const fake = createFake({ spec });
    fake.registerKey('re_a_0001', { account: fake.createAccount(shared) });
    fake.registerKey('re_b_0002', { account: fake.createAccount(shared) });
    const other = createFake({ spec });
    other.registerKey('re_c_0003', { account: other.createAccount(shared) });
    expect((await get(fake, 're_a_0001')).status).toBe(500);
    expect((await get(fake, 're_b_0002')).status).toBe(500);
    expect((await get(other, 're_c_0003')).status).toBe(500);
    expect((await get(fake, 're_a_0001')).status).toBe(200);
    expect(shared.faults[0]).toEqual({ match: 'GET /contacts', status: 500 });
  });

  it('rejects bad fault specs when the account is created', () => {
    const fake = createFake({ spec });
    expect(() =>
      fake.createAccount({ faults: [{ match: 'GET /nope', status: 500 }] }),
    ).toThrow(/GET \/nope/);
    expect(() => fake.createAccount({ faults: [{ match: 42 }] })).toThrow(
      /string or RegExp/,
    );
    expect(() =>
      fake.createAccount({
        faults: [{ match: 'POST /emails', statusCode: 500 }],
      }),
    ).toThrow(/unknown key statusCode/);
    expect(() =>
      fake.createAccount({
        faults: [{ match: 'GET /contacts', delay: 50, extra: 1 }],
      }),
    ).toThrow(/unknown keys delay, extra/);
  });

  it('takes Infinity for times only: nth stays a finite count', async () => {
    const fake = createFake({ spec });
    const fault = (counts) => ({
      match: 'GET /topics',
      status: 500,
      ...counts,
    });
    // No request is ever the Infinity-th: such a fault would never apply.
    for (const nth of [Number.POSITIVE_INFINITY, 0, -1, 1.5, '2', Number.NaN]) {
      expect(() => fake.createAccount({ faults: [fault({ nth })] })).toThrow(
        /: nth must be a positive integer$/,
      );
    }
    for (const times of [0, -1, 1.5, Number.NaN, Number.NEGATIVE_INFINITY]) {
      expect(() => fake.createAccount({ faults: [fault({ times })] })).toThrow(
        /: times must be a positive integer or Infinity$/,
      );
    }
    const { call } = setup({
      accountSetup: {
        faults: [fault({ nth: 2, times: Number.POSITIVE_INFINITY })],
      },
    });
    const statuses = [];
    for (let i = 0; i < 4; i++)
      statuses.push((await call('GET', '/topics')).status);
    expect(statuses).toEqual([200, 500, 500, 500]);
  });

  it('turns a bad fault pushed later into a handlerError naming it', async () => {
    const { fake, account, call } = setup();
    account.config.faults.push({ match: 'GET /nope', status: 500 });
    expectError(await call('GET', '/topics'), 500, 'application_error');
    expect(fake.violations.at(-1)).toMatchObject({ rule: 'handlerError' });
    expect(fake.violations.at(-1).message).toContain('GET /nope');
  });

  it('forgets an idempotency key when keeping the response fails', async () => {
    let broken = true;
    const { call } = setup({
      overrides: {
        'POST /emails': async (ctx) => {
          const res = await ctx.generic();
          return broken ? { ...res, headers: { 'x-fn': () => {} } } : res;
        },
      },
    });
    const key = { 'idempotency-key': 'clone-fails' };
    expectError(
      await call('POST', '/emails', email(), key),
      500,
      'application_error',
    );
    broken = false;
    const retried = await call('POST', '/emails', email(), key);
    expect(retried.status).toBe(200);
  });

  it('reports a generous default limit that is never used up', () => {
    const window = createRateWindow();
    let rate;
    for (let i = 0; i < 1500; i++) rate = takeRate({}, window, undefined, 5);
    expect(rate).toMatchObject({ limit: 1000, remaining: 1, blocked: false });
  });
});
