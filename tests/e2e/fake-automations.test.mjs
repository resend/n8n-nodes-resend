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
const BOB = 'c0000000-0000-4000-8000-00000000000b';
const NEWS = '70c10000-0000-4000-8000-000000000001';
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

/** A fake with one account, set up with `accountSetup`, and request helpers. */
function setup(accountSetup = PEOPLE) {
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
  /** An automation (`user.created`, then a day's delay unless given). */
  const create = async (fields = {}) => {
    const res = await call('POST', '/automations', {
      name: 'Welcome',
      steps: [trigger(), delay('1 day')],
      connections: [link('start', 'hold')],
      ...fields,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id;
  };
  const get = async (id) => (await call('GET', `/automations/${id}`)).body;
  const send = (body, headers) => call('POST', '/events/send', body, headers);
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
  };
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

  it('refuses a graph Resend could not run, with 422', async () => {
    const { call } = setup();
    const post = (steps, connections = []) =>
      call('POST', '/automations', { name: 'Bad', steps, connections });
    expectError(await post([delay('1 day')]), 422, /trigger/);
    expectError(
      await post([trigger(), delay('1 day', 'start')]),
      422,
      /"start".*twice/,
    );
    expectError(
      await post([trigger()], [link('start', 'nowhere')]),
      422,
      /"nowhere"/,
    );
    expectError(
      await post([trigger(), delay('soon')], [link('start', 'hold')]),
      422,
      /duration/,
    );
    // Resend's docs: a delay or a wait lasts 30 days at most.
    expectError(
      await post([trigger(), delay('31 days')], [link('start', 'hold')]),
      422,
      /30 days/,
    );
    expectError(
      await post(
        [trigger(), delay('1 hour', 'a'), delay('1 hour', 'b')],
        [link('start', 'a'), link('a', 'b'), link('b', 'a')],
      ),
      422,
      /cycle/,
    );
    // A run follows one path: one connection of each type per step.
    expectError(
      await post(
        [trigger(), delay('1 hour', 'a'), delay('1 hour', 'b')],
        [link('start', 'a'), link('start', 'b')],
      ),
      422,
      /"start".*default/,
    );
    expectError(
      await post(
        [trigger(), { key: 'add', type: 'add_to_segment', config: {} }],
        [link('start', 'add')],
      ),
      422,
      /segment_id/,
    );
    expectError(
      await post(
        [trigger(), condition('check', rule('event.plan', 'like', 'pro'))],
        [link('start', 'check')],
      ),
      422,
      /operator/,
    );
    // Resend's docs: a wait's filter rule can't read `wait_events`.
    expectError(
      await post(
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
      ),
      422,
      /wait_events/,
    );
    expect((await call('GET', '/automations')).body.data).toEqual([]);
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
    const optOut = await call('PATCH', `/contacts/${ADA}/topics`, {
      topics: [{ id: NEWS, subscription: 'opt_out' }],
    });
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
    expect(seed({ steps: [trigger()] })).toThrow(/needs a name/);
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
