import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import { createFake } from '../../e2e/fake/engine.mjs';
import { overrides } from '../../e2e/fake/overrides/index.mjs';
import {
  addToOutbox,
  emitEmailEvents,
  isVerifiedSender,
  parseAddress,
  parseScheduledAt,
  readDuration,
  settleEmails,
} from '../../e2e/fake/overrides/outbox.mjs';
import { loadSpec } from '../../e2e/spec/load.mjs';

const { spec } = loadSpec();

const FROM = 'Acme <me@example.com>';
const START = Date.parse('2026-01-15T10:00:00.000Z');
const HOUR = 3_600_000;
const MISSING = '00000000-0000-4000-8000-000000000000';
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** A 1×1 PNG. */
const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/** A fake with one account, set up with `accountSetup`, and request helpers. */
function setup(accountSetup) {
  const fake = createFake({ spec });
  const account = fake.createAccount(accountSetup);
  fake.registerKey('re_full_0001', { account });
  const call = (method, url, body, headers = {}) =>
    fake.handle({
      method,
      url,
      headers: {
        authorization: 'Bearer re_full_0001',
        'user-agent': 'n8n-nodes-resend',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : Buffer.from(JSON.stringify(body)),
    });
  const email = (fields = {}) => ({
    from: FROM,
    to: ['delivered@resend.dev'],
    subject: 'Hello',
    html: '<p>Hi</p>',
    ...fields,
  });
  const send = (fields, headers) =>
    call('POST', '/emails', email(fields), headers);
  return { fake, account, call, send, email };
}

const expectError = (res, status, name, message) => {
  expect(res.status).toBe(status);
  expect(res.body).toEqual({
    statusCode: status,
    name,
    message: message ?? expect.any(String),
  });
};

const typesOf = (account, emailId) =>
  account.events.filter((e) => e.data.email_id === emailId).map((e) => e.type);

/** Webhook event schemas from the spec, by event type. */
const eventSchemas = (() => {
  const ajv = new Ajv2020({ strict: false, validateSchema: false });
  addFormats(ajv);
  ajv.addSchema({ ...spec, $id: 'resend' });
  const names = {
    'email.scheduled': 'EmailScheduledEvent',
    'email.sent': 'EmailSentEvent',
    'email.delivered': 'EmailDeliveredEvent',
    'email.bounced': 'EmailBouncedEvent',
    'email.complained': 'EmailComplainedEvent',
    'email.suppressed': 'EmailSuppressedEvent',
  };
  return (type) => ajv.getSchema(`resend#/components/schemas/${names[type]}`);
})();

const expectSpecEvents = (account) => {
  for (const event of account.events) {
    const validate = eventSchemas(event.type);
    expect(validate, event.type).toBeTypeOf('function');
    expect(validate(event), JSON.stringify(validate.errors)).toBe(true);
  }
};

describe('POST /emails', () => {
  it('stores the email in the outbox and emits sent, then delivered', async () => {
    const { fake, account, send } = setup();
    const res = await send(
      {
        cc: ['cc@example.com'],
        reply_to: 'Reply <reply@example.com>',
        text: 'Hi',
        headers: { 'X-Entity-Ref-ID': 'ref-1' },
        tags: [{ name: 'kind', value: 'welcome' }],
      },
      { 'idempotency-key': 'k1' },
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: expect.stringMatching(UUID) });
    expect(account.outbox).toEqual([
      expect.objectContaining({
        id: res.body.id,
        from: FROM,
        to: ['delivered@resend.dev'],
        cc: ['cc@example.com'],
        bcc: [],
        reply_to: ['Reply <reply@example.com>'],
        subject: 'Hello',
        html: '<p>Hi</p>',
        text: 'Hi',
        headers: { 'X-Entity-Ref-ID': 'ref-1' },
        tags: [{ name: 'kind', value: 'welcome' }],
        attachments: [],
        scheduled_at: null,
        created_at: '2026-01-15T10:00:00.000Z',
        last_event: 'delivered',
        idempotencyKey: 'k1',
      }),
    ]);
    expect(account.counters.emailsSent).toBe(1);
    expect(typesOf(account, res.body.id)).toEqual([
      'email.sent',
      'email.delivered',
    ]);
    expect(account.events[0].data).toMatchObject({
      email_id: res.body.id,
      from: FROM,
      to: ['delivered@resend.dev'],
      subject: 'Hello',
      tags: { kind: 'welcome' },
      headers: [{ name: 'X-Entity-Ref-ID', value: 'ref-1' }],
    });
    expectSpecEvents(account);
    expect(fake.violations).toEqual([]);
  });

  it('requires from and subject unless a template is used', async () => {
    const { account, call } = setup();
    const noFrom = await call('POST', '/emails', {
      to: 'a@example.com',
      subject: 'x',
      html: 'x',
    });
    expectError(noFrom, 422, 'validation_error', 'Missing `from` field.');
    const noSubject = await call('POST', '/emails', {
      from: FROM,
      to: 'a@example.com',
      html: 'x',
    });
    expectError(noSubject, 422, 'validation_error', 'Missing `subject` field.');
    expect(account.outbox).toEqual([]);
  });

  it('rejects malformed sender and recipient addresses', async () => {
    const { account, send } = setup();
    expectError(
      await send({ from: 'not an address' }),
      422,
      'validation_error',
    );
    expect((await send({ from: 'not an address' })).body.message).toMatch(
      /^Invalid `from` field/,
    );
    const badTo = await send({ to: ['ok@example.com', 'not-an-email'] });
    expectError(badTo, 422, 'validation_error');
    expect(badTo.body.message).toMatch(/^Invalid `to` field/);
    expect((await send({ cc: 'nope' })).body.message).toMatch(
      /^Invalid `cc` field/,
    );
    expect((await send({ to: 'Ada <ada@example.com>' })).status).toBe(200);
    expect(account.outbox).toHaveLength(1);
  });

  it('answers 403 for a sender domain the account has not verified', async () => {
    const { send } = setup();
    const res = await send({ from: 'Acme <me@acme.test>' });
    expectError(res, 403, 'validation_error');
    expect(res.body.message).toMatch(/The acme\.test domain is not verified/);
    const listed = setup({
      domains: [
        { name: 'acme.test' },
        { name: 'example.com', status: 'pending' },
      ],
    });
    expect((await listed.send({ from: 'Acme <me@acme.test>' })).status).toBe(
      200,
    );
    expect((await listed.send()).status).toBe(403);
  });

  it('isVerifiedSender: example.com unless the setup lists domains', () => {
    const fake = createFake({ spec });
    const plain = fake.createAccount();
    expect(isVerifiedSender(plain, 'A <a@example.com>')).toBe(true);
    expect(isVerifiedSender(plain, 'a@EXAMPLE.com')).toBe(true);
    expect(isVerifiedSender(plain, 'a@mail.example.com')).toBe(false);
    expect(isVerifiedSender(plain, 'not an address')).toBe(false);
    // Listing domains in the setup replaces the default one.
    const listed = fake.createAccount({ domains: [{ name: 'acme.test' }] });
    expect(isVerifiedSender(listed, 'a@example.com')).toBe(false);
    expect(isVerifiedSender(listed, 'a@acme.test')).toBe(true);
    // As of a time (ms): a pending domain's check ends a minute on.
    const pending = fake.createAccount({
      domains: [{ name: 'acme.test', status: 'pending' }],
    });
    expect(isVerifiedSender(pending, 'a@acme.test')).toBe(false);
    expect(isVerifiedSender(pending, 'a@acme.test', START + 59_999)).toBe(
      false,
    );
    expect(isVerifiedSender(pending, 'a@acme.test', START + 60_000)).toBe(true);
  });

  it('fills from, subject and html from a template and renders variables', async () => {
    const { fake, account, call } = setup();
    const template = await call('POST', '/templates', {
      name: 'welcome',
      alias: 'welcome',
      from: 'Team <team@example.com>',
      subject: 'Welcome',
      html: '<p>Hi {{{NAME}}} from {{{ TEAM }}}</p>',
      variables: [
        { key: 'NAME', type: 'string', fallback_value: 'friend' },
        { key: 'TEAM', type: 'string', fallback_value: 'Acme' },
      ],
    });
    expect(template.status).toBe(201);
    // Only a published template can be sent (see fake-templates.test.mjs).
    const published = await call(
      'POST',
      `/templates/${template.body.id}/publish`,
    );
    expect(published.status).toBe(200);
    const byId = await call('POST', '/emails', {
      to: 'a@example.com',
      template: { id: template.body.id, variables: { NAME: 'Ada' } },
    });
    expect(byId.status).toBe(200);
    const byAlias = await call('POST', '/emails', {
      to: 'a@example.com',
      subject: 'Own subject',
      template: { id: 'welcome' },
    });
    expect(byAlias.status).toBe(200);
    expect(account.outbox).toEqual([
      expect.objectContaining({
        from: 'Team <team@example.com>',
        subject: 'Welcome',
        html: '<p>Hi Ada from Acme</p>',
        template_id: template.body.id,
      }),
      expect.objectContaining({
        subject: 'Own subject',
        html: '<p>Hi friend from Acme</p>',
      }),
    ]);
    const missing = await call('POST', '/emails', {
      to: 'a@example.com',
      template: { id: 'nope' },
    });
    expectError(missing, 404, 'not_found', 'Template not found');
    expect(fake.violations).toEqual([]);
  });

  it('rejects a template send that also has html or text', async () => {
    const { account, call } = setup();
    const template = await call('POST', '/templates', {
      name: 'plain',
      from: FROM,
      subject: 'Plain',
      html: '<p>template</p>',
    });
    for (const body of [{ html: '<p>own</p>' }, { text: 'own' }]) {
      const res = await call('POST', '/emails', {
        to: 'a@example.com',
        template: { id: template.body.id },
        ...body,
      });
      expectError(res, 422, 'validation_error');
      expect(res.body.message).toMatch(/template/);
    }
    const batch = await call('POST', '/emails/batch', [
      { to: 'a@example.com', template: { id: template.body.id }, text: 'x' },
    ]);
    expectError(batch, 422, 'validation_error');
    expect(account.outbox).toEqual([]);
  });

  it('counts sends against quota.daily and answers 429 past it', async () => {
    const { account, send, email, call } = setup({ quota: { daily: 2 } });
    expect((await send()).status).toBe(200);
    const batch = await call('POST', '/emails/batch', [email(), email()]);
    expectError(
      batch,
      429,
      'daily_quota_exceeded',
      'You have reached your daily email sending quota.',
    );
    expect((await send()).status).toBe(200);
    const over = await send();
    expectError(over, 429, 'daily_quota_exceeded');
    // Seconds to midnight UTC on the account clock (10:00 → 14 hours).
    expect(over.headers['retry-after']).toBe('50400');
    expect(account.outbox).toHaveLength(2);
    account.clock.advance(14 * HOUR);
    expect((await send()).status).toBe(200);
  });

  it('rejects a quota that is not a whole number of emails', () => {
    const fake = createFake({ spec });
    expect(() => fake.createAccount({ quota: { daily: -1 } })).toThrow(
      /quota\.daily/,
    );
    expect(() => fake.createAccount({ quota: 5 })).toThrow(/quota\.daily/);
  });

  it('replays an idempotent send without a second outbox email', async () => {
    const { account, send } = setup();
    const first = await send({}, { 'idempotency-key': 'same' });
    const second = await send({}, { 'idempotency-key': 'same' });
    expect(second.body.id).toBe(first.body.id);
    expect(account.outbox).toHaveLength(1);
    expect(account.counters.emailsSent).toBe(1);
  });
});

