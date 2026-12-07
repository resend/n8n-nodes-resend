import { describe, expect, it } from 'vitest';
import { createFake } from '../../e2e/fake/engine.mjs';
import { loadSpec } from '../../e2e/spec/load.mjs';

const { spec } = loadSpec();

const START = Date.parse('2026-01-15T10:00:00.000Z');
const MINUTE = 60_000;
const at = (ms) => new Date(START + ms).toISOString();
const MISSING = '00000000-0000-4000-8000-000000000000';
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const FROM = 'Acme <me@example.com>';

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
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : Buffer.from(JSON.stringify(body)),
    });
  const create = async (body) => {
    const res = await call('POST', '/templates', body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id;
  };
  const publish = async (idOrAlias) => {
    const res = await call('POST', `/templates/${idOrAlias}/publish`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res;
  };
  const get = async (idOrAlias) =>
    (await call('GET', `/templates/${idOrAlias}`)).body;
  const send = (template, fields = {}) =>
    call('POST', '/emails', {
      to: ['delivered@resend.dev'],
      template,
      ...fields,
    });
  return { fake, account, call, create, publish, get, send };
}

const expectError = (res, status, message) => {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body).toEqual({
    statusCode: status,
    name: { 404: 'not_found', 422: 'validation_error' }[status],
    message: expect.any(String),
  });
  if (message) expect(res.body.message).toMatch(message);
};

const WELCOME = {
  name: 'Welcome',
  alias: 'welcome',
  from: FROM,
  subject: 'Hi {{{NAME}}}',
  reply_to: ['help@example.com'],
  html: '<p>Hi {{{NAME}}} from {{{TEAM}}}</p>',
  text: 'Hi {{{NAME}}} from {{{TEAM}}}',
  variables: [
    { key: 'NAME', type: 'string' },
    { key: 'TEAM', type: 'string', fallback_value: 'Acme' },
  ],
};

describe('POST /templates', () => {
  it('stores a draft, read back by id or alias', async () => {
    const { fake, create, get, call } = setup();
    const id = await create(WELCOME);
    expect(id).toMatch(UUID);
    const variable = (fields) => ({
      id: expect.stringMatching(UUID),
      ...fields,
      created_at: at(0),
      updated_at: at(0),
    });
    const expected = {
      object: 'template',
      id,
      current_version_id: expect.stringMatching(UUID),
      alias: 'welcome',
      name: 'Welcome',
      created_at: at(0),
      updated_at: at(0),
      status: 'draft',
      published_at: null,
      from: FROM,
      subject: 'Hi {{{NAME}}}',
      reply_to: ['help@example.com'],
      html: '<p>Hi {{{NAME}}} from {{{TEAM}}}</p>',
      text: 'Hi {{{NAME}}} from {{{TEAM}}}',
      variables: [
        variable({ key: 'NAME', type: 'string' }),
        variable({ key: 'TEAM', type: 'string', fallback_value: 'Acme' }),
      ],
      has_unpublished_versions: false,
    };
    expect(await get(id)).toEqual(expected);
    expect(await get('welcome')).toEqual(expected);
    // The create answer is just the id.
    const res = await call('POST', '/templates', { name: 'x', html: 'x' });
    expect(res.body).toEqual({
      id: expect.stringMatching(UUID),
      object: 'template',
    });
    expect(fake.violations).toEqual([]);
  });

  it('leaves out what a template was created without', async () => {
    const { fake, create, get } = setup();
    const id = await create({ name: 'Bare', html: '<p>x</p>' });
    const template = await get(id);
    for (const key of ['alias', 'from', 'subject', 'text']) {
      expect(template).not.toHaveProperty(key);
    }
    expect(template).toMatchObject({ reply_to: null, variables: [] });
    expect(fake.violations).toEqual([]);
  });

  it('checks variables as Resend documents them', async () => {
    const { account, call, create } = setup();
    const refused = [
      [
        [{ key: 'N', type: 'number', fallback_value: '25' }],
        /must be a number/,
      ],
      [[{ key: 'S', type: 'string', fallback_value: 3 }], /must be a string/],
      [[{ key: 'FIRST_NAME', type: 'string' }], /reserved/],
      [[{ key: 'contact', type: 'string' }], /reserved/],
      [[{ key: 'my var', type: 'string' }], /letters, numbers and underscores/],
      [
        [
          { key: 'A', type: 'string' },
          { key: 'A', type: 'number' },
        ],
        /twice/,
      ],
      [
        Array.from({ length: 51 }, (_, i) => ({
          key: `V${i}`,
          type: 'string',
        })),
        /at most 50/,
      ],
    ];
    for (const [variables, message] of refused) {
      const res = await call('POST', '/templates', {
        name: 'x',
        html: 'x',
        variables,
      });
      expectError(res, 422, message);
    }
    expect(account.store.collection('/templates').size).toBe(0);
    await create({
      name: 'ok',
      html: 'x',
      variables: [
        { key: 'N', type: 'number', fallback_value: 25 },
        { key: 'B', type: 'boolean', fallback_value: true },
        { key: 'L', type: 'list', fallback_value: ['a'] },
        { key: 'O', type: 'object', fallback_value: { a: 1 } },
      ],
    });
  });

  it('refuses an alias another template has, on create and on update', async () => {
    const { call, create } = setup();
    await create({ name: 'a', alias: 'shared', html: 'x' });
    const other = await create({ name: 'b', html: 'x' });
    expectError(
      await call('POST', '/templates', {
        name: 'c',
        alias: 'shared',
        html: 'x',
      }),
      422,
      /alias/,
    );
    expectError(
      await call('PATCH', `/templates/${other}`, { alias: 'shared' }),
      422,
      /alias/,
    );
    // A template may keep its own alias.
    const res = await call('PATCH', '/templates/shared', { alias: 'shared' });
    expect(res.status).toBe(200);
  });
});

