import { afterEach, describe, expect, it } from 'vitest';
import { parseDuration } from '../../e2e/fake/clock.mjs';
import { createFake } from '../../e2e/fake/engine.mjs';
import { listen } from '../../e2e/fake/server.mjs';
import { loadSpec } from '../../e2e/spec/load.mjs';

const { spec } = loadSpec();
const START = '2026-01-15T10:00:00.000Z';

let server;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

/** A listening fake with accounts A and B behind their own keys. */
async function start() {
  const fake = createFake({ spec });
  const a = fake.createAccount();
  const b = fake.createAccount();
  fake.registerKey('re_a_0001', { account: a });
  fake.registerKey('re_b_0002', { account: b });
  server = await listen(fake);
  const post = (path, body, key) =>
    fetch(`${server.url}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(key ? { authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify(body),
    });
  return { fake, a, b, post };
}

describe('parseDuration', () => {
  it('reads ms, s, m, h and plain numbers', () => {
    expect(parseDuration('250ms')).toBe(250);
    expect(parseDuration('3s')).toBe(3000);
    expect(parseDuration('2m')).toBe(120_000);
    expect(parseDuration('1h')).toBe(3_600_000);
    expect(parseDuration(120_000)).toBe(120_000);
  });

  it('rejects anything else', () => {
    for (const bad of ['2d', 'soon', '', -5, '1.5.0s']) {
      expect(() => parseDuration(bad)).toThrow(/duration/);
    }
  });
});

describe('listen', () => {
  it('serves GET /topics over real HTTP on 127.0.0.1', async () => {
    await start();
    expect(server.url).toBe(`http://127.0.0.1:${server.port}`);
    const res = await fetch(`${server.url}/topics`, {
      headers: { authorization: 'Bearer re_a_0001' },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^application\/json/);
    expect(res.headers.get('ratelimit-limit')).toBe('1000');
    expect(await res.json()).toEqual({
      object: 'list',
      has_more: false,
      data: [],
    });
  });

  it('passes a JSON body through and answers errors as JSON', async () => {
    const { post } = await start();
    const created = await post(
      '/topics',
      { name: 'News', default_subscription: 'opt_in' },
      're_a_0001',
    );
    expect(created.status).toBe(201);
    expect((await created.json()).id).toEqual(expect.any(String));
    const denied = await fetch(`${server.url}/topics`);
    expect(denied.status).toBe(401);
    expect((await denied.json()).name).toBe('missing_api_key');
  });

  it('sends a string body as is', async () => {
    const { a } = await start();
    a.config.faults.push({
      match: 'GET /topics',
      status: 500,
      body: '<html>oops</html>',
      headers: { 'content-type': 'text/html' },
    });
    const res = await fetch(`${server.url}/topics`, {
      headers: { authorization: 'Bearer re_a_0001' },
    });
    expect(res.status).toBe(500);
    expect(res.headers.get('content-type')).toBe('text/html');
    expect(await res.text()).toBe('<html>oops</html>');
  });

  it("answers a crash in the fake with the errors page's 500 name", async () => {
    const { fake } = await start();
    fake.handle = async () => {
      throw new Error('boom');
    };
    const res = await fetch(`${server.url}/topics`, {
      headers: { authorization: 'Bearer re_a_0001' },
    });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      statusCode: 500,
      name: 'application_error',
      message: 'Fake server: boom',
    });
  });
});

