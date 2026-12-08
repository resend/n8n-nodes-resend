import { describe, expect, it } from 'vitest';
import { createFake } from '../../e2e/fake/engine.mjs';
import { loadSpec } from '../../e2e/spec/load.mjs';

const { spec } = loadSpec();

const START = Date.parse('2026-01-15T10:00:00.000Z');
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const at = (ms) => new Date(START + ms).toISOString();
const MISSING = '00000000-0000-4000-8000-000000000000';
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const SUPPORT = 'support@example.com';
const INBOX = `/inboxes/${encodeURIComponent(SUPPORT)}`;
const T_INVOICE = 'a1000000-0000-4000-8000-000000000001';
const T_SENT = 'a1000000-0000-4000-8000-000000000002';
const T_SPAM = 'a1000000-0000-4000-8000-000000000003';
const E_ASK = 'e1000000-0000-4000-8000-000000000001';
const E_ANSWER = 'e1000000-0000-4000-8000-000000000002';
const E_ASK_AGAIN = 'e1000000-0000-4000-8000-000000000003';
const E_SENT = 'e1000000-0000-4000-8000-000000000004';

/**
 * An invoice conversation (asked, answered, asked again with a
 * Reply-To and an attachment), a thread the inbox started, and spam.
 */
const THREADS = [
  {
    id: T_INVOICE,
    inbox: SUPPORT,
    subject: 'Invoice 1041',
    emails: [
      {
        id: E_ASK,
        from: 'Ada Lovelace <ada@example.org>',
        text: 'Where is my invoice for the zebra order?',
      },
      {
        id: E_ANSWER,
        direction: 'outbound',
        to: ['ada@example.org'],
        text: 'It is on its way.',
      },
      {
        id: E_ASK_AGAIN,
        from: 'Ada Lovelace <ada@example.org>',
        reply_to: ['billing@example.org'],
        html: '<p>Still no <b>late fee</b> notice?</p>',
        attachments: [{ filename: 'order.pdf', size: 2048 }],
      },
    ],
  },
  {
    id: T_SENT,
    inbox: SUPPORT,
    subject: 'Welcome aboard',
    emails: [
      {
        id: E_SENT,
        direction: 'outbound',
        to: ['delivered@resend.dev'],
        text: 'Welcome, zebra fans.',
      },
    ],
  },
  {
    id: T_SPAM,
    inbox: SUPPORT,
    subject: 'You won',
    folder: 'spam',
    emails: [{ from: 'prize@example.net', text: 'Claim your zebra.' }],
  },
];

