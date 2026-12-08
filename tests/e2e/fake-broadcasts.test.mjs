import { describe, expect, it } from 'vitest';
import { createFake } from '../../e2e/fake/engine.mjs';
import { loadSpec } from '../../e2e/spec/load.mjs';

const { spec } = loadSpec();

const START = Date.parse('2026-01-15T10:00:00.000Z');
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const at = (ms) => new Date(START + ms).toISOString();
const MISSING = '00000000-0000-4000-8000-000000000000';
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const FROM = 'Acme <news@example.com>';
/** Recipient row cursors, as the spec's example shows them. */
const OFFSET_0 = 'b2Zmc2V0OjA';
const OFFSET_1 = 'b2Zmc2V0OjE';
/** The id of a broadcast a setup seeds. */
const SEEDED = 'b0000000-0000-4000-8000-000000000009';

const SEG = '5e900000-0000-4000-8000-000000000001';
const EMPTY = '5e900000-0000-4000-8000-000000000002';
const NEWS = '70c10000-0000-4000-8000-000000000001';
const PERKS = '70c10000-0000-4000-8000-000000000002';
const ADA = 'c0000000-0000-4000-8000-00000000000a';
const BOB = 'c0000000-0000-4000-8000-00000000000b';
const CY = 'c0000000-0000-4000-8000-00000000000c';
const DEE = 'c0000000-0000-4000-8000-00000000000d';
const EVE = 'c0000000-0000-4000-8000-00000000000e';

const ADA_EMAIL = 'delivered+ada@resend.dev';
const CY_EMAIL = 'bounced@resend.dev';
const DEE_EMAIL = 'delivered+dee@resend.dev';

/**
 * Segment `Readers`: Ada (opted in to Perks), Bob (unsubscribed), Cy (who
 * bounces) and Dee (opted out of News). Eve is in no segment. News is
 * opt_in by default, Perks opt_out.
 */
const AUDIENCE = {
  contactProperties: [
    { key: 'company', type: 'string', fallback_value: 'your company' },
  ],
  segments: [
    { id: SEG, name: 'Readers' },
    { id: EMPTY, name: 'Nobody' },
  ],
  topics: [
    { id: NEWS, name: 'News' },
    { id: PERKS, name: 'Perks', default_subscription: 'opt_out' },
  ],
  contacts: [
    {
      id: ADA,
      email: ADA_EMAIL,
      first_name: 'Ada',
      properties: { company: 'Acme' },
      segments: [SEG],
      topics: [{ id: PERKS, subscription: 'opt_in' }],
    },
    {
      id: BOB,
      email: 'delivered+bob@resend.dev',
      first_name: 'Bob',
      unsubscribed: true,
      segments: [SEG],
    },
    { id: CY, email: CY_EMAIL, segments: [SEG] },
    {
      id: DEE,
      email: DEE_EMAIL,
      first_name: 'Dee',
      segments: [SEG],
      topics: [{ id: NEWS, subscription: 'opt_out' }],
    },
    { id: EVE, email: 'delivered+eve@resend.dev', first_name: 'Eve' },
  ],
};

