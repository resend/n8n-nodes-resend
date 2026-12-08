import dns from 'node:dns';
import { afterEach, describe, expect, it } from 'vitest';
import { createFake } from '../../e2e/fake/engine.mjs';
import { listen } from '../../e2e/fake/server.mjs';
import { deliver, loopbackTarget, signSvix } from '../../e2e/fake/webhooks.mjs';
import { loadSpec } from '../../e2e/spec/load.mjs';
import { closeServers, receiver, triggerVerdict } from './helpers/servers.mjs';

const { spec } = loadSpec();

const START = Date.parse('2026-01-15T10:00:00.000Z');
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const at = (ms) => new Date(START + ms).toISOString();
const MISSING = '00000000-0000-4000-8000-000000000000';
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** `whsec_` and 24 random bytes in base64. */
const SECRET = /^whsec_[A-Za-z0-9+/]{32}$/;
const EVENT_ID = /^msg_[0-9A-Za-z]{27}$/;
const ATTEMPT_ID = /^atmpt_[0-9A-Za-z]{27}$/;
const FROM = 'Acme <me@example.com>';
/** Resend's retry waits, each after the attempt before failed. */
const RETRIES = [
  5 * SECOND,
  5 * MINUTE,
  30 * MINUTE,
  2 * HOUR,
  5 * HOUR,
  10 * HOUR,
  10 * HOUR,
];

afterEach(closeServers);

/** A fake with one account and a key for it, and request helpers. */
function setup(accountSetup) {
  const fake = createFake({ spec });
  const account = fake.createAccount(accountSetup);
  fake.registerKey('re_full_0001', { account });
  const call = (method, url, body) =>
    fake.handle({
      method,
      url,
      headers: {
        authorization: 'Bearer re_full_0001',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : Buffer.from(JSON.stringify(body)),
    });
  const create = async (endpoint, events = ['email.sent']) => {
    const res = await call('POST', '/webhooks', { endpoint, events });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body;
  };
  const send = (fields = {}) =>
    call('POST', '/emails', {
      from: FROM,
      to: ['delivered@resend.dev'],
      subject: 'Hello',
      html: '<p>Hi</p>',
      ...fields,
    });
  const events = async (id) =>
    (await call('GET', `/webhooks/${id}/events`)).body.data;
  const attempts = async (id, eventId) =>
    (await call('GET', `/webhooks/${id}/events/${eventId}/attempts`)).body.data;
  return { fake, account, call, create, send, events, attempts };
}

const expectError = (res, status, name, message) => {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body).toEqual({
    statusCode: status,
    name,
    message: expect.any(String),
  });
  if (message) expect(res.body.message).toMatch(message);
};

describe('signSvix', () => {
  it("reproduces Svix's published test vector", () => {
    // From the Svix libraries' signature tests.
    expect(
      signSvix(
        'whsec_plJ3nmyCDGBKInavdOK15jsl',
        'msg_loFOjxBNrRLzqYUf',
        1731705121,
        '{"event_type":"ping","data":{"success":true}}',
      ),
    ).toBe('v1,rAvfW3dJ/X/qxhsaXPOyyCGmRKsaKWcsNccKXlIktD0=');
  });
});

describe('loopbackTarget', () => {
  it('takes only localhost, 127.0.0.0/8 and [::1], without a lookup', () => {
    expect(loopbackTarget('http://localhost:5678/webhook/a')).toMatchObject({
      address: '127.0.0.1',
      port: 5678,
    });
    expect(loopbackTarget('http://127.0.0.9/x')).toMatchObject({
      address: '127.0.0.9',
      port: 80,
    });
    expect(loopbackTarget('https://[::1]:8443/x')).toMatchObject({
      address: '::1',
      port: 8443,
    });
    for (const endpoint of [
      'https://example.com/hook',
      'http://127.0.0.1.nip.io/hook',
      'http://localhost./hook',
      'http://[::ffff:127.0.0.1]/hook',
      'http://10.0.0.1/hook',
      'ftp://localhost/hook',
      'not a url',
    ]) {
      expect(loopbackTarget(endpoint), endpoint).toBeUndefined();
    }
  });

  it('keeps an explicit port 0, and takes the default only when there is no port', () => {
    for (const endpoint of [
      'http://127.0.0.1:0/hook',
      'https://localhost:0/hook',
      'http://[::1]:0/hook',
    ]) {
      expect(loopbackTarget(endpoint), endpoint).toMatchObject({ port: 0 });
    }
    // The URL parser drops a default port that is written out.
    expect(loopbackTarget('http://127.0.0.1:80/hook').port).toBe(80);
    expect(loopbackTarget('https://localhost/hook').port).toBe(443);
  });
});

