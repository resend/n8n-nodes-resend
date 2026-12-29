import { describe, expect, it } from 'vitest';
import { createFake } from '../../e2e/fake/engine.mjs';
import {
  at,
  DAY,
  expectError,
  fakeAccount,
  HOUR,
  MINUTE,
  MISSING,
  SECOND,
  spec,
  UUID,
} from './helpers/fake.mjs';

const ADA = 'c0000000-0000-4000-8000-00000000000a';
const BOB = 'c0000000-0000-4000-8000-00000000000b';
const NEWS = '70c10000-0000-4000-8000-000000000001';
const DEALS = '70c10000-0000-4000-8000-000000000002';
const TEMPLATE = '7e000000-0000-4000-8000-000000000001';
/** The id of an automation a setup seeds. */
const SEEDED = 'a0000000-0000-4000-8000-000000000001';

const trigger = (event = 'user.created', key = 'start') => ({
  key,
  type: 'trigger',
  config: { event_name: event },
});
const delay = (duration, key = 'hold') => ({
  key,
  type: 'delay',
  config: { duration },
});
const sendEmail = (key = 'welcome', config = {}) => ({
  key,
  type: 'send_email',
  config: { template: { id: TEMPLATE }, ...config },
});
const condition = (key, config) => ({ key, type: 'condition', config });
const skipRepeats = (config, key = 'once') => ({
  key,
  type: 'skip_repeats',
  config,
});
const topicUpdate = (subscription, topicId = NEWS, key = 'topic') => ({
  key,
  type: 'topic_update',
  config: { topic_id: topicId, subscription },
});
const rule = (field, operator, value) => ({
  type: 'rule',
  field,
  operator,
  value,
});
const link = (from, to, type) => (type ? { from, to, type } : { from, to });

/** Ada and Bob, and the News topic. */
const PEOPLE = {
  topics: [{ id: NEWS, name: 'News' }],
  contacts: [
    { id: ADA, email: 'delivered+ada@resend.dev', first_name: 'Ada' },
    { id: BOB, email: 'delivered+bob@resend.dev', first_name: 'Bob' },
  ],
};

function setup(accountSetup = PEOPLE) {
  const { fake, account, call, created, importCsv } = fakeAccount(accountSetup);
  /** An automation (`user.created`, then a day's delay unless given). */
  const create = async (fields = {}) => {
    const body = await created('POST', '/automations', {
      name: 'Welcome',
      steps: [trigger(), delay('1 day')],
      connections: [link('start', 'hold')],
      ...fields,
    });
    return body.id;
  };
  const get = async (id) => (await call('GET', `/automations/${id}`)).body;
  const send = (body) => call('POST', '/events/send', body);
  /** Sends `event` for Ada (unless `fields` say otherwise); checks the 202. */
  const sendFor = async (event = 'user.created', fields = {}) => {
    const res = await send({ event, contact_id: ADA, ...fields });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
  };
  const runs = async (id, query = '') =>
    (await call('GET', `/automations/${id}/runs${query}`)).body;
  const getRun = async (id, runId) =>
    (await call('GET', `/automations/${id}/runs/${runId}`)).body;
  const onlyRun = async (id) => {
    const { data } = await runs(id);
    expect(data).toHaveLength(1);
    return getRun(id, data[0].id);
  };
  /** Each step of a run as `[key, status, completed_at]`. */
  const trace = async (id, runId) =>
    (await getRun(id, runId)).steps.map((s) => [
      s.key,
      s.status,
      s.completed_at,
    ]);
  /** Imports `csv`, checks the 201 and returns the id of the job. */
  const importJob = async (csv, fields) => {
    const res = await importCsv(csv, fields);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id;
  };
  return {
    fake,
    account,
    call,
    create,
    get,
    send,
    sendFor,
    runs,
    getRun,
    onlyRun,
    trace,
    importJob,
  };
}

/** A step of a run as Resend shows it; `created` defaults to `started`. */
const runStep = (key, type, status, started, completed, created = started) => ({
  key,
  type,
  status,
  started_at: started === null ? null : at(started),
  completed_at: completed === null ? null : at(completed),
  output: null,
  error: null,
  created_at: at(created),
});

describe('POST /automations', () => {
  it('stores a disabled automation that GET and the list show as Resend does', async () => {
    const { fake, call, create, get } = setup();
    const res = await call('POST', '/automations', {
      name: 'Welcome',
      steps: [trigger(), delay('1 day')],
      connections: [link('start', 'hold')],
    });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ object: 'automation', id: expect.any(String) });
    expect(res.body.id).toMatch(UUID);
    expect(await get(res.body.id)).toEqual({
      object: 'automation',
      id: res.body.id,
      name: 'Welcome',
      status: 'disabled',
      created_at: at(0),
      updated_at: at(0),
      steps: [trigger(), delay('1 day')],
      // As Resend's docs show it: a connection has a type, `default` if unset.
      connections: [{ from: 'start', to: 'hold', type: 'default' }],
    });
    const enabled = await create({ name: 'On', status: 'enabled' });
    expect((await call('GET', '/automations')).body).toEqual({
      object: 'list',
      has_more: false,
      data: [
        {
          id: enabled,
          name: 'On',
          status: 'enabled',
          created_at: at(0),
          updated_at: at(0),
        },
        {
          id: res.body.id,
          name: 'Welcome',
          status: 'disabled',
          created_at: at(0),
          updated_at: at(0),
        },
      ],
    });
    expect(fake.violations).toEqual([]);
  });

  // Resend's docs: a Send Email step's topic "must exist in your team"; a
  // delay or a wait lasts 30 days at most; a wait's filter rule can't read
  // `wait_events`. The fake's duration grammar is its own, and says so.
  // A run follows one path: one connection of each type per step, which is
  // why two default connections from one step are refused.
  const twoDelays = [delay('1 hour', 'a'), delay('1 hour', 'b')];
  it.each([
    ['no trigger', [delay('1 day')], [], /trigger/],
    [
      'a key used twice',
      [trigger(), delay('1 day', 'start')],
      [],
      /"start".*twice/,
    ],
    [
      'a connection to nowhere',
      [trigger()],
      [link('start', 'nowhere')],
      /"nowhere"/,
    ],
    [
      'a duration the fake cannot parse',
      [trigger(), delay('soon')],
      [link('start', 'hold')],
      /`config\.duration`.*"soon".*the fake's own parsing limit, not a documented Resend rule/,
    ],
    [
      'a zero duration',
      [trigger(), delay('0 minutes')],
      [link('start', 'hold')],
      /^(?!.*parsing limit).*`config\.duration`.*"0 minutes"/,
    ],
    [
      'a Send Email step on a missing topic',
      [trigger(), sendEmail('news', { topic_id: MISSING })],
      [link('start', 'news')],
      new RegExp(`"news".*topic.*${MISSING}`),
    ],
    [
      'a delay over 30 days',
      [trigger(), delay('31 days')],
      [link('start', 'hold')],
      /30 days/,
    ],
    [
      'a cycle',
      [trigger(), ...twoDelays],
      [link('start', 'a'), link('a', 'b'), link('b', 'a')],
      /cycle/,
    ],
    [
      'two default connections from one step',
      [trigger(), ...twoDelays],
      [link('start', 'a'), link('start', 'b')],
      /"start".*default/,
    ],
    [
      'an add_to_segment step without a segment',
      [trigger(), { key: 'add', type: 'add_to_segment', config: {} }],
      [link('start', 'add')],
      /segment_id/,
    ],
    // Resend's API: a skip_repeats window lasts 1 hour to 90 days.
    ...['30 minutes', '91 days'].map((duration) => [
      `a skip_repeats step skipping for ${duration}`,
      [trigger(), skipRepeats({ skip: 'for', duration })],
      [link('start', 'once')],
      /"once".*between 1 hour and 90 days/,
    ]),
    [
      'a skip_repeats step with a condition_met connection',
      [trigger(), skipRepeats({ skip: 'always' }), sendEmail()],
      [link('start', 'once'), link('once', 'welcome', 'condition_met')],
      /"once".*condition_met/,
    ],
    [
      'a topic_update step on a missing topic',
      [trigger(), topicUpdate('opt_in', MISSING)],
      [link('start', 'topic')],
      new RegExp(`"topic".*topic.*${MISSING}`),
    ],
    [
      'a topic_update step with a condition_met connection',
      [trigger(), topicUpdate('opt_in'), sendEmail()],
      [link('start', 'topic'), link('topic', 'welcome', 'condition_met')],
      /"topic".*condition_met/,
    ],
    [
      'an unknown rule operator',
      [trigger(), condition('check', rule('event.plan', 'like', 'pro'))],
      [link('start', 'check')],
      /operator/,
    ],
    [
      "a wait's filter rule reading wait_events",
      [
        trigger(),
        {
          key: 'paid',
          type: 'wait_for_event',
          config: {
            event_name: 'order.paid',
            filter_rule: rule('wait_events.order.paid.id', 'exists'),
          },
        },
      ],
      [link('start', 'paid')],
      /wait_events/,
    ],
  ])('refuses %s with 422', async (_label, steps, connections, message) => {
    const { call } = setup();
    expectError(
      await call('POST', '/automations', { name: 'Bad', steps, connections }),
      422,
      message,
    );
    expect((await call('GET', '/automations')).body.data).toEqual([]);
  });

  // Resend's API: the config is exactly { skip: 'always' } or
  // { skip: 'for', duration }; the overlay's schema refuses anything else.
  it.each([
    ['without a skip', {}],
    ['with an unknown skip', { skip: 'never' }],
    ['skipping for no duration', { skip: 'for' }],
    ['skipping always for a duration', { skip: 'always', duration: '1 day' }],
  ])('refuses a skip_repeats step %s with 422', async (_label, config) => {
    const { fake, call } = setup();
    expectError(
      await call('POST', '/automations', {
        name: 'Bad',
        steps: [trigger(), skipRepeats(config)],
        connections: [link('start', 'once')],
      }),
      422,
    );
    expect(fake.records.at(-1).violations).toContainEqual(
      expect.objectContaining({
        where: 'body',
        pointer: expect.stringMatching(/^\/steps\/1/),
      }),
    );
  });

  // Resend's API: the config is exactly { topic_id, subscription }, with
  // subscription of opt_in or opt_out. The overlay's schema refuses anything else.
  it.each([
    ['without a topic', { subscription: 'opt_in' }],
    ['without a subscription', { topic_id: NEWS }],
    [
      'with an unknown subscription',
      { topic_id: NEWS, subscription: 'subscribed' },
    ],
    [
      'with an extra field',
      { topic_id: NEWS, subscription: 'opt_in', note: 'later' },
    ],
  ])('refuses a topic_update step %s with 422', async (_label, config) => {
    const { fake, call } = setup();
    expectError(
      await call('POST', '/automations', {
        name: 'Bad',
        steps: [trigger(), { key: 'topic', type: 'topic_update', config }],
        connections: [link('start', 'topic')],
      }),
      422,
    );
    expect(fake.records.at(-1).violations).toContainEqual(
      expect.objectContaining({
        where: 'body',
        pointer: expect.stringMatching(/^\/steps\/1/),
      }),
    );
  });
});

