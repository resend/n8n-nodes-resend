import { describe, expect, it } from 'vitest';
import { createFake } from '../../e2e/fake/engine.mjs';
import { segmentMembers } from '../../e2e/fake/overrides/contacts.mjs';
import { loadSpec } from '../../e2e/spec/load.mjs';

const { spec } = loadSpec();
const START = Date.parse('2026-01-15T10:00:00.000Z');

/** A fake with one account, set up with `accountSetup`, and request helpers. */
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
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? Buffer.from(JSON.stringify(body)) : undefined,
    });
  /** `POST /contacts/imports` with `csv` as the file and `fields` as text. */
  const importCsv = async (csv, fields = {}) => {
    const form = new FormData();
    form.append('file', new Blob([csv], { type: 'text/csv' }), 'c.csv');
    for (const [key, value] of Object.entries(fields)) {
      form.append(
        key,
        typeof value === 'string' ? value : JSON.stringify(value),
      );
    }
    const request = new Request('http://x/', { method: 'POST', body: form });
    return fake.handle({
      method: 'POST',
      url: '/contacts/imports',
      headers: {
        authorization: 'Bearer re_full_0001',
        'content-type': request.headers.get('content-type'),
      },
      body: Buffer.from(await request.arrayBuffer()),
    });
  };
  return { fake, account, call, importCsv };
}

const expectError = (res, status, name = undefined) => {
  expect(res.status).toBe(status);
  expect(res.body).toEqual({
    statusCode: status,
    name:
      name ??
      { 404: 'not_found', 422: 'validation_error' }[status] ??
      expect.any(String),
    message: expect.any(String),
  });
};

const SEATS = '11111111-1111-4111-8111-111111111111';
const SEG_A = '22222222-2222-4222-8222-222222222222';
const SEG_B = '33333333-3333-4333-8333-333333333333';
const TOPIC = '44444444-4444-4444-8444-444444444444';