describe('test addresses', () => {
  it('bounced, complained and suppressed end where Resend says', async () => {
    const { fake, account, send, call } = setup();
    const ids = {};
    for (const to of [
      'bounced@resend.dev',
      'complained+label@resend.dev',
      'suppressed@resend.dev',
      'delivered+x@resend.dev',
      'someone@example.org',
    ]) {
      const res = await send({ to: [to] });
      expect(res.status).toBe(200);
      ids[to] = res.body.id;
    }
    expect(typesOf(account, ids['bounced@resend.dev'])).toEqual([
      'email.sent',
      'email.bounced',
    ]);
    expect(typesOf(account, ids['complained+label@resend.dev'])).toEqual([
      'email.sent',
      'email.delivered',
      'email.complained',
    ]);
    expect(typesOf(account, ids['suppressed@resend.dev'])).toEqual([
      'email.suppressed',
    ]);
    expect(typesOf(account, ids['delivered+x@resend.dev'])).toEqual([
      'email.sent',
      'email.delivered',
    ]);
    const bounce = account.events.find((e) => e.type === 'email.bounced');
    expect(bounce.data.bounce).toMatchObject({ type: 'Permanent' });
    const lastEvent = async (to) =>
      (await call('GET', `/emails/${ids[to]}`)).body.last_event;
    expect(await lastEvent('bounced@resend.dev')).toBe('bounced');
    expect(await lastEvent('complained+label@resend.dev')).toBe('complained');
    expect(await lastEvent('suppressed@resend.dev')).toBe('suppressed');
    expect(await lastEvent('someone@example.org')).toBe('delivered');
    expectSpecEvents(account);
    expect(fake.violations).toEqual([]);
  });

  it('exports addToOutbox and emitEmailEvents for other areas', () => {
    const fake = createFake({ spec });
    const account = fake.createAccount();
    const ctx = {
      account,
      emit: (type, data) =>
        account.events.push({ type, created_at: account.clock.iso(), data }),
    };
    const email = addToOutbox(
      account,
      {
        from: FROM,
        to: 'bounced@resend.dev',
        subject: 'Broadcast',
        html: '<a href="https://example.com/x">x</a>',
        broadcast_id: 'b1',
      },
      ctx,
    );
    expect(email).toMatchObject({
      to: ['bounced@resend.dev'],
      cc: [],
      text: null,
      broadcast_id: 'b1',
      last_event: 'queued',
      idempotencyKey: null,
    });
    emitEmailEvents(ctx, email);
    expect(email.last_event).toBe('bounced');
    expect(account.events.map((e) => e.data.broadcast_id)).toEqual([
      'b1',
      'b1',
    ]);
    expect(account.outbox).toEqual([email]);
    expect(account.counters.emailsSent).toBe(1);
  });
});