describe('GET /automations', () => {
  it('filters on the status, draining included, and refuses any other', async () => {
    const { fake, call, create } = setup({
      automations: [
        {
          id: SEEDED,
          name: 'Winding down',
          status: 'draining',
          steps: [trigger()],
        },
      ],
    });
    const off = await create({ name: 'Off' });
    const on = await create({ name: 'On', status: 'enabled' });
    const ids = async (status) =>
      (await call('GET', `/automations?status=${status}`)).body.data.map(
        (a) => a.id,
      );
    expect(await ids('enabled')).toEqual([on]);
    expect(await ids('disabled')).toEqual([off]);
    // Resend's list docs: `draining` is an automation stopped with Stop new
    // runs (the overlay adds it to the spec).
    expect(await ids('draining')).toEqual([SEEDED]);
    expect(fake.violations).toEqual([]);
    expectError(await call('GET', '/automations?status=paused'), 422);
    expect(fake.records.at(-1).violations).toEqual([
      expect.objectContaining({ where: 'query', pointer: '/status' }),
    ]);
  });

  it('pages newest first', async () => {
    const { call, create } = setup();
    const first = await create({ name: 'First' });
    const second = await create({ name: 'Second' });
    const page = await call('GET', '/automations?limit=1');
    expect(page.body.has_more).toBe(true);
    expect(page.body.data.map((a) => a.id)).toEqual([second]);
    const next = await call('GET', `/automations?limit=1&after=${second}`);
    expect(next.body.data.map((a) => a.id)).toEqual([first]);
  });
});