function setup(accountSetup = { threads: THREADS }) {
  const fake = createFake({ spec });
  const account = fake.createAccount(accountSetup);
  fake.registerKey('re_full_0001', { account });
  fake.registerKey('re_send_0001', { account, scope: 'sending' });
  const call = (method, url, body, { key = 're_full_0001', headers } = {}) =>
    fake.handle({
      method,
      url,
      headers: {
        authorization: `Bearer ${key}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : Buffer.from(JSON.stringify(body)),
    });
  const ok = async (method, url, body, options) => {
    const res = await call(method, url, body, options);
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    return res.body;
  };
  const violations = () => fake.records.flatMap((r) => r.violations);
  return { fake, account, call, ok, violations };
}

const expectError = (res, status, message, name) => {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body).toEqual({
    statusCode: status,
    name: name ?? expect.any(String),
    message: expect.any(String),
  });
  if (message) expect(res.body.message).toMatch(message);
};

const ids = (list) => list.data.map((item) => item.id);

describe('inboxes', () => {
  it('creates an inbox that GET finds by id and by address', async () => {
    const { ok, account, violations } = setup({});
    const created = await ok('POST', '/inboxes', {
      email_address: SUPPORT,
      forwarding: true,
      from_name: 'Ada from Support',
    });
    expect(created).toEqual({ object: 'inbox', id: expect.any(String) });
    expect(created.id).toMatch(UUID);
    const domain = [...account.store.collection('/domains').values()][0];
    const inbox = {
      object: 'inbox',
      id: created.id,
      name: SUPPORT,
      email_address: SUPPORT,
      domain_id: domain.id,
      receiving_address: expect.stringMatching(/@/),
      from_name: 'Ada from Support',
      unread: 0,
      drafts: 0,
      last_received: null,
      created_at: at(0),
      updated_at: at(0),
    };
    expect(await ok('GET', `/inboxes/${created.id}`)).toEqual(inbox);
    expect(await ok('GET', INBOX)).toEqual(inbox);
    expect(violations()).toEqual([]);
  });

  it('wants a domain that can take the inbox, and a free address', async () => {
    const { call } = setup({});
    // example.com sends but doesn't receive: only forwarding works there.
    expectError(
      await call('POST', '/inboxes', { email_address: SUPPORT }),
      422,
      /receiving/,
    );
    expectError(
      await call('POST', '/inboxes', {
        email_address: 'a@elsewhere.org',
        forwarding: true,
      }),
      422,
      /elsewhere\.org/,
    );
    for (const email_address of [
      '.a@example.com',
      'a..b@example.com',
      'a b@example.com',
    ]) {
      expectError(
        await call('POST', '/inboxes', { email_address, forwarding: true }),
        422,
      );
    }
    expectError(
      await call('POST', '/inboxes', {
        email_address: SUPPORT,
        forwarding: true,
        from_name: 'Ada <ada@example.com>',
      }),
      422,
      /from_name/,
    );
    await call('POST', '/inboxes', {
      email_address: SUPPORT,
      forwarding: true,
    });
    expectError(
      await call('POST', '/inboxes', {
        email_address: 'Support@Example.com',
        forwarding: true,
      }),
      409,
      /in use/,
    );
  });

  it('takes an inbox without forwarding on a receiving domain', async () => {
    const { ok } = setup({
      domains: [
        {
          name: 'example.com',
          capabilities: { sending: 'enabled', receiving: 'enabled' },
        },
      ],
    });
    const { id } = await ok('POST', '/inboxes', { email_address: SUPPORT });
    expect((await ok('GET', `/inboxes/${id}`)).receiving_address).toBeNull();
  });

  it('updates, lists newest first, pages by inbox id and deletes', async () => {
    const { ok, call, account } = setup({});
    const first = await ok('POST', '/inboxes', {
      email_address: SUPPORT,
      forwarding: true,
      from_name: 'Support',
    });
    const second = await ok('POST', '/inboxes', {
      email_address: 'sales@example.com',
      forwarding: true,
    });
    account.clock.advance(MINUTE);
    expect(
      await ok('PATCH', INBOX, { name: 'Help desk', from_name: '' }),
    ).toEqual({ object: 'inbox', id: first.id });
    expect(await ok('GET', INBOX)).toMatchObject({
      name: 'Help desk',
      from_name: null,
      updated_at: at(MINUTE),
    });
    expectError(await call('PATCH', INBOX, { name: '   ' }), 422, /name/);

    const list = await ok('GET', '/inboxes');
    expect(ids(list)).toEqual([second.id, first.id]);
    expect(list.data[1]).toEqual({
      id: first.id,
      name: 'Help desk',
      email_address: SUPPORT,
      from_name: null,
      unread: 0,
      last_received: null,
      created_at: at(0),
      updated_at: at(MINUTE),
    });
    const page = await ok('GET', '/inboxes?limit=1');
    expect([ids(page), page.has_more]).toEqual([[second.id], true]);
    const next = await ok('GET', `/inboxes?limit=1&after=${second.id}`);
    expect([ids(next), next.has_more]).toEqual([[first.id], false]);
    expectError(await call('GET', '/inboxes?after=nope'), 422);
    expectError(await call('GET', `/inboxes?after=${MISSING}`), 404, /cursor/);

    expect(await ok('DELETE', INBOX)).toEqual({
      object: 'inbox',
      id: first.id,
      deleted: true,
    });
    expectError(await call('GET', INBOX), 404, /^Inbox not found\.$/);
    expectError(await call('DELETE', INBOX), 404);
  });

  it('counts unread threads, drafts and the newest received email', async () => {
    const { ok } = setup();
    expect(await ok('GET', INBOX)).toMatchObject({
      unread: 1,
      drafts: 0,
      // E_ASK_AGAIN, the newest inbound email of a thread in Inbox.
      last_received: at(-3 * SECOND),
    });
  });

  it('normalizes inbox addresses on create and seed, including duplicate checks', async () => {
    const { ok, call } = setup({});
    const created = await ok('POST', '/inboxes', {
      email_address: '  Support@Example.COM  ',
      forwarding: true,
    });
    expect(await ok('GET', `/inboxes/${created.id}`)).toMatchObject({
      name: SUPPORT,
      email_address: SUPPORT,
    });
    expectError(
      await call('POST', '/inboxes', {
        email_address: ' SUPPORT@example.com ',
        forwarding: true,
      }),
      409,
      /support@example\.com/,
    );
    const seeded = setup({
      threads: [
        {
          inbox: '  Sales@Example.COM  ',
          emails: [{ text: 'Hello' }],
        },
      ],
    });
    expect(
      await seeded.ok('GET', '/inboxes/sales%40example.com'),
    ).toMatchObject({
      name: 'sales@example.com',
      email_address: 'sales@example.com',
    });
  });

  it('rejects control characters in from_name on create and update', async () => {
    const { ok, call } = setup({});
    const badNames = [
      'Ada\tSupport',
      'Ada\0Support',
      'Ada\x1fSupport',
      'Ada\x7fSupport',
    ];
    for (const bad of badNames) {
      expectError(
        await call('POST', '/inboxes', {
          email_address: SUPPORT,
          forwarding: true,
          from_name: bad,
        }),
        422,
        /from_name.*control characters/,
      );
    }
    await ok('POST', '/inboxes', {
      email_address: SUPPORT,
      forwarding: true,
    });
    for (const bad of badNames) {
      expectError(
        await call('PATCH', INBOX, { from_name: bad }),
        422,
        /from_name.*control characters/,
      );
    }
  });
});

describe('inbox agent', () => {
  it('starts empty, then keeps what PATCH sets, trimmed; null clears', async () => {
    const { ok, call, violations } = setup();
    expect(await ok('GET', `${INBOX}/agent`)).toEqual({
      object: 'inbox_agent',
      instructions: null,
      tone: null,
      actions: [],
    });
    const updated = await ok('PATCH', `${INBOX}/agent`, {
      instructions: '  Answer refunds. Never reply to spam.  ',
      tone: 'expanded_casual',
      actions: ['add_labels', 'draft_reply'],
    });
    expect(updated).toEqual({ object: 'inbox_agent', id: expect.any(String) });
    expect(updated.id).toMatch(UUID);
    expect(await ok('GET', `${INBOX}/agent`)).toEqual({
      object: 'inbox_agent',
      instructions: 'Answer refunds. Never reply to spam.',
      tone: 'expanded_casual',
      actions: ['add_labels', 'draft_reply'],
    });
    const again = await ok('PATCH', `${INBOX}/agent`, {
      instructions: null,
      tone: null,
      actions: [],
    });
    expect(again.id).toBe(updated.id);
    expect(await ok('GET', `${INBOX}/agent`)).toEqual({
      object: 'inbox_agent',
      instructions: null,
      tone: null,
      actions: [],
    });
    expectError(
      await call('PATCH', `${INBOX}/agent`, { instructions: '   ' }),
      422,
      /instructions/,
    );
    expect(violations()).toEqual([]);
  });
});

describe('inbox setup', () => {
  it('rejects threads it cannot seed', () => {
    const fake = createFake({ spec });
    const thread = (fields, email = {}) => ({
      threads: [{ inbox: SUPPORT, emails: [email], ...fields }],
    });
    for (const [bad, problem] of [
      [thread({ colour: 'red' }), /threads\[0\]: unknown key "colour"/],
      [thread({}, { colour: 'red' }), /emails\[0\]: unknown key "colour"/],
      [thread({ emails: [] }), /one email or more/],
      [thread({ inbox: 'a@elsewhere.org' }), /no domain/],
      [thread({ folder: 'drafts' }), /folder/],
      [thread({ folder: 'sent' }), /"sent" holds only outbound/],
      [
        thread({ folder: 'inbox' }, { direction: 'outbound' }),
        /"inbox" holds a received email/,
      ],
      [thread({}, { bcc: ['x@example.org'] }), /no bcc/],
      [thread({}, { received_at: 'soon' }), /received_at/],
      [{ threads: {} }, /setup.threads must be an array/],
    ]) {
      expect(() => fake.createAccount(bad)).toThrow(problem);
    }
  });
});

describe('inbox labels', () => {
  it('creates, lists oldest first, renames, recolors and deletes labels', async () => {
    const { ok, call, account, violations } = setup();
    const urgent = await ok('POST', `${INBOX}/labels`, {
      name: 'Urgent',
      color: '#e5484d',
    });
    expect(urgent).toEqual({ object: 'inbox_label', id: expect.any(String) });
    account.clock.advance(SECOND);
    const later = await ok('POST', `${INBOX}/labels`, { name: 'Later' });
    expectError(
      await call('POST', `${INBOX}/labels`, { name: 'URGENT' }),
      422,
      /Urgent|URGENT/,
    );
    const list = await ok('GET', `${INBOX}/labels`);
    expect(list).toEqual({
      object: 'list',
      data: [
        {
          id: urgent.id,
          name: 'Urgent',
          color: '#E5484D',
          created_at: at(0),
        },
        {
          id: later.id,
          name: 'Later',
          color: expect.stringMatching(/^#[0-9A-F]{6}$/),
          created_at: at(SECOND),
        },
      ],
    });
    expect(
      await ok('PATCH', `${INBOX}/labels/${later.id}`, {
        name: 'Someday',
        color: '#46a758',
      }),
    ).toEqual({ object: 'inbox_label', id: later.id });
    expectError(
      await call('PATCH', `${INBOX}/labels/${later.id}`, { name: 'urgent' }),
      422,
    );
    // No body at all, a JSON null or an empty string: a 422 as on the
    // routes that need a body, not a crash or a 200.
    for (const body of [undefined, null, '']) {
      expectError(
        await call('PATCH', `${INBOX}/labels/${later.id}`, body),
        422,
        /^request body is required$/,
      );
    }
    await ok('PUT', `${INBOX}/threads/${T_INVOICE}/labels`, {
      labels: [urgent.id, later.id],
    });
    expect(await ok('DELETE', `${INBOX}/labels/${later.id}`)).toEqual({
      object: 'inbox_label',
      id: later.id,
      deleted: true,
    });
    // Gone from the list and from every thread.
    expect(ids(await ok('GET', `${INBOX}/labels`))).toEqual([urgent.id]);
    const thread = await ok('GET', `${INBOX}/threads/${T_INVOICE}`);
    expect(thread.labels).toEqual([
      { id: urgent.id, name: 'Urgent', color: '#E5484D' },
    ]);
    expectError(
      await call('DELETE', `${INBOX}/labels/${later.id}`),
      404,
      new RegExp(later.id),
    );
    expect(violations()).toEqual([]);
  });

  it('trims label names before duplicate checks and rejects whitespace-only names', async () => {
    const { ok, call } = setup();
    await ok('POST', `${INBOX}/labels`, { name: '  Urgent  ' });
    const second = await ok('POST', `${INBOX}/labels`, { name: 'Billing' });
    expect(
      (await ok('GET', `${INBOX}/labels`)).data.map((l) => l.name),
    ).toEqual(['Urgent', 'Billing']);
    expectError(
      await call('POST', `${INBOX}/labels`, { name: '  urgent  ' }),
      422,
      /urgent/,
    );
    expectError(
      await call('POST', `${INBOX}/labels`, { name: '   \t ' }),
      422,
      /after trimming/,
    );
    await ok('PATCH', `${INBOX}/labels/${second.id}`, { name: '  Invoices  ' });
    expect(
      (await ok('GET', `${INBOX}/labels`)).data.map((l) => l.name),
    ).toEqual(['Urgent', 'Invoices']);
    expectError(
      await call('PATCH', `${INBOX}/labels/${second.id}`, {
        name: '  URGENT  ',
      }),
      422,
      /URGENT/,
    );
    expectError(
      await call('PATCH', `${INBOX}/labels/${second.id}`, { name: '   ' }),
      422,
      /after trimming/,
    );
  });
});

describe('inbox threads', () => {
  it('seeds threads and lists the Inbox folder, most recently active first', async () => {
    const { ok, violations } = setup();
    const list = await ok('GET', `${INBOX}/threads`);
    expect(list).toEqual({
      object: 'list',
      has_more: false,
      data: [
        {
          id: T_INVOICE,
          subject: 'Invoice 1041',
          from: 'Ada Lovelace <ada@example.org>',
          to: [SUPPORT],
          cc: [],
          bcc: [],
          labels: [],
          email_count: 3,
          has_attachment: true,
          has_draft: false,
          read: false,
          received_at: at(-3 * SECOND),
          folder: 'inbox',
        },
      ],
    });
    // The thread the inbox started is in Sent, the spam in Spam.
    const all = await ok('GET', `${INBOX}/threads?folders=inbox,sent,spam`);
    expect(ids(all)).toEqual([T_SPAM, T_SENT, T_INVOICE]);
    expect(all.data.map((t) => t.folder)).toEqual(['spam', 'sent', 'inbox']);
    const page = await ok(
      'GET',
      `${INBOX}/threads?folders=inbox,sent,spam&limit=1&after=${T_SPAM}`,
    );
    expect([ids(page), page.has_more]).toEqual([[T_SENT], true]);
    // A thread is in each folder one of its emails is in: in Inbox with an
    // email the inbox sent, it is in Sent too.
    expect(ids(await ok('GET', `${INBOX}/threads?folders=sent`))).toEqual([
      T_SENT,
      T_INVOICE,
    ]);
    expect(
      ids(await ok('GET', `${INBOX}/threads?folders=sent&read=true`)),
    ).toEqual([T_SENT]);
    expect(violations()).toEqual([]);
  });

  it('refuses cursors that are not threads of the results', async () => {
    const { call } = setup();
    expectError(await call('GET', `${INBOX}/threads?after=2026-01-01`), 422);
    expectError(
      await call('GET', `${INBOX}/threads?after=${T_SENT}`),
      404,
      /cursor/,
    );
    expectError(
      await call('GET', '/inboxes/nobody%40example.com/threads'),
      404,
      /^Inbox not found\.$/,
    );
  });

  it('searches every word, phrases and exclusions within one email', async () => {
    const { ok } = setup();
    const search = async (query) =>
      ok('GET', `${INBOX}/threads/search?${query}`);
    const hit = await search('query=zebra&folders=inbox,sent,spam');
    expect(ids(hit)).toEqual([T_SPAM, T_SENT, T_INVOICE]);
    // The newest matching email of each thread.
    expect(hit.data.map((t) => t.matched_email_id)).toEqual([
      expect.stringMatching(UUID),
      E_SENT,
      E_ASK,
    ]);
    expect(ids(await search('query=zebra%20-fans&folders=inbox,sent'))).toEqual(
      [T_INVOICE],
    );
    expect(
      ids(await search(`query=${encodeURIComponent('"late fee"')}`)),
    ).toEqual([T_INVOICE]);
    expect(ids(await search('query=fee%20late'))).toEqual([T_INVOICE]);
    expect(ids(await search('query=late%20zebra'))).toEqual([]);
    expect(
      ids(await search(`query=${encodeURIComponent('-"late fee"')}`)),
    ).toEqual([T_INVOICE]);
    // The default folder is Inbox, and the sender and attachment names count.
    expect(ids(await search('query=order.pdf'))).toEqual([T_INVOICE]);
    const byPeople = await search(
      'from=ADA@example.org&has_attachment=true&start_date=2026-01-15',
    );
    expect(byPeople.data.map((t) => t.matched_email_id)).toEqual([E_ASK_AGAIN]);
    // The matching email must itself be in a folder searched: one the inbox
    // sent is in Sent, not Inbox.
    expect(
      ids(await search('to=ada@example.org&has_attachment=false')),
    ).toEqual([]);
    const sentToAda = await search(
      'to=ada@example.org&has_attachment=false&folders=sent',
    );
    expect(sentToAda.data.map((t) => [t.id, t.matched_email_id])).toEqual([
      [T_INVOICE, E_ANSWER],
    ]);
    // A person matches by any part of the address or name, in any case.
    expect(ids(await search('from=LOVELACE'))).toEqual([T_INVOICE]);
    expect(ids(await search('from=nobody,prize&folders=spam'))).toEqual([
      T_SPAM,
    ]);
    expect(ids(await search('end_date=2026-01-14'))).toEqual([]);
    // Without email filters, the newest email.
    expect((await search('')).data[0].matched_email_id).toBe(E_ASK_AGAIN);
  });

  it('fails a search as the docs list it', async () => {
    const { call } = setup();
    const search = (query) => call('GET', `${INBOX}/threads/search?${query}`);
    expectError(
      await search('start_date=not-a-date'),
      422,
      /^The `start_date` must be a valid ISO 8601 date\.$/,
    );
    expectError(
      await search('end_date=soon'),
      422,
      /^The `end_date` must be a valid ISO 8601 date\.$/,
    );
    expectError(
      await search('start_date=2026-02-01&end_date=2026-01-01'),
      422,
      /on or before/,
    );
    expectError(
      await search(`query=${Array(33).fill('w').join('%20')}`),
      422,
      /at most 32 words, but received 33/,
    );
    expectError(
      await search(`labels=${MISSING}`),
      404,
      new RegExp(`^Label "${MISSING}" not found\\.$`),
    );
  });

  it('gets, marks read or unread, moves and trashes a thread', async () => {
    const { ok, call, violations } = setup();
    const url = `${INBOX}/threads/${T_INVOICE}`;
    expect(await ok('GET', url)).toEqual({
      object: 'inbox_thread',
      id: T_INVOICE,
      subject: 'Invoice 1041',
      folder: 'inbox',
      labels: [],
      read: false,
    });
    expect(await ok('PATCH', url, { read: true, folder: 'archive' })).toEqual({
      object: 'inbox_thread',
      id: T_INVOICE,
      subject: 'Invoice 1041',
      folder: 'archive',
      labels: [],
      read: true,
    });
    const emails = await ok('GET', `${url}/emails`);
    expect(emails.data.every((email) => email.read)).toBe(true);
    expect(ids(await ok('GET', `${INBOX}/threads`))).toEqual([]);
    expect(
      ids(await ok('GET', `${INBOX}/threads?folders=archive&read=true`)),
    ).toEqual([T_INVOICE]);
    await ok('PATCH', url, { read: false });
    expect((await ok('GET', url)).read).toBe(false);
    expect(await ok('DELETE', url)).toEqual({
      object: 'inbox_thread',
      id: T_INVOICE,
      deleted: true,
    });
    expect((await ok('GET', url)).folder).toBe('trash');
    expect((await ok('DELETE', url)).deleted).toBe(false);
    await ok('PATCH', url, { folder: 'inbox' });
    expect((await ok('GET', url)).folder).toBe('inbox');
    // Back from Archive, a thread of sent emails only goes to Sent, which
    // is assigned, not set.
    const sentUrl = `${INBOX}/threads/${T_SENT}`;
    await ok('PATCH', sentUrl, { folder: 'archive' });
    expect((await ok('PATCH', sentUrl, { folder: 'inbox' })).folder).toBe(
      'sent',
    );
    expectError(
      await call('GET', `${INBOX}/threads/${MISSING}`),
      404,
      /Thread/,
    );
    expect(violations()).toEqual([]);
  });

  it('adds, sets and removes thread labels, all or nothing', async () => {
    const { ok, call } = setup();
    const a = await ok('POST', `${INBOX}/labels`, {
      name: 'A',
      color: '#000001',
    });
    const b = await ok('POST', `${INBOX}/labels`, {
      name: 'B',
      color: '#000002',
    });
    const url = `${INBOX}/threads/${T_INVOICE}/labels`;
    const view = (label, name, color) => ({ id: label.id, name, color });
    expect(await ok('POST', url, { labels: [a.id] })).toEqual({
      object: 'list',
      data: [view(a, 'A', '#000001')],
    });
    expectError(
      await call('POST', url, { labels: [b.id, MISSING] }),
      404,
      new RegExp(MISSING),
    );
    expect((await ok('GET', `${INBOX}/threads/${T_INVOICE}`)).labels).toEqual([
      view(a, 'A', '#000001'),
    ]);
    expect(ids(await ok('POST', url, { labels: [b.id, a.id] }))).toEqual([
      a.id,
      b.id,
    ]);
    // A label filter widens the folders to Inbox, Archive and Sent.
    expect(ids(await ok('GET', `${INBOX}/threads?labels=${b.id}`))).toEqual([
      T_INVOICE,
    ]);
    expect(ids(await ok('PUT', url, { labels: [b.id] }))).toEqual([b.id]);
    expect(await ok('DELETE', `${url}/${b.id}`)).toEqual({
      object: 'list',
      data: [],
    });
    expect(ids(await ok('PUT', url, { labels: [] }))).toEqual([]);
    expectError(await call('DELETE', `${url}/${MISSING}`), 404);
  });

  it('lists a thread’s emails oldest first and gets one', async () => {
    const { ok, call, violations } = setup();
    const url = `${INBOX}/threads/${T_INVOICE}/emails`;
    const list = await ok('GET', url);
    expect(ids(list)).toEqual([E_ASK, E_ANSWER, E_ASK_AGAIN]);
    expect(await ok('GET', `${url}/${E_ASK_AGAIN}`)).toEqual({
      id: E_ASK_AGAIN,
      direction: 'inbound',
      from: 'Ada Lovelace <ada@example.org>',
      to: [SUPPORT],
      cc: [],
      bcc: [],
      reply_to: ['billing@example.org'],
      subject: 'Invoice 1041',
      message_id: expect.stringMatching(/^<.+@.+>$/),
      html: '<p>Still no <b>late fee</b> notice?</p>',
      text: null,
      attachments: [
        { id: expect.any(String), filename: 'order.pdf', size: 2048 },
      ],
      read: false,
      received_at: at(-3 * SECOND),
    });
    expect((await ok('GET', `${url}/${E_ANSWER}`)).from).toBe(SUPPORT);
    const page = await ok('GET', `${url}?limit=1&after=${E_ASK}`);
    expect([ids(page), page.has_more]).toEqual([[E_ANSWER], true]);
    expectError(await call('GET', `${url}/${MISSING}`), 404, /Email/);
    expect(violations()).toEqual([]);
  });
});

describe('replies and forwards', () => {
  it('replies to the Reply-To, adds the email to the thread and sends it', async () => {
    const { ok, call, account, violations } = setup();
    account.clock.advance(MINUTE);
    const url = `${INBOX}/threads/${T_INVOICE}/emails`;
    const sent = await ok(
      'POST',
      `${url}/${E_ASK_AGAIN}/reply`,
      { text: 'Attached again.' },
      { headers: { 'idempotency-key': 'reply-1' } },
    );
    expect(sent).toEqual({ id: expect.stringMatching(UUID) });
    expect(await ok('GET', `${url}/${sent.id}`)).toMatchObject({
      direction: 'outbound',
      from: SUPPORT,
      to: ['billing@example.org'],
      subject: 'Re: Invoice 1041',
      text: 'Attached again.',
      read: true,
      received_at: at(MINUTE),
    });
    // In the outbox: sent, delivered, and counted in usage.
    expect(account.outbox.map((e) => e.id)).toEqual([sent.id]);
    expect(account.events.map((e) => e.type)).toEqual([
      'email.sent',
      'email.delivered',
    ]);
    const usage = await ok('GET', '/usage');
    expect(usage.emails.daily.sent).toBe(1);
    // The same key replays the first reply.
    const replay = await call(
      'POST',
      `${url}/${E_ASK_AGAIN}/reply`,
      { text: 'Attached again.' },
      { headers: { 'idempotency-key': 'reply-1' } },
    );
    expect(replay.body).toEqual(sent);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    // To the sender without a Reply-To, to the recipients of one's own.
    const toSender = await ok('POST', `${url}/${E_ASK}/reply`, {
      html: '<p>Hi</p>',
      subject: 'About your zebra',
    });
    expect(await ok('GET', `${url}/${toSender.id}`)).toMatchObject({
      to: ['Ada Lovelace <ada@example.org>'],
      subject: 'About your zebra',
    });
    const toOwn = await ok('POST', `${url}/${E_ANSWER}/reply`, { text: 'PS' });
    expect((await ok('GET', `${url}/${toOwn.id}`)).to).toEqual([
      'ada@example.org',
    ]);
    const thread = (await ok('GET', `${INBOX}/threads`)).data[0];
    expect(thread).toMatchObject({ email_count: 6, folder: 'inbox' });
    expectError(
      await call('POST', `${url}/${E_ASK}/reply`, {
        text: 'x',
        headers: { 'In-Reply-To': '<x@y>' },
      }),
      422,
      /In-Reply-To/,
    );
    expectError(
      await call('POST', `${url}/${MISSING}/reply`, { text: 'x' }),
      404,
    );
    expect(violations()).toEqual([]);
  });

  it('replies to all on the original message, each address once', async () => {
    const OWN = 'e1000000-0000-4000-8000-000000000010';
    const OWN_TO_US = 'e1000000-0000-4000-8000-000000000011';
    const LOOP = 'e1000000-0000-4000-8000-000000000012';
    const { ok, call } = setup({
      threads: [
        {
          id: T_INVOICE,
          inbox: SUPPORT,
          subject: 'Team',
          emails: [
            {
              id: E_ASK,
              from: 'ada@example.org',
              to: [SUPPORT, 'bob@example.org'],
              cc: ['cy@example.org'],
              text: 'Hi all',
            },
            // Sent by the inbox, with a Reply-To elsewhere, or its own.
            {
              id: OWN,
              direction: 'outbound',
              to: ['bob@example.org'],
              cc: ['cy@example.org'],
              reply_to: ['ops@example.org'],
              text: 'Ask ops',
            },
            {
              id: OWN_TO_US,
              direction: 'outbound',
              to: ['bob@example.org'],
              reply_to: [SUPPORT],
              text: 'Ask us',
            },
            // A Reply-To of the inbox alone leaves no one to reply to.
            { id: LOOP, from: 'dee@example.org', reply_to: [SUPPORT] },
          ],
        },
      ],
    });
    const url = `${INBOX}/threads/${T_INVOICE}/emails`;
    const reply = async (emailId, body) => {
      const sent = await ok('POST', `${url}/${emailId}/reply`, {
        text: 'Hi',
        ...body,
      });
      const { to, cc } = await ok('GET', `${url}/${sent.id}`);
      return { to, cc };
    };
    // The cc sent first, then the others on the email who aren't in yet;
    // never the inbox or the reply's `to`.
    expect(
      await reply(E_ASK, {
        reply_all: true,
        cc: [
          'Cy <CY@example.org>',
          'SUPPORT@example.com',
          'ada@example.org',
          'dee@example.org',
        ],
      }),
    ).toEqual({
      to: ['ada@example.org'],
      cc: ['Cy <CY@example.org>', 'dee@example.org', 'bob@example.org'],
    });
    // Without reply_all, only the cc sent.
    expect(await reply(E_ASK, { cc: 'eve@example.org' })).toEqual({
      to: ['ada@example.org'],
      cc: ['eve@example.org'],
    });
    // An email the inbox sent: a reply goes to its `to`. With reply_all,
    // to its Reply-To unless that is the inbox, else to its `to`, and its
    // cc is copied.
    expect(await reply(OWN, {})).toEqual({ to: ['bob@example.org'], cc: [] });
    expect(await reply(OWN, { reply_all: true })).toEqual({
      to: ['ops@example.org'],
      cc: ['cy@example.org'],
    });
    expect(await reply(OWN_TO_US, { reply_all: true })).toEqual({
      to: ['bob@example.org'],
      cc: [],
    });
    expectError(
      await call('POST', `${url}/${LOOP}/reply`, { text: 'Hi' }),
      422,
      /recipient/,
    );
  });

  it('refuses an address that is not one, as POST /emails does', async () => {
    const { call, account } = setup();
    const url = `${INBOX}/threads/${T_INVOICE}/emails/${E_ASK}`;
    for (const [action, body, field] of [
      ['reply', { text: 'x', cc: 'not an address' }, 'cc'],
      ['reply', { text: 'x', bcc: ['ok@example.org', 'nope'] }, 'bcc'],
      ['forward', { to: 'not an address' }, 'to'],
      ['forward', { to: '' }, 'to'],
      ['forward', { to: 'ok@example.org', cc: ['nope'] }, 'cc'],
      ['forward', { to: 'ok@example.org', bcc: 'nope' }, 'bcc'],
    ]) {
      expectError(
        await call('POST', `${url}/${action}`, body),
        422,
        new RegExp(`^Invalid \`${field}\` field`),
        'validation_error',
      );
    }
    // `to` must name someone: an empty list breaks the spec's minItems.
    expectError(await call('POST', `${url}/forward`, { to: [] }), 422);
    expect(account.outbox).toEqual([]);
  });

  it('forwards an email with its attachments and a note', async () => {
    const { ok, call, violations } = setup();
    const url = `${INBOX}/threads/${T_INVOICE}/emails`;
    const { id } = await ok('POST', `${url}/${E_ASK_AGAIN}/forward`, {
      to: 'delivered@resend.dev',
      text: 'FYI',
    });
    const forward = await ok('GET', `${url}/${id}`);
    expect(forward).toMatchObject({
      direction: 'outbound',
      to: ['delivered@resend.dev'],
      subject: 'Fwd: Invoice 1041',
      attachments: [{ filename: 'order.pdf', size: 2048 }],
    });
    expect(forward.text).toMatch(/^FYI\n/);
    expect(forward.text).toContain('Still no late fee notice?');
    expectError(
      await call('POST', `${url}/${E_ASK}/forward`, { text: 'no one' }),
      422,
      /to/,
    );
    expect(violations()).toEqual([
      expect.objectContaining({ rule: 'required' }),
    ]);
  });

  it('keeps to the daily quota and the inbox domain', async () => {
    const url = `${INBOX}/threads/${T_INVOICE}/emails/${E_ASK}/reply`;
    const quota = setup({ threads: THREADS, quota: { daily: 0 } });
    expectError(
      await quota.call('POST', url, { text: 'x' }),
      429,
      undefined,
      'daily_quota_exceeded',
    );
    const unverified = setup({
      threads: THREADS,
      domains: [{ name: 'example.com', status: 'not_started' }],
    });
    expectError(
      await unverified.call('POST', url, { text: 'x' }),
      403,
      /not verified/,
    );
    expect(unverified.account.outbox).toEqual([]);
  });

  it('rejects replies with empty or whitespace-only content', async () => {
    const { ok, call, account } = setup();
    const url = `${INBOX}/threads/${T_INVOICE}/emails/${E_ASK}/reply`;
    for (const body of [
      { text: '' },
      { text: '   \n\t' },
      { html: '   ', text: '' },
    ]) {
      expectError(await call('POST', url, body), 422, /whitespace/);
    }
    expect(account.outbox).toEqual([]);
    const sent = await ok('POST', url, { html: '   ', text: 'ok' });
    expect(sent).toEqual({ id: expect.stringMatching(UUID) });
    expect(account.outbox).toHaveLength(1);
  });
});