describe('contacts', () => {
  it('keeps emails unique per account, ignoring case', async () => {
    const { call, fake } = setup();
    const first = await call('POST', '/contacts', { email: 'a@example.com' });
    expect(first.status).toBe(201);
    expect(first.body).toEqual({ object: 'contact', id: expect.any(String) });
    expectError(
      await call('POST', '/contacts', { email: 'A@Example.com' }),
      422,
    );
    const other = fake.createAccount();
    fake.registerKey('re_other_0002', { account: other });
    const res = await fake.handle({
      method: 'POST',
      url: '/contacts',
      headers: {
        authorization: 'Bearer re_other_0002',
        'content-type': 'application/json',
      },
      body: Buffer.from(JSON.stringify({ email: 'a@example.com' })),
    });
    expect(res.status).toBe(201);
  });

  it('rejects an invalid email with 422', async () => {
    const { call } = setup();
    for (const email of [
      'not-an-email',
      '.ada@example.com',
      'ada.@example.com',
      'ada..lovelace@example.com',
    ]) {
      expectError(await call('POST', '/contacts', { email }), 422);
    }
    expect(
      (await call('POST', '/contacts', { email: 'ada.lovelace@example.com' }))
        .status,
    ).toBe(201);
  });

  it('gets, updates and deletes by id or by email', async () => {
    const { call } = setup();
    const { body } = await call('POST', '/contacts', {
      email: 'a@example.com',
      first_name: 'Ada',
    });
    const byEmail = await call('GET', '/contacts/a%40example.com');
    expect(byEmail.status).toBe(200);
    expect(byEmail.body).toMatchObject({
      object: 'contact',
      id: body.id,
      email: 'a@example.com',
      first_name: 'Ada',
      last_name: null,
      unsubscribed: false,
      properties: {},
    });
    const updated = await call('PATCH', '/contacts/a@example.com', {
      last_name: 'Lovelace',
      unsubscribed: true,
    });
    expect(updated.body).toEqual({ object: 'contact', id: body.id });
    const byId = await call('GET', `/contacts/${body.id}`);
    expect(byId.body).toMatchObject({
      last_name: 'Lovelace',
      unsubscribed: true,
    });
    const deleted = await call('DELETE', '/contacts/a@example.com');
    expect(deleted.body).toEqual({
      object: 'contact',
      contact: body.id,
      deleted: true,
    });
    expectError(await call('GET', `/contacts/${body.id}`), 404);
  });

  it('404s an update by an email that does not exist', async () => {
    const { call } = setup();
    expectError(
      await call('PATCH', '/contacts/nobody@example.com', { first_name: 'X' }),
      404,
    );
  });

  it('rejects an update to an email another contact has', async () => {
    const { call } = setup();
    await call('POST', '/contacts', { email: 'a@example.com' });
    await call('POST', '/contacts', { email: 'b@example.com' });
    expectError(
      await call('PATCH', '/contacts/b@example.com', {
        email: 'a@example.com',
      }),
      422,
    );
  });

  it('lists seeded contacts newest first, a page at a time', async () => {
    const contacts = Array.from({ length: 250 }, (_, i) => ({
      email: `c${i}@example.com`,
    }));
    const { call } = setup({ contacts });
    const first = await call('GET', '/contacts?limit=100');
    expect(first.body.data).toHaveLength(100);
    expect(first.body.has_more).toBe(true);
    expect(first.body.data[0].email).toBe('c249@example.com');
    const third = await call(
      'GET',
      `/contacts?limit=100&after=${
        (
          await call(
            'GET',
            `/contacts?limit=100&after=${first.body.data.at(-1).id}`,
          )
        ).body.data.at(-1).id
      }`,
    );
    expect(third.body.data).toHaveLength(50);
    expect(third.body.has_more).toBe(false);
  });

  it('pages short under the account page size, whatever the limit', async () => {
    const contacts = Array.from({ length: 3 }, (_, i) => ({
      email: `p${i}@example.com`,
    }));
    const { call } = setup({ contacts, pageSize: 2 });
    const emails = (res) => [
      res.body.data.map((contact) => contact.email),
      res.body.has_more,
    ];
    const first = await call('GET', '/contacts?limit=100');
    expect(emails(first)).toEqual([['p2@example.com', 'p1@example.com'], true]);
    const after = first.body.data[1].id;
    expect(
      emails(await call('GET', `/contacts?limit=100&after=${after}`)),
    ).toEqual([['p0@example.com'], false]);
  });
});