describe('webhooks CRUD', () => {
  it('creates a webhook with a whsec_ secret that GET shows and the list does not', async () => {
    const { fake, call, create } = setup();
    const created = await create('https://example.com/hook', [
      'email.sent',
      'email.delivered',
    ]);
    expect(created).toEqual({
      object: 'webhook',
      id: expect.stringMatching(UUID),
      signing_secret: expect.stringMatching(SECRET),
    });
    const got = await call('GET', `/webhooks/${created.id}`);
    expect(got.body).toEqual({
      object: 'webhook',
      id: created.id,
      endpoint: 'https://example.com/hook',
      events: ['email.sent', 'email.delivered'],
      status: 'enabled',
      created_at: at(0),
      signing_secret: created.signing_secret,
    });
    const second = await create('https://example.com/second');
    const list = await call('GET', '/webhooks');
    expect(list.body).toEqual({
      object: 'list',
      has_more: false,
      data: [
        {
          id: second.id,
          endpoint: 'https://example.com/second',
          events: ['email.sent'],
          status: 'enabled',
          created_at: at(0),
        },
        {
          id: created.id,
          endpoint: 'https://example.com/hook',
          events: ['email.sent', 'email.delivered'],
          status: 'enabled',
          created_at: at(0),
        },
      ],
    });
    const page = await call('GET', '/webhooks?limit=1');
    expect(page.body.data.map((w) => w.id)).toEqual([second.id]);
    expect(page.body.has_more).toBe(true);
    const next = await call('GET', `/webhooks?limit=1&after=${second.id}`);
    expect(next.body.data.map((w) => w.id)).toEqual([created.id]);
    expect(fake.violations).toEqual([]);
  });

  it('updates the fields it is given, deletes, and answers 404 after', async () => {
    const { fake, call, create } = setup();
    const { id } = await create('https://example.com/hook');
    const updated = await call('PATCH', `/webhooks/${id}`, {
      endpoint: 'https://example.com/v2',
      events: ['email.bounced', 'contact.created', 'topic.deleted'],
      status: 'disabled',
    });
    expect(updated.status).toBe(200);
    expect(updated.body).toEqual({ object: 'webhook', id });
    await call('PATCH', `/webhooks/${id}`, { status: 'enabled' });
    expect((await call('GET', `/webhooks/${id}`)).body).toMatchObject({
      endpoint: 'https://example.com/v2',
      events: ['email.bounced', 'contact.created', 'topic.deleted'],
      status: 'enabled',
    });
    const deleted = await call('DELETE', `/webhooks/${id}`);
    expect(deleted.status).toBe(200);
    expect(deleted.body).toEqual({ object: 'webhook', id, deleted: true });
    for (const [method, path] of [
      ['GET', `/webhooks/${id}`],
      ['PATCH', `/webhooks/${id}`],
      ['DELETE', `/webhooks/${id}`],
      ['POST', `/webhooks/${id}/signing-secret/rotate`],
      ['GET', `/webhooks/${id}/events`],
      ['GET', `/webhooks/${MISSING}/events/msg_1srOrx2ZWZBpBUvZwXKQmoEYga2`],
    ]) {
      const body = method === 'PATCH' ? { status: 'enabled' } : undefined;
      expectError(
        await call(method, path, body),
        404,
        'not_found',
        /not found/i,
      );
    }
    expect(fake.violations).toEqual([]);
  });

  it('refuses an endpoint that is no http(s) URL and unknown event types', async () => {
    const { call, create } = setup();
    for (const endpoint of ['not a url', 'ftp://example.com/hook']) {
      expectError(
        await call('POST', '/webhooks', { endpoint, events: ['email.sent'] }),
        422,
        'validation_error',
        /endpoint/,
      );
    }
    expectError(
      await call('POST', '/webhooks', {
        endpoint: 'https://example.com/hook',
        events: ['email.sent', 'email.teleported'],
      }),
      422,
      'validation_error',
      /email\.teleported/,
    );
    // The spec: `events` is required and has at least one item.
    expectError(
      await call('POST', '/webhooks', {
        endpoint: 'https://example.com/hook',
        events: [],
      }),
      422,
      'validation_error',
    );
    const { id } = await create('https://example.com/hook');
    expectError(
      await call('PATCH', `/webhooks/${id}`, { endpoint: 'nope' }),
      422,
      'validation_error',
      /endpoint/,
    );
    expectError(
      await call('PATCH', `/webhooks/${id}`, { events: ['nope.nope'] }),
      422,
      'validation_error',
      /nope\.nope/,
    );
    // n8n's own webhook URL is plain http on localhost: accepted.
    await create('http://localhost:5678/webhook/resend');
  });

  it('rotates the secret: GET shows the new one', async () => {
    const { call, create } = setup();
    const { id, signing_secret } = await create('https://example.com/hook');
    const rotated = await call('POST', `/webhooks/${id}/signing-secret/rotate`);
    expect(rotated.status).toBe(200);
    expect(rotated.body).toEqual({
      object: 'webhook',
      id,
      signing_secret: expect.stringMatching(SECRET),
    });
    expect(rotated.body.signing_secret).not.toBe(signing_secret);
    expect((await call('GET', `/webhooks/${id}`)).body.signing_secret).toBe(
      rotated.body.signing_secret,
    );
  });
});