describe('inbox drafts', () => {
  it('creates, gets, lists, updates and deletes a standalone draft', async () => {
    const { ok, call, account, violations } = setup();
    const created = await ok(
      'POST',
      `${INBOX}/drafts`,
      {
        to: ['delivered@resend.dev'],
        cc: ['delivered@resend.dev', 'bounced@resend.dev'],
        subject: 'Hello',
        text: 'first text',
      },
      { headers: { 'idempotency-key': 'draft-1' } },
    );
    expect(created).toEqual({ object: 'inbox_draft', id: expect.any(String) });
    const draft = {
      object: 'inbox_draft',
      id: created.id,
      type: 'standalone',
      to: ['delivered@resend.dev'],
      cc: ['delivered@resend.dev', 'bounced@resend.dev'],
      bcc: [],
      subject: 'Hello',
      html: null,
      text: 'first text',
      thread_id: null,
      reply_to_email_id: null,
      email_id: null,
      created_at: at(0),
      updated_at: at(0),
      attachments: [],
    };
    expect(await ok('GET', `${INBOX}/drafts/${created.id}`)).toEqual(draft);
    account.clock.advance(MINUTE);
    const second = await ok('POST', `${INBOX}/drafts`, {
      subject: 'Notes',
      attachments: [
        {
          filename: 'note.txt',
          content: Buffer.from('hello').toString('base64'),
          content_type: 'text/plain',
        },
      ],
    });
    const list = await ok('GET', `${INBOX}/drafts`);
    expect(ids(list)).toEqual([second.id, created.id]);
    expect(list.data[0]).toEqual({
      id: second.id,
      type: 'standalone',
      to: null,
      cc: [],
      bcc: [],
      subject: 'Notes',
      snippet: null,
      thread_id: null,
      reply_to_email_id: null,
      updated_at: at(MINUTE),
      attachments: [
        {
          id: expect.any(String),
          filename: 'note.txt',
          content_type: 'text/plain',
          size: 5,
        },
      ],
    });
    expect(list.data[1].snippet).toBe('first text');
    expect((await ok('GET', INBOX)).drafts).toBe(2);
    account.clock.advance(MINUTE);
    expect(
      await ok('PATCH', `${INBOX}/drafts/${created.id}`, {
        html: '<p>updated html</p>',
        cc: null,
      }),
    ).toEqual({ object: 'inbox_draft', id: created.id });
    expect(await ok('GET', `${INBOX}/drafts/${created.id}`)).toEqual({
      ...draft,
      html: '<p>updated html</p>',
      text: null,
      cc: [],
      updated_at: at(2 * MINUTE),
    });
    // Most recently updated first.
    expect(ids(await ok('GET', `${INBOX}/drafts`))).toEqual([
      created.id,
      second.id,
    ]);
    // A draft keeps something.
    expectError(
      await call('PATCH', `${INBOX}/drafts/${second.id}`, {
        subject: null,
        attachments: null,
      }),
      422,
      /non-empty/,
    );
    await ok('PATCH', `${INBOX}/drafts/${second.id}`, { attachments: [] });
    expect(
      (await ok('GET', `${INBOX}/drafts/${second.id}`)).attachments,
    ).toEqual([]);
    expect(await ok('DELETE', `${INBOX}/drafts/${second.id}`)).toEqual({
      object: 'inbox_draft',
      id: second.id,
      deleted: true,
    });
    expectError(await call('GET', `${INBOX}/drafts/${second.id}`), 404);
    expect(violations()).toEqual([]);
  });

  it('refuses a draft with nothing, half a reply, a bad address or too many recipients', async () => {
    const { call } = setup();
    expectError(await call('POST', `${INBOX}/drafts`, {}), 422);
    for (const [body, field] of [
      [{ to: 'not an address' }, 'to'],
      [{ subject: 'x', cc: ['ok@example.org', 'nope'] }, 'cc'],
      [{ subject: 'x', bcc: 'nope' }, 'bcc'],
    ]) {
      expectError(
        await call('POST', `${INBOX}/drafts`, body),
        422,
        new RegExp(`^Invalid \`${field}\` field`),
      );
    }
    const draft = await call('POST', `${INBOX}/drafts`, { subject: 'x' });
    expectError(
      await call('PATCH', `${INBOX}/drafts/${draft.body.id}`, { to: ['nope'] }),
      422,
      /^Invalid `to` field/,
    );
    expectError(
      await call('POST', `${INBOX}/drafts`, { thread_id: T_INVOICE }),
      422,
      /reply_to_email_id/,
    );
    const many = Array.from({ length: 51 }, (_, i) => `r${i}@example.org`);
    expectError(
      await call('POST', `${INBOX}/drafts`, {
        to: many.slice(0, 50),
        cc: many[50],
      }),
      422,
      /50/,
    );
    expectError(
      await call('POST', `${INBOX}/drafts`, {
        subject: 'x',
        attachments: [{ filename: 'a.txt' }],
      }),
      422,
      /content|path/,
    );
    expectError(
      await call('POST', `${INBOX}/drafts`, {
        thread_id: T_INVOICE,
        reply_to_email_id: MISSING,
      }),
      404,
    );
  });

  it('sends a standalone draft into a new Sent thread, once', async () => {
    const { ok, call, account } = setup({});
    await ok('POST', '/inboxes', { email_address: SUPPORT, forwarding: true });
    const incomplete = await ok('POST', `${INBOX}/drafts`, {
      to: 'delivered@resend.dev',
      text: 'no subject',
    });
    expectError(
      await call('POST', `${INBOX}/drafts/${incomplete.id}/send`),
      422,
      /subject/,
    );
    const noTo = await ok('POST', `${INBOX}/drafts`, {
      subject: 'x',
      text: 'y',
    });
    expectError(
      await call('POST', `${INBOX}/drafts/${noTo.id}/send`),
      422,
      /to/,
    );
    const { id } = await ok('POST', `${INBOX}/drafts`, {
      to: 'delivered@resend.dev',
      subject: 'Zebra news',
      text: 'The zebra is out.',
    });
    const sent = await ok('POST', `${INBOX}/drafts/${id}/send`, {
      headers: { 'X-E2E-Run': 'r1' },
    });
    expect(sent).toEqual({ id: expect.stringMatching(UUID) });
    expect(account.outbox).toEqual([
      expect.objectContaining({
        id: sent.id,
        from: SUPPORT,
        subject: 'Zebra news',
        headers: { 'X-E2E-Run': 'r1' },
      }),
    ]);
    const [thread] = (await ok('GET', `${INBOX}/threads?folders=sent`)).data;
    expect(thread).toMatchObject({ subject: 'Zebra news', email_count: 1 });
    const found = await ok(
      'GET',
      `${INBOX}/threads/search?query=zebra&folders=sent`,
    );
    expect(found.data.map((t) => t.matched_email_id)).toEqual([sent.id]);
    // The draft stays, sent: it is gone from the list and can't change.
    expect((await ok('GET', `${INBOX}/drafts/${id}`)).email_id).toBe(sent.id);
    expect(ids(await ok('GET', `${INBOX}/drafts`))).not.toContain(id);
    for (const [method, path, body] of [
      ['POST', `${INBOX}/drafts/${id}/send`, undefined],
      ['PATCH', `${INBOX}/drafts/${id}`, { subject: 'late' }],
      ['DELETE', `${INBOX}/drafts/${id}`, undefined],
    ]) {
      expectError(await call(method, path, body), 409);
    }
  });

  it('keeps one reply draft per email, then sends it into the thread', async () => {
    const { ok, call, account } = setup();
    const fields = { thread_id: T_INVOICE, reply_to_email_id: E_ASK_AGAIN };
    const res = await call('POST', `${INBOX}/drafts`, {
      ...fields,
      text: 'Draft reply',
    });
    expect(res.status).toBe(201);
    const created = res.body;
    const draft = await ok('GET', `${INBOX}/drafts/${created.id}`);
    expect(draft).toMatchObject({
      type: 'reply',
      to: ['billing@example.org'],
      subject: '',
      thread_id: T_INVOICE,
      reply_to_email_id: E_ASK_AGAIN,
    });
    // The email's draft already: a 200 that changes only its attachments.
    const again = await call('POST', `${INBOX}/drafts`, {
      ...fields,
      text: 'ignored',
      attachments: [{ filename: 'x.txt', path: 'https://example.org/x.txt' }],
    });
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ object: 'inbox_draft', id: created.id });
    const kept = await ok('GET', `${INBOX}/drafts/${created.id}`);
    expect(kept.text).toBe('Draft reply');
    expect(kept.attachments.map((a) => a.filename)).toEqual(['x.txt']);
    const search = await ok('GET', `${INBOX}/threads/search?query=invoice`);
    expect(search.data[0].has_draft).toBe(true);
    const sent = await ok('POST', `${INBOX}/drafts/${created.id}/send`);
    const emails = await ok('GET', `${INBOX}/threads/${T_INVOICE}/emails`);
    expect(emails.data.at(-1)).toMatchObject({
      id: sent.id,
      subject: 'Re: Invoice 1041',
      to: ['billing@example.org'],
    });
    expect(account.outbox.map((e) => e.id)).toEqual([sent.id]);
    const thread = await ok('GET', `${INBOX}/threads/search?query=invoice`);
    expect(thread.data[0].has_draft).toBe(false);
  });

  it('addresses a reply draft without `to` as a reply without reply_all', async () => {
    const OWN = 'e1000000-0000-4000-8000-000000000010';
    const { ok } = setup({
      threads: [
        {
          id: T_INVOICE,
          inbox: SUPPORT,
          subject: 'Invoice 1041',
          emails: [
            { id: E_ASK, from: 'Ada Lovelace <ada@example.org>', text: 'Hi' },
            {
              id: E_ASK_AGAIN,
              from: 'ada@example.org',
              reply_to: ['billing@example.org'],
              text: 'Hi again',
            },
            // Sent by the inbox, with a Reply-To elsewhere.
            {
              id: OWN,
              direction: 'outbound',
              to: ['bob@example.org'],
              reply_to: ['ops@example.org'],
              text: 'Ask ops',
            },
          ],
        },
      ],
    });
    const draftTo = async (emailId, extra = {}) => {
      const { id } = await ok('POST', `${INBOX}/drafts`, {
        thread_id: T_INVOICE,
        reply_to_email_id: emailId,
        text: 'Draft',
        ...extra,
      });
      return (await ok('GET', `${INBOX}/drafts/${id}`)).to;
    };
    // The sender, its Reply-To when set, and for an email the inbox sent,
    // its `to`, never its Reply-To (the spec).
    expect(await draftTo(E_ASK)).toEqual(['Ada Lovelace <ada@example.org>']);
    expect(await draftTo(E_ASK_AGAIN)).toEqual(['billing@example.org']);
    expect(await draftTo(OWN)).toEqual(['bob@example.org']);
  });

  it('leaves a reply draft sent `to: []` without recipients', async () => {
    const { ok } = setup();
    const { id } = await ok('POST', `${INBOX}/drafts`, {
      thread_id: T_INVOICE,
      reply_to_email_id: E_ANSWER,
      to: [],
      text: 'Draft',
    });
    expect((await ok('GET', `${INBOX}/drafts/${id}`)).to).toEqual([]);
  });

  it('defaults reply draft subject and missing body to empty strings and falls back to Re: on send', async () => {
    const { ok, call } = setup();
    // (a) Reply draft with no html/text defaults subject and text to '',
    // keeps html null, and stays unsendable until a body is added.
    const emptyBody = await ok('POST', `${INBOX}/drafts`, {
      thread_id: T_INVOICE,
      reply_to_email_id: E_ASK,
    });
    expect(await ok('GET', `${INBOX}/drafts/${emptyBody.id}`)).toMatchObject({
      type: 'reply',
      subject: '',
      text: '',
      html: null,
    });
    expectError(
      await call('POST', `${INBOX}/drafts/${emptyBody.id}/send`),
      422,
      /html.*text/,
    );
    await ok('PATCH', `${INBOX}/drafts/${emptyBody.id}`, {
      text: 'Added later',
    });
    // (c) Sending a reply draft with subject: '' gets Re: <thread subject>.
    const sentEmpty = await ok('POST', `${INBOX}/drafts/${emptyBody.id}/send`);
    expect(
      await ok('GET', `${INBOX}/threads/${T_INVOICE}/emails/${sentEmpty.id}`),
    ).toMatchObject({
      subject: 'Re: Invoice 1041',
      text: 'Added later',
    });

    // (b) Reply draft with html only keeps text null and defaults subject to ''.
    const htmlOnly = await ok('POST', `${INBOX}/drafts`, {
      thread_id: T_INVOICE,
      reply_to_email_id: E_ASK_AGAIN,
      html: '<p>Hello</p>',
    });
    expect(await ok('GET', `${INBOX}/drafts/${htmlOnly.id}`)).toMatchObject({
      type: 'reply',
      subject: '',
      html: '<p>Hello</p>',
      text: null,
    });
    const sentHtml = await ok('POST', `${INBOX}/drafts/${htmlOnly.id}/send`);
    expect(
      await ok('GET', `${INBOX}/threads/${T_INVOICE}/emails/${sentHtml.id}`),
    ).toMatchObject({
      subject: 'Re: Invoice 1041',
      html: '<p>Hello</p>',
    });
  });

  it('lets a sending key send from an inbox, but not read it', async () => {
    const { call } = setup();
    const key = 're_send_0001';
    const reply = await call(
      'POST',
      `${INBOX}/threads/${T_INVOICE}/emails/${E_ASK}/reply`,
      { text: 'x' },
      { key },
    );
    expect(reply.status).toBe(200);
    const draft = await call(
      'POST',
      `${INBOX}/drafts`,
      { subject: 'x' },
      { key },
    );
    expect(draft.status).toBe(201);
    expectError(
      await call('GET', `${INBOX}/threads`, undefined, { key }),
      401,
      undefined,
      'restricted_api_key',
    );
  });
});