describe('readDuration', () => {
  it("reads the docs' durations, short units and sums of them", () => {
    const MINUTE = 60_000;
    const DAY = 24 * HOUR;
    const cases = {
      // Resend's delay, timeout and share examples.
      '30 minutes': 30 * MINUTE,
      '1 hour': HOUR,
      '12 hours': 12 * HOUR,
      '1 day': DAY,
      '3 days': 3 * DAY,
      '1 week': 7 * DAY,
      '10m': 10 * MINUTE,
      '2 hours': 2 * HOUR,
      '48h': 48 * HOUR,
      // Other spellings.
      '45s': 45_000,
      '3 secs': 3000,
      '1 min': MINUTE,
      '2 hrs': 2 * HOUR,
      '1d': DAY,
      '2 wks': 14 * DAY,
      '1.5 hours': 90 * MINUTE,
      'a day': DAY,
      'An Hour': HOUR,
      'one week': 7 * DAY,
      ' 2  days ': 2 * DAY,
      // Sums.
      '2 days 3 hours': 2 * DAY + 3 * HOUR,
      '1 hour and 30 minutes': 90 * MINUTE,
      '1 hour, 30 minutes': 90 * MINUTE,
      '1 day, 2 hours and 3 minutes': DAY + 2 * HOUR + 3 * MINUTE,
      '1h30m': 90 * MINUTE,
      '0 minutes': 0,
    };
    for (const [text, ms] of Object.entries(cases)) {
      expect(readDuration(text), text).toBe(ms);
    }
    for (const bad of [
      'soon',
      'a while',
      '3 fortnights',
      '1 month',
      'am',
      'an',
      '1 hour and',
      'and 1 hour',
      '1 hour 30',
      'hour',
      '-1 hour',
      '',
      5,
      undefined,
    ]) {
      expect(readDuration(bad), String(bad)).toBeUndefined();
    }
  });
});

