import { describe, expect, it } from 'vitest';
import { createClock } from '../../e2e/fake/clock.mjs';
import { createFake } from '../../e2e/fake/engine.mjs';
import { fakeError } from '../../e2e/fake/errors.mjs';
import { combineAreas, setupKeys } from '../../e2e/fake/overrides/index.mjs';
import { listOperations, loadSpec } from '../../e2e/spec/load.mjs';
import { deref } from '../../e2e/spec/ref.mjs';

const { spec } = loadSpec();
const START = '2026-01-15T10:00:00.000Z';

/** A fake with one account behind `re_full_0001` and a request helper. */
function setup(options = {}) {
  const fake = createFake({ spec, ...options });
  const account = fake.createAccount();
  fake.registerKey('re_full_0001', { account, step: 'step-1' });
  const call = (method, url, body, key = 're_full_0001') =>
    fake.handle({
      method,
      url,
      headers: {
        ...(key ? { authorization: `Bearer ${key}` } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? Buffer.from(JSON.stringify(body)) : undefined,
    });
  return { fake, account, call };
}

const topic = (name) => ({ name, default_subscription: 'opt_in' });

const expectError = (res, status, name) => {
  expect(res.status).toBe(status);
  expect(res.body).toEqual({
    statusCode: status,
    name,
    message: expect.any(String),
  });
};

describe('clock and errors', () => {
  it('starts at the fixed time and only moves when told', () => {
    const clock = createClock();
    expect(clock.iso()).toBe(START);
    clock.advance(60_000);
    expect(clock.iso()).toBe('2026-01-15T10:01:00.000Z');
    expect(clock.now()).toBe(Date.parse(START) + 60_000);
  });

  it('refuses a move that leaves the dates a JS Date holds, and keeps its time', () => {
    const clock = createClock();
    // 9e15 ms is past +275760-09-13, the last Date; twice 1e308 is Infinity.
    for (const ms of [9e15, 1e308, 1e308, Number.MAX_VALUE]) {
      expect(() => clock.advance(ms), String(ms)).toThrow(
        new RegExp(
          `^Cannot advance the clock by ${String(ms).replace('+', '\\+')} ms from 2026-01-15T10:00:00\\.000Z: `,
        ),
      );
      expect(clock.iso()).toBe(START);
    }
    clock.set('+275760-09-13T00:00:00.000Z');
    expect(clock.now()).toBe(8.64e15);
    expect(() => clock.advance(1)).toThrow(/^Cannot advance the clock by 1 ms/);
    clock.advance(0);
    for (const iso of ['+275760-09-13T00:00:00.001Z', 'soon']) {
      expect(() => clock.set(iso), iso).toThrow(`Invalid clock time ${iso}`);
    }
    expect(clock.iso()).toBe('+275760-09-13T00:00:00.000Z');
  });

  it('builds Resend error bodies', () => {
    expect(fakeError(404, 'not_found', 'x')).toEqual({
      status: 404,
      headers: {},
      body: { statusCode: 404, name: 'not_found', message: 'x' },
    });
  });
});

describe('auth', () => {
  it('rejects a request without a key, as the errors page says', async () => {
    const { call, fake } = setup();
    const res = await call('GET', '/topics', undefined, null);
    expectError(res, 401, 'missing_api_key');
    expect(res.body.message).toBe('Missing API Key');
    expect(fake.records[0].accountId).toBeNull();
  });

  it("rejects an unknown key with the errors page's 400", async () => {
    const { call } = setup();
    const res = await call('GET', '/topics', undefined, 're_nope_9999');
    expectError(res, 400, 'validation_error');
    expect(res.body.message).toBe('API key is invalid');
  });

  it('limits a sending key to sending', async () => {
    const { fake, account, call } = setup();
    fake.registerKey('re_send_0002', { account, scope: 'sending' });
    const restricted = await call('GET', '/domains', undefined, 're_send_0002');
    expectError(restricted, 401, 'restricted_api_key');
    // Resend's errors page, word for word.
    expect(restricted.body.message).toBe(
      'This API key is restricted to only send emails.',
    );
    const sent = await call(
      'POST',
      '/emails',
      {
        from: 'Acme <me@example.com>',
        to: ['you@example.com'],
        subject: 'Hi',
        html: '<p>Hi</p>',
      },
      're_send_0002',
    );
    expect(sent.status).toBe(200);
    expect(sent.body.id).toEqual(expect.any(String));
  });

  it('masks the key in records', async () => {
    const { fake, account, call } = setup();
    await call('GET', '/topics');
    const [record] = fake.records;
    expect(record.headers.authorization).toBe('Bearer re_…0001');
    expect(record.accountId).toBe(account.id);
    expect(record.step).toBe('step-1');
    expect(record.operationKey).toBe('GET /topics');
  });
});

describe('CRUD', () => {
  it('creates and gets a topic', async () => {
    const { call } = setup();
    const created = await call('POST', '/topics', topic('News'));
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ object: 'topic', id: expect.any(String) });
    expect(created.body.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    const got = await call('GET', `/topics/${created.body.id}`);
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({
      object: 'topic',
      id: created.body.id,
      name: 'News',
      default_subscription: 'opt_in',
      created_at: START,
    });
  });

  it('merges a patch into the stored object', async () => {
    const { call } = setup();
    const { body } = await call('POST', '/topics', topic('News'));
    const patched = await call('PATCH', `/topics/${body.id}`, {
      description: 'Weekly',
    });
    expect(patched.status).toBe(200);
    expect(patched.body).toEqual({ object: 'topic', id: body.id });
    const got = await call('GET', `/topics/${body.id}`);
    expect(got.body).toMatchObject({ name: 'News', description: 'Weekly' });
  });

  it('deletes, then 404s', async () => {
    const { call } = setup();
    const { body } = await call('POST', '/topics', topic('News'));
    const removed = await call('DELETE', `/topics/${body.id}`);
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({
      object: 'topic',
      id: body.id,
      deleted: true,
    });
    const got = await call('GET', `/topics/${body.id}`);
    expect(got.status).toBe(404);
    expect(Object.keys(got.body)).toEqual(['statusCode', 'name', 'message']);
    expectError(got, 404, 'not_found');
  });

  it('404s an unknown route', async () => {
    const { call } = setup();
    const res = await call('GET', '/nothing-here');
    expectError(res, 404, 'not_found');
    expect(res.body.message).toBe('Route not found');
  });

  it('links and unlinks, 404 for a missing parent', async () => {
    // The generic link handlers, without the contacts area's overrides.
    const { call } = setup({ overrides: {} });
    const contact = await call('POST', '/contacts', { email: 'a@example.com' });
    const path = `/contacts/${contact.body.id}/segments/seg-1`;
    const linked = await call('POST', path);
    expect(linked.status).toBe(200);
    expect(linked.body).toMatchObject({
      contact_id: contact.body.id,
      segment_id: 'seg-1',
    });
    const unlinked = await call('DELETE', path);
    expect(unlinked.body).toMatchObject({ segment_id: 'seg-1', deleted: true });
    expectError(await call('DELETE', path), 404, 'not_found');
    expectError(
      await call('POST', '/contacts/missing/segments/seg-1'),
      404,
      'not_found',
    );
  });

  it('runs an action on its parent, 404 when missing', async () => {
    // Without the domains area's overrides, so the generic handler answers.
    const { call } = setup({ overrides: {} });
    expectError(
      await call('POST', '/domains/missing/verify'),
      404,
      'not_found',
    );
    const domain = await call('POST', '/domains', { name: 'a.example.com' });
    const verified = await call('POST', `/domains/${domain.body.id}/verify`);
    expect(verified.status).toBe(200);
    expect(verified.body.id).toBe(domain.body.id);
  });
});

describe('lists', () => {
  async function withTopics(n) {
    const ctx = setup();
    const ids = [];
    for (let i = 0; i < n; i++) {
      ids.push((await ctx.call('POST', '/topics', topic(`t${i}`))).body.id);
    }
    return { ...ctx, ids };
  }

  it('pages newest first with after', async () => {
    const { call, ids } = await withTopics(25);
    const first = await call('GET', '/topics');
    expect(first.status).toBe(200);
    expect(first.body.object).toBe('list');
    expect(first.body.has_more).toBe(true);
    expect(first.body.data.map((t) => t.id)).toEqual(ids.slice(5).reverse());
    const twentieth = first.body.data[19].id;
    const rest = await call('GET', `/topics?after=${twentieth}`);
    expect(rest.body.has_more).toBe(false);
    expect(rest.body.data.map((t) => t.id)).toEqual(ids.slice(0, 5).reverse());
  });

  it('pages back with before', async () => {
    const { call, ids } = await withTopics(5);
    const res = await call('GET', `/topics?limit=2&before=${ids[1]}`);
    expect(res.body.data.map((t) => t.id)).toEqual([ids[3], ids[2]]);
    expect(res.body.has_more).toBe(true);
  });

  it('rejects a bad limit and both cursors', async () => {
    const { call } = setup();
    expectError(await call('GET', '/topics?limit=0'), 422, 'validation_error');
    expectError(
      await call('GET', '/topics?limit=101'),
      422,
      'validation_error',
    );
    expectError(
      await call('GET', '/topics?after=a&before=b'),
      422,
      'validation_error',
    );
  });
});

describe('page size', () => {
  const MISSING = '00000000-0000-4000-8000-000000000000';

  /** A fake account with `pageSize` and `n` seeded topics, `t0` oldest. */
  function pagedTopics(pageSize, n) {
    const fake = createFake({ spec });
    const account = fake.createAccount({
      pageSize,
      topics: Array.from({ length: n }, (_, i) => ({ name: `t${i}` })),
    });
    fake.registerKey('re_page_0001', { account });
    const get = async (url) => {
      const res = await fake.handle({
        method: 'GET',
        url,
        headers: { authorization: 'Bearer re_page_0001' },
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body;
    };
    const ids = [...account.store.collection('/topics').keys()];
    return { fake, get, ids };
  }
  const idsOf = (body) => [body.data.map((t) => t.id), body.has_more];

  it('caps a generic list page whatever limit is sent, with has_more until the end', async () => {
    const { fake, get, ids } = pagedTopics(1, 3);
    const pages = [];
    let url = '/topics?limit=100';
    for (let i = 0; i < 5; i++) {
      const body = await get(url);
      pages.push(idsOf(body));
      if (!body.has_more) break;
      url = `/topics?limit=100&after=${body.data.at(-1).id}`;
    }
    expect(pages).toEqual([
      [[ids[2]], true],
      [[ids[1]], true],
      [[ids[0]], false],
    ]);
    // The records keep the limit the requests sent.
    expect(fake.records.map((r) => r.query.limit)).toEqual([
      '100',
      '100',
      '100',
    ]);
    expect(fake.violations).toEqual([]);
  });

  it('caps a page without a limit, pages back with before, and keeps a smaller limit', async () => {
    const { get, ids } = pagedTopics(2, 5);
    expect(idsOf(await get('/topics'))).toEqual([[ids[4], ids[3]], true]);
    expect(idsOf(await get(`/topics?limit=50&before=${ids[0]}`))).toEqual([
      [ids[2], ids[1]],
      true,
    ]);
    expect(idsOf(await get('/topics?limit=1'))).toEqual([[ids[4]], true]);
  });

  it('pages as asked without a page size', async () => {
    const fake = createFake({ spec });
    const account = fake.createAccount({ topics: [{ name: 'a' }] });
    expect(account.config.pageSize).toBeUndefined();
    fake.registerKey('re_page_0003', { account });
    const res = await fake.handle({
      method: 'GET',
      url: '/topics?limit=100',
      headers: { authorization: 'Bearer re_page_0003' },
    });
    expect(res.body.data).toHaveLength(1);
  });

  it('rejects a page size that is not a positive integer', () => {
    const fake = createFake({ spec });
    for (const pageSize of [0, -1, 1.5, '2', null]) {
      expect(() => fake.createAccount({ pageSize })).toThrow(
        'pageSize must be a positive integer',
      );
    }
  });

  it('hands every operation that takes a limit the capped one, overrides included', async () => {
    const takesLimit = ({ path, op }) =>
      [...(spec.paths[path].parameters ?? []), ...(op.parameters ?? [])]
        .map((param) => deref(spec, param))
        .some((param) => param.in === 'query' && param.name === 'limit');
    const paged = listOperations(spec).filter(takesLimit);
    expect(paged.map((o) => o.key)).toEqual(
      expect.arrayContaining([
        'GET /topics',
        'GET /contacts',
        'GET /inboxes',
        'GET /inboxes/{inbox_id}/threads/{thread_id}/emails',
        'GET /broadcasts/{id}/recipients',
      ]),
    );
    const seen = {};
    const overrides = Object.fromEntries(
      paged.map(({ key }) => [
        key,
        (ctx) => {
          seen[key] = ctx.query.limit;
          return {
            status: 200,
            headers: {},
            body: { object: 'list', has_more: false, data: [] },
          };
        },
      ]),
    );
    const fake = createFake({ spec, overrides });
    const account = fake.createAccount({ pageSize: 3 });
    fake.registerKey('re_page_0002', { account });
    // The one required query parameter of a paged operation.
    const required = { 'GET /broadcasts/{id}/recipients': '&type=delivered' };
    for (const { key, path } of paged) {
      const url = `${path.replace(/\{[^}]+\}/g, MISSING)}?limit=100${required[key] ?? ''}`;
      const res = await fake.handle({
        method: 'GET',
        url,
        headers: { authorization: 'Bearer re_page_0002' },
      });
      expect(res.status, `${key}: ${JSON.stringify(res.body)}`).toBe(200);
    }
    expect(seen).toEqual(
      Object.fromEntries(paged.map(({ key }) => [key, '3'])),
    );
    expect(new Set(fake.records.map((r) => r.query.limit))).toEqual(
      new Set(['100']),
    );
  });
});

describe('validation', () => {
  it('rejects an unknown body field', async () => {
    const { fake, call } = setup();
    const res = await call('POST', '/topics', { ...topic('x'), colour: 'red' });
    expectError(res, 422, 'validation_error');
    expect(res.body.message).toContain('colour');
    const record = fake.records.at(-1);
    expect(record.violations).toHaveLength(1);
    expect(record.violations[0].rule).toBe('unknownField');
  });

  it('shows a field violation before a composition one', async () => {
    const { fake, call } = setup();
    const res = await call('POST', '/emails', {
      from: 'me@example.com',
      to: 5,
      colour: 'red',
    });
    expectError(res, 422, 'validation_error');
    expect(res.body.message).toBe('unknown field "colour"');
    const rules = fake.records.at(-1).violations.map((v) => v.rule);
    expect(rules).toContain('oneOf');
  });

  it('parses urlencoded bodies', async () => {
    const { fake } = setup();
    const res = await fake.handle({
      method: 'POST',
      url: '/oauth/revoke',
      headers: {
        authorization: 'Bearer re_full_0001',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: Buffer.from('client_id=c&token=abc&token_type_hint=refresh_token'),
    });
    expect(res.status).toBe(200);
    expect(fake.records.at(-1).body).toEqual({
      client_id: 'c',
      token: 'abc',
      token_type_hint: 'refresh_token',
    });
  });

  it('parses multipart bodies, files as filename and size', async () => {
    const { fake } = setup();
    const form = new FormData();
    form.append('file', new Blob(['email\na@example.com\n']), 'c.csv');
    const request = new Request('http://x/', { method: 'POST', body: form });
    const res = await fake.handle({
      method: 'POST',
      url: '/contacts/imports',
      headers: {
        authorization: 'Bearer re_full_0001',
        'content-type': request.headers.get('content-type'),
      },
      body: Buffer.from(await request.arrayBuffer()),
    });
    const { body } = fake.records.at(-1);
    expect(body.file).toMatchObject({ filename: 'c.csv', size: 20 });
    expect(body.file.content.toString()).toBe('email\na@example.com\n');
    expect(res.status).toBeLessThan(500);
  });
});

describe('accounts are isolated', () => {
  it('keeps each account to its own data', async () => {
    const { fake, call } = setup();
    const other = fake.createAccount();
    fake.registerKey('re_other_0003', { account: other });
    const a = await call('POST', '/contacts', { email: 'a@example.com' });
    const b = await call(
      'POST',
      '/contacts',
      { email: 'a@example.com' },
      're_other_0003',
    );
    expect(a.status).toBeLessThan(300);
    expect(b.status).toBeLessThan(300);
    const listA = await call('GET', '/contacts');
    const listB = await call('GET', '/contacts', undefined, 're_other_0003');
    expect(listA.body.data.map((c) => c.id)).toEqual([a.body.id]);
    expect(listB.body.data.map((c) => c.id)).toEqual([b.body.id]);
  });
});

describe('overrides', () => {
  it('combines the areas, refusing a claim made twice', () => {
    const seed = () => {};
    const handler = () => ({ status: 200 });
    const combined = combineAreas({
      a: { overrides: { 'GET /topics': handler }, seed, setupKeys: ['x'] },
      b: { overrides: { 'GET /domains': handler } },
    });
    expect(Object.keys(combined.overrides)).toEqual([
      'GET /topics',
      'GET /domains',
    ]);
    expect(combined.seeds).toEqual([seed]);
    expect(combined.setupKeys).toEqual([
      'quota',
      'rateLimit',
      'faults',
      'pageSize',
      'x',
    ]);
    expect(() =>
      combineAreas({
        a: { overrides: { 'GET /topics': handler } },
        b: { overrides: { 'GET /topics': handler } },
      }),
    ).toThrow(/GET \/topics/);
    expect(() => combineAreas({ a: { seed, setupKeys: ['faults'] } })).toThrow(
      /faults belongs to engine and a/,
    );
    expect(() => combineAreas({ a: { seed } })).toThrow(
      /declares no setupKeys/,
    );
  });

  it('lists the contacts area setup keys with the engine ones', () => {
    expect(setupKeys).toEqual(
      expect.arrayContaining([
        'quota',
        'rateLimit',
        'faults',
        'pageSize',
        'contacts',
        'contactProperties',
        'segments',
        'topics',
        'suppressions',
      ]),
    );
  });

  it('override for unknown operation fails startup', () => {
    expect(() =>
      createFake({ spec, overrides: { 'GET /nope': () => {} } }),
    ).toThrow(/GET \/nope/);
  });

  it('runs an override with the generic handler available', async () => {
    const { call } = setup({
      overrides: {
        'POST /topics': async (ctx) => {
          const res = await ctx.generic();
          ctx.emit('topic.created', { id: res.body.id });
          return { ...res, headers: { 'x-override': '1' } };
        },
      },
    });
    const res = await call('POST', '/topics', topic('News'));
    expect(res.headers['x-override']).toBe('1');
    expect(res.body.id).toEqual(expect.any(String));
  });

  it('records emitted events on the account', async () => {
    const { account, call } = setup({
      overrides: {
        'GET /topics': (ctx) => {
          ctx.emit('topic.listed', { n: 1 });
          return ctx.generic();
        },
      },
    });
    await call('GET', '/topics');
    expect(account.events).toEqual([
      { type: 'topic.listed', created_at: START, data: { n: 1 } },
    ]);
  });

  it('stamps an emitted event at `at` when one is given', async () => {
    const { account, call } = setup({
      overrides: {
        'GET /topics': (ctx) => {
          ctx.emit('topic.listed', { n: 1 }, { at: '2026-01-15T09:00:00Z' });
          ctx.emit(
            'topic.listed',
            { n: 2 },
            { at: Date.parse('2026-01-15T09:30:00.000Z') },
          );
          return ctx.generic();
        },
      },
    });
    await call('GET', '/topics');
    expect(account.events.map((e) => e.created_at)).toEqual([
      '2026-01-15T09:00:00.000Z',
      '2026-01-15T09:30:00.000Z',
    ]);
  });

  it('validates override responses', async () => {
    const { fake, account, call } = setup({
      overrides: {
        'GET /inboxes/{inbox_id}': () => ({
          status: 200,
          headers: {},
          body: { object: 'inbox' },
        }),
      },
    });
    await call('GET', '/inboxes/abc');
    expect(fake.violations.length).toBeGreaterThan(0);
    expect(fake.violations[0]).toMatchObject({
      accountId: account.id,
      operationKey: 'GET /inboxes/{inbox_id}',
      rule: 'required',
    });
    expect(fake.records.at(-1).violations.length).toBeGreaterThan(0);
  });

  it('turns a throwing override into a 500 and a violation', async () => {
    const { fake, call } = setup({
      overrides: {
        'GET /topics': () => {
          throw new Error('boom');
        },
      },
    });
    expectError(await call('GET', '/topics'), 500, 'application_error');
    expect(fake.violations.at(-1)).toMatchObject({ rule: 'handlerError' });
  });
});

describe('review follow-ups', () => {
  it('generic takes a params override without touching ctx.params', async () => {
    let seen;
    const { call } = setup({
      overrides: {
        'GET /topics/{id}': async (ctx) => {
          const found = ctx.store.find(
            '/topics',
            (t) => t.name === ctx.params.id,
          );
          if (!found) return ctx.generic();
          const res = await ctx.generic({ params: { id: found.id } });
          seen = ctx.params.id;
          return res;
        },
      },
    });
    const created = await call('POST', '/topics', topic('News'));
    const byName = await call('GET', '/topics/News');
    expect(byName.status).toBe(200);
    expect(byName.body.id).toBe(created.body.id);
    expect(seen).toBe('News');
  });

  it('turns a throwing response validation into a 500', async () => {
    const { fake, call } = setup({
      overrides: {
        'GET /topics': () => ({
          status: 200,
          headers: {},
          body: {
            get object() {
              throw new Error('getter boom');
            },
          },
        }),
      },
    });
    const res = await call('GET', '/topics');
    expectError(res, 500, 'application_error');
    expect(fake.records.at(-1).status).toBe(500);
    expect(fake.violations.at(-1)).toMatchObject({ rule: 'handlerError' });
  });

  it('writes the generated id into a stored item without one', async () => {
    const named = {
      type: 'object',
      properties: { name: { type: 'string' } },
    };
    const json = (schema) => ({ content: { 'application/json': { schema } } });
    const mini = {
      openapi: '3.1.0',
      info: { title: 'mini', version: '1' },
      paths: {
        '/things': {
          post: { requestBody: json(named), responses: { 201: json(named) } },
        },
        '/things/{id}': {
          get: {
            parameters: [
              {
                name: 'id',
                in: 'path',
                required: true,
                schema: { type: 'string' },
              },
            ],
            responses: { 200: json(named) },
          },
        },
      },
    };
    const fake = createFake({ spec: mini, overrides: {} });
    const account = fake.createAccount();
    fake.registerKey('re_mini_0001', { account });
    const res = await fake.handle({
      method: 'POST',
      url: '/things',
      headers: {
        authorization: 'Bearer re_mini_0001',
        'content-type': 'application/json',
      },
      body: Buffer.from(JSON.stringify({ name: 'a' })),
    });
    expect(res.status).toBe(201);
    const [[id, item]] = [...account.store.collection('/things')];
    expect(item.id).toBe(id);
  });

  it('a topic CRUD and list flow leaves no violations', async () => {
    const { fake, call } = setup();
    const created = await call('POST', '/topics', topic('News'));
    const { id } = created.body;
    expect((await call('GET', `/topics/${id}`)).status).toBe(200);
    expect(
      (await call('PATCH', `/topics/${id}`, { description: 'Weekly' })).status,
    ).toBe(200);
    expect((await call('GET', '/topics')).status).toBe(200);
    expect((await call('DELETE', `/topics/${id}`)).status).toBe(200);
    expect(fake.violations).toEqual([]);
  });

  it('puts ratelimit headers on every response', async () => {
    const { call } = setup();
    const responses = [
      await call('GET', '/topics', undefined, null),
      await call('GET', '/topics', undefined, 're_nope_9999'),
      await call('GET', '/nothing-here'),
      await call('GET', '/topics?limit=0'),
      await call('GET', '/topics'),
    ];
    expect(responses.map((r) => r.status)).toEqual([401, 400, 404, 422, 200]);
    for (const res of responses) {
      expect(res.headers).toMatchObject({
        'ratelimit-limit': '1000',
        'ratelimit-remaining': expect.stringMatching(/^\d+$/),
        'ratelimit-reset': expect.stringMatching(/^\d+$/),
      });
    }
  });

  it('never blocks without a configured rate limit', async () => {
    const { call } = setup({ wallClock: () => 5_000 });
    const statuses = [];
    let last;
    for (let i = 0; i < 15; i++) {
      last = await call('GET', '/topics');
      statuses.push(last.status);
    }
    expect(new Set(statuses)).toEqual(new Set([200]));
    expect(last.headers['ratelimit-remaining']).toBe('985');
  });

  it('refuses to register a key twice', () => {
    const { fake, account } = setup();
    expect(() => fake.registerKey('re_full_0001', { account })).toThrow(
      /already registered/,
    );
  });
});