describe('contact properties', () => {
  const props = {
    contactProperties: [
      { id: SEATS, key: 'seats', type: 'number' },
      { key: 'company', type: 'string', fallback_value: 'none' },
    ],
  };

  it('stores typed values and shows them with their type', async () => {
    const { call } = setup(props);
    const { body } = await call('POST', '/contacts', {
      email: 'a@example.com',
      properties: { seats: 3, company: 'Acme' },
    });
    const got = await call('GET', `/contacts/${body.id}`);
    expect(got.body.properties).toEqual({
      seats: { value: 3, type: 'number' },
      company: { value: 'Acme', type: 'string' },
    });
  });

  it('rejects a non-number for a number property with 422', async () => {
    const { call } = setup(props);
    expectError(
      await call('POST', '/contacts', {
        email: 'a@example.com',
        properties: { seats: '3' },
      }),
      422,
    );
    await call('POST', '/contacts', { email: 'b@example.com' });
    expectError(
      await call('PATCH', '/contacts/b@example.com', {
        properties: { seats: 'many' },
      }),
      422,
    );
    expectError(
      await call('PATCH', '/contacts/b@example.com', {
        properties: { company: 5 },
      }),
      422,
    );
  });

  it('rejects a property that is not defined', async () => {
    const { call } = setup(props);
    expectError(
      await call('POST', '/contacts', {
        email: 'a@example.com',
        properties: { nope: 'x' },
      }),
      422,
    );
  });

  it('clears a value with null and leaves the others', async () => {
    const { call } = setup(props);
    await call('POST', '/contacts', {
      email: 'a@example.com',
      properties: { seats: 3, company: 'Acme' },
    });
    await call('PATCH', '/contacts/a@example.com', {
      properties: { company: null },
    });
    const got = await call('GET', '/contacts/a@example.com');
    expect(got.body.properties).toEqual({
      seats: { value: 3, type: 'number' },
    });
  });

  it('checks the fallback value against the type', async () => {
    const { call } = setup(props);
    expectError(
      await call('POST', '/contact-properties', {
        key: 'plan',
        type: 'number',
        fallback_value: 'abc',
      }),
      422,
    );
    const created = await call('POST', '/contact-properties', {
      key: 'plan',
      type: 'number',
      fallback_value: 5,
    });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({
      object: 'contact_property',
      id: expect.any(String),
    });
    expectError(
      await call('PATCH', `/contact-properties/${SEATS}`, {
        fallback_value: '42',
      }),
      422,
    );
    const ok = await call('PATCH', `/contact-properties/${SEATS}`, {
      fallback_value: 42,
    });
    expect(ok.status).toBe(200);
    expect(
      (await call('GET', `/contact-properties/${SEATS}`)).body,
    ).toMatchObject({ key: 'seats', type: 'number', fallback_value: 42 });
  });

  it('rejects an invalid or duplicate key', async () => {
    const { call } = setup(props);
    expectError(
      await call('POST', '/contact-properties', {
        key: 'has spaces',
        type: 'string',
      }),
      422,
    );
    expectError(
      await call('POST', '/contact-properties', {
        key: 'seats',
        type: 'string',
      }),
      422,
    );
  });

  it("can't change a property's type", async () => {
    const { call } = setup(props);
    expectError(
      await call('PATCH', `/contact-properties/${SEATS}`, { type: 'string' }),
      422,
    );
    expect((await call('GET', `/contact-properties/${SEATS}`)).body.type).toBe(
      'number',
    );
  });

  it('removes a deleted property from contacts', async () => {
    const { call } = setup(props);
    await call('POST', '/contacts', {
      email: 'a@example.com',
      properties: { seats: 3, company: 'Acme' },
    });
    const deleted = await call('DELETE', `/contact-properties/${SEATS}`);
    expect(deleted.body).toMatchObject({ id: SEATS, deleted: true });
    const got = await call('GET', '/contacts/a@example.com');
    expect(got.body.properties).toEqual({
      company: { value: 'Acme', type: 'string' },
    });
  });
});