describe('order at one instant', () => {
  // The fake clock moves only when a case moves it, so most of a case
  // happens at one instant: a tie goes to what happened last.
  it('lists the most recently updated draft first', async () => {
    const { ok } = setup();
    const drafts = async () => ids(await ok('GET', `${INBOX}/drafts`));
    const a = await ok('POST', `${INBOX}/drafts`, { subject: 'A' });
    const b = await ok('POST', `${INBOX}/drafts`, { subject: 'B' });
    expect(await drafts()).toEqual([b.id, a.id]);
    await ok('PATCH', `${INBOX}/drafts/${a.id}`, { subject: 'A again' });
    expect(await drafts()).toEqual([a.id, b.id]);
    // A reply draft asked for again changes when its attachments do.
    const fields = { thread_id: T_INVOICE, reply_to_email_id: E_ASK_AGAIN };
    const reply = await ok('POST', `${INBOX}/drafts`, { ...fields, text: 'r' });
    await ok('PATCH', `${INBOX}/drafts/${b.id}`, { subject: 'B again' });
    expect(await drafts()).toEqual([b.id, reply.id, a.id]);
    await ok('POST', `${INBOX}/drafts`, {
      ...fields,
      attachments: [{ filename: 'x.txt', path: 'https://example.org/x.txt' }],
    });
    expect(await drafts()).toEqual([reply.id, b.id, a.id]);
  });

  it('lists and searches the most recently active thread first', async () => {
    const { ok } = setup({});
    await ok('POST', '/inboxes', { email_address: SUPPORT, forwarding: true });
    const send = async (subject) => {
      const { id } = await ok('POST', `${INBOX}/drafts`, {
        to: 'delivered@resend.dev',
        subject,
        text: `About ${subject}`,
      });
      return (await ok('POST', `${INBOX}/drafts/${id}/send`)).id;
    };
    const emailA = await send('A');
    await send('B');
    const list = `${INBOX}/threads?folders=sent`;
    const search = `${INBOX}/threads/search?folders=sent&query=about`;
    const subjects = async (url) =>
      (await ok('GET', url)).data.map((thread) => thread.subject);
    expect(await subjects(list)).toEqual(['B', 'A']);
    expect(await subjects(search)).toEqual(['B', 'A']);
    const threadA = (await ok('GET', list)).data[1].id;
    await ok('POST', `${INBOX}/threads/${threadA}/emails/${emailA}/reply`, {
      text: 'More about A',
    });
    expect(await subjects(list)).toEqual(['A', 'B']);
    expect(await subjects(search)).toEqual(['A', 'B']);
  });
});