describe('scheduling', () => {
  it('parses ISO and the natural language forms Resend documents', () => {
    const at = (value) => parseScheduledAt(value, START).at;
    expect(at('2026-01-15T13:00:00Z')).toBe('2026-01-15T13:00:00.000Z');
    expect(at('2026-01-15T14:00:00+01:00')).toBe('2026-01-15T13:00:00.000Z');
    expect(at('in 1 hour')).toBe('2026-01-15T11:00:00.000Z');
    expect(at('in 3 hours')).toBe('2026-01-15T13:00:00.000Z');
    expect(at('in 1 min')).toBe('2026-01-15T10:01:00.000Z');
    expect(at('in 2 days')).toBe('2026-01-17T10:00:00.000Z');
    expect(at('In An Hour')).toBe('2026-01-15T11:00:00.000Z');
    expect(at('in 1 hour and 30 minutes')).toBe('2026-01-15T11:30:00.000Z');
    expect(at('in 90m')).toBe('2026-01-15T11:30:00.000Z');
    expect(at('tomorrow at 9am')).toBe('2026-01-16T09:00:00.000Z');
    expect(at('today at 5:30pm')).toBe('2026-01-15T17:30:00.000Z');
    expect(at('tomorrow')).toBe('2026-01-16T10:00:00.000Z');
    // 2026-01-15 is a Thursday.
    expect(at('Friday at 3pm')).toBe('2026-01-16T15:00:00.000Z');
    expect(at('friday at 3pm ET')).toBe('2026-01-16T20:00:00.000Z');
    expect(at('thursday at 9am')).toBe('2026-01-22T09:00:00.000Z');
    expect(at('today at 14:00 UTC')).toBe('2026-01-15T14:00:00.000Z');
    for (const bad of ['soon', 'in 3 fortnights', '2026-13-40', '']) {
      expect(parseScheduledAt(bad, START).error, bad).toMatch(/scheduled_at/);
    }
    expect(parseScheduledAt('2026-01-15T09:00:00Z', START).error).toMatch(
      /future/,
    );
    expect(parseScheduledAt('in 31 days', START).error).toMatch(/30 days/);
    // The limit is in days and the message names it; broadcasts lift it,
    // but the time must still be ahead.
    expect(parseScheduledAt('in 8 days', START, { maxDays: 7 }).error).toBe(
      'The `scheduled_at` must be within 7 days.',
    );
    expect(parseScheduledAt('in 7 days', START, { maxDays: 7 }).at).toBe(
      '2026-01-22T10:00:00.000Z',
    );
    const open = { maxDays: Number.POSITIVE_INFINITY };
    expect(parseScheduledAt('in 31 days', START, open).at).toBe(
      '2026-02-15T10:00:00.000Z',
    );
    expect(parseScheduledAt('2026-01-15T09:00:00Z', START, open).error).toMatch(
      /future/,
    );
  });

  it('schedules, updates and cancels only while scheduled', async () => {
    const { fake, account, send, call } = setup();
    const res = await send({ scheduled_at: 'in 3 hours' });
    expect(res.status).toBe(200);
    const id = res.body.id;
    const get = async () => (await call('GET', `/emails/${id}`)).body;
    expect(await get()).toMatchObject({
      last_event: 'scheduled',
      scheduled_at: '2026-01-15T13:00:00.000Z',
    });
    expect(typesOf(account, id)).toEqual(['email.scheduled']);

    const update = await call('PATCH', `/emails/${id}`, {
      scheduled_at: '2026-01-15T15:00:00.000Z',
    });
    expect(update.status).toBe(200);
    expect(update.body).toEqual({ object: 'email', id });
    expect((await get()).scheduled_at).toBe('2026-01-15T15:00:00.000Z');
    expect(
      (await call('PATCH', `/emails/${id}`, { scheduled_at: 'in 4 hours' }))
        .status,
    ).toBe(200);
    expect((await get()).scheduled_at).toBe('2026-01-15T14:00:00.000Z');
    expectError(
      await call('PATCH', `/emails/${id}`, { scheduled_at: 'whenever' }),
      422,
      'validation_error',
    );
    expectError(
      await call('PATCH', `/emails/${id}`, {}),
      422,
      'validation_error',
      'Missing `scheduled_at` field.',
    );

    const cancel = await call('POST', `/emails/${id}/cancel`);
    expect(cancel.status).toBe(200);
    expect(cancel.body).toEqual({ object: 'email', id });
    expect((await get()).last_event).toBe('canceled');
    const again = await call('PATCH', `/emails/${id}`, {
      scheduled_at: 'in 5 hours',
    });
    expectError(again, 422, 'validation_error');
    expect(again.body.message).toMatch(/not scheduled/);
    expect((await call('POST', `/emails/${id}/cancel`)).body.message).toMatch(
      /not scheduled/,
    );
    account.clock.advance(10 * HOUR);
    expect((await get()).last_event).toBe('canceled');
    expect(typesOf(account, id)).toEqual(['email.scheduled']);

    const sent = (await send()).body.id;
    const late = await call('POST', `/emails/${sent}/cancel`);
    expectError(late, 422, 'validation_error');
    expect(late.body.message).toMatch(/not scheduled/);
    expectError(
      await call('PATCH', `/emails/${MISSING}`, { scheduled_at: 'in 1 hour' }),
      404,
      'not_found',
      'Email not found',
    );
    expect(fake.violations).toEqual([]);
  });

  it('sends a scheduled email once the clock passes its time', async () => {
    const { account, send, call } = setup();
    const id = (await send({ scheduled_at: '2026-01-15T11:00:00.000Z' })).body
      .id;
    account.clock.advance(HOUR - 1);
    expect((await call('GET', `/emails/${id}`)).body.last_event).toBe(
      'scheduled',
    );
    account.clock.advance(1);
    expect((await call('GET', `/emails/${id}`)).body.last_event).toBe(
      'delivered',
    );
    expect(typesOf(account, id)).toEqual([
      'email.scheduled',
      'email.sent',
      'email.delivered',
    ]);
    expectError(
      await call('PATCH', `/emails/${id}`, { scheduled_at: 'in 1 hour' }),
      422,
      'validation_error',
    );
    expectSpecEvents(account);
  });

  it('stamps settled events with the scheduled time, not the settle time', async () => {
    const { account, send, call } = setup();
    const id = (await send({ scheduled_at: '2026-01-15T11:00:00.000Z' })).body
      .id;
    account.clock.advance(5 * HOUR);
    expect((await call('GET', `/emails/${id}`)).body.last_event).toBe(
      'delivered',
    );
    expect(
      account.events
        .filter((e) => e.data.email_id === id)
        .map((e) => [e.type, e.created_at]),
    ).toEqual([
      ['email.scheduled', '2026-01-15T10:00:00.000Z'],
      ['email.sent', '2026-01-15T11:00:00.000Z'],
      ['email.delivered', '2026-01-15T11:00:00.000Z'],
    ]);
  });

  it('exports settleEmails(account, ctx) for areas that read the events', async () => {
    // Another area's override settles the outbox before reading events.
    const read = [];
    const fake = createFake({
      spec,
      overrides: {
        ...overrides,
        'GET /webhooks': (ctx) => {
          settleEmails(ctx.account, ctx);
          read.push(ctx.account.events.map((e) => [e.type, e.created_at]));
          return ctx.generic();
        },
      },
    });
    const account = fake.createAccount();
    fake.registerKey('re_full_0001', { account });
    const call = (method, url, body) =>
      fake.handle({
        method,
        url,
        headers: {
          authorization: 'Bearer re_full_0001',
          'user-agent': 'n8n-nodes-resend',
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? Buffer.from(JSON.stringify(body)) : undefined,
      });
    const sent = await call('POST', '/emails', {
      from: FROM,
      to: 'delivered@resend.dev',
      subject: 'later',
      html: '<p>x</p>',
      scheduled_at: '2026-01-15T12:00:00.000Z',
    });
    expect(sent.status).toBe(200);
    account.clock.advance(3 * HOUR);
    expect((await call('GET', '/webhooks')).status).toBe(200);
    expect((await call('GET', '/webhooks')).status).toBe(200);
    const settled = [
      ['email.scheduled', '2026-01-15T10:00:00.000Z'],
      ['email.sent', '2026-01-15T12:00:00.000Z'],
      ['email.delivered', '2026-01-15T12:00:00.000Z'],
    ];
    // Settled once, and already when the second area read the events.
    expect(read).toEqual([settled, settled]);
    expect(account.outbox[0].last_event).toBe('delivered');
  });

  it('rejects a bad scheduled_at on send', async () => {
    const { account, send } = setup();
    const res = await send({ scheduled_at: 'next blue moon' });
    expectError(res, 422, 'validation_error');
    expect(res.body.message).toMatch(/scheduled_at/);
    expect(account.outbox).toEqual([]);
  });
});

describe('POST /emails/batch', () => {
  it('sends each email and answers their ids in order', async () => {
    const { fake, account, call, email } = setup();
    const res = await call('POST', '/emails/batch', [
      email({ subject: 'one' }),
      email({ subject: 'two', to: 'bounced@resend.dev' }),
    ]);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      data: [{ id: account.outbox[0].id }, { id: account.outbox[1].id }],
    });
    expect(account.outbox.map((e) => [e.subject, e.last_event])).toEqual([
      ['one', 'delivered'],
      ['two', 'bounced'],
    ]);
    expect(fake.violations).toEqual([]);
  });

  it('takes at most 100 emails and no attachments', async () => {
    const { account, call, email } = setup();
    const tooMany = await call(
      'POST',
      '/emails/batch',
      Array.from({ length: 101 }, () => email()),
    );
    expectError(tooMany, 422, 'validation_error');
    expect(tooMany.body.message).toMatch(/100/);
    const withFile = await call('POST', '/emails/batch', [
      email(),
      email({ attachments: [{ filename: 'a.txt', content: 'aGk=' }] }),
    ]);
    expectError(withFile, 422, 'validation_error');
    expect(withFile.body.message).toMatch(/attachments/);
    expectError(
      await call('POST', '/emails/batch', []),
      422,
      'validation_error',
    );
    expect(account.outbox).toEqual([]);
    const hundred = await call(
      'POST',
      '/emails/batch',
      Array.from({ length: 100 }, () => email()),
    );
    expect(hundred.body.data).toHaveLength(100);
  });

  it('schedules batch emails one by one (Resend docs allow it)', async () => {
    const { account, call, email } = setup();
    const res = await call('POST', '/emails/batch', [
      email({ scheduled_at: 'in 1 hour' }),
      email(),
    ]);
    expect(res.status).toBe(200);
    expect(account.outbox.map((e) => e.last_event)).toEqual([
      'scheduled',
      'delivered',
    ]);
  });

  it('strict mode fails the batch on the first bad email', async () => {
    const { account, call, email } = setup();
    const res = await call('POST', '/emails/batch', [
      email(),
      email({ to: 'not-an-email' }),
      email({ from: undefined }),
    ]);
    expectError(res, 422, 'validation_error');
    expect(res.body.message).toMatch(/^Invalid `to` field/);
    const unverified = await call(
      'POST',
      '/emails/batch',
      [email({ from: 'x@acme.test' })],
      { 'x-batch-validation': 'strict' },
    );
    expectError(unverified, 403, 'validation_error');
    expect(account.outbox).toEqual([]);
  });

  it('permissive mode sends the good emails and lists the bad ones', async () => {
    const { fake, account, call, email } = setup();
    const res = await call(
      'POST',
      '/emails/batch',
      [email(), email({ to: 'not-an-email' }), email({ subject: undefined })],
      { 'x-batch-validation': 'permissive' },
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      data: [{ id: account.outbox[0].id }],
      errors: [
        { index: 1, message: expect.stringMatching(/^Invalid `to` field/) },
        { index: 2, message: 'Missing `subject` field.' },
      ],
    });
    expect(account.outbox).toHaveLength(1);
    expect(fake.violations).toEqual([]);
  });
});