/** A fake with one account, set up with `accountSetup`, and request helpers. */
function setup(accountSetup = AUDIENCE) {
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
  const create = async (fields = {}) => {
    const res = await call('POST', '/broadcasts', {
      segment_id: SEG,
      from: FROM,
      subject: 'News',
      html: '<p>News</p>',
      ...fields,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id;
  };
  const get = async (id) => (await call('GET', `/broadcasts/${id}`)).body;
  const send = (id, body = {}) => call('POST', `/broadcasts/${id}/send`, body);
  const recipients = async (id, query) =>
    (await call('GET', `/broadcasts/${id}/recipients?${query}`)).body;
  /** Moves the clock `ms` on, then lets a broadcasts request settle. */
  const settle = async (ms = 1) => {
    account.clock.advance(ms);
    await call('GET', '/broadcasts');
  };
  return { fake, account, call, create, get, send, recipients, settle };
}

const expectError = (res, status, message) => {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body).toEqual({
    statusCode: status,
    name: {
      403: 'validation_error',
      404: 'not_found',
      422: 'validation_error',
    }[status],
    message: expect.any(String),
  });
  if (message) expect(res.body.message).toMatch(message);
};

const sentTo = (account) => account.outbox.map((email) => email.to);

describe('POST /broadcasts', () => {
  it('stores a draft that GET and the list show as Resend does', async () => {
    const { fake, account, call, get } = setup();
    const res = await call('POST', '/broadcasts', {
      name: 'Launch',
      segment_id: SEG,
      from: FROM,
      subject: 'Hi',
      reply_to: 'help@example.com',
      preview_text: 'Big news',
      html: '<p>Hi</p>',
      text: 'Hi',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toEqual({
      id: expect.stringMatching(UUID),
      object: 'broadcast',
    });
    const { id } = res.body;
    expect(await get(id)).toEqual({
      object: 'broadcast',
      id,
      name: 'Launch',
      audience_id: SEG,
      segment_id: SEG,
      from: FROM,
      subject: 'Hi',
      reply_to: ['help@example.com'],
      preview_text: 'Big news',
      html: '<p>Hi</p>',
      text: 'Hi',
      status: 'draft',
      created_at: at(0),
      scheduled_at: null,
      sent_at: null,
      topic_id: null,
    });
    account.clock.advance(MINUTE);
    const other = await call('POST', '/broadcasts', {
      segment_id: SEG,
      topic_id: NEWS,
      from: FROM,
      subject: 'Bare',
    });
    expect(await get(other.body.id)).toEqual({
      object: 'broadcast',
      id: other.body.id,
      audience_id: SEG,
      segment_id: SEG,
      from: FROM,
      subject: 'Bare',
      reply_to: null,
      html: null,
      text: null,
      status: 'draft',
      created_at: at(MINUTE),
      scheduled_at: null,
      sent_at: null,
      topic_id: NEWS,
    });
    const list = await call('GET', '/broadcasts');
    expect(list.body).toEqual({
      object: 'list',
      has_more: false,
      data: [
        {
          id: other.body.id,
          audience_id: SEG,
          segment_id: SEG,
          status: 'draft',
          created_at: at(MINUTE),
          scheduled_at: null,
          sent_at: null,
          topic_id: NEWS,
        },
        {
          id,
          name: 'Launch',
          audience_id: SEG,
          segment_id: SEG,
          status: 'draft',
          created_at: at(0),
          scheduled_at: null,
          sent_at: null,
        },
      ],
    });
    expect(account.outbox).toEqual([]);
    expect(fake.violations).toEqual([]);
  });

  it('refuses an unknown segment or topic, a bad address and scheduled_at without send', async () => {
    const { account, call } = setup();
    const refused = [
      [{ segment_id: MISSING }, 404, /^Segment "0{8}-.*" not found$/],
      [{ topic_id: MISSING }, 404, /^Topic "0{8}-.*" not found$/],
      [{ from: 'not an address' }, 422, /Invalid `from` field/],
      [{ reply_to: ['a@example.com', 'nope'] }, 422, /Invalid `reply_to`/],
      [{ scheduled_at: 'in 1 hour' }, 422, /`send`/],
    ];
    for (const [fields, status, message] of refused) {
      const res = await call('POST', '/broadcasts', {
        segment_id: SEG,
        from: FROM,
        subject: 'x',
        ...fields,
      });
      expectError(res, status, message);
    }
    expect(account.store.collection('/broadcasts').size).toBe(0);
  });

  it('with send: true, queues or schedules, all or nothing', async () => {
    const { fake, account, call, get, settle } = setup();
    const base = {
      segment_id: SEG,
      from: FROM,
      subject: 'x',
      html: '<p>x</p>',
    };
    const now = await call('POST', '/broadcasts', { ...base, send: true });
    expect(now.status).toBe(201);
    expect(await get(now.body.id)).toMatchObject({
      status: 'queued',
      sent_at: null,
      scheduled_at: null,
    });
    expect(account.outbox).toEqual([]);
    await settle();
    expect(await get(now.body.id)).toMatchObject({
      status: 'sent',
      sent_at: at(1),
      scheduled_at: null,
    });
    expect(sentTo(account)).toEqual([[ADA_EMAIL], [CY_EMAIL], [DEE_EMAIL]]);
    const later = await call('POST', '/broadcasts', {
      ...base,
      send: true,
      scheduled_at: '2026-01-15T12:00:00Z',
    });
    expect(later.status).toBe(201);
    expect(await get(later.body.id)).toMatchObject({
      status: 'scheduled',
      scheduled_at: '2026-01-15T12:00:00.000Z',
      sent_at: null,
    });
    expectError(
      await call('POST', '/broadcasts', {
        ...base,
        from: 'me@unverified.test',
        send: true,
      }),
      403,
      /unverified\.test domain is not verified/,
    );
    expectError(
      await call('POST', '/broadcasts', {
        ...base,
        send: true,
        scheduled_at: '2020-01-01T00:00:00Z',
      }),
      422,
      /future/,
    );
    expect(account.store.collection('/broadcasts').size).toBe(2);
    expect(account.outbox).toHaveLength(3);
    expect(fake.violations).toEqual([]);
  });
});

describe('PATCH /broadcasts/{id}', () => {
  it('edits a draft; a queued or sent broadcast only takes a new name', async () => {
    const { fake, call, create, get, send, settle } = setup();
    const id = await create({ name: 'Draft', text: 'x' });
    const res = await call('PATCH', `/broadcasts/${id}`, {
      name: 'Renamed',
      subject: 'Edited',
      reply_to: ['a@example.com', 'b@example.com'],
      preview_text: '',
      text: '',
      topic_id: NEWS,
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id, object: 'broadcast' });
    expect(await get(id)).toMatchObject({
      name: 'Renamed',
      subject: 'Edited',
      reply_to: ['a@example.com', 'b@example.com'],
      preview_text: '',
      text: '',
      html: '<p>News</p>',
      topic_id: NEWS,
      status: 'draft',
    });
    for (const [fields, status, message] of [
      [{ segment_id: MISSING }, 404, /Segment/],
      [{ topic_id: MISSING }, 404, /Topic/],
      [{ from: 'bad' }, 422, /Invalid `from` field/],
      [{ reply_to: 'bad' }, 422, /Invalid `reply_to` field/],
    ]) {
      expectError(
        await call('PATCH', `/broadcasts/${id}`, fields),
        status,
        message,
      );
    }
    expect((await send(id)).status).toBe(200);
    expectError(
      await call('PATCH', `/broadcasts/${id}`, { subject: 'Too late' }),
      422,
      /is queued, so only its name can be updated/,
    );
    await settle();
    expectError(
      await call('PATCH', `/broadcasts/${id}`, { subject: 'Too late' }),
      422,
      /is sent, so only its name can be updated/,
    );
    const renamed = await call('PATCH', `/broadcasts/${id}`, { name: 'Done' });
    expect(renamed.status).toBe(200);
    expect(await get(id)).toMatchObject({ name: 'Done', subject: 'Edited' });
    expect(fake.violations).toEqual([]);
  });

  it("refuses a scheduled broadcast's new sender from an unverified domain", async () => {
    const { fake, account, call, create, get, send, settle } = setup();
    const UNVERIFIED = 'x <me@unverified.test>';
    // A draft's sender is checked when it is sent, not when it changes.
    const draft = await create();
    const edited = await call('PATCH', `/broadcasts/${draft}`, {
      from: UNVERIFIED,
    });
    expect(edited.status).toBe(200);
    expect(await get(draft)).toMatchObject({ from: UNVERIFIED });
    const id = await create();
    expect((await send(id, { scheduled_at: 'in 1 hour' })).status).toBe(200);
    expectError(
      await call('PATCH', `/broadcasts/${id}`, { from: UNVERIFIED }),
      403,
      /unverified\.test domain is not verified/,
    );
    expect(await get(id)).toMatchObject({ status: 'scheduled', from: FROM });
    const other = 'Other <other@example.com>';
    const moved = await call('PATCH', `/broadcasts/${id}`, { from: other });
    expect(moved.status).toBe(200);
    await settle(2 * HOUR);
    expect(await get(id)).toMatchObject({ status: 'sent', sent_at: at(HOUR) });
    expect(account.outbox.map((email) => email.from)).toEqual([
      other,
      other,
      other,
    ]);
    expect(fake.violations).toEqual([]);
  });
});

describe('POST /broadcasts/{id}/send', () => {
  it("queues, then delivers to the segment's subscribed contacts, personalized", async () => {
    const { fake, account, create, get, send, settle } = setup();
    const id = await create({
      topic_id: NEWS,
      subject: 'Hi {{{contact.first_name|there}}}',
      reply_to: ['help@example.com'],
      html: '<p>Hi {{{contact.first_name|there}}} at {{{contact.company}}}</p><a href="{{{RESEND_UNSUBSCRIBE_URL}}}">Unsubscribe</a>',
    });
    const res = await send(id);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id });
    expect(await get(id)).toMatchObject({ status: 'queued', sent_at: null });
    expect(account.outbox).toEqual([]);
    await settle();
    expect(await get(id)).toMatchObject({ status: 'sent', sent_at: at(1) });
    // Bob unsubscribed, Dee opted out of News, Eve is not in the segment.
    expect(sentTo(account)).toEqual([[ADA_EMAIL], [CY_EMAIL]]);
    expect(account.outbox[0]).toMatchObject({
      from: FROM,
      reply_to: ['help@example.com'],
      subject: 'Hi Ada',
      html: `<p>Hi Ada at Acme</p><a href="https://fake.resend.invalid/unsubscribe/${id}/${ADA}">Unsubscribe</a>`,
      text: 'Hi Ada at Acme\nUnsubscribe',
      broadcast_id: id,
      topic_id: NEWS,
      template_id: null,
      created_at: at(1),
      last_event: 'delivered',
    });
    expect(account.outbox[1]).toMatchObject({
      subject: 'Hi there',
      html: expect.stringContaining('<p>Hi there at your company</p>'),
      last_event: 'bounced',
    });
    expect(
      account.events.map((e) => [e.type, e.data.to[0], e.data.broadcast_id]),
    ).toEqual([
      ['email.sent', ADA_EMAIL, id],
      ['email.delivered', ADA_EMAIL, id],
      ['email.sent', CY_EMAIL, id],
      ['email.bounced', CY_EMAIL, id],
    ]);
    expect(account.events.every((e) => e.created_at === at(1))).toBe(true);
    expect(fake.violations).toEqual([]);
  });

  it('stays queued until the clock moves, whichever area settles', async () => {
    const { fake, account, call, create, get, send } = setup();
    const id = await create();
    await send(id);
    await call('GET', '/broadcasts');
    await call('GET', '/emails');
    await call('GET', '/domains');
    expect(await get(id)).toMatchObject({ status: 'queued', sent_at: null });
    expect(account.outbox).toEqual([]);
    expect(account.events).toEqual([]);
    account.clock.advance(1);
    // The emails area sends what is due before answering.
    const emails = (await call('GET', '/emails')).body.data;
    expect(emails.map((e) => e.to[0]).sort()).toEqual(
      [ADA_EMAIL, CY_EMAIL, DEE_EMAIL].sort(),
    );
    expect(emails.every((e) => e.created_at === at(1))).toBe(true);
    expect(await get(id)).toMatchObject({ status: 'sent', sent_at: at(1) });
    // So does the domains area.
    const later = await create();
    await send(later);
    account.clock.advance(MINUTE);
    await call('GET', '/domains');
    expect(account.outbox).toHaveLength(6);
    expect(await get(later)).toMatchObject({
      status: 'sent',
      sent_at: at(2),
    });
    expect(fake.violations).toEqual([]);
  });

  it('reaches only opted-in contacts with an opt_out topic, and everyone subscribed without a topic', async () => {
    const { account, create, send, settle } = setup();
    await send(await create({ topic_id: PERKS }));
    await settle();
    expect(sentTo(account)).toEqual([[ADA_EMAIL]]);
    await send(await create());
    await settle();
    expect(sentTo(account).slice(1)).toEqual([
      [ADA_EMAIL],
      [CY_EMAIL],
      [DEE_EMAIL],
    ]);
  });

  it('generates the plain text from the HTML unless it has its own, or an empty one', async () => {
    const { account, create, send, settle } = setup({
      segments: [{ id: SEG, name: 'One' }],
      contacts: [
        { email: 'delivered@resend.dev', first_name: 'Ada', segments: [SEG] },
      ],
    });
    const html = '<p>One &amp; two</p>\n<p>three<br>four</p>';
    await send(await create({ html }));
    await send(await create({ html, text: 'Hi {{{contact.first_name}}}' }));
    await send(await create({ html, text: '' }));
    await settle();
    expect(account.outbox.map((email) => email.text)).toEqual([
      'One & two\nthree\nfour',
      'Hi Ada',
      null,
    ]);
  });

  it('succeeds with nobody to send to', async () => {
    const { fake, account, create, get, send, recipients, settle } = setup();
    const id = await create({ segment_id: EMPTY });
    const res = await send(id);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id });
    expect(await get(id)).toMatchObject({ status: 'queued', sent_at: null });
    await settle();
    expect(await get(id)).toMatchObject({ status: 'sent', sent_at: at(1) });
    expect(account.outbox).toEqual([]);
    expect(account.events).toEqual([]);
    expect(await recipients(id, 'type=sent')).toEqual({
      object: 'list',
      has_more: false,
      data: [],
    });
    expect(fake.violations).toEqual([]);
  });

  it('refuses a sender whose domain is not verified', async () => {
    const { account, create, get, send } = setup();
    const id = await create({ from: 'News <me@unverified.test>' });
    expectError(await send(id), 403, /unverified\.test domain is not verified/);
    expect(await get(id)).toMatchObject({ status: 'draft', sent_at: null });
    expect(account.outbox).toEqual([]);
  });

  it('sends only drafts', async () => {
    const { create, send, settle } = setup({
      ...AUDIENCE,
      broadcasts: [
        { id: SEEDED, from: FROM, subject: 'Stopped', status: 'canceled' },
      ],
    });
    const id = await create();
    expect((await send(id)).status).toBe(200);
    expectError(await send(id), 422, /is queued, so it cannot be sent/);
    await settle();
    expectError(await send(id), 422, /is sent, so it cannot be sent/);
    expectError(await send(SEEDED), 422, /is canceled, so it cannot be sent/);
  });

  it("doesn't count broadcast emails against the daily quota", async () => {
    const { account, call, create, send } = setup({
      ...AUDIENCE,
      quota: { daily: 0 },
      broadcasts: [
        { id: SEEDED, from: FROM, subject: 'Stopped', status: 'canceled' },
      ],
    });
    await create();
    expect((await send(await create())).status).toBe(200);
    // Only broadcasts that went out count: not a draft, a canceled or a
    // queued one.
    const before = await call('GET', '/usage');
    expect(before.body.broadcasts).toEqual({ used: 0, limit: null });
    account.clock.advance(1);
    // The emails area sends the queued broadcast before refusing the email.
    const email = await call('POST', '/emails', {
      from: FROM,
      to: ['delivered@resend.dev'],
      subject: 'x',
      html: 'x',
    });
    expect(email.status).toBe(429);
    expect(account.outbox).toHaveLength(3);
    const usage = await call('GET', '/usage');
    expect(usage.body.emails.daily).toMatchObject({ used: 0, sent: 0 });
    expect(usage.body.broadcasts).toEqual({ used: 1, limit: null });
  });
});

