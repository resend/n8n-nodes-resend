import { describe, expect, it } from 'vitest';
import { createFake } from '../../e2e/fake/engine.mjs';
import { loadSpec } from '../../e2e/spec/load.mjs';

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

const ADA = 'c0000000-0000-4000-8000-00000000000a';
const ADA_EMAIL = 'delivered+ada@resend.dev';
const TEMPLATE = '7e000000-0000-4000-8000-000000000001';
/** The ids of an event and an automation a setup seeds. */
const SEEDED_EVENT = 'e0000000-0000-4000-8000-000000000001';
const SEEDED = 'a0000000-0000-4000-8000-000000000001';

const trigger = (event = 'user.created') => ({
  key: 'start',
  type: 'trigger',
  config: { event_name: event },
});
const hold = { key: 'hold', type: 'delay', config: { duration: '1 day' } };

/** Ada, and an enabled automation on `user.created` that waits a day. */
const ACCOUNT = {
  contacts: [{ id: ADA, email: ADA_EMAIL, first_name: 'Ada' }],
  automations: [
    {
      id: SEEDED,
      name: 'Welcome',
      status: 'enabled',
      steps: [trigger(), hold],
      connections: [{ from: 'start', to: 'hold' }],
    },
  ],
};

function setup(accountSetup = ACCOUNT) {
  const fake = createFake({ spec });
  const account = fake.createAccount(accountSetup);
  fake.registerKey('re_full_0001', { account });
  const call = (method, url, body, headers = {}) =>
    fake.handle({
      method,
      url,
      headers: {
        authorization: 'Bearer re_full_0001',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : Buffer.from(JSON.stringify(body)),
    });
  const send = (body, headers) => call('POST', '/events/send', body, headers);
  const runs = async (id = SEEDED) =>
    (await call('GET', `/automations/${id}/runs`)).body.data;
  const getEvent = async (identifier) =>
    (await call('GET', `/events/${encodeURIComponent(identifier)}`)).body;
  return { fake, account, call, send, runs, getEvent };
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

describe('events', () => {
  it('creates an event that GET finds by id or name, and the list shows', async () => {
    const { fake, call, getEvent } = setup();
    const res = await call('POST', '/events', {
      name: 'user.created',
      schema: { plan: 'string' },
    });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ object: 'event', id: expect.any(String) });
    expect(res.body.id).toMatch(UUID);
    const event = {
      object: 'event',
      id: res.body.id,
      name: 'user.created',
      schema: { plan: 'string' },
      created_at: at(0),
      updated_at: at(0),
    };
    expect(await getEvent(res.body.id)).toEqual(event);
    expect(await getEvent('user.created')).toEqual(event);
    const other = await call('POST', '/events', { name: 'user.upgraded' });
    expect((await call('GET', '/events')).body).toEqual({
      object: 'list',
      has_more: false,
      data: [
        {
          id: other.body.id,
          name: 'user.upgraded',
          // As Resend's list example shows an event without one.
          schema: null,
          created_at: at(0),
          updated_at: at(0),
        },
        {
          id: res.body.id,
          name: 'user.created',
          schema: { plan: 'string' },
          created_at: at(0),
          updated_at: at(0),
        },
      ],
    });
    const page = await call('GET', '/events?limit=1');
    expect(page.body.has_more).toBe(true);
    expectError(
      await call('GET', `/events/${MISSING}`),
      404,
      'not_found',
      /not found/,
    );
    expect(fake.violations).toEqual([]);
  });

  it('refuses a reserved name, a name in use and a schema Resend has no type for', async () => {
    const { call } = setup();
    // The spec and Resend's docs: names can't start with `resend:`.
    expectError(
      await call('POST', '/events', { name: 'resend:email.sent' }),
      422,
      'validation_error',
      /resend:/,
    );
    await call('POST', '/events', { name: 'user.created' });
    expectError(
      await call('POST', '/events', { name: 'user.created' }),
      422,
      'validation_error',
      /already exists/,
    );
    // Resend's docs: flat key/type pairs of string, number, boolean, date.
    expectError(
      await call('POST', '/events', {
        name: 'user.upgraded',
        schema: { plan: 'text' },
      }),
      422,
      'validation_error',
      /"plan"/,
    );
    expectError(
      await call('POST', '/events', {
        name: 'user.upgraded',
        schema: { plan: { type: 'string' } },
      }),
      422,
      'validation_error',
      /"plan"/,
    );
    expect((await call('GET', '/events')).body.data).toHaveLength(1);
  });

  it('updates the schema by id or name; null clears it', async () => {
    const { account, call, getEvent } = setup();
    const { id } = (
      await call('POST', '/events', {
        name: 'user.created',
        schema: { plan: 'string' },
      })
    ).body;
    account.clock.advance(MINUTE);
    const schema = {
      plan: 'string',
      trial: 'boolean',
      seats: 'number',
      renews_at: 'date',
    };
    const res = await call('PATCH', `/events/${id}`, { schema });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ object: 'event', id });
    expect(await getEvent(id)).toMatchObject({
      schema,
      created_at: at(0),
      updated_at: at(MINUTE),
    });
    const cleared = await call('PATCH', '/events/user.created', {
      schema: null,
    });
    expect(cleared.body).toEqual({ object: 'event', id });
    expect((await getEvent(id)).schema).toBeNull();
    expectError(
      await call('PATCH', `/events/${id}`, { schema: { plan: 'text' } }),
      422,
      'validation_error',
    );
    expectError(
      await call('PATCH', '/events/user.deleted', { schema: null }),
      404,
      'not_found',
    );
  });

  it('deletes by id or name', async () => {
    const { call } = setup();
    const { id } = (await call('POST', '/events', { name: 'user.created' }))
      .body;
    const res = await call('DELETE', '/events/user.created');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ object: 'event', id, deleted: true });
    expectError(await call('GET', `/events/${id}`), 404, 'not_found');
    expectError(await call('DELETE', `/events/${id}`), 404, 'not_found');
  });
});