describe('attachments', () => {
  it('stores filename and size, and serves them in send order', async () => {
    const { fake, account, send, call } = setup();
    const res = await send({
      attachments: [
        {
          filename: 'note.txt',
          content: Buffer.from('hello there').toString('base64'),
        },
        {
          filename: 'pixel.png',
          content: PIXEL,
          content_id: 'img1',
          content_type: 'image/png',
        },
        {
          filename: 'page.html',
          path: 'https://www.example.com/',
          content_type: 'text/html',
        },
      ],
    });
    expect(res.status).toBe(200);
    const pixelSize = Buffer.from(PIXEL, 'base64').length;
    expect(account.outbox[0].attachments).toEqual([
      expect.objectContaining({
        filename: 'note.txt',
        size: 11,
        content_type: 'text/plain',
      }),
      expect.objectContaining({
        filename: 'pixel.png',
        size: pixelSize,
        content_type: 'image/png',
      }),
      expect.objectContaining({ filename: 'page.html', size: 0 }),
    ]);
    const id = res.body.id;
    const list = await call('GET', `/emails/${id}/attachments`);
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({ object: 'list', has_more: false });
    expect(list.body.data).toEqual([
      expect.objectContaining({
        id: expect.stringMatching(UUID),
        filename: 'note.txt',
        size: 11,
        content_type: 'text/plain',
        content_disposition: 'attachment',
      }),
      expect.objectContaining({
        filename: 'pixel.png',
        content_id: 'img1',
        content_disposition: 'inline',
      }),
      expect.objectContaining({
        filename: 'page.html',
        content_type: 'text/html',
      }),
    ]);
    const one = await call('GET', `/emails/${id}/attachments?limit=1`);
    expect(one.body.data.map((a) => a.filename)).toEqual(['note.txt']);
    expect(one.body.has_more).toBe(true);
    const attachmentId = list.body.data[0].id;
    const got = await call('GET', `/emails/${id}/attachments/${attachmentId}`);
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({
      object: 'attachment',
      id: attachmentId,
      filename: 'note.txt',
      download_url: expect.stringMatching(/^https:\/\//),
    });
    expectError(
      await call('GET', `/emails/${id}/attachments/${MISSING}`),
      404,
      'not_found',
      'Attachment not found',
    );
    expectError(
      await call('GET', `/emails/${MISSING}/attachments`),
      404,
      'not_found',
      'Email not found',
    );
    expect(fake.violations).toEqual([]);
  });

  it('needs content or a path', async () => {
    const { account, send } = setup();
    const res = await send({ attachments: [{ filename: 'empty.txt' }] });
    expectError(res, 422, 'validation_error');
    expect(res.body.message).toMatch(/content.*path/);
    expect(account.outbox).toEqual([]);
  });
});

describe('POST /emails/{email_id}/share', () => {
  it('answers a share URL, 48 hours at most', async () => {
    const { fake, send, call } = setup();
    const id = (await send()).body.id;
    const share = await call('POST', `/emails/${id}/share`, {
      expires_in: '10m',
    });
    expect(share.status).toBe(200);
    expect(share.body).toEqual({
      object: 'email',
      id,
      url: expect.stringMatching(/^https:\/\/resend\.com\/shared\?token=\S+$/),
    });
    const fallback = await call('POST', `/emails/${id}/share`);
    expect(fallback.status).toBe(200);
    expect(fallback.body.url).not.toBe(share.body.url);
    for (const ok of [
      '2 hours',
      '1 day',
      '48h',
      '30 minutes',
      'a day',
      '1 hour and 30 minutes',
      '1 day 12 hours',
    ]) {
      expect(
        (await call('POST', `/emails/${id}/share`, { expires_in: ok })).status,
        ok,
      ).toBe(200);
    }
    for (const over of ['72h', '1 week', '2 days and 1 minute']) {
      expectError(
        await call('POST', `/emails/${id}/share`, { expires_in: over }),
        422,
        'validation_error',
        'The `expires_in` must not exceed 48 hours.',
      );
    }
    // The fake's duration grammar is its own, and its message says so.
    expectError(
      await call('POST', `/emails/${id}/share`, { expires_in: 'a while' }),
      422,
      'validation_error',
      expect.stringMatching(
        /`expires_in`.*"a while".*the fake's own parsing limit, not a documented Resend rule/,
      ),
    );
    const zero = await call('POST', `/emails/${id}/share`, {
      expires_in: '0m',
    });
    expectError(
      zero,
      422,
      'validation_error',
      expect.stringMatching(/`expires_in`/),
    );
    expect(zero.body.message).not.toMatch(/parsing limit/);
    expectError(
      await call('POST', `/emails/${MISSING}/share`, {}),
      404,
      'not_found',
      'Email not found',
    );
    expect(fake.violations).toEqual([]);
  });
});

describe('GET /emails and GET /emails/{email_id}', () => {
  it('lists newest first without bodies and retrieves one in full', async () => {
    const { fake, send, call } = setup();
    const a = (await send({ subject: 'a', html: undefined, text: 'plain' }))
      .body.id;
    const b = (await send({ subject: 'b', bcc: 'hidden@example.com' })).body.id;
    const list = await call('GET', '/emails');
    expect(list.body.data.map((e) => e.id)).toEqual([b, a]);
    expect(list.body.data[0]).toMatchObject({
      id: b,
      subject: 'b',
      bcc: ['hidden@example.com'],
      last_event: 'delivered',
    });
    expect(list.body.data[0]).not.toHaveProperty('html');
    const page = await call('GET', `/emails?limit=1&after=${b}`);
    expect(page.body.data.map((e) => e.id)).toEqual([a]);
    const got = await call('GET', `/emails/${a}`);
    expect(got.body).toMatchObject({
      object: 'email',
      id: a,
      from: FROM,
      to: ['delivered@resend.dev'],
      subject: 'a',
      html: null,
      text: 'plain',
      cc: [],
      bcc: [],
      reply_to: [],
      tags: [],
      scheduled_at: null,
      created_at: '2026-01-15T10:00:00.000Z',
      last_event: 'delivered',
    });
    expectError(
      await call('GET', `/emails/${MISSING}`),
      404,
      'not_found',
      'Email not found',
    );
    expect(fake.violations).toEqual([]);
  });
});

describe('GET /emails/metrics', () => {
  async function sent() {
    const s = setup();
    const ids = [];
    for (const to of [
      'delivered@resend.dev',
      'bounced@resend.dev',
      'complained@resend.dev',
    ]) {
      ids.push((await s.send({ to })).body.id);
    }
    s.account.clock.advance(24 * HOUR);
    ids.push((await s.send()).body.id);
    return { ...s, ids };
  }

  it('totals every metric from the events, by default over 7 days', async () => {
    const { fake, call } = await sent();
    const res = await call('GET', '/emails/metrics');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      object: 'metrics',
      start_date: '2026-01-10T00:00:00.000Z',
      end_date: '2026-01-16T10:00:00.000Z',
      dimensions: [],
      granularity: 'daily',
      totals: {
        received: 4,
        sent: 4,
        delivered: 3,
        bounced: 1,
        bounced_permanent: 1,
        complained: 1,
        delivery_rate: 75,
        bounce_rate: 25,
      },
    });
    expect(res.body.metrics).toContain('click_rate');
    expect(res.body).not.toHaveProperty('data');
    expect(fake.violations).toEqual([]);
  });

  it('breaks down by period and filters by email', async () => {
    const { fake, call, ids } = await sent();
    const daily = await call(
      'GET',
      '/emails/metrics?metrics=sent,delivered&dimensions=period&start_date=2026-01-14&end_date=2026-01-16',
    );
    expect(daily.status).toBe(200);
    expect(daily.body).toMatchObject({
      metrics: ['sent', 'delivered'],
      dimensions: ['period'],
      totals: { sent: 4, delivered: 3 },
      data: [
        { period: '2026-01-14', sent: 0, delivered: 0 },
        { period: '2026-01-15', sent: 3, delivered: 2 },
        { period: '2026-01-16', sent: 1, delivered: 1 },
      ],
    });
    expect(daily.body.totals).not.toHaveProperty('bounced');
    const byEmail = await call(
      'GET',
      `/emails/metrics?metrics=sent&dimensions=email&email_id=${ids[0]},${ids[1]}`,
    );
    expect(byEmail.body.totals).toEqual({ sent: 2 });
    expect(byEmail.body.data).toEqual([
      { email_id: ids[0], sent: 1 },
      { email_id: ids[1], sent: 1 },
    ]);
    expect(fake.violations).toEqual([]);
  });

  it('rejects ranges and combinations Resend rejects', async () => {
    const { call, ids } = await sent();
    const bad = async (query) => {
      const res = await call('GET', `/emails/metrics?${query}`);
      expectError(res, 422, 'validation_error');
      return res.body.message;
    };
    expect(await bad('start_date=2026-01-15&end_date=2026-01-14')).toMatch(
      /start_date/,
    );
    expect(await bad('start_date=yesterday')).toMatch(/start_date/);
    expect(await bad('dimensions=email,broadcast')).toMatch(/combined/);
    expect(await bad(`email_id=${ids[0]}&dimensions=broadcast`)).toMatch(
      /combined/,
    );
    expect(await bad('timezone=Mars/Olympus')).toMatch(/timezone/);
    expect(
      await bad(
        'dimensions=period&granularity=hourly&start_date=2024-01-01&end_date=2026-01-15',
      ),
    ).toMatch(/10,000/);
  });

  // The clock reads 2026-01-15T10:00Z, a Thursday.
  const byPeriod = (call, granularity, start, end) =>
    call(
      'GET',
      `/emails/metrics?metrics=sent&dimensions=period&granularity=${granularity}&start_date=${start}&end_date=${end}`,
    );

  it('allows 10,000 calendar periods, both ends counted', async () => {
    const { call } = setup();
    for (const [granularity, start, first, last] of [
      ['daily', '1998-08-31', '1998-08-31', '2026-01-15'],
      ['weekly', '1834-05-26', '1834-05-26', '2026-01-12'],
      // 10,000 months span more than 10,000 × 28 days.
      ['monthly', '1192-10-01', '1192-10', '2026-01'],
    ]) {
      const res = await byPeriod(call, granularity, start, '2026-01-15');
      expect(res.status, granularity).toBe(200);
      expect(res.body.data, granularity).toHaveLength(10_000);
      expect(res.body.data[0].period, granularity).toBe(first);
      expect(res.body.data.at(-1).period, granularity).toBe(last);
    }
  });

  it('refuses a 10,001st period, even exactly 10,000 periods apart', async () => {
    const { call } = setup();
    for (const [granularity, start] of [
      // Exactly 10,000 days, or weeks, before the clock: 10,001 periods.
      ['daily', '1998-08-30T10:00:00Z'],
      ['weekly', '1834-05-22T10:00:00Z'],
      ['monthly', '1192-09-01T00:00:00Z'],
    ]) {
      const res = await byPeriod(
        call,
        granularity,
        start,
        '2026-01-15T10:00:00Z',
      );
      expectError(res, 422, 'validation_error');
      expect(res.body.message, granularity).toMatch(/10,000 periods/);
    }
  });
});