describe('scheduling and canceling', () => {
  it('sends a scheduled broadcast once the clock passes its time, stamped then', async () => {
    const { fake, account, call, create, get, send } = setup();
    const id = await create({ subject: 'Later' });
    const res = await send(id, { scheduled_at: 'in 1 hour' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id });
    expect(await get(id)).toMatchObject({
      status: 'scheduled',
      scheduled_at: at(HOUR),
      sent_at: null,
    });
    // A scheduled broadcast can still be edited.
    const edit = await call('PATCH', `/broadcasts/${id}`, {
      subject: 'Later, edited',
    });
    expect(edit.status).toBe(200);
    account.clock.advance(HOUR - 1);
    expect((await call('GET', '/emails')).body.data).toEqual([]);
    account.clock.advance(HOUR);
    // The emails area sends what is due before answering.
    const emails = (await call('GET', '/emails')).body.data;
    expect(emails.map((e) => e.to[0]).sort()).toEqual(
      [ADA_EMAIL, CY_EMAIL, DEE_EMAIL].sort(),
    );
    expect(emails.every((e) => e.created_at === at(HOUR))).toBe(true);
    expect(emails.every((e) => e.subject === 'Later, edited')).toBe(true);
    expect(account.events).toHaveLength(6);
    expect(account.events.every((e) => e.created_at === at(HOUR))).toBe(true);
    expect(await get(id)).toMatchObject({
      status: 'sent',
      scheduled_at: at(HOUR),
      sent_at: at(HOUR),
    });
    // Settling twice sends nothing twice.
    await call('GET', '/emails');
    expect(account.outbox).toHaveLength(3);
    expect(fake.violations).toEqual([]);
  });

  it('cancels a scheduled broadcast back to a draft', async () => {
    const { fake, account, call, create, get, send } = setup();
    const id = await create();
    await send(id, { scheduled_at: '2026-01-15T11:00:00.000Z' });
    const res = await call('POST', `/broadcasts/${id}/cancel`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id, object: 'broadcast' });
    expect(await get(id)).toMatchObject({
      status: 'draft',
      scheduled_at: null,
    });
    expectError(
      await call('POST', `/broadcasts/${id}/cancel`),
      422,
      /^The broadcast is draft, so it cannot be canceled\. Only queued or scheduled broadcasts can be canceled\.$/,
    );
    account.clock.advance(2 * HOUR);
    expect((await call('GET', '/emails')).body.data).toEqual([]);
    // A draft again, so it can be sent again.
    expect((await send(id)).status).toBe(200);
    expect(await get(id)).toMatchObject({ status: 'queued' });
    expect(fake.violations).toEqual([]);
  });

  it('cancels a queued broadcast for good, before anything went out', async () => {
    const { fake, account, call, create, get, send, recipients, settle } =
      setup();
    const id = await create();
    await send(id);
    const res = await call('POST', `/broadcasts/${id}/cancel`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id, object: 'broadcast' });
    const canceled = {
      status: 'canceled',
      scheduled_at: null,
      sent_at: null,
    };
    expect(await get(id)).toMatchObject(canceled);
    await settle(HOUR);
    expect(await get(id)).toMatchObject(canceled);
    expect(account.outbox).toEqual([]);
    expect(account.events).toEqual([]);
    expect((await recipients(id, 'type=sent')).data).toEqual([]);
    expectError(
      await call('POST', `/broadcasts/${id}/cancel`),
      422,
      /is canceled, so it cannot be canceled/,
    );
    expectError(await send(id), 422, /is canceled, so it cannot be sent/);
    // Once it went out, it is too late to cancel.
    const sent = await create();
    await send(sent);
    await settle();
    expectError(
      await call('POST', `/broadcasts/${sent}/cancel`),
      422,
      /is sent, so it cannot be canceled/,
    );
    expect(await get(sent)).toMatchObject({ status: 'sent' });
    expect(account.outbox).toHaveLength(3);
    expect(fake.violations).toEqual([]);
  });

  it('schedules a broadcast more than 30 days ahead, unlike an email', async () => {
    const { fake, call, create, get, send } = setup();
    const later = '2026-02-15T10:00:00.000Z';
    const id = await create();
    expect((await send(id, { scheduled_at: later })).status).toBe(200);
    expect(await get(id)).toMatchObject({
      status: 'scheduled',
      scheduled_at: later,
    });
    const created = await call('POST', '/broadcasts', {
      segment_id: SEG,
      from: FROM,
      subject: 'x',
      send: true,
      scheduled_at: 'in 31 days',
    });
    expect(created.status).toBe(201);
    expect(await get(created.body.id)).toMatchObject({ scheduled_at: later });
    expectError(
      await call('POST', '/emails', {
        from: FROM,
        to: ['delivered@resend.dev'],
        subject: 'x',
        html: 'x',
        scheduled_at: later,
      }),
      422,
      /30 days/,
    );
    expect(fake.violations).toEqual([]);
  });

  it('checks the sender again when a broadcast is due, canceling it if its domain is gone', async () => {
    const { fake, account, call, create, get, send } = setup();
    const domains = (await call('GET', '/domains')).body.data;
    const domain = domains.find((d) => d.name === 'example.com');
    const early = await create({ subject: 'Early' });
    const late = await create({ subject: 'Late' });
    await send(early, { scheduled_at: 'in 1 hour' });
    await send(late, { scheduled_at: 'in 3 hours' });
    account.clock.advance(2 * HOUR);
    // The domains area sends what was due before it deletes the domain.
    const deleted = await call('DELETE', `/domains/${domain.id}`);
    expect(deleted.status).toBe(200);
    expect(await get(early)).toMatchObject({
      status: 'sent',
      sent_at: at(HOUR),
    });
    account.clock.advance(2 * HOUR);
    expect(await get(late)).toMatchObject({
      status: 'canceled',
      scheduled_at: at(3 * HOUR),
      sent_at: null,
    });
    expect(account.outbox.map((email) => email.subject)).toEqual([
      'Early',
      'Early',
      'Early',
    ]);
    expectError(await send(late), 422, /is canceled, so it cannot be sent/);
    expect(fake.violations).toEqual([]);
  });

  it('cancels a queued broadcast whose domain is gone before it goes out', async () => {
    const { account, call, create, get, send } = setup();
    const domains = (await call('GET', '/domains')).body.data;
    const domain = domains.find((d) => d.name === 'example.com');
    const id = await create();
    await send(id);
    // Deleted in the same millisecond: the broadcast is still queued.
    expect((await call('DELETE', `/domains/${domain.id}`)).status).toBe(200);
    account.clock.advance(1);
    expect(await get(id)).toMatchObject({ status: 'canceled', sent_at: null });
    expect(account.outbox).toEqual([]);
  });
});