describe('POST /events/send', () => {
  it('takes the event for a contact, by id or by email, and starts the runs', async () => {
    const { fake, send, runs } = setup();
    const byId = await send({ event: 'user.created', contact_id: ADA });
    expect(byId.status).toBe(202);
    expect(byId.body).toEqual({ object: 'event', event: 'user.created' });
    const byEmail = await send({
      event: 'user.created',
      email: 'Delivered+Ada@resend.dev',
      payload: { plan: 'pro' },
    });
    expect(byEmail.status).toBe(202);
    expect(await runs()).toHaveLength(2);
    expect(fake.violations).toEqual([]);
  });

  it('wants exactly one of contact_id and email, and a contact_id that exists', async () => {
    const { send, runs } = setup();
    // Resend's docs: "Either contact_id or email must be provided, but not
    // both."
    expectError(
      await send({ event: 'user.created' }),
      422,
      'validation_error',
      /contact_id.*email/,
    );
    expectError(
      await send({ event: 'user.created', contact_id: ADA, email: ADA_EMAIL }),
      422,
      'validation_error',
      /contact_id.*email/,
    );
    expectError(
      await send({ event: 'user.created', contact_id: MISSING }),
      404,
      'not_found',
      /not found/,
    );
    expectError(
      await send({ event: 'resend:email.sent', contact_id: ADA }),
      422,
      'validation_error',
      /resend:/,
    );
    expect(await runs()).toEqual([]);
  });

  it('creates an event it does not know yet, without a schema', async () => {
    const { send, getEvent } = setup();
    await send({ event: 'user.upgraded', contact_id: ADA });
    // The node's description, from the #219 run: sending a name that does
    // not exist yet creates that event.
    expect(await getEvent('user.upgraded')).toEqual({
      object: 'event',
      id: expect.any(String),
      name: 'user.upgraded',
      schema: null,
      created_at: at(0),
      updated_at: at(0),
    });
  });

  it('checks the payload against the event schema and coerces it', async () => {
    const { account, call, send, runs } = setup({
      ...ACCOUNT,
      events: [
        {
          name: 'user.created',
          schema: {
            plan: 'string',
            seats: 'number',
            trial: 'boolean',
            renews_at: 'date',
          },
        },
      ],
      automations: [
        {
          id: SEEDED,
          name: 'Big teams',
          status: 'enabled',
          steps: [
            trigger(),
            {
              key: 'big',
              type: 'condition',
              config: {
                type: 'and',
                rules: [
                  {
                    type: 'rule',
                    field: 'event.seats',
                    operator: 'gt',
                    value: 2,
                  },
                  {
                    type: 'rule',
                    field: 'event.trial',
                    operator: 'eq',
                    value: true,
                  },
                ],
              },
            },
            {
              key: 'welcome',
              type: 'send_email',
              config: { template: { id: TEMPLATE } },
            },
          ],
          connections: [
            { from: 'start', to: 'big' },
            { from: 'big', to: 'welcome', type: 'condition_met' },
          ],
        },
      ],
    });
    // Resend's docs: fields that don't match the schema's types are
    // rejected with a 422, and the event isn't delivered.
    expectError(
      await send({
        event: 'user.created',
        contact_id: ADA,
        payload: { seats: 'many' },
      }),
      422,
      'validation_error',
      /seats/,
    );
    expectError(
      await send({
        event: 'user.created',
        contact_id: ADA,
        payload: { renews_at: 'someday' },
      }),
      422,
      'validation_error',
      /renews_at/,
    );
    expect(await runs()).toEqual([]);
    const res = await send({
      event: 'user.created',
      contact_id: ADA,
      payload: { seats: '3', trial: 'true', renews_at: '2026-02-01' },
    });
    expect(res.status).toBe(202);
    account.clock.advance(MINUTE);
    const [run] = await runs();
    const { steps } = (
      await call('GET', `/automations/${SEEDED}/runs/${run.id}`)
    ).body;
    // The condition read the coerced values: 3 > 2, and true.
    expect(steps.map((s) => [s.key, s.status])).toEqual([
      ['start', 'completed'],
      ['big', 'completed'],
      ['welcome', 'completed'],
    ]);
  });

  it('creates the contact an email names when a run starts for it', async () => {
    const { call, send, runs } = setup();
    const NEW = 'delivered+new@resend.dev';
    await send({ event: 'user.ignored', email: 'delivered+nobody@resend.dev' });
    // No automation runs on that event: no contact.
    expectError(
      await call('GET', '/contacts/delivered+nobody@resend.dev'),
      404,
      'not_found',
    );
    // Resend's docs: one is created automatically when the Automation runs.
    await send({ event: 'user.created', email: NEW });
    const contact = (await call('GET', `/contacts/${NEW}`)).body;
    expect(contact).toMatchObject({
      object: 'contact',
      email: NEW,
      created_at: at(0),
    });
    expect(await runs()).toHaveLength(1);
  });

  it('resumes the contact runs that wait for the event', async () => {
    const { account, call, send } = setup({
      ...ACCOUNT,
      automations: [
        {
          id: SEEDED,
          name: 'Payment',
          status: 'enabled',
          steps: [
            trigger('order.placed'),
            {
              key: 'paid',
              type: 'wait_for_event',
              config: { event_name: 'order.paid', timeout: '3 days' },
            },
          ],
          connections: [{ from: 'start', to: 'paid', type: 'default' }],
        },
      ],
    });
    await send({ event: 'order.placed', email: ADA_EMAIL });
    account.clock.advance(HOUR);
    await send({ event: 'order.paid', email: ADA_EMAIL });
    const [run] = (await call('GET', `/automations/${SEEDED}/runs`)).body.data;
    expect(run).toMatchObject({
      status: 'completed',
      completed_at: at(HOUR),
    });
  });
});