describe('PATCH /automations/{automation_id}', () => {
  it('renames and replaces the graph of a disabled automation', async () => {
    const { account, call, create, get } = setup();
    const id = await create();
    account.clock.advance(MINUTE);
    const res = await call('PATCH', `/automations/${id}`, {
      name: 'Welcome, slower',
      steps: [trigger(), delay('2 days'), delay('1 hour', 'hold2')],
      connections: [link('start', 'hold'), link('hold', 'hold2')],
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ object: 'automation', id });
    expect(await get(id)).toMatchObject({
      name: 'Welcome, slower',
      status: 'disabled',
      created_at: at(0),
      updated_at: at(MINUTE),
      steps: [trigger(), delay('2 days'), delay('1 hour', 'hold2')],
      connections: [
        { from: 'start', to: 'hold', type: 'default' },
        { from: 'hold', to: 'hold2', type: 'default' },
      ],
    });
  });

  it("can't change the graph of an enabled automation, only its name and status", async () => {
    const { call, create, get } = setup();
    const id = await create({ status: 'enabled' });
    const graph = {
      steps: [trigger(), delay('2 days')],
      connections: [link('start', 'hold')],
    };
    // Resend's docs: "The graph of an enabled Automation can't be updated".
    expectError(
      await call('PATCH', `/automations/${id}`, graph),
      422,
      /enabled/,
    );
    const renamed = await call('PATCH', `/automations/${id}`, {
      name: 'Renamed',
    });
    expect(renamed.status).toBe(200);
    const disabled = await call('PATCH', `/automations/${id}`, {
      status: 'disabled',
    });
    expect(disabled.status).toBe(200);
    expect((await call('PATCH', `/automations/${id}`, graph)).status).toBe(200);
    expect(await get(id)).toMatchObject({
      name: 'Renamed',
      status: 'disabled',
      steps: graph.steps,
    });
  });

  it('wants steps and connections together, and something to change', async () => {
    const { call, create } = setup();
    const id = await create();
    // Resend's docs: steps and connections go together, and an update needs
    // at least one of name, status or the graph.
    expectError(
      await call('PATCH', `/automations/${id}`, { steps: [trigger()] }),
      422,
      /together/,
    );
    expectError(
      await call('PATCH', `/automations/${id}`, { connections: [] }),
      422,
      /together/,
    );
    expectError(await call('PATCH', `/automations/${id}`, {}), 422);
    expectError(
      await call('PATCH', `/automations/${MISSING}`, { name: 'x' }),
      404,
    );
  });

  it("refuses a new graph with a Send Email step on a topic that doesn't exist", async () => {
    const { call, create, get } = setup();
    const id = await create();
    // Resend's docs: the topic "must exist in your team", else a 422.
    expectError(
      await call('PATCH', `/automations/${id}`, {
        steps: [trigger(), sendEmail('news', { topic_id: MISSING })],
        connections: [link('start', 'news')],
      }),
      422,
      /"news".*topic/,
    );
    expectError(
      await call('PATCH', `/automations/${id}`, {
        steps: [trigger(), sendEmail('news', { topic_id: '' })],
        connections: [link('start', 'news')],
      }),
      422,
      /"news".*topic/,
    );
    const ok = await call('PATCH', `/automations/${id}`, {
      steps: [trigger(), sendEmail('news', { topic_id: NEWS })],
      connections: [link('start', 'news')],
    });
    expect(ok.status).toBe(200);
    expect((await get(id)).steps[1].config.topic_id).toBe(NEWS);
  });

  // The messages are Resend's docs' (update automation).
  it('enables only an automation whose trigger leads to a step', async () => {
    const { call, create, get } = setup();
    const id = await create({ connections: [] });
    const enable = () =>
      call('PATCH', `/automations/${id}`, { name: 'On', status: 'enabled' });
    const refused = await enable();
    expectError(refused, 422, /^Connect the trigger to at least one step\.$/);
    // "Nothing is published and the status doesn't change."
    expect(await get(id)).toMatchObject({
      name: 'Welcome',
      status: 'disabled',
    });
    await call('PATCH', `/automations/${id}`, {
      steps: [trigger(), delay('1 day')],
      connections: [link('start', 'hold')],
    });
    expect((await enable()).status).toBe(200);
    expect(await get(id)).toMatchObject({ name: 'On', status: 'enabled' });
  });

  it('enables a Send Email step only with a published template and its variables', async () => {
    const { call, create, get } = setup();
    const { body: template } = await call('POST', '/templates', {
      name: 'Welcome',
      from: 'Acme <onboarding@resend.dev>',
      subject: 'Hi',
      html: '<p>{{{MANAGE_URL}}}</p>',
      variables: [{ key: 'MANAGE_URL', type: 'string' }],
    });
    const graph = (variables) => ({
      steps: [
        trigger(),
        sendEmail('welcome', { template: { id: template.id, variables } }),
      ],
      connections: [link('start', 'welcome')],
    });
    const id = await create(graph({}));
    const enable = (fields = {}) =>
      call('PATCH', `/automations/${id}`, { ...fields, status: 'enabled' });
    expectError(await enable(), 422, /^Step "welcome": .*not published/);
    await call('POST', `/templates/${template.id}/publish`);
    expectError(
      await enable(),
      422,
      /^Step "welcome": The template variable "MANAGE_URL" has no fallback value/,
    );
    expect((await get(id)).status).toBe('disabled');
    const url = { MANAGE_URL: 'https://example.com' };
    expect((await enable(graph(url))).status).toBe(200);
    expect((await get(id)).status).toBe('enabled');
  });

  it('disabling cancels a run in progress when it reaches its next step', async () => {
    const { account, call, create, sendFor, onlyRun } = setup();
    const id = await create({
      status: 'enabled',
      steps: [trigger(), delay('1 hour'), sendEmail()],
      connections: [link('start', 'hold'), link('hold', 'welcome')],
    });
    await sendFor();
    account.clock.advance(MINUTE);
    await call('PATCH', `/automations/${id}`, { status: 'disabled' });
    // Resend's run docs: "a run waiting in a Delay shows as running until
    // the delay ends".
    expect(await onlyRun(id)).toMatchObject({
      status: 'running',
      completed_at: null,
    });
    account.clock.advance(2 * HOUR);
    const end = SECOND + HOUR;
    expect(await onlyRun(id)).toEqual({
      object: 'automation_run',
      id: expect.any(String),
      status: 'cancelled',
      started_at: at(0),
      completed_at: at(end),
      created_at: at(0),
      steps: [
        runStep('start', 'trigger', 'completed', 0, SECOND),
        runStep('hold', 'delay', 'completed', SECOND, end),
        runStep('welcome', 'send_email', 'skipped', null, null, end),
      ],
    });
  });
});