describe('the audience of a send', () => {
  it('is the contacts as they were when it went out', async () => {
    const { fake, account, call, create, get, send, settle } = setup();
    const id = await create();
    await send(id); // 10:00:00.000, so it goes out at 10:00:00.001
    account.clock.advance(SECOND);
    // At 10:00:01 Ada unsubscribes: the contacts area first sends what is
    // due, so she still gets the broadcast that went out before.
    const res = await call('PATCH', `/contacts/${ADA}`, { unsubscribed: true });
    expect(res.status).toBe(200);
    await settle();
    expect(await get(id)).toMatchObject({ status: 'sent', sent_at: at(1) });
    expect(sentTo(account)).toEqual([[ADA_EMAIL], [CY_EMAIL], [DEE_EMAIL]]);
    expect(account.outbox.map((email) => email.created_at)).toEqual([
      at(1),
      at(1),
      at(1),
    ]);
    expect(fake.violations).toEqual([]);
  });

  it('is not changed by any contacts request made after it was due', async () => {
    const changes = {
      'unsubscribe Ada': ['PATCH', `/contacts/${ADA}`, { unsubscribed: true }],
      'delete Ada': ['DELETE', `/contacts/${ADA}`],
      'take Ada out of the segment': [
        'DELETE',
        `/contacts/${ADA}/segments/${SEG}`,
      ],
      'opt Ada out of News': [
        'PATCH',
        `/contacts/${ADA}/topics`,
        [{ id: NEWS, subscription: 'opt_out' }],
      ],
      'delete the segment': ['DELETE', `/segments/${SEG}`],
      'delete the News topic': ['DELETE', `/topics/${NEWS}`],
      'add Eve to the segment': ['POST', `/contacts/${EVE}/segments/${SEG}`],
      'add a new contact to the segment': [
        'POST',
        '/contacts',
        { email: 'delivered+new@resend.dev', segments: [{ id: SEG }] },
      ],
    };
    for (const [change, [method, url, body]] of Object.entries(changes)) {
      const { account, call, create, send, settle } = setup();
      await send(await create({ topic_id: NEWS }));
      account.clock.advance(SECOND);
      const res = await call(method, url, body);
      expect(res.status, change).toBeLessThan(300);
      await settle();
      // Bob unsubscribed and Dee opted out of News before the send.
      expect(sentTo(account), change).toEqual([[ADA_EMAIL], [CY_EMAIL]]);
    }
  });

  it('is nobody when its topic was deleted before it went out', async () => {
    const { fake, account, call, create, get, send, settle } = setup();
    const id = await create({ topic_id: NEWS });
    await send(id, { scheduled_at: 'in 1 hour' });
    expect((await call('DELETE', `/topics/${NEWS}`)).status).toBe(200);
    await settle(2 * HOUR);
    // As an automation's Send Email step on a deleted topic sends nothing.
    expect(await get(id)).toMatchObject({ status: 'sent', sent_at: at(HOUR) });
    expect(account.outbox).toEqual([]);
    expect(fake.violations).toEqual([]);
  });
});