describe('POST /events/send with an Idempotency-Key', () => {
  const key = (value) => ({ 'idempotency-key': value });

  it('replays the first response for the same event and contact, payload or not', async () => {
    const { send, runs } = setup();
    const first = await send(
      { event: 'user.created', email: ADA_EMAIL, payload: { n: 1 } },
      key('order/1'),
    );
    expect(first.status).toBe(202);
    // Resend's docs: the header is false when the request is processed...
    expect(first.headers['idempotent-replayed']).toBe('false');
    // ...and a retry returns the first response with it true, starting no
    // runs, even with another payload (the #219 run saw that too).
    const retry = await send(
      {
        event: 'user.created',
        email: 'DELIVERED+ADA@resend.dev',
        payload: { n: 2 },
      },
      key('order/1'),
    );
    expect(retry.status).toBe(202);
    expect(retry.body).toEqual(first.body);
    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect(await runs()).toHaveLength(1);
  });

  it('scopes the key to the event name and the contact', async () => {
    const { send, runs } = setup({
      ...ACCOUNT,
      contacts: [
        ...ACCOUNT.contacts,
        { email: 'delivered+bob@resend.dev', first_name: 'Bob' },
      ],
    });
    const sendWith = async (body) => {
      const res = await send(body, key('order/1'));
      expect(res.status, JSON.stringify(res.body)).toBe(202);
      return res.headers['idempotent-replayed'];
    };
    expect(await sendWith({ event: 'user.created', contact_id: ADA })).toBe(
      'false',
    );
    // Another contact, another event, or the same contact by email: each a
    // request of its own.
    expect(
      await sendWith({
        event: 'user.created',
        email: 'delivered+bob@resend.dev',
      }),
    ).toBe('false');
    expect(await sendWith({ event: 'user.updated', contact_id: ADA })).toBe(
      'false',
    );
    expect(await sendWith({ event: 'user.created', email: ADA_EMAIL })).toBe(
      'false',
    );
    expect(await sendWith({ event: 'user.created', contact_id: ADA })).toBe(
      'true',
    );
    expect(await runs()).toHaveLength(3);
  });

  it("doesn't keep a failed request, and forgets a key after 24 hours", async () => {
    const { account, send, runs } = setup();
    const bad = await send(
      { event: 'user.created', contact_id: MISSING },
      key('k'),
    );
    expect(bad.status).toBe(404);
    const body = { event: 'user.created', contact_id: ADA };
    const ok = await send(body, key('k'));
    expect(ok.headers['idempotent-replayed']).toBe('false');
    account.clock.advance(DAY);
    const later = await send(body, key('k'));
    expect(later.headers['idempotent-replayed']).toBe('false');
    expect(await runs()).toHaveLength(2);
    const long = await send(body, key('k'.repeat(257)));
    expectError(long, 400, 'invalid_idempotency_key');
  });
});