describe('DELETE /automations/{automation_id}', () => {
  it('deletes the automation and its runs', async () => {
    const { call, create, sendFor, runs } = setup();
    const id = await create({ status: 'enabled' });
    await sendFor();
    const runId = (await runs(id)).data[0].id;
    const res = await call('DELETE', `/automations/${id}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ object: 'automation', id, deleted: true });
    expectError(await call('GET', `/automations/${id}`), 404);
    expectError(await call('GET', `/automations/${id}/runs`), 404);
    expectError(await call('GET', `/automations/${id}/runs/${runId}`), 404);
    expectError(await call('DELETE', `/automations/${id}`), 404);
  });
});

describe('POST /automations/{automation_id}/duplicate', () => {
  it('copies the automation as a new disabled one', async () => {
    const { account, call, create, get } = setup();
    const id = await create({ status: 'enabled' });
    account.clock.advance(MINUTE);
    const res = await call('POST', `/automations/${id}/duplicate`);
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ object: 'automation', id: expect.any(String) });
    expect(res.body.id).not.toBe(id);
    const original = await get(id);
    expect(await get(res.body.id)).toEqual({
      ...original,
      id: res.body.id,
      name: 'Welcome (copy)',
      status: 'disabled',
      created_at: at(MINUTE),
      updated_at: at(MINUTE),
    });
    expectError(await call('POST', `/automations/${MISSING}/duplicate`), 404);
  });
});

describe('POST /automations/{automation_id}/stop', () => {
  it('disables the automation and cancels its runs in progress now', async () => {
    const { account, call, create, get, sendFor, runs, getRun } = setup();
    const id = await create({ status: 'enabled' });
    await sendFor();
    await sendFor();
    account.clock.advance(MINUTE);
    const res = await call('POST', `/automations/${id}/stop`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ object: 'automation', id, status: 'disabled' });
    expect(await get(id)).toMatchObject({
      status: 'disabled',
      updated_at: at(MINUTE),
    });
    const { data } = await runs(id);
    expect(data.map((r) => [r.status, r.completed_at])).toEqual([
      ['cancelled', at(MINUTE)],
      ['cancelled', at(MINUTE)],
    ]);
    // Resend's docs: steps that finished stay finished, the rest show as
    // skipped (the #219 run saw the delay a run was in as skipped).
    expect((await getRun(id, data[0].id)).steps).toEqual([
      runStep('start', 'trigger', 'completed', 0, SECOND),
      runStep('hold', 'delay', 'skipped', SECOND, null),
    ]);
    // No new runs once stopped.
    await sendFor();
    expect((await runs(id)).data).toHaveLength(2);
  });

  it('with drain, lets the runs in progress finish, then disables it', async () => {
    const { account, call, create, get, sendFor, runs } = setup();
    const id = await create({
      status: 'enabled',
      steps: [trigger(), delay('1 hour')],
    });
    await sendFor();
    account.clock.advance(MINUTE);
    const res = await call('POST', `/automations/${id}/stop`, { drain: true });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ object: 'automation', id, status: 'draining' });
    // A draining automation starts no new runs.
    await sendFor();
    expect((await runs(id)).data.map((r) => r.status)).toEqual(['running']);
    expect((await get(id)).status).toBe('draining');
    // Resend's docs: it becomes disabled when its last run ends.
    account.clock.advance(HOUR);
    expect((await runs(id)).data.map((r) => r.status)).toEqual(['completed']);
    expect((await get(id)).status).toBe('disabled');
    // A disabled automation keeps its status.
    const again = await call('POST', `/automations/${id}/stop`, {
      drain: true,
    });
    expect(again.body.status).toBe('disabled');
  });

  it('with drain and no run in progress, disables it right away', async () => {
    const { call, create } = setup();
    const id = await create({ status: 'enabled' });
    const res = await call('POST', `/automations/${id}/stop`, { drain: true });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ object: 'automation', id, status: 'disabled' });
  });

  it('disables a draining automation as its last run ends, without another request', async () => {
    const { fake, account, call, create, sendFor } = setup();
    const id = await create({
      status: 'enabled',
      steps: [trigger(), delay('1 hour')],
    });
    await sendFor();
    await call('POST', `/automations/${id}/stop`, { drain: true });
    const stored = account.store.collection('/automations').get(id);
    account.clock.advance(2 * HOUR);
    fake.settle(account);
    const [run] = account.store.collection(`/automations/${id}/runs`).values();
    expect(run.status).toBe('completed');
    expect(stored.status).toBe('disabled');
    // When the run ended, not when the clock was read.
    expect(stored.updated_at).toBe(run.completed_at);
  });

  it('disables a draining automation when its last run is cancelled', async () => {
    const { account, call, create, sendFor, runs } = setup();
    const id = await create({ status: 'enabled' });
    await sendFor();
    await call('POST', `/automations/${id}/stop`, { drain: true });
    const [run] = (await runs(id)).data;
    const res = await call('POST', `/automations/${id}/runs/${run.id}/cancel`);
    expect(res.status).toBe(200);
    expect(account.store.collection('/automations').get(id).status).toBe(
      'disabled',
    );
  });

  it('refuses a drain that is not a boolean with 422', async () => {
    const { call, create, get } = setup();
    const id = await create({ status: 'enabled' });
    const res = await call('POST', `/automations/${id}/stop`, {
      drain: 'yes',
    });
    expectError(res, 422, { name: 'validation_error' });
    expect((await get(id)).status).toBe('enabled');
  });
});

describe('POST /automations/{automation_id}/runs/{run_id}/retry', () => {
  it('can answer with the account rate limit, not only the run quota', async () => {
    // A fixed clock keeps both requests in one rate window.
    const { fake, call } = fakeAccount(
      { rateLimit: { perSecond: 1 } },
      { fake: { wallClock: () => 1_000_000 } },
    );
    const retry = () =>
      call('POST', `/automations/${MISSING}/runs/${MISSING}/retry`);
    expectError(await retry(), 404);
    expectError(await retry(), 429, { name: 'rate_limit_exceeded' });
    expect(fake.violations).toEqual([]);
  });

  it('refuses the runs Resend does not retry, with its messages', async () => {
    const { account, call, create, sendFor, runs } = setup();
    const id = await create({ status: 'enabled' });
    await sendFor();
    const [running] = (await runs(id)).data;
    const retry = (runId) =>
      call('POST', `/automations/${id}/runs/${runId}/retry`);
    expectError(await retry(running.id), 422, {
      message: 'This run is already running.',
    });
    account.clock.advance(2 * DAY);
    expectError(await retry(running.id), 422, {
      message: "This run can't be retried.",
    });
    await call('POST', `/automations/${id}/stop`);
    expectError(await retry(running.id), 422, {
      message: 'Enable the automation to retry this run.',
    });
    expectError(await retry(MISSING), 404);
  });

  it('refuses a run that failed because of its setup', async () => {
    const { account, call, create, sendFor, onlyRun } = setup();
    const id = await create({
      status: 'enabled',
      steps: [trigger(), sendEmail('news', { topic_id: NEWS })],
      connections: [link('start', 'news')],
    });
    expect((await call('DELETE', `/topics/${NEWS}`)).status).toBe(200);
    await sendFor();
    account.clock.advance(MINUTE);
    const run = await onlyRun(id);
    expect(run.status).toBe('failed');
    expectError(
      await call('POST', `/automations/${id}/runs/${run.id}/retry`),
      422,
      { message: "Only runs that failed on Resend's side can be retried." },
    );
  });
});

describe('automation runs', () => {
  it('an event starts a run in each enabled automation it triggers', async () => {
    const { account, create, send, runs, getRun } = setup({
      ...PEOPLE,
      automations: [
        {
          id: SEEDED,
          name: 'Winding down',
          status: 'draining',
          steps: [trigger()],
        },
      ],
    });
    const first = await create({ status: 'enabled' });
    const second = await create({
      status: 'enabled',
      steps: [trigger('user.created', 'begin'), sendEmail()],
      connections: [link('begin', 'welcome')],
    });
    const off = await create();
    const other = await create({
      status: 'enabled',
      steps: [trigger('user.deleted')],
      connections: [],
    });
    account.clock.advance(MINUTE);
    const res = await send({
      event: 'user.created',
      contact_id: ADA,
      payload: { plan: 'pro' },
    });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ object: 'event', event: 'user.created' });
    expect((await runs(off)).data).toEqual([]);
    expect((await runs(other)).data).toEqual([]);
    // Resend's list docs: a draining automation starts no new runs.
    expect((await runs(SEEDED)).data).toEqual([]);
    const listed = await runs(first);
    expect(listed).toEqual({
      object: 'list',
      has_more: false,
      data: [
        {
          id: expect.any(String),
          status: 'running',
          started_at: at(MINUTE),
          completed_at: null,
          created_at: at(MINUTE),
        },
      ],
    });
    const runId = listed.data[0].id;
    expect(runId).toMatch(UUID);
    // Each step takes a second, the trigger too, as in Resend's run example.
    expect((await getRun(first, runId)).steps).toEqual([
      runStep('start', 'trigger', 'running', MINUTE, null),
    ]);
    account.clock.advance(MINUTE);
    expect(await getRun(first, runId)).toEqual({
      object: 'automation_run',
      id: runId,
      status: 'running',
      started_at: at(MINUTE),
      completed_at: null,
      created_at: at(MINUTE),
      steps: [
        runStep('start', 'trigger', 'completed', MINUTE, MINUTE + SECOND),
        runStep('hold', 'delay', 'running', MINUTE + SECOND, null),
      ],
    });
    const [run] = (await runs(second)).data;
    expect(await getRun(second, run.id)).toMatchObject({
      status: 'completed',
      completed_at: at(MINUTE + 2 * SECOND),
      steps: [
        runStep('begin', 'trigger', 'completed', MINUTE, MINUTE + SECOND),
        runStep(
          'welcome',
          'send_email',
          'completed',
          MINUTE + SECOND,
          MINUTE + 2 * SECOND,
        ),
      ],
    });
  });

  it('a run completes once its last step is done, stamped when it was', async () => {
    const { account, create, sendFor, onlyRun } = setup();
    const id = await create({
      status: 'enabled',
      steps: [trigger(), sendEmail(), delay('1 day'), sendEmail('again')],
      connections: [
        link('start', 'welcome'),
        link('welcome', 'hold'),
        link('hold', 'again'),
      ],
    });
    await sendFor();
    account.clock.advance(MINUTE);
    expect(await onlyRun(id)).toMatchObject({
      status: 'running',
      steps: [
        runStep('start', 'trigger', 'completed', 0, SECOND),
        runStep('welcome', 'send_email', 'completed', SECOND, 2 * SECOND),
        runStep('hold', 'delay', 'running', 2 * SECOND, null),
      ],
    });
    // The clock jumps past the end: each step keeps the time it happened.
    account.clock.advance(3 * DAY);
    const held = 2 * SECOND + DAY;
    expect(await onlyRun(id)).toMatchObject({
      status: 'completed',
      completed_at: at(held + SECOND),
      steps: [
        runStep('start', 'trigger', 'completed', 0, SECOND),
        runStep('welcome', 'send_email', 'completed', SECOND, 2 * SECOND),
        runStep('hold', 'delay', 'completed', 2 * SECOND, held),
        runStep('again', 'send_email', 'completed', held, held + SECOND),
      ],
    });
  });

  it('follows the branch a condition picks; the other branch is skipped', async () => {
    const { account, create, sendFor, runs, trace } = setup();
    const id = await create({
      status: 'enabled',
      steps: [
        trigger(),
        condition('is_pro', {
          type: 'and',
          rules: [
            rule('event.plan', 'eq', 'pro'),
            rule('contact.first_name', 'starts_with', 'A'),
            rule('event.seats', 'gte', { var: 'event.minimum' }),
          ],
        }),
        sendEmail('pro'),
        sendEmail('free'),
      ],
      connections: [
        link('start', 'is_pro'),
        link('is_pro', 'pro', 'condition_met'),
        link('is_pro', 'free', 'condition_not_met'),
      ],
    });
    await sendFor('user.created', {
      payload: { plan: 'pro', seats: 5, minimum: 3 },
    });
    await sendFor('user.created', {
      payload: { plan: 'free', seats: 5, minimum: 3 },
    });
    // Resend's docs: a value that points at data that doesn't exist never
    // matches.
    await sendFor('user.created', { payload: { plan: 'pro', seats: 5 } });
    account.clock.advance(MINUTE);
    const [noMinimum, free, pro] = (await runs(id)).data;
    expect(pro.status).toBe('completed');
    expect(await trace(id, pro.id)).toEqual([
      ['start', 'completed', at(SECOND)],
      ['is_pro', 'completed', at(2 * SECOND)],
      ['pro', 'completed', at(3 * SECOND)],
      ['free', 'skipped', null],
    ]);
    for (const run of [free, noMinimum]) {
      expect((await trace(id, run.id)).map((step) => step[1])).toEqual([
        'completed',
        'completed',
        'skipped',
        'completed',
      ]);
    }
  });

  it('a wait for event goes on when the contact sends it, or at its timeout', async () => {
    const { account, create, sendFor, send, runs, trace } = setup();
    const id = await create({
      status: 'enabled',
      steps: [
        trigger('order.placed'),
        {
          key: 'paid',
          type: 'wait_for_event',
          config: {
            event_name: 'order.paid',
            timeout: '1 day',
            // Resend's docs: `field` reads the incoming event, `value` the
            // event that triggered the automation.
            filter_rule: rule('event.order_id', 'eq', {
              var: 'event.order_id',
            }),
          },
        },
        condition('big', rule('wait_events.order.paid.amount', 'gte', 100)),
        sendEmail('thanks'),
        sendEmail('reminder'),
      ],
      connections: [
        link('start', 'paid'),
        link('paid', 'big', 'event_received'),
        link('paid', 'reminder', 'timeout'),
        link('big', 'thanks', 'condition_met'),
      ],
    });
    await sendFor('order.placed', { payload: { order_id: 1 } });
    await send({
      event: 'order.placed',
      contact_id: BOB,
      payload: { order_id: 2 },
    });
    const [bobRun, adaRun] = (await runs(id)).data;
    account.clock.advance(HOUR);
    // Another order's payment, and Bob paying for Ada's order, don't count.
    await sendFor('order.paid', { payload: { order_id: 2, amount: 500 } });
    await send({
      event: 'order.paid',
      contact_id: BOB,
      payload: { order_id: 1, amount: 500 },
    });
    expect((await trace(id, adaRun.id)).at(-1)).toEqual([
      'paid',
      'running',
      null,
    ]);
    account.clock.advance(HOUR);
    await sendFor('order.paid', { payload: { order_id: 1, amount: 120 } });
    account.clock.advance(2 * DAY);
    // Steps show in graph order: the wait's branches side by side.
    expect(await trace(id, adaRun.id)).toEqual([
      ['start', 'completed', at(SECOND)],
      ['paid', 'completed', at(2 * HOUR)],
      ['big', 'completed', at(2 * HOUR + SECOND)],
      ['reminder', 'skipped', null],
      ['thanks', 'completed', at(2 * HOUR + 2 * SECOND)],
    ]);
    expect(await trace(id, bobRun.id)).toEqual([
      ['start', 'completed', at(SECOND)],
      ['paid', 'completed', at(SECOND + DAY)],
      ['big', 'skipped', null],
      ['reminder', 'completed', at(2 * SECOND + DAY)],
      ['thanks', 'skipped', null],
    ]);
  });

  it('a run whose contact was deleted ends skipped at the next step that needs it', async () => {
    const { account, call, create, sendFor, onlyRun } = setup();
    const id = await create({
      status: 'enabled',
      steps: [trigger(), delay('1 hour'), sendEmail()],
      connections: [link('start', 'hold'), link('hold', 'welcome')],
    });
    await sendFor();
    account.clock.advance(MINUTE);
    expect((await call('DELETE', `/contacts/${ADA}`)).status).toBe(200);
    // Resend's run docs: a Delay doesn't need the contact, so the run is
    // running until the delay ends.
    expect((await onlyRun(id)).status).toBe('running');
    account.clock.advance(2 * HOUR);
    const end = SECOND + HOUR;
    const run = await onlyRun(id);
    expect(run).toMatchObject({
      status: 'skipped',
      status_reason: 'contact_deleted',
      completed_at: at(end),
    });
    expect(run.steps).toEqual([
      runStep('start', 'trigger', 'completed', 0, SECOND),
      runStep('hold', 'delay', 'completed', SECOND, end),
      {
        ...runStep('welcome', 'send_email', 'skipped', end, end),
        output: { reason: 'contact_deleted' },
      },
    ]);
    const listed = await call('GET', `/automations/${id}/runs?status=skipped`);
    expect(listed.body.data).toEqual([
      expect.objectContaining({
        status: 'skipped',
        status_reason: 'contact_deleted',
      }),
    ]);
  });

  it('skips Send Email for a contact who unsubscribed or left its topic, and goes on', async () => {
    const { account, call, create, sendFor, runs, trace } = setup();
    const id = await create({
      status: 'enabled',
      steps: [
        trigger(),
        delay('1 hour'),
        sendEmail('news', { topic_id: NEWS }),
        sendEmail('welcome'),
      ],
      connections: [
        link('start', 'hold'),
        link('hold', 'news'),
        link('news', 'welcome'),
      ],
    });
    await sendFor();
    await sendFor('user.created', { contact_id: BOB });
    account.clock.advance(MINUTE);
    const optOut = await call('PATCH', `/contacts/${ADA}/topics`, [
      { id: NEWS, subscription: 'opt_out' },
    ]);
    expect(optOut.status).toBe(200);
    const unsubscribe = await call('PATCH', `/contacts/${BOB}`, {
      unsubscribed: true,
    });
    expect(unsubscribe.status).toBe(200);
    account.clock.advance(2 * HOUR);
    const held = SECOND + HOUR;
    const [bobRun, adaRun] = (await runs(id)).data;
    expect(await trace(id, adaRun.id)).toEqual([
      ['start', 'completed', at(SECOND)],
      ['hold', 'completed', at(held)],
      ['news', 'skipped', at(held)],
      ['welcome', 'completed', at(held + SECOND)],
    ]);
    expect(await trace(id, bobRun.id)).toEqual([
      ['start', 'completed', at(SECOND)],
      ['hold', 'completed', at(held)],
      ['news', 'skipped', at(held)],
      ['welcome', 'skipped', at(held)],
    ]);
    expect(bobRun).toMatchObject({
      status: 'completed',
      completed_at: at(held),
    });
  });

  it('fails a Send Email step whose topic was deleted, and the run with it', async () => {
    const { account, call, create, sendFor, onlyRun } = setup();
    const id = await create({
      status: 'enabled',
      steps: [
        trigger(),
        delay('1 hour'),
        sendEmail('news', { topic_id: NEWS }),
        sendEmail('welcome'),
      ],
      connections: [
        link('start', 'hold'),
        link('hold', 'news'),
        link('news', 'welcome'),
      ],
    });
    await sendFor();
    account.clock.advance(MINUTE);
    expect((await call('DELETE', `/topics/${NEWS}`)).status).toBe(200);
    account.clock.advance(2 * HOUR);
    const held = SECOND + HOUR;
    const run = await onlyRun(id);
    // Resend's docs: the step "keeps the deleted Topic's ID and fails every
    // time it runs"; a failed run's status_reason is the step's error code.
    expect(run).toMatchObject({
      status: 'failed',
      status_reason: 'topic_not_found',
      completed_at: at(held),
    });
    expect(run.steps).toEqual([
      runStep('start', 'trigger', 'completed', 0, SECOND),
      runStep('hold', 'delay', 'completed', SECOND, held),
      {
        ...runStep('news', 'send_email', 'failed', held, held),
        error: {
          code: 'topic_not_found',
          message: expect.stringContaining(NEWS),
        },
      },
      runStep('welcome', 'send_email', 'skipped', null, null, held),
    ]);
    const failed = await call('GET', `/automations/${id}/runs?status=failed`);
    expect(failed.body.data).toEqual([
      expect.objectContaining({
        status: 'failed',
        status_reason: 'topic_not_found',
      }),
    ]);
  });

  // The step ran at 11:00:01; nothing read the runs since.
  it.each([
    ['unsubscribe Ada', 'PATCH', `/contacts/${ADA}`, { unsubscribed: true }],
    ['delete Ada', 'DELETE', `/contacts/${ADA}`],
    [
      'opt Ada out of News',
      'PATCH',
      `/contacts/${ADA}/topics`,
      [{ id: NEWS, subscription: 'opt_out' }],
    ],
    ['delete the News topic', 'DELETE', `/topics/${NEWS}`],
  ])(
    "isn't changed by a contact change made after the step, before anything read the runs: %s",
    async (_change, method, url, body) => {
      const { account, call, create, sendFor, onlyRun } = setup();
      const held = SECOND + HOUR;
      const id = await create({
        status: 'enabled',
        steps: [
          trigger(),
          delay('1 hour'),
          sendEmail('news', { topic_id: NEWS }),
        ],
        connections: [link('start', 'hold'), link('hold', 'news')],
      });
      await sendFor();
      account.clock.advance(2 * HOUR);
      expect((await call(method, url, body)).status).toBeLessThan(300);
      const run = await onlyRun(id);
      expect(run).toMatchObject({
        status: 'completed',
        completed_at: at(held + SECOND),
      });
      expect(run.steps).toEqual([
        runStep('start', 'trigger', 'completed', 0, SECOND),
        runStep('hold', 'delay', 'completed', SECOND, held),
        runStep('news', 'send_email', 'completed', held, held + SECOND),
      ]);
    },
  );

  it('waits the sum of a compound delay', async () => {
    const { account, create, sendFor, onlyRun } = setup();
    const id = await create({
      status: 'enabled',
      steps: [trigger(), delay('1 hour and 30 minutes')],
      connections: [link('start', 'hold')],
    });
    await sendFor();
    account.clock.advance(2 * HOUR);
    expect((await onlyRun(id)).steps).toEqual([
      runStep('start', 'trigger', 'completed', 0, SECOND),
      runStep('hold', 'delay', 'completed', SECOND, SECOND + 90 * MINUTE),
    ]);
  });
});

// Resend's API: a skip_repeats step lets each contact through
// once; a run that reaches it again ends skipped there, and the step's
// output names the run that let the contact through.
describe('skip_repeats steps', () => {
  const graph = (config) => ({
    status: 'enabled',
    steps: [trigger(), skipRepeats(config), sendEmail()],
    connections: [link('start', 'once'), link('once', 'welcome')],
  });
  const blocked = (blockingRunId) => ({
    skipped: true,
    reason: 'skip_repeats',
    blocking_run_id: blockingRunId,
    contact_id: ADA,
  });

  it('are stored and shown as sent, in both shapes', async () => {
    const { fake, create, get } = setup();
    for (const config of [
      { skip: 'always' },
      { skip: 'for', duration: '7 days' },
      // Resend's API: a window lasts 1 hour to 90 days, both included.
      { skip: 'for', duration: '1 hour' },
      { skip: 'for', duration: '90 days' },
    ]) {
      const id = await create(graph(config));
      expect((await get(id)).steps[1]).toEqual(skipRepeats(config));
    }
    expect(fake.violations).toEqual([]);
  });

  it('skip for: let the contact through once per window', async () => {
    const { fake, account, create, sendFor, send, runs, getRun } = setup();
    const id = await create(graph({ skip: 'for', duration: '1 day' }));
    await sendFor();
    account.clock.advance(HOUR);
    await sendFor();
    await send({ event: 'user.created', contact_id: BOB });
    // Past the first run's window, but inside one the blocked run would
    // have opened had it renewed the window.
    account.clock.advance(DAY - MINUTE);
    await sendFor();
    account.clock.advance(MINUTE);
    const [third, bob, second, first] = (await runs(id)).data;
    expect((await getRun(id, first.id)).steps).toEqual([
      runStep('start', 'trigger', 'completed', 0, SECOND),
      runStep('once', 'skip_repeats', 'completed', SECOND, 2 * SECOND),
      runStep('welcome', 'send_email', 'completed', 2 * SECOND, 3 * SECOND),
    ]);
    const end = HOUR + SECOND;
    expect(await getRun(id, second.id)).toEqual({
      object: 'automation_run',
      id: second.id,
      status: 'skipped',
      status_reason: 'skip_repeats',
      started_at: at(HOUR),
      completed_at: at(end),
      created_at: at(HOUR),
      steps: [
        runStep('start', 'trigger', 'completed', HOUR, end),
        {
          ...runStep('once', 'skip_repeats', 'skipped', end, end),
          output: blocked(first.id),
        },
        runStep('welcome', 'send_email', 'skipped', null, null, end),
      ],
    });
    // Another contact, and Ada once the day is over, go through.
    expect(bob.status).toBe('completed');
    expect(third.status).toBe('completed');
    const listed = await runs(id, '?status=skipped');
    expect(listed.data).toEqual([
      expect.objectContaining({
        id: second.id,
        status: 'skipped',
        status_reason: 'skip_repeats',
      }),
    ]);
    expect(fake.violations).toEqual([]);
  });

  it('skip always: each blocked arrival renews the block for 180 days', async () => {
    const { account, create, sendFor, runs, getRun } = setup();
    const id = await create(graph({ skip: 'always' }));
    await sendFor();
    // 100 days, then 150 more: each within 180 days of the last arrival.
    account.clock.advance(100 * DAY);
    await sendFor();
    account.clock.advance(150 * DAY);
    await sendFor();
    // 181 days without reaching the step: the contact goes through again.
    account.clock.advance(181 * DAY);
    await sendFor();
    account.clock.advance(MINUTE);
    const [fourth, third, second, first] = (await runs(id)).data;
    expect(
      [first, second, third, fourth].map((r) => [r.status, r.status_reason]),
    ).toEqual([
      ['completed', undefined],
      ['skipped', 'skip_repeats'],
      ['skipped', 'skip_repeats'],
      ['completed', undefined],
    ]);
    for (const run of [second, third]) {
      expect((await getRun(id, run.id)).steps[1].output).toEqual(
        blocked(first.id),
      );
    }
  });
});

// Resend's API: a topic_update step opts the contact in or out of one
// topic. Opting in does not clear a global unsubscribe, and opting out of
// every topic does not set one.
describe('topic_update steps', () => {
  const graph = (subscription, topicId = NEWS) => ({
    status: 'enabled',
    steps: [
      trigger(),
      topicUpdate(subscription, topicId),
      sendEmail('news', { topic_id: topicId }),
    ],
    connections: [link('start', 'topic'), link('topic', 'news')],
  });

  it('are stored and shown for opt_in and opt_out', async () => {
    const { fake, create, get } = setup();
    for (const subscription of ['opt_in', 'opt_out']) {
      const id = await create(graph(subscription));
      expect((await get(id)).steps[1]).toEqual(topicUpdate(subscription));
    }
    expect(fake.violations).toEqual([]);
  });

  it('opts the contact in, and a later send on that topic goes out', async () => {
    const { account, call, create, sendFor, onlyRun } = setup({
      topics: [{ id: NEWS, name: 'News', default_subscription: 'opt_out' }],
      contacts: [
        { id: ADA, email: 'delivered+ada@resend.dev', first_name: 'Ada' },
      ],
    });
    const id = await create(graph('opt_in'));
    await sendFor();
    account.clock.advance(MINUTE);
    const run = await onlyRun(id);
    expect(run).toMatchObject({
      status: 'completed',
      completed_at: at(3 * SECOND),
    });
    expect(run.steps).toEqual([
      runStep('start', 'trigger', 'completed', 0, SECOND),
      runStep('topic', 'topic_update', 'completed', SECOND, 2 * SECOND),
      runStep('news', 'send_email', 'completed', 2 * SECOND, 3 * SECOND),
    ]);
    expect((await call('GET', `/contacts/${ADA}`)).body.unsubscribed).toBe(
      false,
    );
    expect((await call('GET', `/contacts/${ADA}/topics`)).body.data).toEqual([
      expect.objectContaining({ id: NEWS, subscription: 'opt_in' }),
    ]);
  });

  it('opts a globally unsubscribed contact in without clearing that unsubscribe', async () => {
    const { account, call, create, sendFor, onlyRun } = setup({
      topics: [{ id: NEWS, name: 'News', default_subscription: 'opt_out' }],
      contacts: [
        {
          id: ADA,
          email: 'delivered+ada@resend.dev',
          first_name: 'Ada',
          unsubscribed: true,
        },
      ],
    });
    const id = await create(graph('opt_in'));
    await sendFor();
    account.clock.advance(MINUTE);
    const run = await onlyRun(id);
    const done = 2 * SECOND;
    expect(run).toMatchObject({ status: 'completed', completed_at: at(done) });
    expect(run.steps).toEqual([
      runStep('start', 'trigger', 'completed', 0, SECOND),
      runStep('topic', 'topic_update', 'completed', SECOND, done),
      runStep('news', 'send_email', 'skipped', done, done),
    ]);
    expect((await call('GET', `/contacts/${ADA}`)).body.unsubscribed).toBe(
      true,
    );
    expect((await call('GET', `/contacts/${ADA}/topics`)).body.data).toEqual([
      expect.objectContaining({ id: NEWS, subscription: 'opt_in' }),
    ]);
  });

  it('opts the contact out of every topic and does not set a global unsubscribe', async () => {
    const { account, call, create, sendFor, onlyRun } = setup({
      topics: [
        { id: NEWS, name: 'News' },
        { id: DEALS, name: 'Deals' },
      ],
      contacts: [
        { id: ADA, email: 'delivered+ada@resend.dev', first_name: 'Ada' },
      ],
    });
    const id = await create({
      status: 'enabled',
      steps: [
        trigger(),
        topicUpdate('opt_out', NEWS, 'leave-news'),
        topicUpdate('opt_out', DEALS, 'leave-deals'),
        sendEmail('welcome'),
        sendEmail('on-news', { topic_id: NEWS }),
      ],
      connections: [
        link('start', 'leave-news'),
        link('leave-news', 'leave-deals'),
        link('leave-deals', 'welcome'),
        link('welcome', 'on-news'),
      ],
    });
    await sendFor();
    account.clock.advance(MINUTE);
    const run = await onlyRun(id);
    expect(run).toMatchObject({
      status: 'completed',
      completed_at: at(4 * SECOND),
    });
    expect(run.steps).toEqual([
      runStep('start', 'trigger', 'completed', 0, SECOND),
      runStep('leave-news', 'topic_update', 'completed', SECOND, 2 * SECOND),
      runStep(
        'leave-deals',
        'topic_update',
        'completed',
        2 * SECOND,
        3 * SECOND,
      ),
      runStep('welcome', 'send_email', 'completed', 3 * SECOND, 4 * SECOND),
      runStep('on-news', 'send_email', 'skipped', 4 * SECOND, 4 * SECOND),
    ]);
    expect((await call('GET', `/contacts/${ADA}`)).body.unsubscribed).toBe(
      false,
    );
    const topics = (await call('GET', `/contacts/${ADA}/topics`)).body.data;
    expect(topics).toHaveLength(2);
    expect(topics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: NEWS, subscription: 'opt_out' }),
        expect.objectContaining({ id: DEALS, subscription: 'opt_out' }),
      ]),
    );
  });

  it('fails when its topic is deleted while the step is running', async () => {
    const { account, call, create, sendFor, onlyRun } = setup();
    const id = await create({
      status: 'enabled',
      steps: [trigger(), topicUpdate('opt_out')],
      connections: [link('start', 'topic')],
    });
    await sendFor();
    account.clock.advance(SECOND);
    expect((await call('DELETE', `/topics/${NEWS}`)).status).toBe(200);
    account.clock.advance(SECOND);
    const run = await onlyRun(id);
    expect(run).toMatchObject({
      status: 'failed',
      status_reason: 'topic_not_found',
      completed_at: at(2 * SECOND),
    });
    expect(run.steps[1]).toMatchObject({
      key: 'topic',
      status: 'failed',
      error: { code: 'topic_not_found' },
    });
  });

  it('fails when its topic was deleted before the step runs', async () => {
    const { account, call, create, sendFor, onlyRun } = setup();
    const id = await create({
      status: 'enabled',
      steps: [trigger(), delay('1 hour'), topicUpdate('opt_out')],
      connections: [link('start', 'hold'), link('hold', 'topic')],
    });
    await sendFor();
    account.clock.advance(MINUTE);
    expect((await call('DELETE', `/topics/${NEWS}`)).status).toBe(200);
    account.clock.advance(2 * HOUR);
    const held = SECOND + HOUR;
    const run = await onlyRun(id);
    expect(run).toMatchObject({
      status: 'failed',
      status_reason: 'topic_not_found',
      completed_at: at(held),
    });
    expect(run.steps).toEqual([
      runStep('start', 'trigger', 'completed', 0, SECOND),
      runStep('hold', 'delay', 'completed', SECOND, held),
      {
        ...runStep('topic', 'topic_update', 'failed', held, held),
        error: {
          code: 'topic_not_found',
          message: expect.stringContaining(NEWS),
        },
      },
    ]);
  });
});

/**
 * One request of each area that settles: whichever comes first after an
 * import, runs and event sends see the contacts as of their own time.
 */
const FIRST_REQUESTS = {
  'the runs': (id) => ['GET', `/automations/${id}/runs`],
  'the automations': () => ['GET', '/automations'],
  'an event send': () => [
    'POST',
    '/events/send',
    { event: 'user.ignored', contact_id: BOB },
  ],
  'the contacts': () => ['GET', '/contacts'],
  'the broadcasts': () => ['GET', '/broadcasts'],
  'the emails': () => ['GET', '/emails'],
  'the domains': () => ['GET', '/domains'],
  'the usage': () => ['GET', '/usage'],
};
const UNSUBSCRIBE_ADA = 'email,unsubscribed\ndelivered+ada@resend.dev,true\n';

describe('imports, as runs and event sends see them', () => {
  it('an event sent by email finds the contact an import created before it', async () => {
    const { account, call, create, send, runs, importJob } = setup();
    const id = await create({ status: 'enabled' });
    const NEW = 'delivered+new@resend.dev';
    const job = await importJob(`email\n${NEW}\n`);
    // The import ended at 10:00:20; nothing read the contacts since.
    account.clock.advance(MINUTE);
    const res = await send({ event: 'user.created', email: NEW });
    expect(res.status).toBe(202);
    const contacts = (await call('GET', '/contacts')).body.data;
    expect(contacts.filter((c) => c.email === NEW)).toEqual([
      expect.objectContaining({ email: NEW, created_at: at(20 * SECOND) }),
    ]);
    expect((await call('GET', `/contacts/imports/${job}`)).body).toMatchObject({
      status: 'completed',
      completed_at: at(20 * SECOND),
      counts: { total: 1, created: 1, updated: 0, skipped: 0, failed: 0 },
    });
    expect((await runs(id)).data).toHaveLength(1);
  });

  it.each(Object.keys(FIRST_REQUESTS))(
    'a step sees an import that ended before it, %s read first',
    async (first) => {
      const { account, call, create, sendFor, runs, trace, importJob } =
        setup();
      const id = await create({
        status: 'enabled',
        steps: [trigger(), delay('1 hour'), sendEmail()],
        connections: [link('start', 'hold'), link('hold', 'welcome')],
      });
      await sendFor();
      account.clock.advance(MINUTE);
      // It ends at 10:01:20, long before the step at 11:00:01.
      await importJob(UNSUBSCRIBE_ADA, { on_conflict: 'upsert' });
      account.clock.advance(2 * HOUR);
      const [method, url, body] = FIRST_REQUESTS[first](id);
      expect((await call(method, url, body)).status).toBeLessThan(300);
      const held = SECOND + HOUR;
      const [run] = (await runs(id)).data;
      expect(await trace(id, run.id)).toEqual([
        ['start', 'completed', at(SECOND)],
        ['hold', 'completed', at(held)],
        ['welcome', 'skipped', at(held)],
      ]);
    },
  );

  it.each(Object.keys(FIRST_REQUESTS))(
    "a step doesn't see an import that ended after it, %s read first",
    async (first) => {
      const { account, call, create, sendFor, runs, trace, importJob } =
        setup();
      const id = await create({
        status: 'enabled',
        steps: [trigger(), delay('1 hour'), sendEmail()],
        connections: [link('start', 'hold'), link('hold', 'welcome')],
      });
      await sendFor();
      // Started at 11:00:00, it ends at 11:00:20, after the step at
      // 11:00:01.
      account.clock.advance(HOUR);
      await importJob(UNSUBSCRIBE_ADA, { on_conflict: 'upsert' });
      account.clock.advance(HOUR);
      const [method, url, body] = FIRST_REQUESTS[first](id);
      expect((await call(method, url, body)).status).toBeLessThan(300);
      const held = SECOND + HOUR;
      const [run] = (await runs(id)).data;
      expect(await trace(id, run.id)).toEqual([
        ['start', 'completed', at(SECOND)],
        ['hold', 'completed', at(held)],
        ['welcome', 'completed', at(held + SECOND)],
      ]);
      expect((await call('GET', `/contacts/${ADA}`)).body.unsubscribed).toBe(
        true,
      );
    },
  );
});

describe('POST /automations/{automation_id}/runs/{run_id}/cancel', () => {
  it('cancels a running run; again changes nothing; a finished one is a 422', async () => {
    const { account, call, create, sendFor, runs, getRun } = setup();
    const id = await create({ status: 'enabled' });
    const quick = await create({
      status: 'enabled',
      steps: [trigger(), sendEmail()],
      connections: [link('start', 'welcome')],
    });
    await sendFor();
    account.clock.advance(MINUTE);
    const [run] = (await runs(id)).data;
    const cancel = () =>
      call('POST', `/automations/${id}/runs/${run.id}/cancel`);
    const res = await cancel();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      object: 'automation_run',
      id: run.id,
      status: 'cancelled',
    });
    expect(await getRun(id, run.id)).toMatchObject({
      status: 'cancelled',
      completed_at: at(MINUTE),
      steps: [
        runStep('start', 'trigger', 'completed', 0, SECOND),
        runStep('hold', 'delay', 'skipped', SECOND, null),
      ],
    });
    // Resend's docs: cancelling a cancelled run succeeds and changes nothing
    // (the #219 run saw that too).
    account.clock.advance(MINUTE);
    const again = await cancel();
    expect(again.status).toBe(200);
    expect(again.body).toEqual(res.body);
    expect((await getRun(id, run.id)).completed_at).toBe(at(MINUTE));
    // The automation stays enabled.
    expect((await call('GET', `/automations/${id}`)).body.status).toBe(
      'enabled',
    );
    const [done] = (await runs(quick)).data;
    expect(done.status).toBe('completed');
    expectError(
      await call('POST', `/automations/${quick}/runs/${done.id}/cancel`),
      422,
      /completed/,
    );
    expectError(
      await call('POST', `/automations/${id}/runs/${MISSING}/cancel`),
      404,
    );
  });
});

describe('GET /automations/{automation_id}/runs', () => {
  it('filters on comma-separated statuses and refuses unknown ones', async () => {
    const { account, call, create, sendFor, runs } = setup();
    const id = await create({ status: 'enabled' });
    await sendFor();
    await sendFor();
    await sendFor();
    const [newest, middle, oldest] = (await runs(id)).data;
    await call('POST', `/automations/${id}/runs/${middle.id}/cancel`);
    account.clock.advance(MINUTE);
    const ids = async (status) =>
      (await runs(id, `?status=${status}`)).data.map((r) => r.id);
    expect(await ids('running')).toEqual([newest.id, oldest.id]);
    expect(await ids('cancelled')).toEqual([middle.id]);
    expect(await ids('running,cancelled')).toEqual([
      newest.id,
      middle.id,
      oldest.id,
    ]);
    expect(await ids('completed')).toEqual([]);
    expectError(
      await call('GET', `/automations/${id}/runs?status=running,paused`),
      422,
      /paused/,
    );
    const page = await runs(id, '?limit=1');
    expect(page.has_more).toBe(true);
    expect(page.data.map((r) => r.id)).toEqual([newest.id]);
    expectError(await call('GET', `/automations/${MISSING}/runs`), 404);
    expectError(await call('GET', `/automations/${id}/runs/${MISSING}`), 404);
  });
});

describe('setup.automations', () => {
  it('seeds automations, draining ones too', async () => {
    const { get } = setup({
      automations: [
        {
          id: SEEDED,
          name: 'Seeded',
          status: 'enabled',
          steps: [trigger(), delay('1 hour')],
          connections: [link('start', 'hold')],
        },
      ],
    });
    expect(await get(SEEDED)).toEqual({
      object: 'automation',
      id: SEEDED,
      name: 'Seeded',
      status: 'enabled',
      created_at: at(0),
      updated_at: at(0),
      steps: [trigger(), delay('1 hour')],
      connections: [{ from: 'start', to: 'hold', type: 'default' }],
    });
  });

  it('throws, naming the entry, when one breaks a rule', () => {
    const fake = createFake({ spec });
    const seed = (entry) => () => fake.createAccount({ automations: [entry] });
    expect(seed({ name: 'x', steps: [trigger()], colour: 1 })).toThrow(
      /setup\.automations\[0\]: unknown key "colour"/,
    );
    expect(seed({ name: 'x', steps: [delay('1 day')] })).toThrow(
      /setup\.automations\[0\]: .*trigger/,
    );
    expect(seed({ name: 'x', steps: [{ key: 'a', type: 'wait' }] })).toThrow(
      /setup\.automations\[0\]: steps\[0\]/,
    );
    expect(seed({ name: 'x', status: 'paused', steps: [trigger()] })).toThrow(
      /status must be one of enabled, disabled, draining/,
    );
    expect(
      seed({
        name: 'x',
        steps: [trigger(), sendEmail('news', { topic_id: NEWS })],
        connections: [link('start', 'news')],
      }),
    ).toThrow(/setup\.automations\[0\]: .*"news".*topic/);
    expect(
      seed({
        name: 'x',
        steps: [trigger(), skipRepeats({ skip: 'for', duration: '91 days' })],
        connections: [link('start', 'once')],
      }),
    ).toThrow(/setup\.automations\[0\]: .*"once".*90 days/);
    expect(
      seed({
        name: 'x',
        steps: [trigger(), skipRepeats({ skip: 'always' })],
        connections: [link('start', 'once')],
      }),
    ).not.toThrow();
    expect(
      seed({
        name: 'x',
        steps: [trigger(), topicUpdate('opt_in', NEWS)],
        connections: [link('start', 'topic')],
      }),
    ).toThrow(/setup\.automations\[0\]: .*"topic".*topic/);
    expect(
      seed({
        name: 'x',
        steps: [
          trigger(),
          { key: 'topic', type: 'topic_update', config: { topic_id: NEWS } },
        ],
        connections: [link('start', 'topic')],
      }),
    ).toThrow(/subscription/);
    expect(() =>
      fake.createAccount({
        topics: [{ id: NEWS, name: 'News' }],
        automations: [
          {
            name: 'x',
            steps: [trigger(), topicUpdate('opt_out')],
            connections: [link('start', 'topic')],
          },
        ],
      }),
    ).not.toThrow();
    expect(seed({ steps: [trigger()] })).toThrow(/needs a name/);
    // Left out means none; null is not a list.
    expect(seed({ name: 'x', steps: [trigger()], connections: null })).toThrow(
      /setup\.automations\[0\]: connections must be an array/,
    );
    expect(seed({ name: 'x', steps: [trigger()] })).not.toThrow();
    expect(() =>
      fake.createAccount({
        automations: [
          { id: SEEDED, name: 'a', steps: [trigger()] },
          { id: SEEDED, name: 'b', steps: [trigger()] },
        ],
      }),
    ).toThrow(/setup\.automations\[1\]: the id .* is used twice/);
  });
});