describe('segments', () => {
  const segs = {
    segments: [
      { id: SEG_A, name: 'A' },
      { id: SEG_B, name: 'B' },
    ],
  };

  it('links and unlinks, and lists members both ways', async () => {
    const { call, account } = setup(segs);
    const { body } = await call('POST', '/contacts', {
      email: 'a@example.com',
      segments: [{ id: SEG_A }],
    });
    const linked = await call(
      'POST',
      `/contacts/a@example.com/segments/${SEG_B}`,
    );
    expect(linked.status).toBe(200);
    expect(linked.body).toEqual({ id: SEG_B });
    const mine = await call('GET', `/contacts/${body.id}/segments`);
    expect(mine.body.data.map((s) => s.name).sort()).toEqual(['A', 'B']);
    expect(mine.body.data[0]).toEqual({
      id: expect.any(String),
      name: expect.any(String),
      created_at: expect.any(String),
    });
    const members = await call('GET', `/segments/${SEG_B}/contacts`);
    expect(members.body.data.map((c) => c.id)).toEqual([body.id]);
    expect(segmentMembers(account, SEG_A).map((c) => c.id)).toEqual([body.id]);

    const unlinked = await call(
      'DELETE',
      `/contacts/${body.id}/segments/${SEG_A}`,
    );
    expect(unlinked.body).toEqual({
      object: 'contact_segment',
      id: body.id,
      audienceId: SEG_A,
      deleted: true,
    });
    expectError(
      await call('DELETE', `/contacts/${body.id}/segments/${SEG_A}`),
      404,
    );
    expect(
      (await call('GET', `/segments/${SEG_A}/contacts`)).body.data,
    ).toEqual([]);
  });

  it('404s an unknown segment or contact', async () => {
    const { call } = setup(segs);
    const { body } = await call('POST', '/contacts', {
      email: 'a@example.com',
    });
    const missing = '00000000-0000-0000-0000-000000000000';
    expectError(
      await call('POST', `/contacts/${body.id}/segments/${missing}`),
      404,
    );
    expectError(
      await call('POST', `/contacts/nobody@example.com/segments/${SEG_A}`),
      404,
    );
    expectError(await call('GET', `/segments/${missing}/contacts`), 404);
    expectError(
      await call('POST', '/contacts', {
        email: 'b@example.com',
        segments: [{ id: missing }],
      }),
      404,
    );
  });

  it('drops memberships when a segment or a contact is deleted', async () => {
    const { call } = setup(segs);
    const a = await call('POST', '/contacts', {
      email: 'a@example.com',
      segments: [{ id: SEG_A }, { id: SEG_B }],
    });
    await call('POST', '/contacts', {
      email: 'b@example.com',
      segments: [{ id: SEG_B }],
    });
    await call('DELETE', `/segments/${SEG_A}`);
    const mine = await call('GET', `/contacts/${a.body.id}/segments`);
    expect(mine.body.data.map((s) => s.id)).toEqual([SEG_B]);
    await call('DELETE', '/contacts/a@example.com');
    const members = await call('GET', `/segments/${SEG_B}/contacts`);
    expect(members.body.data.map((c) => c.email)).toEqual(['b@example.com']);
  });

  it('counts members in the metrics', async () => {
    const { call } = setup(segs);
    await call('POST', '/contacts', {
      email: 'a@example.com',
      segments: [{ id: SEG_A }],
    });
    await call('POST', '/contacts', {
      email: 'b@example.com',
      unsubscribed: true,
      segments: [{ id: SEG_A }, { id: SEG_B }],
    });
    const res = await call(
      'GET',
      `/segments/metrics?dimensions=segment&segment_id=${SEG_A}`,
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      object: 'metrics',
      metrics: ['all_contacts', 'subscribers', 'unsubscribers'],
      dimensions: ['segment'],
      totals: { all_contacts: 2, subscribers: 1, unsubscribers: 1 },
      data: [
        {
          id: SEG_A,
          name: 'A',
          all_contacts: 2,
          subscribers: 1,
          unsubscribers: 1,
        },
      ],
    });
    const both = await call(
      'GET',
      `/segments/metrics?metrics=all_contacts&segment_id=${SEG_A},${SEG_B}`,
    );
    expect(both.body).toEqual({
      object: 'metrics',
      metrics: ['all_contacts'],
      dimensions: [],
      totals: { all_contacts: 2 },
      data: [],
    });
    expectError(await call('GET', '/segments/metrics?dimensions=nope'), 422);
  });
});