describe('delivery', () => {
  it('signs each event so the node verifies it, with real svix time and the fake clock in the payload', async () => {
    const { fake, account, create, send, events, attempts } = setup();
    const endpoint = await receiver();
    const hook = await create(endpoint.url, ['email.sent', 'email.delivered']);
    const sent = await send();
    expect(sent.status).toBe(200);
    await fake.whenDelivered(account);
    expect(endpoint.received.map((r) => JSON.parse(r.body).type)).toEqual([
      'email.sent',
      'email.delivered',
    ]);
    for (const request of endpoint.received) {
      expect(request.method).toBe('POST');
      expect(request.url).toBe('/hook');
      expect(request.headers['content-type']).toBe('application/json');
      expect(request.headers['svix-id']).toMatch(EVENT_ID);
      const seconds = Number(request.headers['svix-timestamp']);
      expect(Math.abs(seconds * 1000 - Date.now())).toBeLessThan(10 * SECOND);
      expect(request.headers['svix-signature']).toBe(
        signSvix(
          hook.signing_secret,
          request.headers['svix-id'],
          request.headers['svix-timestamp'],
          request.body,
        ),
      );
      const payload = JSON.parse(request.body);
      expect(payload).toMatchObject({
        created_at: at(0),
        data: {
          email_id: sent.body.id,
          from: FROM,
          to: ['delivered@resend.dev'],
          subject: 'Hello',
        },
      });
      const verdict = await triggerVerdict(request, hook.signing_secret, [
        'email.sent',
        'email.delivered',
      ]);
      expect(verdict.status).toBeUndefined();
      expect(verdict.started[0][0].json).toEqual(payload);
      const wrong = await triggerVerdict(
        request,
        'whsec_d3JvbmctZTJlLXNlY3JldA==',
      );
      expect(wrong.status).toBe(401);
    }

    const listed = await events(hook.id);
    const ids = endpoint.received.map((r) => r.headers['svix-id']);
    // Newest first; both happened at the same instant, sent first.
    expect(listed).toEqual([
      {
        id: ids[1],
        type: 'email.delivered',
        created_at: at(0),
        status: 'success',
      },
      { id: ids[0], type: 'email.sent', created_at: at(0), status: 'success' },
    ]);
    expect(await attempts(hook.id, ids[0])).toEqual([
      {
        id: expect.stringMatching(ATTEMPT_ID),
        http_status_code: 200,
        response: '{"ok":true}',
        sent_at: at(0),
      },
    ]);
    expect(fake.violations).toEqual([]);
  });

  it('shows an event with its payload, next attempt and status', async () => {
    const { fake, account, call, create, send } = setup();
    const endpoint = await receiver();
    const hook = await create(endpoint.url);
    await send();
    await fake.whenDelivered(account);
    const request = endpoint.received[0];
    const got = await call(
      'GET',
      `/webhooks/${hook.id}/events/${request.headers['svix-id']}`,
    );
    expect(got.status).toBe(200);
    expect(got.body).toEqual({
      object: 'webhook_event',
      id: request.headers['svix-id'],
      type: 'email.sent',
      created_at: at(0),
      status: 'success',
      next_attempt_at: null,
      payload: JSON.parse(request.body),
    });
    expectError(
      await call(
        'GET',
        `/webhooks/${hook.id}/events/msg_1srOrx2ZWZBpBUvZwXKQmoEYga2`,
      ),
      404,
      'not_found',
    );
    expect(fake.violations).toEqual([]);
  });

  it('delivers only to enabled webhooks subscribed to the type, created by then', async () => {
    const { fake, account, call, create, send } = setup();
    const subscribed = await receiver();
    const other = await receiver();
    const disabled = await receiver();
    await create(subscribed.url, ['email.delivered']);
    await create(other.url, ['email.bounced']);
    const off = await create(disabled.url, ['email.delivered']);
    await call('PATCH', `/webhooks/${off.id}`, { status: 'disabled' });
    await send();
    await fake.whenDelivered(account);
    expect(subscribed.received.map((r) => JSON.parse(r.body).type)).toEqual([
      'email.delivered',
    ]);
    expect(other.received).toEqual([]);
    expect(disabled.received).toEqual([]);
  });

  it('retries a failing endpoint on the fake clock, then gives up', async () => {
    const { fake, account, call, create, send, events, attempts } = setup();
    const endpoint = await receiver(() => [500, 'down']);
    const hook = await create(endpoint.url);
    await send();
    await fake.whenDelivered(account);
    const [first] = await events(hook.id);
    expect(first.status).toBe('attempting');
    const id = first.id;
    const get = async () =>
      (await call('GET', `/webhooks/${hook.id}/events/${id}`)).body;
    expect((await get()).next_attempt_at).toBe(at(5 * SECOND));
    let elapsed = 0;
    for (const [i, wait] of RETRIES.entries()) {
      account.clock.advance(wait - 1);
      fake.settle(account);
      await fake.whenDelivered(account);
      expect(endpoint.received).toHaveLength(i + 1);
      account.clock.advance(1);
      fake.settle(account);
      await fake.whenDelivered(account);
      elapsed += wait;
      expect(endpoint.received).toHaveLength(i + 2);
      const event = await get();
      if (i < RETRIES.length - 1) {
        expect(event.status).toBe('attempting');
        expect(event.next_attempt_at).toBe(at(elapsed + RETRIES[i + 1]));
      }
    }
    const done = await get();
    expect(done.status).toBe('failed');
    expect(done.next_attempt_at).toBeNull();
    const tried = await attempts(hook.id, id);
    expect(tried).toHaveLength(8);
    expect(tried[0]).toMatchObject({ http_status_code: 500, response: 'down' });
    // The same message each time.
    expect(new Set(endpoint.received.map((r) => r.headers['svix-id']))).toEqual(
      new Set([id]),
    );
    account.clock.advance(DAY);
    fake.settle(account);
    await fake.whenDelivered(account);
    expect(endpoint.received).toHaveLength(8);
  });

  it('plays every retry the clock jumped past in one settle', async () => {
    const { fake, account, create, send, events } = setup();
    const endpoint = await receiver((_request, n) =>
      n < 3 ? [503, 'busy'] : [204, ''],
    );
    const hook = await create(endpoint.url);
    await send();
    await fake.whenDelivered(account);
    account.clock.advance(HOUR);
    fake.settle(account);
    await fake.whenDelivered(account);
    expect(endpoint.received).toHaveLength(3);
    expect((await events(hook.id))[0].status).toBe('success');
  });

  it('stops retrying once the webhook is disabled', async () => {
    const { fake, account, call, create, send, events } = setup();
    const endpoint = await receiver(() => [500, 'down']);
    const hook = await create(endpoint.url);
    await send();
    await fake.whenDelivered(account);
    await call('PATCH', `/webhooks/${hook.id}`, { status: 'disabled' });
    account.clock.advance(DAY);
    fake.settle(account);
    await fake.whenDelivered(account);
    expect(endpoint.received).toHaveLength(1);
    const [event] = await events(hook.id);
    expect(event.status).toBe('failed');
  });

  it('replays an event once, with the same id, and refuses on a disabled webhook', async () => {
    const { fake, account, call, create, send, attempts } = setup();
    const endpoint = await receiver((_request, n) =>
      n === 1 ? [500, 'down'] : [200, 'ok'],
    );
    const hook = await create(endpoint.url);
    await send();
    await fake.whenDelivered(account);
    const id = endpoint.received[0].headers['svix-id'];
    account.clock.advance(SECOND);
    const replayed = await call(
      'POST',
      `/webhooks/${hook.id}/events/${id}/replay`,
    );
    expect(replayed.status).toBe(200);
    expect(replayed.body).toEqual({ object: 'webhook_event', id });
    await fake.whenDelivered(account);
    expect(endpoint.received).toHaveLength(2);
    expect(endpoint.received[1].headers['svix-id']).toBe(id);
    expect(endpoint.received[1].body).toBe(endpoint.received[0].body);
    const tried = await attempts(hook.id, id);
    expect(tried.map((a) => [a.http_status_code, a.sent_at])).toEqual([
      [200, at(SECOND)],
      [500, at(0)],
    ]);
    const event = (await call('GET', `/webhooks/${hook.id}/events/${id}`)).body;
    expect(event.status).toBe('success');
    expect(event.next_attempt_at).toBeNull();
    // Its success ended the retries.
    account.clock.advance(DAY);
    fake.settle(account);
    await fake.whenDelivered(account);
    expect(endpoint.received).toHaveLength(2);

    await call('PATCH', `/webhooks/${hook.id}`, { status: 'disabled' });
    expectError(
      await call('POST', `/webhooks/${hook.id}/events/${id}/replay`),
      422,
      'validation_error',
      /disabled/,
    );
    expectError(
      await call(
        'POST',
        `/webhooks/${hook.id}/events/msg_1srOrx2ZWZBpBUvZwXKQmoEYga2/replay`,
      ),
      404,
      'not_found',
    );
  });

  it('signs with the new and the previous secret for 24 hours after a rotation', async () => {
    const { fake, account, call, create, send } = setup();
    const endpoint = await receiver();
    const hook = await create(endpoint.url);
    const rotated = (
      await call('POST', `/webhooks/${hook.id}/signing-secret/rotate`)
    ).body.signing_secret;
    await send();
    await fake.whenDelivered(account);
    const [during] = endpoint.received;
    expect(during.headers['svix-signature'].split(' ')).toHaveLength(2);
    expect((await triggerVerdict(during, hook.signing_secret)).status).toBe(
      undefined,
    );
    expect((await triggerVerdict(during, rotated)).status).toBe(undefined);
    account.clock.advance(DAY);
    await send();
    await fake.whenDelivered(account);
    const after = endpoint.received.at(-1);
    expect(after.headers['svix-signature'].split(' ')).toHaveLength(1);
    expect((await triggerVerdict(after, rotated)).status).toBe(undefined);
    expect((await triggerVerdict(after, hook.signing_secret)).status).toBe(401);
  });

  it('records a failed attempt and opens no connection for an endpoint off loopback', async () => {
    const { fake, account, create, send, events, attempts } = setup();
    const endpoints = [
      'https://example.com/hook',
      'http://127.0.0.1.nip.io/hook',
      'http://localhost./hook',
      'http://[::ffff:127.0.0.1]:9/hook',
      'https://169.254.169.254/latest',
    ];
    const hooks = [];
    for (const endpoint of endpoints) hooks.push(await create(endpoint));
    const local = await receiver();
    const viaName = await receiver();
    await create(local.url);
    await create(`http://localhost:${viaName.port}/hook`);
    const watch = watchNetwork();
    try {
      await send();
      await fake.whenDelivered(account);
    } finally {
      watch.restore();
    }
    // The loopback endpoints were reached, so the watch sees connections.
    expect(local.received).toHaveLength(1);
    expect(viaName.received).toHaveLength(1);
    expect(watch.connects.sort()).toEqual(
      [`127.0.0.1:${local.port}`, `127.0.0.1:${viaName.port}`].sort(),
    );
    expect(watch.lookups).toEqual([]);
    for (const hook of hooks) {
      const [event] = await events(hook.id);
      expect(event.status).toBe('attempting');
      expect(await attempts(hook.id, event.id)).toEqual([
        {
          id: expect.stringMatching(ATTEMPT_ID),
          http_status_code: 0,
          response: expect.stringMatching(/loopback/),
          sent_at: at(0),
        },
      ]);
    }
    expect(fake.violations).toEqual([]);
  });

  it('fails a delivery to port 0 as a refused connection, without connecting to the default port', async () => {
    const { fake, account, create, send, events, attempts } = setup();
    const hooks = [];
    for (const endpoint of [
      'http://127.0.0.1:0/hook',
      'http://localhost:0/hook',
      'https://[::1]:0/hook',
    ]) {
      hooks.push(await create(endpoint));
    }
    const watch = watchNetwork();
    try {
      await send();
      await fake.whenDelivered(account);
    } finally {
      watch.restore();
    }
    // Not 127.0.0.1:80 or [::1]:443: no connection at all.
    expect(watch.connects).toEqual([]);
    for (const hook of hooks) {
      const [event] = await events(hook.id);
      expect(event.status).toBe('attempting');
      expect(await attempts(hook.id, event.id)).toEqual([
        {
          id: expect.stringMatching(ATTEMPT_ID),
          http_status_code: 0,
          response: 'fake: ECONNREFUSED',
          sent_at: at(0),
        },
      ]);
    }
  });

  it('answers a send before the endpoint answers, and whenDelivered waits for it', async () => {
    const { fake, account, create, send, events } = setup();
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    const endpoint = await receiver(async () => {
      await held;
      return [200, 'late'];
    });
    const hook = await create(endpoint.url);
    const sent = await send();
    expect(sent.status).toBe(200);
    const [pending] = await events(hook.id);
    expect(pending.status).toBe('pending');
    let delivered = false;
    const waiting = fake.whenDelivered(account).then(() => {
      delivered = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(delivered).toBe(false);
    release();
    await waiting;
    expect((await events(hook.id))[0].status).toBe('success');
  });

  it('deliver() sends one event to the subscribed webhooks and resolves after', async () => {
    const { account, create } = setup();
    const endpoint = await receiver();
    await create(endpoint.url, ['email.sent']);
    await deliver(account, 'email.sent', {
      email_id: 'e1',
      created_at: at(0),
      from: FROM,
      to: ['delivered@resend.dev'],
      subject: 'Hi',
    });
    expect(endpoint.received).toHaveLength(1);
    expect(JSON.parse(endpoint.received[0].body)).toMatchObject({
      type: 'email.sent',
      created_at: at(0),
      data: { email_id: 'e1' },
    });
    await deliver(account, 'email.bounced', {});
    expect(endpoint.received).toHaveLength(1);
  });

  it('fails the event and reports a throw inside an attempt, instead of losing it', async () => {
    const { fake, account, create, send, events } = setup();
    const hook = await create('https://example.com/hook');
    // A bug in the fake: reading the endpoint throws, in the queued job.
    Object.defineProperty(
      account.store.collection('/webhooks').get(hook.id),
      'endpoint',
      {
        get() {
          throw new Error('boom');
        },
      },
    );
    expect((await send()).status).toBe(200);
    await fake.whenDelivered(account);
    const [event] = account.store
      .collection(`/webhooks/${hook.id}/events`)
      .values();
    expect(event).toMatchObject({
      type: 'email.sent',
      status: 'failed',
      next_attempt_at: null,
      attempts: [
        {
          id: ATTEMPT_ID,
          http_status_code: 0,
          response: 'fake: boom',
          sent_at: at(0),
        },
      ],
    });
    // Failed for good: settling later plays no retry.
    account.clock.advance(HOUR);
    fake.settle(account);
    await fake.whenDelivered(account);
    expect((await events(hook.id))[0].status).toBe('failed');
    expect(account.fakeErrors).toEqual([
      {
        where: 'webhook delivery',
        message: `delivering email.sent ${event.id} to webhook ${hook.id} threw: boom`,
      },
    ]);
  });

  it('reports a delivery job that throws outside an attempt', async () => {
    const { account, create } = setup();
    const endpoint = await receiver();
    const hook = await create(endpoint.url);
    const delivered = deliver(account, 'email.sent', { email_id: 'e1' });
    // A bug in the fake: the job can't mark the event as under way.
    const [record] = account.store
      .collection(`/webhooks/${hook.id}/events`)
      .values();
    Object.freeze(record);
    await expect(delivered).resolves.toBeUndefined();
    expect(endpoint.received).toEqual([]);
    expect(account.fakeErrors).toEqual([
      {
        where: 'webhook delivery',
        message: expect.stringMatching(/^a delivery job threw: .*busy/),
      },
    ]);
  });
});

describe('settling everything', () => {
  it('moving the clock through /__fake/clock delivers what came due, in time order', async () => {
    const { fake, account, call, create, send } = setup();
    const endpoint = await receiver();
    await create(endpoint.url, [
      'email.scheduled',
      'email.sent',
      'domain.updated',
    ]);
    const scheduled = await send({ scheduled_at: at(5 * MINUTE) });
    expect(scheduled.status).toBe(200);
    const domain = await call('POST', '/domains', { name: 'v.example.com' });
    await call('POST', `/domains/${domain.body.id}/verify`);
    await fake.whenDelivered(account);
    const before = endpoint.received.map((r) => JSON.parse(r.body).type);
    expect(before).toEqual(['email.scheduled', 'domain.updated']);
    const server = await listen(fake);
    try {
      const moved = await fetch(`${server.url}/__fake/clock`, {
        method: 'POST',
        headers: {
          authorization: 'Bearer re_full_0001',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ advance: '10m' }),
      });
      expect(moved.status).toBe(200);
      await fake.whenDelivered(account);
    } finally {
      await server.close();
    }
    const after = endpoint.received
      .slice(before.length)
      .map((r) => JSON.parse(r.body))
      .map((p) => [p.type, p.created_at]);
    // The domain check ended at 1 min, the email went at 5 min.
    expect(after).toEqual([
      ['domain.updated', at(MINUTE)],
      ['email.sent', at(5 * MINUTE)],
    ]);
  });

  it('fake.settle plays scheduled emails and domain checks without a request', async () => {
    const { fake, account, send } = setup();
    await send({ scheduled_at: at(5 * MINUTE) });
    account.clock.advance(10 * MINUTE);
    fake.settle(account);
    expect(account.events.map((e) => e.type)).toEqual([
      'email.scheduled',
      'email.sent',
      'email.delivered',
    ]);
  });
});

describe('topic events', () => {
  it('emits topic.created, topic.updated and topic.deleted as the spec shapes them', async () => {
    const { fake, account, call, create } = setup();
    const endpoint = await receiver();
    const hook = await create(endpoint.url, [
      'topic.created',
      'topic.updated',
      'topic.deleted',
    ]);
    const topic = await call('POST', '/topics', {
      name: 'News',
      default_subscription: 'opt_in',
    });
    account.clock.advance(MINUTE);
    await call('PATCH', `/topics/${topic.body.id}`, { name: 'Product news' });
    account.clock.advance(MINUTE);
    await call('DELETE', `/topics/${topic.body.id}`);
    await fake.whenDelivered(account);
    const payloads = endpoint.received.map((r) => JSON.parse(r.body));
    const data = {
      id: topic.body.id,
      description: null,
      default_subscription: 'opt_in',
      created_at: at(0),
    };
    expect(payloads).toEqual([
      {
        type: 'topic.created',
        created_at: at(0),
        data: { ...data, name: 'News', deleted: false, updated_at: at(0) },
      },
      {
        type: 'topic.updated',
        created_at: at(MINUTE),
        data: {
          ...data,
          name: 'Product news',
          deleted: false,
          updated_at: at(MINUTE),
        },
      },
      {
        type: 'topic.deleted',
        created_at: at(2 * MINUTE),
        data: {
          ...data,
          name: 'Product news',
          deleted: true,
          updated_at: at(2 * MINUTE),
        },
      },
    ]);
    const listed = (await call('GET', `/webhooks/${hook.id}/events?limit=2`))
      .body;
    expect(listed.data.map((e) => e.type)).toEqual([
      'topic.deleted',
      'topic.updated',
    ]);
    expect(listed.has_more).toBe(true);
    // Every emitted payload is checked against the spec's event schemas.
    expect(fake.violations).toEqual([]);
  });
});

describe('setup.webhooks', () => {
  it('seeds webhooks that deliver like created ones', async () => {
    const endpoint = await receiver();
    const id = 'f0000000-0000-4000-8000-000000000001';
    const secret = 'whsec_c2VlZGVkLXdlYmhvb2stc2VjcmV0';
    const { fake, account, call, send } = setup({
      webhooks: [
        {
          id,
          endpoint: endpoint.url,
          events: ['email.sent'],
          signing_secret: secret,
        },
        {
          endpoint: 'https://example.com/off',
          events: ['email.sent'],
          status: 'disabled',
        },
      ],
    });
    const list = (await call('GET', '/webhooks')).body.data;
    expect(list.map((w) => w.status)).toEqual(['disabled', 'enabled']);
    expect((await call('GET', `/webhooks/${id}`)).body.signing_secret).toBe(
      secret,
    );
    await send();
    await fake.whenDelivered(account);
    expect(
      (await triggerVerdict(endpoint.received[0], secret)).status,
    ).toBeUndefined();
  });

  it('rejects a setup webhook Resend would refuse, naming it', () => {
    const fake = createFake({ spec });
    const bad = [
      [{ events: ['email.sent'] }, /setup\.webhooks\[0\].*endpoint/],
      [{ endpoint: 'nope', events: ['email.sent'] }, /endpoint/],
      [{ endpoint: 'https://e.com', events: [] }, /events/],
      [{ endpoint: 'https://e.com', events: ['x.y'] }, /x\.y/],
      [
        { endpoint: 'https://e.com', events: ['email.sent'], status: 'on' },
        /status/,
      ],
      [
        {
          endpoint: 'https://e.com',
          events: ['email.sent'],
          signing_secret: 'secret',
        },
        /whsec_/,
      ],
      [{ endpoint: 'https://e.com', events: ['email.sent'], id: 'x' }, /UUID/],
      [
        { endpoint: 'https://e.com', events: ['email.sent'], color: 'red' },
        /unknown key "color"/,
      ],
    ];
    for (const [entry, message] of bad) {
      expect(() => fake.createAccount({ webhooks: [entry] })).toThrow(message);
    }
  });
});

/**
 * Watches the TCP connections and DNS lookups this process makes, below
 * every HTTP client, refusing any connection off loopback.
 */
function watchNetwork() {
  const connects = [];
  const lookups = [];
  const { TCP } = process.binding('tcp_wrap');
  const originals = {};
  for (const method of ['connect', 'connect6']) {
    const original = TCP.prototype[method];
    originals[method] = original;
    TCP.prototype[method] = function watched(req, address, port, ...rest) {
      connects.push(`${address}:${port}`);
      if (address === '::1' || String(address).startsWith('127.')) {
        return original.call(this, req, address, port, ...rest);
      }
      return -111; // ECONNREFUSED
    };
  }
  const lookup = dns.lookup;
  dns.lookup = function watched(host, ...rest) {
    lookups.push(host);
    return lookup.call(this, host, ...rest);
  };
  return {
    connects,
    lookups,
    restore() {
      for (const [method, original] of Object.entries(originals)) {
        TCP.prototype[method] = original;
      }
      dns.lookup = lookup;
    },
  };
}