describe('control endpoints', () => {
  it("moves only that key's account clock", async () => {
    const { fake, a, b, post } = await start();
    const res = await post('/__fake/clock', { advance: '2m' }, 're_a_0001');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ now: '2026-01-15T10:02:00.000Z' });
    expect(a.clock.iso()).toBe('2026-01-15T10:02:00.000Z');
    expect(b.clock.iso()).toBe(START);
    expect(fake.records).toEqual([]);
  });

  it('advances by milliseconds and sets an exact time', async () => {
    const { a, post } = await start();
    await post('/__fake/clock', { advance: 120_000 }, 're_a_0001');
    expect(a.clock.iso()).toBe('2026-01-15T10:02:00.000Z');
    await post(
      '/__fake/clock',
      { set: '2026-03-01T00:00:00.000Z' },
      're_a_0001',
    );
    expect(a.clock.iso()).toBe('2026-03-01T00:00:00.000Z');
  });

  it('authenticates the clock and rejects a bad body', async () => {
    const { post } = await start();
    expect((await post('/__fake/clock', { advance: '2m' })).status).toBe(401);
    expect(
      (await post('/__fake/clock', { advance: '2m' }, 're_nope_9999')).status,
    ).toBe(400);
    const bad = await post('/__fake/clock', { advance: 'soon' }, 're_a_0001');
    expect(bad.status).toBe(422);
    expect((await bad.json()).name).toBe('validation_error');
  });

  it('answers a move past the last date a JS Date holds with its 422, and keeps the clock', async () => {
    const { a, post } = await start();
    // Twice 1e308 would be Infinity, where settling never ends.
    for (const advance of [9e15, 1e308, 1e308, '99999999999h']) {
      const res = await post('/__fake/clock', { advance }, 're_a_0001');
      expect(res.status, String(advance)).toBe(422);
      expect(await res.json()).toEqual({
        statusCode: 422,
        name: 'validation_error',
        message: expect.stringMatching(
          /^Cannot advance the clock by \S+ ms from 2026-01-15T10:00:00\.000Z: /,
        ),
      });
      expect(a.clock.iso()).toBe(START);
    }
    const last = '+275760-09-13T00:00:00.000Z';
    const set = await post('/__fake/clock', { set: last }, 're_a_0001');
    expect(await set.json()).toEqual({ now: last });
    const past = await post('/__fake/clock', { advance: 1 }, 're_a_0001');
    expect(past.status).toBe(422);
    expect(a.clock.iso()).toBe(last);
  });

  it('records a blocked request without a key', async () => {
    const { fake, post } = await start();
    const res = await post('/__fake/blocked', {
      host: 'example.org',
      url: 'https://example.org/',
      source: 'n8n',
    });
    expect(res.status).toBe(200);
    expect(fake.blocked).toEqual([
      { host: 'example.org', url: 'https://example.org/', source: 'n8n' },
    ]);
    expect(fake.records).toEqual([]);
  });

  it('records a process that loaded the preload', async () => {
    const { fake, post } = await start();
    const res = await post('/__fake/hello', {
      pid: 4242,
      argv0: 'node',
      script: '/x/@n8n/task-runner/dist/start.js',
    });
    expect(res.status).toBe(200);
    expect(fake.hellos).toEqual([
      { pid: 4242, argv0: 'node', script: '/x/@n8n/task-runner/dist/start.js' },
    ]);
    expect((await post('/__fake/hello', { pid: 'x' })).status).toBe(422);
    expect(fake.records).toEqual([]);
  });

  it('records what the preload did to n8n, such as its WaitTracker', async () => {
    const { fake, post } = await start();
    const applied = await post('/__fake/patch', {
      pid: 4242,
      name: 'waitTracker',
      applied: true,
      pollMs: 500,
    });
    expect(applied.status).toBe(200);
    await post('/__fake/patch', {
      pid: 4242,
      name: 'waitTracker',
      applied: false,
      reason: 'n8n is 2.51.0',
    });
    expect(fake.patches).toEqual([
      {
        pid: 4242,
        name: 'waitTracker',
        applied: true,
        pollMs: 500,
        reason: null,
      },
      {
        pid: 4242,
        name: 'waitTracker',
        applied: false,
        pollMs: null,
        reason: 'n8n is 2.51.0',
      },
    ]);
    for (const bad of [
      { name: 'waitTracker', applied: true },
      { pid: 1, applied: true },
      { pid: 1, name: 'waitTracker', applied: 'yes' },
      { pid: 1, name: 'waitTracker', applied: true, pollMs: 'fast' },
      { pid: 1, name: 'waitTracker', applied: false, reason: 7 },
    ]) {
      expect((await post('/__fake/patch', bad)).status).toBe(422);
    }
    expect(fake.patches).toHaveLength(2);
    expect(fake.records).toEqual([]);
  });

  it('takes a patch only as applied with its poll, or not applied with its reason', async () => {
    const { fake, post } = await start();
    const base = { pid: 1, name: 'waitTracker' };
    for (const [bad, message] of [
      // An applied patch without its poll would leave t.waitPollMs() null.
      [
        { ...base, applied: true },
        '`pollMs` is required when `applied` is true',
      ],
      [
        { ...base, applied: true, pollMs: null },
        '`pollMs` is required when `applied` is true',
      ],
      [
        { ...base, applied: true, pollMs: 0 },
        '`pollMs` must be a positive number',
      ],
      [
        { ...base, applied: true, pollMs: 500, reason: 'n8n is 2.50.8' },
        '`reason` must be absent when `applied` is true',
      ],
      [
        { ...base, applied: false },
        '`reason` is required when `applied` is false',
      ],
      [
        { ...base, applied: false, reason: '' },
        '`reason` is required when `applied` is false',
      ],
      [
        { ...base, applied: false, reason: 'n8n is 2.51.0', pollMs: 500 },
        '`pollMs` must be absent when `applied` is false',
      ],
    ]) {
      const res = await post('/__fake/patch', bad);
      expect(res.status).toBe(422);
      expect((await res.json()).message).toBe(message);
    }
    expect(fake.patches).toEqual([]);
  });

  it('404s an unknown control path', async () => {
    const { post } = await start();
    const res = await post('/__fake/nope', {}, 're_a_0001');
    expect(res.status).toBe(404);
    expect((await res.json()).name).toBe('not_found');
  });
});