describe('topics per contact', () => {
  const topics = {
    topics: [{ id: TOPIC, name: 'News', default_subscription: 'opt_out' }],
  };

  it('sets opt_in and opt_out per topic', async () => {
    const { call } = setup(topics);
    const { body } = await call('POST', '/contacts', {
      email: 'a@example.com',
      topics: [{ id: TOPIC, subscription: 'opt_in' }],
    });
    const before = await call('GET', `/contacts/${body.id}/topics`);
    expect(before.body.data).toEqual([
      { id: TOPIC, name: 'News', subscription: 'opt_in' },
    ]);
    const res = await call('PATCH', '/contacts/a@example.com/topics', {
      topics: [{ id: TOPIC, subscription: 'opt_out' }],
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ object: 'contact_topics', id: body.id });
    const after = await call('GET', `/contacts/${body.id}/topics`);
    expect(after.body.data[0].subscription).toBe('opt_out');
    const bare = await call('PATCH', `/contacts/${body.id}/topics`, [
      { id: TOPIC, subscription: 'opt_in' },
    ]);
    expect(bare.status).toBe(200);
    const again = await call('GET', `/contacts/${body.id}/topics`);
    expect(again.body.data[0].subscription).toBe('opt_in');
  });

  it("shows a topic's default until the contact picks", async () => {
    const { call } = setup(topics);
    const { body } = await call('POST', '/contacts', {
      email: 'a@example.com',
    });
    const res = await call('GET', `/contacts/${body.id}/topics`);
    expect(res.body.data).toEqual([
      { id: TOPIC, name: 'News', subscription: 'opt_out' },
    ]);
  });

  it('404s an unknown topic id', async () => {
    const { call } = setup(topics);
    await call('POST', '/contacts', { email: 'a@example.com' });
    expectError(
      await call('PATCH', '/contacts/a@example.com/topics', {
        topics: [{ id: 'nope', subscription: 'opt_in' }],
      }),
      404,
    );
  });

  it('forgets a deleted topic', async () => {
    const { call } = setup(topics);
    const { body } = await call('POST', '/contacts', {
      email: 'a@example.com',
      topics: [{ id: TOPIC, subscription: 'opt_in' }],
    });
    await call('DELETE', `/topics/${TOPIC}`);
    expect(
      (await call('GET', `/contacts/${body.id}/topics`)).body.data,
    ).toEqual([]);
  });
});