describe('page size', () => {
  it('pages inbox lists short under the account page size, cursors still checked', async () => {
    const { ok, call, violations } = setup({ threads: THREADS, pageSize: 2 });
    // A thread's emails, oldest first.
    const url = `${INBOX}/threads/${T_INVOICE}/emails`;
    const first = await ok('GET', `${url}?limit=50`);
    expect([ids(first), first.has_more]).toEqual([[E_ASK, E_ANSWER], true]);
    const rest = await ok('GET', `${url}?limit=50&after=${E_ANSWER}`);
    expect([ids(rest), rest.has_more]).toEqual([[E_ASK_AGAIN], false]);
    const back = await ok('GET', `${url}?before=${E_ASK_AGAIN}`);
    expect([ids(back), back.has_more]).toEqual([[E_ASK, E_ANSWER], false]);
    expectError(await call('GET', `${url}?after=nope`), 422);
    expectError(await call('GET', `${url}?after=${MISSING}`), 404, /cursor/);
    // Inboxes, newest first: two made after the seeded one.
    const sales = await ok('POST', '/inboxes', {
      email_address: 'sales@example.com',
      forwarding: true,
    });
    const billing = await ok('POST', '/inboxes', {
      email_address: 'billing@example.com',
      forwarding: true,
    });
    const inboxes = await ok('GET', '/inboxes?limit=100');
    expect([ids(inboxes), inboxes.has_more]).toEqual([
      [billing.id, sales.id],
      true,
    ]);
    const last = await ok('GET', `/inboxes?limit=100&after=${sales.id}`);
    expect([last.data.map((i) => i.email_address), last.has_more]).toEqual([
      [SUPPORT],
      false,
    ]);
    expect(violations()).toEqual([]);
  });
});