describe('receiving', () => {
  const R1 = '33333333-3333-4333-8333-333333333333';
  const R2 = '44444444-4444-4444-8444-444444444444';
  const RA = '55555555-5555-4555-8555-555555555555';
  const received = [
    {
      id: R1,
      from: 'Ada <ada@sender.test>',
      to: ['support@example.com'],
      subject: 'Logo',
      html: '<p><img src="cid:logo"></p>',
      created_at: '2026-01-10T08:00:00.000Z',
      attachments: [
        {
          id: RA,
          filename: 'logo.png',
          content_type: 'image/png',
          content_id: 'logo',
          content: PIXEL,
        },
      ],
    },
    {
      id: R2,
      from: 'bob@sender.test',
      to: 'billing@example.com',
      subject: 'Invoice',
      text: 'Pay',
      created_at: '2026-01-12T09:30:00.000Z',
    },
    { from: 'eve@sender.test', to: 'support@example.com', subject: 'Later' },
  ];

  it('seeds setup.received and lists newest first with filters', async () => {
    const { fake, call } = setup({ received });
    const all = await call('GET', '/emails/receiving');
    expect(all.status).toBe(200);
    expect(all.body.data.map((e) => e.subject)).toEqual([
      'Later',
      'Invoice',
      'Logo',
    ]);
    expect(all.body.data[2]).toMatchObject({
      id: R1,
      to: ['support@example.com'],
      from: 'Ada <ada@sender.test>',
      created_at: '2026-01-10T08:00:00.000Z',
      attachments: [
        expect.objectContaining({
          id: RA,
          filename: 'logo.png',
          size: Buffer.from(PIXEL, 'base64').length,
        }),
      ],
    });
    const subjects = async (query) =>
      (await call('GET', `/emails/receiving?${query}`)).body.data.map(
        (e) => e.subject,
      );
    expect(await subjects('to=support@example.com')).toEqual(['Later', 'Logo']);
    expect(await subjects('to=nobody@example.com,billing@example.com')).toEqual(
      ['Invoice'],
    );
    expect(await subjects('to=SUPPORT@example.com')).toEqual([]);
    expect(await subjects('start_date=2026-01-12&end_date=2026-01-12')).toEqual(
      ['Invoice'],
    );
    expect(await subjects('end_date=2026-01-11')).toEqual(['Logo']);
    expect(
      await subjects('start_date=2026-01-12T10:00:00Z&end_date=2026-01-15'),
    ).toEqual(['Later']);
    expect(await subjects('limit=1')).toEqual(['Later']);
    const badRange = await call(
      'GET',
      '/emails/receiving?start_date=2026-12-02&end_date=2026-12-01',
    );
    expectError(badRange, 422, 'validation_error');
    expectError(
      await call('GET', '/emails/receiving?start_date=soon'),
      422,
      'validation_error',
    );
    expect(fake.violations).toEqual([]);
  });

  it('gets one email with inline images as data URIs or cid references', async () => {
    const { fake, call } = setup({ received });
    const dataUri = await call('GET', `/emails/receiving/${R1}`);
    expect(dataUri.status).toBe(200);
    expect(dataUri.body).toMatchObject({
      object: 'email',
      id: R1,
      html_format: 'data_uri',
      html: `<p><img src="data:image/png;base64,${PIXEL}"></p>`,
      text: null,
      received_for: ['support@example.com'],
    });
    const cid = await call('GET', `/emails/receiving/${R1}?html_format=cid`);
    expect(cid.body).toMatchObject({
      html_format: 'cid',
      html: '<p><img src="cid:logo"></p>',
    });
    expectError(
      await call('GET', `/emails/receiving/${MISSING}`),
      404,
      'not_found',
      'Email not found',
    );
    expect(fake.violations).toEqual([]);
  });

  it('lists and gets the attachments of a received email', async () => {
    const { fake, call } = setup({ received });
    const list = await call('GET', `/emails/receiving/${R1}/attachments`);
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual([
      expect.objectContaining({
        id: RA,
        filename: 'logo.png',
        content_id: 'logo',
        content_disposition: 'inline',
      }),
    ]);
    const got = await call('GET', `/emails/receiving/${R1}/attachments/${RA}`);
    expect(got.body).toMatchObject({
      object: 'attachment',
      id: RA,
      download_url: expect.stringMatching(/^https:\/\//),
    });
    expectError(
      await call('GET', `/emails/receiving/${R2}/attachments/${RA}`),
      404,
      'not_found',
      'Attachment not found',
    );
    expectError(
      await call('GET', `/emails/receiving/${MISSING}/attachments`),
      404,
      'not_found',
      'Email not found',
    );
    expect(fake.violations).toEqual([]);
  });

  it('stores a seeded time with an offset in UTC', async () => {
    const { call } = setup({
      received: [
        {
          id: R1,
          from: 'a@x.test',
          to: 'b@x.test',
          created_at: '2026-01-12T11:30:00+02:00',
        },
      ],
    });
    const got = await call('GET', `/emails/receiving/${R1}`);
    expect(got.body.created_at).toBe('2026-01-12T09:30:00.000Z');
  });

  it('rejects a bad setup.received entry, naming it', () => {
    const fake = createFake({ spec });
    expect(() =>
      fake.createAccount({ received: [{ to: 'a@x.test' }] }),
    ).toThrow(/setup\.received\[0\]: .*from/);
    expect(() =>
      fake.createAccount({
        received: [
          { id: R1, from: 'a@x.test', to: 'b@x.test' },
          { id: R1, from: 'a@x.test', to: 'b@x.test' },
        ],
      }),
    ).toThrow(/setup\.received\[1\]: .*twice/);
    // Times are read as the other setup keys read them (`seedTime`): a
    // string `Date` reads, not a number it would take for a year.
    for (const created_at of ['later', 0, 2026, null]) {
      expect(() =>
        fake.createAccount({
          received: [{ from: 'a@x.test', to: 'b@x.test', created_at }],
        }),
      ).toThrow(/^setup\.received\[0\]\.created_at is not a time$/);
    }
    expect(() => fake.createAccount({ received: {} })).toThrow(
      /setup\.received must be an array/,
    );
  });
});

describe('logs', () => {
  it('logs every handled request of the account, newest first', async () => {
    const { fake, account, send, call } = setup();
    const other = fake.createAccount();
    fake.registerKey('re_other_0001', { account: other });
    await fake.handle({
      method: 'GET',
      url: '/emails',
      headers: { authorization: 'Bearer re_other_0001' },
    });
    await fake.handle({
      method: 'GET',
      url: '/emails',
      headers: { authorization: 'Bearer re_nobody' },
    });
    const id = (
      await send({ subject: 'marker', headers: { 'X-Entity-Ref-ID': 'm1' } })
    ).body.id;
    await call('GET', `/emails/${MISSING}`);
    account.clock.advance(5000);
    const list = await call('GET', '/logs');
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({ object: 'list', has_more: false });
    expect(list.body.data).toEqual([
      {
        id: expect.stringMatching(UUID),
        created_at: '2026-01-15T10:00:00.000Z',
        endpoint: `/emails/${MISSING}`,
        method: 'GET',
        response_status: 404,
        user_agent: 'n8n-nodes-resend',
      },
      expect.objectContaining({
        endpoint: '/emails',
        method: 'POST',
        response_status: 200,
      }),
    ]);
    const logId = list.body.data[1].id;
    const got = await call('GET', `/logs/${logId}`);
    expect(got.status).toBe(200);
    expect(got.body).toEqual({
      object: 'log',
      id: logId,
      created_at: '2026-01-15T10:00:00.000Z',
      endpoint: '/emails',
      method: 'POST',
      response_status: 200,
      user_agent: 'n8n-nodes-resend',
      request_body: expect.objectContaining({
        subject: 'marker',
        headers: { 'X-Entity-Ref-ID': 'm1' },
      }),
      response_body: { id },
    });
    const newest = await call('GET', '/logs?limit=2');
    expect(newest.body.data.map((l) => [l.endpoint, l.created_at])).toEqual([
      [`/logs/${logId}`, '2026-01-15T10:00:05.000Z'],
      ['/logs', '2026-01-15T10:00:05.000Z'],
    ]);
    expect(newest.body.has_more).toBe(true);
    expectError(
      await call('GET', `/logs/${MISSING}`),
      404,
      'not_found',
      'Log not found',
    );
    expect(fake.violations).toEqual([]);
  });

  it('logs a body that is not an object as null', async () => {
    const { call, email } = setup();
    await call('POST', '/emails/batch', [email()]);
    const [log] = (await call('GET', '/logs')).body.data;
    const got = await call('GET', `/logs/${log.id}`);
    expect(got.body).toMatchObject({
      endpoint: '/emails/batch',
      request_body: null,
      response_body: { data: [{ id: expect.any(String) }] },
    });
  });
});

describe('GET /usage', () => {
  it('counts the emails sent and received today and this month', async () => {
    const { fake, account, send, call } = setup({
      quota: { daily: 5 },
      rateLimit: { perSecond: 10 },
      contacts: [{ email: 'a@example.com' }, { email: 'b@example.com' }],
      received: [{ from: 'x@sender.test', to: 'support@example.com' }],
    });
    await send();
    await send({ scheduled_at: 'in 1 hour' });
    account.clock.advance(24 * HOUR);
    await send();
    const res = await call('GET', '/usage');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      object: 'usage',
      emails: {
        daily: {
          used: 1,
          limit: 5,
          sent: 1,
          received: 0,
          resets_at: '2026-01-17T00:00:00.000Z',
        },
        monthly: {
          used: 3,
          sent: 3,
          received: 1,
          resets_at: '2026-02-01T00:00:00.000Z',
        },
      },
      contacts: { used: 2 },
      segments: { used: 0 },
      // The verified example.com every account starts with.
      domains: { used: 1 },
      rate_limit: { limit: 10 },
    });
    expect(fake.violations).toEqual([]);
  });

  it('has no daily limit without a quota', async () => {
    const { call } = setup();
    const res = await call('GET', '/usage');
    expect(res.body.emails.daily.limit).toBeNull();
    expect(res.body.rate_limit.limit).toBeGreaterThan(0);
  });
});

describe('parseAddress', () => {
  it('reads a bare or a named address', () => {
    expect(parseAddress('a@example.com')).toEqual({
      name: null,
      email: 'a@example.com',
    });
    expect(parseAddress('Acme Team <a@example.com>')).toEqual({
      name: 'Acme Team',
      email: 'a@example.com',
    });
    expect(parseAddress('"Acme, Inc." <a@example.com>')).toEqual({
      name: 'Acme, Inc.',
      email: 'a@example.com',
    });
    for (const bad of ['', 'nope', 'a@b', '<a@example.com', 5]) {
      expect(parseAddress(bad), String(bad)).toBeNull();
    }
  });

  it('wants dots only between the parts of the local name', () => {
    expect(parseAddress('ada.lovelace@example.com')?.email).toBe(
      'ada.lovelace@example.com',
    );
    for (const bad of [
      '..@example.com',
      '.ada@example.com',
      'ada.@example.com',
      'ada..lovelace@example.com',
      'Ada <ada.@example.com>',
    ]) {
      expect(parseAddress(bad), bad).toBeNull();
    }
  });
});