describe('imports', () => {
  const csv =
    'Email,First Name\nimp1@example.com,Imp1\nimp2@example.com,Imp2\n';

  it('moves queued → in_progress → completed and creates the contacts', async () => {
    const { call, importCsv, account } = setup({
      segments: [{ id: SEG_A, name: 'A' }],
    });
    const created = await importCsv(csv, {
      column_map: { email: 'Email', first_name: 'First Name' },
      on_conflict: 'upsert',
      segments: [{ id: SEG_A }],
    });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({
      object: 'contact_import',
      id: expect.any(String),
    });
    const get = () => call('GET', `/contacts/imports/${created.body.id}`);
    expect((await get()).body).toMatchObject({
      status: 'queued',
      completed_at: null,
    });
    expectError(await call('GET', '/contacts/imp1@example.com'), 404);
    account.clock.advance(10_000);
    expect((await get()).body.status).toBe('in_progress');
    account.clock.advance(10_000);
    const done = (await get()).body;
    expect(done).toMatchObject({
      object: 'contact_import',
      status: 'completed',
      completed_at: '2026-01-15T10:00:20.000Z',
      counts: { total: 2, created: 2, updated: 0, skipped: 0, failed: 0 },
    });
    const contact = await call('GET', '/contacts/imp1@example.com');
    expect(contact.body.first_name).toBe('Imp1');
    const members = await call('GET', `/segments/${SEG_A}/contacts`);
    expect(members.body.data.map((c) => c.email).sort()).toEqual([
      'imp1@example.com',
      'imp2@example.com',
    ]);
  });

  it('upserts or skips existing contacts', async () => {
    const { call, importCsv, account } = setup({
      contacts: [{ email: 'imp1@example.com', first_name: 'Old' }],
    });
    const map = { email: 'Email', first_name: 'First Name' };
    const skip = await importCsv(csv, { column_map: map, on_conflict: 'skip' });
    account.clock.advance(20_000);
    const skipped = await call('GET', `/contacts/imports/${skip.body.id}`);
    expect(skipped.body.counts).toMatchObject({ created: 1, skipped: 1 });
    expect(
      (await call('GET', '/contacts/imp1@example.com')).body.first_name,
    ).toBe('Old');
    const upsert = await importCsv(csv, {
      column_map: map,
      on_conflict: 'upsert',
    });
    account.clock.advance(20_000);
    const upserted = await call('GET', `/contacts/imports/${upsert.body.id}`);
    expect(upserted.body.counts).toMatchObject({ created: 0, updated: 2 });
    expect(
      (await call('GET', '/contacts/imp1@example.com')).body.first_name,
    ).toBe('Imp1');
  });

  it('creates its contacts as of when it ended, however late they are read', async () => {
    const { call, importCsv, account } = setup();
    await importCsv('email\nlate@example.com\n');
    account.clock.advance(3_600_000);
    const contact = (await call('GET', '/contacts/late@example.com')).body;
    expect(contact.created_at).toBe('2026-01-15T10:00:20.000Z');
  });

  it('ends a bad CSV as failed with an error count', async () => {
    const { call, importCsv, account } = setup();
    const res = await importCsv('Name\nNo email column\nAnother\n');
    account.clock.advance(20_000);
    const got = await call('GET', `/contacts/imports/${res.body.id}`);
    expect(got.body.status).toBe('failed');
    expect(got.body.counts.failed).toBe(2);
    expect((await call('GET', '/contacts')).body.data).toEqual([]);
  });

  it('counts rows with a bad email as failed', async () => {
    const { call, importCsv, account } = setup();
    const res = await importCsv('email\nok@example.com\nnot-an-email\n');
    account.clock.advance(20_000);
    const got = await call('GET', `/contacts/imports/${res.body.id}`);
    expect(got.body).toMatchObject({
      status: 'completed',
      counts: { total: 2, created: 1, failed: 1 },
    });
  });

  it("adds to a broadcast's audience only if it ended by the broadcast's time", async () => {
    const { call, importCsv, account } = setup({
      segments: [{ id: SEG_A, name: 'A' }],
    });
    // Started at 10:00:00, the import ends at 10:00:20.
    await importCsv(csv, {
      column_map: { email: 'Email', first_name: 'First Name' },
      segments: [{ id: SEG_A }],
    });
    const schedule = async (scheduledAt) => {
      const res = await call('POST', '/broadcasts', {
        segment_id: SEG_A,
        from: 'Acme <news@example.com>',
        subject: 'News',
        html: '<p>News</p>',
        send: true,
        scheduled_at: scheduledAt,
      });
      expect(res.status).toBe(201);
      return res.body.id;
    };
    const during = await schedule('2026-01-15T10:00:15.000Z');
    const after = await schedule('2026-01-15T10:00:30.000Z');
    expect(segmentMembers(account, SEG_A, START + 15_000)).toEqual([]);
    account.clock.advance(60_000);
    // Settled at 10:01: each broadcast sees the import as it was at its time.
    await call('GET', '/broadcasts');
    const sentFor = (id) =>
      account.outbox
        .filter((email) => email.broadcast_id === id)
        .map((email) => email.to[0]);
    expect(sentFor(during)).toEqual([]);
    expect(sentFor(after)).toEqual(['imp1@example.com', 'imp2@example.com']);
    expect(segmentMembers(account, SEG_A).map((c) => c.email)).toEqual([
      'imp1@example.com',
      'imp2@example.com',
    ]);
  });

  it('rejects a column map that is not JSON', async () => {
    const { importCsv } = setup();
    expectError(await importCsv(csv, { column_map: '{nope' }), 422);
  });

  it('rejects custom property mappings that are not { column, type }', async () => {
    const { importCsv, account } = setup();
    for (const properties of [
      ['Plan'],
      { plan: 'Plan' },
      { plan: { type: 'string' } },
      { plan: { column: '' } },
      // The spec's types: string, number or boolean.
      { plan: { column: 'Plan', type: 'date' } },
    ]) {
      const res = await importCsv('Email,Plan\na@example.com,pro\n', {
        column_map: { email: 'Email', properties },
      });
      expectError(res, 422);
      expect(res.body.message, JSON.stringify(properties)).toMatch(
        /column_map/,
      );
    }
    expect(account.store.collection('/contacts/imports').size).toBe(0);
  });

  it('imports custom properties as their mapped type', async () => {
    const { call, importCsv, account } = setup({
      contactProperties: [
        { key: 'seats', type: 'number' },
        { key: 'plan', type: 'string' },
      ],
    });
    const res = await importCsv('Email,Seats,Plan\na@example.com,3,pro\n', {
      column_map: {
        email: 'Email',
        properties: {
          seats: { column: 'Seats', type: 'number' },
          plan: { column: 'Plan' },
        },
      },
    });
    expect(res.status).toBe(201);
    account.clock.advance(20_000);
    const got = await call('GET', '/contacts/a@example.com');
    expect(got.body.properties).toEqual({
      seats: { value: 3, type: 'number' },
      plan: { value: 'pro', type: 'string' },
    });
  });

  it('lists imports, filtered by status', async () => {
    const { call, importCsv, account } = setup();
    const first = await importCsv('email\na@example.com\n');
    account.clock.advance(20_000);
    const second = await importCsv('email\nb@example.com\n');
    const all = await call('GET', '/contacts/imports');
    expect(all.body.data.map((i) => i.id)).toEqual([
      second.body.id,
      first.body.id,
    ]);
    const done = await call('GET', '/contacts/imports?status=completed');
    expect(done.body.data.map((i) => i.id)).toEqual([first.body.id]);
    expectError(
      await call(
        'GET',
        '/contacts/imports/00000000-0000-0000-0000-000000000000',
      ),
      404,
    );
  });
});