describe('setup.events', () => {
  it('seeds events', async () => {
    const { getEvent } = setup({
      events: [
        { id: SEEDED_EVENT, name: 'user.created', schema: { plan: 'string' } },
        { name: 'user.deleted' },
      ],
    });
    expect(await getEvent(SEEDED_EVENT)).toEqual({
      object: 'event',
      id: SEEDED_EVENT,
      name: 'user.created',
      schema: { plan: 'string' },
      created_at: at(0),
      updated_at: at(0),
    });
    expect((await getEvent('user.deleted')).schema).toBeNull();
  });

  it('throws, naming the entry, when one breaks a rule', () => {
    const fake = createFake({ spec });
    const seed = (events) => () => fake.createAccount({ events });
    expect(seed([{ name: 'a', colour: 1 }])).toThrow(
      /setup\.events\[0\]: unknown key "colour"/,
    );
    expect(seed([{ name: 'resend:a' }])).toThrow(
      /setup\.events\[0\]: .*resend:/,
    );
    expect(seed([{ name: 'a', schema: { plan: 'text' } }])).toThrow(
      /setup\.events\[0\]: .*"plan"/,
    );
    expect(seed([{ name: 'a' }, { name: 'a' }])).toThrow(
      /setup\.events\[1\]: .*already exists/,
    );
    expect(seed([{}])).toThrow(/setup\.events\[0\]: needs a name/);
  });
});