describe('GET /templates', () => {
  it('lists newest first with the list fields', async () => {
    const { fake, account, call, create } = setup();
    const a = await create({ name: 'A', alias: 'a', html: 'x' });
    account.clock.advance(MINUTE);
    const b = await create({ name: 'B', html: 'x' });
    const list = await call('GET', '/templates');
    expect(list.body).toEqual({
      object: 'list',
      has_more: false,
      data: [
        {
          id: b,
          name: 'B',
          status: 'draft',
          published_at: null,
          created_at: at(MINUTE),
          updated_at: at(MINUTE),
        },
        {
          id: a,
          name: 'A',
          status: 'draft',
          published_at: null,
          created_at: at(0),
          updated_at: at(0),
          alias: 'a',
        },
      ],
    });
    const one = await call('GET', '/templates?limit=1');
    expect(one.body).toMatchObject({ has_more: true, data: [{ id: b }] });
    expect(fake.violations).toEqual([]);
  });
});

describe('PATCH /templates/{id}', () => {
  it('updates fields and replaces the variables, by id or alias', async () => {
    const { fake, account, call, create, get } = setup();
    const id = await create(WELCOME);
    const before = await get(id);
    account.clock.advance(MINUTE);
    const res = await call('PATCH', '/templates/welcome', {
      name: 'Welcome 2',
      subject: 'Hello {{{NAME}}}',
      reply_to: ['a@example.com', 'b@example.com'],
      variables: [{ key: 'NAME', type: 'string', fallback_value: 'pal' }],
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id, object: 'template' });
    const after = await get(id);
    expect(after).toMatchObject({
      name: 'Welcome 2',
      subject: 'Hello {{{NAME}}}',
      reply_to: ['a@example.com', 'b@example.com'],
      html: WELCOME.html,
      created_at: at(0),
      updated_at: at(MINUTE),
      status: 'draft',
      has_unpublished_versions: false,
      variables: [
        {
          // The same key keeps its id.
          id: before.variables[0].id,
          key: 'NAME',
          type: 'string',
          fallback_value: 'pal',
          created_at: at(0),
          updated_at: at(MINUTE),
        },
      ],
    });
    expect(after.current_version_id).not.toBe(before.current_version_id);
    expect(fake.violations).toEqual([]);
  });

  it('keeps sending the published version until the template is published again', async () => {
    const { fake, account, call, create, get, publish, send } = setup();
    const id = await create({
      name: 'v',
      from: FROM,
      subject: 'S',
      html: '<p>one</p>',
    });
    await publish(id);
    await call('PATCH', `/templates/${id}`, { html: '<p>two</p>' });
    expect(await get(id)).toMatchObject({
      status: 'published',
      html: '<p>two</p>',
      has_unpublished_versions: true,
    });
    expect((await send({ id })).status).toBe(200);
    await publish(id);
    expect(await get(id)).toMatchObject({ has_unpublished_versions: false });
    expect((await send({ id })).status).toBe(200);
    expect(account.outbox.map((e) => e.html)).toEqual([
      '<p>one</p>',
      '<p>two</p>',
    ]);
    expect(fake.violations).toEqual([]);
  });
});

describe('POST /templates/{id}/publish', () => {
  it('publishes at the clock, by id or alias', async () => {
    const { fake, account, create, get, publish } = setup();
    const id = await create(WELCOME);
    account.clock.advance(MINUTE);
    const res = await publish('welcome');
    expect(res.body).toEqual({ id, object: 'template' });
    expect(await get(id)).toMatchObject({
      status: 'published',
      published_at: at(MINUTE),
      has_unpublished_versions: false,
    });
    expect(fake.violations).toEqual([]);
  });
});