describe('suppressions', () => {
  it('adds, gets by id or email, and deletes by email', async () => {
    const { call } = setup();
    const created = await call('POST', '/suppressions', {
      email: 's1@example.com',
    });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({
      object: 'suppression',
      id: expect.any(String),
    });
    const byId = await call('GET', `/suppressions/${created.body.id}`);
    expect(byId.body).toMatchObject({
      id: created.body.id,
      email: 's1@example.com',
      origin: 'manual',
    });
    const byEmail = await call('GET', '/suppressions/s1@example.com');
    expect(byEmail.body.id).toBe(created.body.id);
    expectError(
      await call('POST', '/suppressions', { email: 's1@example.com' }),
      422,
    );
    const deleted = await call('DELETE', '/suppressions/s1@example.com');
    expect(deleted.body).toMatchObject({ id: created.body.id, deleted: true });
    expectError(await call('GET', `/suppressions/${created.body.id}`), 404);
  });

  it('adds and removes in batches, by email or id', async () => {
    const { call } = setup();
    const added = await call('POST', '/suppressions/batch/add', {
      emails: ['s2@example.com', 's3@example.com'],
    });
    expect(added.status).toBe(201);
    expect(added.body.data).toEqual([
      { object: 'suppression', id: expect.any(String) },
      { object: 'suppression', id: expect.any(String) },
    ]);
    const [s2, s3] = added.body.data.map((s) => s.id);
    const byEmail = await call('POST', '/suppressions/batch/remove', {
      emails: ['s2@example.com'],
    });
    expect(byEmail.body.data).toEqual([
      { object: 'suppression', id: s2, deleted: true },
    ]);
    const byId = await call('POST', '/suppressions/batch/remove', {
      ids: [s3],
    });
    expect(byId.body.data).toEqual([
      { object: 'suppression', id: s3, deleted: true },
    ]);
    expectError(
      await call('POST', '/suppressions/batch/remove', { ids: [s3] }),
      404,
    );
    expectError(await call('POST', '/suppressions/batch/remove', {}), 422);
  });

  it('filters the list by origin', async () => {
    const { call } = setup({
      suppressions: [
        { email: 'b@example.com', origin: 'bounce' },
        { email: 'm@example.com' },
      ],
    });
    const manual = await call('GET', '/suppressions?origin=manual');
    expect(manual.body.data.map((s) => s.email)).toEqual(['m@example.com']);
    const bounce = await call('GET', '/suppressions?origin=bounce');
    expect(bounce.body.data.map((s) => s.email)).toEqual(['b@example.com']);
    expect((await call('GET', '/suppressions')).body.data).toHaveLength(2);
  });
});