describe('DELETE and duplicate', () => {
  it('deletes drafts and scheduled broadcasts only', async () => {
    const { account, call, create, send, settle } = setup();
    const draft = await create();
    const res = await call('DELETE', `/broadcasts/${draft}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ object: 'broadcast', id: draft, deleted: true });
    const scheduled = await create();
    await send(scheduled, { scheduled_at: 'in 1 hour' });
    expect((await call('DELETE', `/broadcasts/${scheduled}`)).status).toBe(200);
    account.clock.advance(2 * HOUR);
    expect((await call('GET', '/emails')).body.data).toEqual([]);
    const sent = await create();
    await send(sent);
    expectError(
      await call('DELETE', `/broadcasts/${sent}`),
      422,
      /is queued, so it cannot be deleted/,
    );
    await settle();
    expectError(
      await call('DELETE', `/broadcasts/${sent}`),
      422,
      /is sent, so it cannot be deleted/,
    );
  });

  it('answers 404 for a broadcast that does not exist', async () => {
    const { call, create } = setup();
    const id = await create();
    await call('DELETE', `/broadcasts/${id}`);
    for (const [method, url, body] of [
      ['GET', `/broadcasts/${id}`],
      ['PATCH', `/broadcasts/${id}`, { name: 'x' }],
      ['DELETE', `/broadcasts/${id}`],
      ['POST', `/broadcasts/${id}/send`, {}],
      ['POST', `/broadcasts/${id}/cancel`],
      ['POST', `/broadcasts/${id}/duplicate`],
      ['GET', `/broadcasts/${id}/recipients?type=sent`],
      ['GET', `/broadcasts/${id}/clicked-links`],
    ]) {
      expectError(await call(method, url, body), 404, /^Broadcast not found$/);
    }
  });

  it('duplicates into a draft named "(copy)", even a sent broadcast', async () => {
    const { fake, account, call, create, get, send } = setup();
    const id = await create({
      name: 'Launch',
      topic_id: NEWS,
      reply_to: ['help@example.com'],
      preview_text: 'Preview',
      text: 'Text',
    });
    await send(id);
    account.clock.advance(MINUTE);
    const res = await call('POST', `/broadcasts/${id}/duplicate`);
    expect(res.status).toBe(201);
    expect(await get(id)).toMatchObject({ status: 'sent' });
    expect(res.body).toEqual({
      id: expect.stringMatching(UUID),
      object: 'broadcast',
    });
    expect(res.body.id).not.toBe(id);
    expect(await get(res.body.id)).toEqual({
      object: 'broadcast',
      id: res.body.id,
      name: 'Launch (copy)',
      audience_id: SEG,
      segment_id: SEG,
      from: FROM,
      subject: 'News',
      reply_to: ['help@example.com'],
      preview_text: 'Preview',
      html: '<p>News</p>',
      text: 'Text',
      status: 'draft',
      created_at: at(MINUTE),
      scheduled_at: null,
      sent_at: null,
      topic_id: NEWS,
    });
    const long = await create({ name: 'x'.repeat(66) });
    const copy = await call('POST', `/broadcasts/${long}/duplicate`);
    expect((await get(copy.body.id)).name).toBe(`${'x'.repeat(66)} (co`);
    expect(fake.violations).toEqual([]);
  });
});

describe('recipients and clicked links', () => {
  it('lists the recipients of a send by event type', async () => {
    const { fake, create, send, recipients, settle } = setup();
    const id = await create({ topic_id: NEWS });
    await send(id);
    // Nothing went out while it is queued.
    expect((await recipients(id, 'type=sent')).data).toEqual([]);
    await settle();
    expect(await recipients(id, 'type=sent')).toEqual({
      object: 'list',
      has_more: false,
      data: [
        { id: OFFSET_0, contact_id: ADA, email: ADA_EMAIL },
        { id: OFFSET_1, contact_id: CY, email: CY_EMAIL },
      ],
    });
    expect((await recipients(id, 'type=delivered')).data).toEqual([
      { id: OFFSET_0, contact_id: ADA, email: ADA_EMAIL },
    ]);
    expect((await recipients(id, 'type=bounced')).data).toEqual([
      {
        id: OFFSET_0,
        contact_id: CY,
        email: CY_EMAIL,
        bounce_type: 'permanent',
      },
    ]);
    expect((await recipients(id, 'type=opened')).data).toEqual([]);
    expect(fake.violations).toEqual([]);
  });

  it('filters by email and bounce type, and pages with cursors', async () => {
    const { call, create, send, recipients, settle } = setup();
    const id = await create();
    await send(id);
    await settle();
    expect(
      (await recipients(id, 'type=sent&email=ADA')).data.map((r) => r.email),
    ).toEqual([ADA_EMAIL]);
    expect(
      (await recipients(id, 'type=bounced&bounce_type=permanent')).data,
    ).toHaveLength(1);
    expect(
      (await recipients(id, 'type=bounced&bounce_type=transient')).data,
    ).toEqual([]);
    expectError(
      await call(
        'GET',
        `/broadcasts/${id}/recipients?type=sent&bounce_type=permanent`,
      ),
      422,
      /bounce_type/,
    );
    const first = await recipients(id, 'type=sent&limit=2');
    expect(first.has_more).toBe(true);
    expect(first.data.map((r) => r.email)).toEqual([ADA_EMAIL, CY_EMAIL]);
    const next = await recipients(
      id,
      `type=sent&limit=2&after=${first.data[1].id}`,
    );
    expect(next).toMatchObject({ has_more: false });
    expect(next.data.map((r) => r.email)).toEqual([DEE_EMAIL]);
  });

  it('shows seeded recipients and clicked links', async () => {
    const SENT = 'b0000000-0000-4000-8000-000000000001';
    const DRAFT = 'b0000000-0000-4000-8000-000000000002';
    const { fake, call, get, recipients } = setup({
      ...AUDIENCE,
      broadcasts: [
        {
          id: SENT,
          name: 'Old news',
          segment: 'Readers',
          from: FROM,
          subject: 'Old news',
          html: '<p>old</p>',
          status: 'sent',
          recipients: [
            { type: 'sent', email: ADA_EMAIL },
            { type: 'opened', email: ADA_EMAIL, count: 3 },
            {
              type: 'clicked',
              email: 'someone@example.org',
              count: 2,
              clicked_links: [{ url: 'https://example.com/a', clicks: 2 }],
            },
            { type: 'bounced', email: CY_EMAIL, bounce_type: 'transient' },
            { type: 'unsubscribed', email: 'delivered+bob@resend.dev' },
          ],
          clicked_links: [
            { url: 'https://example.com/a', clicks: 5, unique_clicks: 3 },
            { url: 'https://example.com/b', clicks: 1 },
          ],
        },
        { id: DRAFT, segment: SEG, from: FROM, subject: 'Draft' },
      ],
    });
    expect(await get(SENT)).toMatchObject({
      name: 'Old news',
      segment_id: SEG,
      status: 'sent',
      sent_at: at(0),
    });
    expect((await recipients(SENT, 'type=opened')).data).toEqual([
      { id: OFFSET_0, contact_id: ADA, email: ADA_EMAIL, count: 3 },
    ]);
    expect((await recipients(SENT, 'type=clicked')).data).toEqual([
      {
        id: OFFSET_0,
        contact_id: null,
        email: 'someone@example.org',
        count: 2,
        clicked_links: [{ url: 'https://example.com/a', clicks: 2 }],
      },
    ]);
    expect((await recipients(SENT, 'type=bounced')).data).toEqual([
      {
        id: OFFSET_0,
        contact_id: CY,
        email: CY_EMAIL,
        bounce_type: 'transient',
      },
    ]);
    expect((await recipients(SENT, 'type=unsubscribed')).data).toEqual([
      { id: OFFSET_0, contact_id: BOB, email: 'delivered+bob@resend.dev' },
    ]);
    const links = await call('GET', `/broadcasts/${SENT}/clicked-links`);
    expect(links.body).toEqual({
      object: 'list',
      has_more: false,
      data: [
        {
          id: OFFSET_0,
          url: 'https://example.com/a',
          clicks: 5,
          unique_clicks: 3,
        },
        {
          id: OFFSET_1,
          url: 'https://example.com/b',
          clicks: 1,
          unique_clicks: 1,
        },
      ],
    });
    const one = await call('GET', `/broadcasts/${SENT}/clicked-links?limit=1`);
    expect(one.body).toMatchObject({
      has_more: true,
      data: [{ id: OFFSET_0 }],
    });
    const none = await call('GET', `/broadcasts/${DRAFT}/clicked-links`);
    expect(none.body.data).toEqual([]);
    expect(fake.violations).toEqual([]);
  });
});

describe('setup.broadcasts', () => {
  it('seeds broadcasts by segment and topic id or name, as drafts by default', async () => {
    const { account, get } = setup({
      ...AUDIENCE,
      broadcasts: [
        {
          id: SEEDED,
          name: 'Seeded',
          segment: 'Readers',
          topic: 'News',
          from: FROM,
          subject: 'Seeded',
          reply_to: 'help@example.com',
          html: '<p>seeded</p>',
        },
      ],
    });
    expect(await get(SEEDED)).toEqual({
      object: 'broadcast',
      id: SEEDED,
      name: 'Seeded',
      audience_id: SEG,
      segment_id: SEG,
      from: FROM,
      subject: 'Seeded',
      reply_to: ['help@example.com'],
      html: '<p>seeded</p>',
      text: null,
      status: 'draft',
      created_at: at(0),
      scheduled_at: null,
      sent_at: null,
      topic_id: NEWS,
    });
    expect(account.outbox).toEqual([]);
  });

  it('sends a seeded scheduled broadcast when it is due', async () => {
    const { account, call, get } = setup({
      ...AUDIENCE,
      broadcasts: [
        {
          id: SEEDED,
          segment: SEG,
          from: FROM,
          subject: 'Soon',
          html: '<p>soon</p>',
          status: 'scheduled',
          scheduled_at: 'in 1 hour',
        },
      ],
    });
    expect(await get(SEEDED)).toMatchObject({
      status: 'scheduled',
      scheduled_at: at(HOUR),
    });
    account.clock.advance(HOUR);
    await call('GET', '/emails');
    expect(account.outbox).toHaveLength(3);
    expect(await get(SEEDED)).toMatchObject({
      status: 'sent',
      sent_at: at(HOUR),
    });
  });

  it('refuses bad entries, naming them', () => {
    const fake = createFake({ spec });
    const seed = (broadcasts) => () =>
      fake.createAccount({ ...AUDIENCE, broadcasts });
    const ok = { from: FROM, subject: 'x' };
    const sent = { ...ok, status: 'sent' };
    expect(seed({})).toThrow(/setup\.broadcasts must be an array/);
    for (const [entry, message] of [
      ['nope', /not an object/],
      [{ subject: 'x' }, /from/],
      [{ ...ok, from: 'bad' }, /from/],
      [{ from: FROM }, /subject/],
      [{ ...ok, segment: 'Nope' }, /no segment with the id or name "Nope"/],
      [{ ...ok, topic: 'Nope' }, /no topic with the id or name "Nope"/],
      [{ ...ok, status: 'queued' }, /status/],
      [{ ...ok, status: 'scheduled' }, /scheduled_at/],
      [
        { ...ok, status: 'scheduled', scheduled_at: 'yesterday' },
        /scheduled_at/,
      ],
      [
        {
          ...ok,
          from: 'News <me@unverified.test>',
          status: 'scheduled',
          scheduled_at: 'in 1 hour',
        },
        /can't be scheduled from "News <me@unverified\.test>": its domain is not verified/,
      ],
      [{ ...ok, recipients: [] }, /recipients.*sent or canceled/],
      [{ ...ok, clicked_links: [] }, /clicked_links.*sent or canceled/],
      [{ ...sent, recipients: [{ type: 'read', email: 'a@x.io' }] }, /type/],
      [{ ...sent, recipients: [{ type: 'sent' }] }, /email/],
      [
        {
          ...sent,
          recipients: [
            { type: 'bounced', email: 'a@x.io', bounce_type: 'soft' },
          ],
        },
        /bounce_type/,
      ],
      [{ ...sent, clicked_links: [{ url: 'https://a.io' }] }, /clicks/],
      [{ ...ok, colour: 'red' }, /unknown key "colour"/],
    ]) {
      expect(seed([entry])).toThrow(/^setup\.broadcasts\[0\]: /);
      expect(seed([entry])).toThrow(message);
    }
    expect(
      seed([
        { ...ok, id: SEEDED },
        { ...ok, id: SEEDED },
      ]),
    ).toThrow(/setup\.broadcasts\[1\]: the id .* is used twice/);
    // A draft's sender is checked when it is sent; a schedule has no
    // 30-day limit.
    expect(seed([{ ...ok, from: 'me@unverified.test' }])).not.toThrow();
    expect(
      seed([{ ...ok, status: 'scheduled', scheduled_at: 'in 40 days' }]),
    ).not.toThrow();
  });
});