describe('POST /templates/{id}/duplicate', () => {
  it('copies the content into a new draft named "(copy)" without the alias', async () => {
    const { fake, call, create, get, publish } = setup();
    const id = await create(WELCOME);
    await publish(id);
    const res = await call('POST', '/templates/welcome/duplicate');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: expect.stringMatching(UUID),
      object: 'template',
    });
    expect(res.body.id).not.toBe(id);
    const copy = await get(res.body.id);
    expect(copy).toMatchObject({
      name: 'Welcome (copy)',
      status: 'draft',
      published_at: null,
      from: FROM,
      subject: WELCOME.subject,
      html: WELCOME.html,
      text: WELCOME.text,
      reply_to: WELCOME.reply_to,
      variables: [
        { key: 'NAME', type: 'string' },
        { key: 'TEAM', type: 'string', fallback_value: 'Acme' },
      ],
    });
    expect(copy).not.toHaveProperty('alias');
    expect(fake.violations).toEqual([]);
  });
});

describe('DELETE /templates/{id}', () => {
  it('deletes, and every operation on a missing template is a 404', async () => {
    const { call, create } = setup();
    const id = await create(WELCOME);
    const res = await call('DELETE', '/templates/welcome');
    expect(res.body).toEqual({ object: 'template', id, deleted: true });
    for (const [method, url, body] of [
      ['GET', `/templates/${id}`],
      ['PATCH', `/templates/${id}`, { name: 'x' }],
      ['DELETE', `/templates/${id}`],
      ['POST', `/templates/${MISSING}/publish`],
      ['POST', `/templates/${MISSING}/duplicate`],
    ]) {
      expectError(await call(method, url, body), 404, /^Template not found$/);
    }
  });
});

describe('POST /emails with a template', () => {
  it('refuses a template that was never published', async () => {
    const { account, call, create, send } = setup();
    const id = await create({ name: 'd', from: FROM, subject: 'S', html: 'x' });
    expectError(await send({ id }), 422, /not published/);
    const batch = await call('POST', '/emails/batch', [
      { to: 'a@example.com', template: { id } },
    ]);
    expectError(batch, 422, /not published/);
    expect(account.outbox).toEqual([]);
  });

  it('needs a value for each variable without a fallback, and renders them', async () => {
    const { fake, account, call, create, publish, send } = setup();
    const id = await create(WELCOME);
    await publish(id);
    expectError(await send({ id }), 422, /Missing template variable `NAME`/);
    const batch = await call('POST', '/emails/batch', [
      { to: 'a@example.com', template: { id, variables: { NAME: 'Ada' } } },
      { to: 'b@example.com', template: { id } },
    ]);
    expectError(batch, 422, /NAME/);
    expect(account.outbox).toEqual([]);
    const ok = await send({ id: 'welcome', variables: { NAME: 'Ada' } });
    expect(ok.status).toBe(200);
    expect(account.outbox).toEqual([
      expect.objectContaining({
        from: FROM,
        subject: 'Hi Ada',
        reply_to: ['help@example.com'],
        html: '<p>Hi Ada from Acme</p>',
        text: 'Hi Ada from Acme',
        template_id: id,
      }),
    ]);
    expect(fake.violations).toEqual([]);
  });

  it("renders a placeholder's own fallback after the declared one, and a key without any value empty", async () => {
    const { account, create, publish, send } = setup();
    const id = await create({
      name: 'Fallbacks',
      from: FROM,
      subject: 'S',
      html: '<p>{{{NAME|x}}} {{{TEAM|own}}} {{{OTHER|pal}}} [{{{GONE}}}]</p>',
      variables: [
        { key: 'NAME', type: 'string' },
        { key: 'TEAM', type: 'string', fallback_value: 'Acme' },
      ],
    });
    await publish(id);
    const res = await send({ id, variables: { NAME: 'Ada' } });
    expect(res.status).toBe(200);
    // The send's value, the declared fallback, then the placeholder's own;
    // an undeclared key takes its own fallback, or renders empty.
    expect(account.outbox[0].html).toBe('<p>Ada Acme pal []</p>');
  });

  it("lets the send's own from, subject and reply_to win over the template's", async () => {
    const { account, create, publish, send } = setup();
    const id = await create(WELCOME);
    await publish(id);
    const res = await send(
      { id, variables: { NAME: 'Ada' } },
      {
        from: 'Other <other@example.com>',
        subject: 'Own {{{NAME}}}',
        reply_to: 'me@example.com',
      },
    );
    expect(res.status).toBe(200);
    expect(account.outbox[0]).toMatchObject({
      from: 'Other <other@example.com>',
      subject: 'Own {{{NAME}}}',
      reply_to: ['me@example.com'],
    });
  });
});