describe('setup', () => {
  it('seeds contacts with properties, segments and topics', async () => {
    const { call } = setup({
      contactProperties: [{ key: 'seats', type: 'number' }],
      segments: [{ id: SEG_A, name: 'A' }],
      topics: [{ id: TOPIC, name: 'News' }],
      contacts: [
        {
          email: 'a@example.com',
          properties: { seats: 2 },
          segments: ['A'],
          topics: [{ id: TOPIC, subscription: 'opt_out' }],
        },
      ],
    });
    const got = await call('GET', '/contacts/a@example.com');
    expect(got.body.properties).toEqual({
      seats: { value: 2, type: 'number' },
    });
    const members = await call('GET', `/segments/${SEG_A}/contacts`);
    expect(members.body.data.map((c) => c.email)).toEqual(['a@example.com']);
    const topics = await call('GET', `/contacts/${got.body.id}/topics`);
    expect(topics.body.data[0].subscription).toBe('opt_out');
    const topic = await call('GET', `/topics/${TOPIC}`);
    expect(topic.body).toMatchObject({ default_subscription: 'opt_in' });
  });

  it('refuses a setup that breaks the rules, naming the entry', () => {
    const fake = createFake({ spec });
    expect(() =>
      fake.createAccount({
        contactProperties: [{ key: 'seats', type: 'number' }],
        contacts: [{ email: 'a@example.com', properties: { seats: 'x' } }],
      }),
    ).toThrow(/contacts\[0\]/);
    expect(() =>
      fake.createAccount({
        contacts: [{ email: 'a@example.com' }, { email: 'a@example.com' }],
      }),
    ).toThrow(/contacts\[1\]/);
    expect(() => fake.createAccount({ segments: [{}] })).toThrow(
      /segments\[0\]/,
    );
  });

  it('refuses a seeded id that is not a UUID, naming the entry', () => {
    const fake = createFake({ spec });
    expect(() =>
      fake.createAccount({ contacts: [{ id: 'ada', email: 'a@example.com' }] }),
    ).toThrow(/setup\.contacts\[0\]: id must be a UUID/);
    expect(() =>
      fake.createAccount({ segments: [{ id: 42, name: 'A' }] }),
    ).toThrow(/setup\.segments\[0\]: id must be a UUID/);
    expect(
      fake
        .createAccount({ segments: [{ id: SEG_A, name: 'A' }] })
        .store.collection('/segments')
        .has(SEG_A),
    ).toBe(true);
  });

  it('leaves the spec-validated fake free of response violations', async () => {
    const { call, fake, importCsv, account } = setup({
      contactProperties: [{ key: 'seats', type: 'number' }],
      segments: [{ id: SEG_A, name: 'A' }],
      topics: [{ id: TOPIC, name: 'News' }],
      suppressions: [{ email: 's@example.com' }],
    });
    const { body } = await call('POST', '/contacts', {
      email: 'a@example.com',
      properties: { seats: 1 },
      segments: [{ id: SEG_A }],
    });
    await importCsv('email\nb@example.com\n');
    account.clock.advance(20_000);
    for (const url of [
      '/contacts',
      `/contacts/${body.id}`,
      `/contacts/${body.id}/segments`,
      `/contacts/${body.id}/topics`,
      `/segments/${SEG_A}/contacts`,
      '/segments/metrics?dimensions=segment',
      '/contacts/imports',
      '/contact-properties',
      '/suppressions',
      '/suppressions/s@example.com',
    ]) {
      expect((await call('GET', url)).status, url).toBe(200);
    }
    expect(fake.violations).toEqual([]);
  });
});
