import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CHAOS_SKIP,
  caseRng,
  chaosDelay,
  hash32,
  MAX_DELAY_MS,
  MODES,
  modeOf,
  mulberry32,
  mutateResponse,
  mutateWithChanges,
  TINY_PAGES,
} from '../../e2e/fake/chaos.mjs';
import { createClock } from '../../e2e/fake/clock.mjs';
import { createFake } from '../../e2e/fake/engine.mjs';
import { fill } from '../../e2e/fake/fill.mjs';
import { buildRoutes } from '../../e2e/fake/routes.mjs';
import { createValidator } from '../../e2e/fake/validate.mjs';
import {
  CHAOS_OUTPUT_TRANSFORMS,
  chaosCase,
  chaosRounds,
  chaosSummary,
  chaosTally,
  chaosVerdict,
  planChaos,
  rerunCommand,
} from '../../e2e/runner/chaos.mjs';
import {
  latestVersion,
  listNodeOperations,
} from '../../e2e/runner/node-description.mjs';
import { chaosSummaryLine, formatReport } from '../../e2e/runner/report.mjs';
import { E2E_OAUTH_CLIENT_ID } from '../../e2e/runner/workflow.mjs';
import { listOperations, loadSpec } from '../../e2e/spec/load.mjs';
import { deref } from '../../e2e/spec/ref.mjs';
import { Resend } from '../../nodes/Resend/Resend.node';

const { spec } = loadSpec();
const routes = buildRoutes(listOperations(spec), spec);
const validator = createValidator(spec);
const isObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const BODY_MODES = MODES.filter((m) => !['tinyPages', 'slow'].includes(m));

// ---------- sample bodies ----------

const fillCtx = { spec, clock: createClock(), newId: randomUUID };

/**
 * What `fill` needs to fill every property `schema` declares, not only the
 * required ones: each property's own seed, two filled items per array, and
 * a leaf's spec example (fill's own default otherwise; a UUID for `uuid`).
 */
function seedOf(schema, depth) {
  const node = deref(spec, schema);
  if (!isObject(node) || depth > 5) return undefined;
  const branches = node.oneOf ?? node.anyOf;
  if (branches) {
    const branch =
      branches.find((b) => deref(spec, b).type !== 'null') ?? branches[0];
    return seedOf(branch, depth + 1);
  }
  const props = {};
  for (const part of [node, ...(node.allOf ?? []).map((p) => deref(spec, p))]) {
    Object.assign(props, part.properties);
  }
  const type = Array.isArray(node.type)
    ? node.type.find((t) => t !== 'null')
    : node.type;
  if (type === 'array') {
    return node.items
      ? [sample(node.items, depth + 1), sample(node.items, depth + 1)]
      : undefined;
  }
  if (Object.keys(props).length > 0) {
    return Object.fromEntries(
      Object.entries(props).map(([k, s]) => [k, seedOf(s, depth + 1)]),
    );
  }
  if (node.example !== undefined && typeof node.example !== 'object') {
    return node.example;
  }
  return node.format === 'uuid' ? randomUUID() : undefined;
}

/** A filled sample of `schema` with every declared property. */
const sample = (schema, depth = 0) =>
  fill(schema, seedOf(schema, depth), fillCtx);

/** Every list and get operation with its 2xx schema and a sample body. */
const readOperations = routes
  .filter((route) => route.kind === 'list' || route.kind === 'get')
  .map((route) => {
    const status = Number(
      Object.keys(route.operation.op.responses)
        .filter((code) => /^2\d\d$/.test(code))
        .sort()[0],
    );
    const raw =
      route.operation.op.responses[status]?.content?.['application/json']
        ?.schema;
    return {
      key: route.key,
      operation: route.operation,
      status,
      schema: validator.responseSchema(route.operation, status),
      body: raw === undefined ? undefined : sample(raw),
    };
  });

const opNamed = (key) => readOperations.find((o) => o.key === key);

/** Every value at `key` anywhere in `value`, with its JSON pointer. */
function valuesAt(value, key, pointer = '', out = []) {
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) {
      valuesAt(item, key, `${pointer}/${i}`, out);
    }
  } else if (isObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (k === key) out.push([`${pointer}/${k}`, v]);
      valuesAt(v, key, `${pointer}/${k}`, out);
    }
  }
  return out;
}

const strings = (value) =>
  typeof value === 'string'
    ? [value]
    : Array.isArray(value)
      ? value.flatMap(strings)
      : isObject(value)
        ? Object.values(value).flatMap(strings)
        : [];

// ---------- mutateResponse ----------

describe('mutateResponse', () => {
  it('has the sample bodies it needs: every list and get operation, valid', () => {
    expect(readOperations.length).toBeGreaterThanOrEqual(60);
    for (const op of readOperations) {
      expect(op.body, op.key).toBeDefined();
      expect(
        validator.validateResponse(op.operation, op.status, op.body),
        op.key,
      ).toEqual([]);
    }
  });

  it.each(MODES)(
    'keeps every %s body valid across all list and get operations',
    (mode) => {
      for (const op of readOperations) {
        for (const seed of [1, 2, 3, 4, 5]) {
          const before = structuredClone(op.body);
          const body = mutateResponse(
            op.body,
            op.schema,
            mulberry32(seed),
            mode,
          );
          expect(op.body, `${op.key} input`).toEqual(before);
          expect(
            validator.validateResponse(op.operation, op.status, body),
            `${mode} ${op.key} seed ${seed}`,
          ).toEqual([]);
        }
      }
    },
  );

  it.each(BODY_MODES)('changes many bodies in %s mode', (mode) => {
    const changed = readOperations.filter(
      (op) =>
        JSON.stringify(
          mutateResponse(op.body, op.schema, mulberry32(7), mode),
        ) !== JSON.stringify(op.body),
    );
    expect(changed.length, mode).toBeGreaterThanOrEqual(30);
  });

  it.each(['tinyPages', 'slow'])(
    'leaves the body as it is in %s mode',
    (mode) => {
      for (const op of readOperations) {
        expect(
          mutateResponse(op.body, op.schema, mulberry32(1), mode),
        ).toStrictEqual(op.body);
      }
    },
  );

  it('never touches an id or an object name', () => {
    for (const mode of MODES) {
      for (const op of readOperations) {
        const body = mutateResponse(op.body, op.schema, mulberry32(3), mode);
        for (const key of ['id', 'object']) {
          const kept = new Map(valuesAt(body, key));
          for (const [pointer, value] of valuesAt(op.body, key)) {
            // Under an emptied list or a dropped parent it is gone with it.
            if (!kept.has(pointer)) continue;
            expect(kept.get(pointer), `${mode} ${op.key} ${pointer}`).toBe(
              value,
            );
          }
        }
      }
    }
  });

  it('drops only optional fields, and some of them', () => {
    const op = opNamed('GET /contacts');
    const { body, changes } = mutateWithChanges(
      op.body,
      op.schema,
      mulberry32(1),
      'dropOptional',
    );
    expect(changes.length).toBeGreaterThan(0);
    expect(changes.every((c) => c.startsWith('drop /'))).toBe(true);
    const items = body.data ?? [];
    const kept = items.flatMap(Object.keys);
    expect(kept.length).toBeLessThan(op.body.data.flatMap(Object.keys).length);
  });

  it('sets nullable fields to null, and no other', () => {
    const op = opNamed('GET /contacts');
    const { body, changes } = mutateWithChanges(
      op.body,
      op.schema,
      mulberry32(1),
      'nulls',
    );
    expect(changes.length).toBeGreaterThan(0);
    const nulled = body.data.flatMap((item) =>
      Object.entries(item)
        .filter(([, v]) => v === null)
        .map(([k]) => k),
    );
    expect(nulled.length).toBeGreaterThan(0);
    // The contact list's nullable fields (spec: type [string, null]).
    expect(new Set(nulled)).toEqual(
      new Set(nulled.filter((k) => ['first_name', 'last_name'].includes(k))),
    );
  });

  it('adds the same unknown fields to the body and every list item', () => {
    const op = opNamed('GET /contacts');
    const body = mutateResponse(
      op.body,
      op.schema,
      mulberry32(4),
      'extraFields',
    );
    const declared = new Set(Object.keys(op.body));
    const extras = Object.keys(body).filter((k) => !declared.has(k));
    expect(extras.length).toBeGreaterThanOrEqual(1);
    const itemDeclared = new Set(Object.keys(op.body.data[0]));
    for (const item of body.data) {
      const itemExtras = Object.keys(item).filter((k) => !itemDeclared.has(k));
      expect(itemExtras).toEqual(extras);
    }
  });

  it('empties some lists', () => {
    const emptied = readOperations.filter((op) => {
      const { changes } = mutateWithChanges(
        op.body,
        op.schema,
        mulberry32(2),
        'emptyLists',
      );
      return changes.some((c) => c.startsWith('empty /'));
    });
    expect(emptied.length).toBeGreaterThan(10);
    const op = opNamed('GET /contacts');
    const empties = [1, 2, 3, 4, 5, 6, 7, 8].map(
      (seed) =>
        mutateResponse(op.body, op.schema, mulberry32(seed), 'emptyLists').data
          .length,
    );
    expect(empties).toContain(0);
  });

  it('writes long and Unicode strings, within a budget per body', () => {
    const op = opNamed('GET /contacts');
    const body = mutateResponse(
      op.body,
      op.schema,
      mulberry32(5),
      'longStrings',
    );
    const all = strings(body);
    expect(all.some((s) => s.length >= 1000)).toBe(true);
    expect(all.some((s) => [...s].some((ch) => ch.codePointAt(0) > 127))).toBe(
      true,
    );
    const added = all.join('').length - strings(op.body).join('').length;
    expect(added).toBeLessThanOrEqual(200_000);
  });

  it('gives the same output for the same seed, and another for another', () => {
    const op = opNamed('GET /contacts');
    for (const mode of BODY_MODES) {
      const a = mutateResponse(op.body, op.schema, mulberry32(11), mode);
      const b = mutateResponse(op.body, op.schema, mulberry32(11), mode);
      expect(a, mode).toEqual(b);
    }
    const outputs = new Set(
      [11, 12, 13, 14].map((seed) =>
        JSON.stringify(
          mutateResponse(op.body, op.schema, mulberry32(seed), 'nulls'),
        ),
      ),
    );
    expect(outputs.size).toBeGreaterThan(1);
  });

  it('refuses a mode it does not know', () => {
    const op = opNamed('GET /contacts');
    expect(() =>
      mutateResponse(op.body, op.schema, mulberry32(1), 'sideways'),
    ).toThrow(/Unknown chaos mode "sideways"/);
  });
});

describe('seeds and modes', () => {
  it('mulberry32 is a repeatable generator in [0, 1)', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const values = Array.from({ length: 100 }, () => a());
    expect(values).toEqual(Array.from({ length: 100 }, () => b()));
    expect(values.every((v) => v >= 0 && v < 1)).toBe(true);
    expect(new Set(values).size).toBe(100);
  });

  it('hash32 is a stable 32-bit hash', () => {
    expect(hash32('1:topics')).toBe(hash32('1:topics'));
    expect(hash32('1:topics')).not.toBe(hash32('2:topics'));
    expect(Number.isInteger(hash32('é🙂'))).toBe(true);
    expect(hash32('é🙂')).toBeGreaterThanOrEqual(0);
    expect(hash32('é🙂')).toBeLessThan(2 ** 32);
  });

  it('picks the mode of round r of seed s as MODES[(s + r) % 7]', () => {
    expect(MODES).toEqual([
      'dropOptional',
      'nulls',
      'extraFields',
      'emptyLists',
      'tinyPages',
      'longStrings',
      'slow',
    ]);
    expect(modeOf(1)).toBe('nulls');
    expect(modeOf(7)).toBe('dropOptional');
    expect(chaosRounds(1, 3)).toEqual([
      { round: 0, seed: 1, mode: 'nulls' },
      { round: 1, seed: 2, mode: 'extraFields' },
      { round: 2, seed: 3, mode: 'emptyLists' },
    ]);
    // Round r of seed s is round 0 of seed s + r.
    expect(chaosRounds(5, 4).slice(2)).toEqual(
      chaosRounds(7, 2).map((r) => ({ ...r, round: r.round + 2 })),
    );
  });

  it("gives each case its own rng from the round's seed and its name", () => {
    const draw = (rng) => [rng(), rng(), rng()];
    expect(draw(caseRng(3, 'topics: crud'))).toEqual(
      draw(mulberry32(hash32('3:topics: crud'))),
    );
    expect(draw(caseRng(3, 'topics: crud'))).not.toEqual(
      draw(caseRng(3, 'contacts: crud')),
    );
  });

  it('delays a slow response by at most MAX_DELAY_MS', () => {
    expect(MAX_DELAY_MS).toBeLessThanOrEqual(1200);
    const rng = mulberry32(9);
    const delays = Array.from({ length: 200 }, () => chaosDelay(rng));
    expect(delays.every((d) => Number.isInteger(d) && d >= 0)).toBe(true);
    expect(Math.max(...delays)).toBeLessThanOrEqual(MAX_DELAY_MS);
    expect(delays.filter((d) => d > 0).length).toBeGreaterThan(50);
  });
});

// ---------- the fake in chaos mode ----------

/** A fake whose accounts run in chaos `mode`, and a request helper. */
function chaosFake(mode, { seed = 1, setup = {}, names = ['case A'] } = {}) {
  const fake = createFake({ spec, chaos: { seed, mode } });
  const accounts = names.map((name, i) => {
    const account = fake.createAccount(setup, { name });
    fake.registerKey(`re_chaos_${i}`, { account, step: `Step ${i}` });
    return account;
  });
  const call = (method, url, body, key = 're_chaos_0') =>
    fake.handle({
      method,
      url,
      headers: {
        authorization: `Bearer ${key}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? Buffer.from(JSON.stringify(body)) : undefined,
    });
  return { fake, accounts, call };
}

const CONTACTS = Array.from({ length: 6 }, (_, i) => ({
  email: `person${i}@example.com`,
  first_name: `First ${i}`,
  last_name: `Last ${i}`,
}));

describe('the fake in chaos mode', () => {
  it('refuses a chaos setting it does not know', () => {
    expect(() => createFake({ spec, chaos: { seed: 1, mode: 'x' } })).toThrow(
      /chaos mode must be one of/,
    );
    expect(() =>
      createFake({ spec, chaos: { seed: 1.5, mode: 'nulls' } }),
    ).toThrow(/chaos seed must be an integer/);
  });

  it('bends 2xx responses within the schema and records what it did', async () => {
    const { fake, accounts, call } = chaosFake('nulls', {
      setup: { contacts: CONTACTS },
    });
    const res = await call('GET', '/contacts');
    expect(res.status).toBe(200);
    const record = fake.records.at(-1);
    expect(record.chaos.mode).toBe('nulls');
    expect(record.chaos.changes.length).toBeGreaterThan(0);
    expect(record.response).toBe(res.body);
    expect(res.body.data.some((c) => c.first_name === null)).toBe(true);
    expect(fake.violations).toEqual([]);
    // The store keeps the real contacts.
    const stored = [...accounts[0].store.collection('/contacts').values()];
    expect(stored.every((c) => c.first_name !== null)).toBe(true);
  });

  it('leaves error responses alone', async () => {
    const { fake, call } = chaosFake('extraFields');
    const res = await call(
      'GET',
      '/contacts/00000000-0000-4000-8000-000000000000',
    );
    expect(res.status).toBe(404);
    expect(Object.keys(res.body).sort()).toEqual([
      'message',
      'name',
      'statusCode',
    ]);
    expect(fake.records.at(-1).chaos).toBeUndefined();
  });

  it("leaves n8n's own OAuth token refresh alone", async () => {
    expect(CHAOS_SKIP.has('POST /oauth/token')).toBe(true);
    const fake = createFake({ spec, chaos: { seed: 1, mode: 'extraFields' } });
    const account = fake.createAccount({}, { name: 'oauth' });
    fake.registerKey('re_oauth_One', {
      account,
      step: 'One',
      kind: 'oauth',
      refreshToken: 'rt_re_oauth_One',
      clientId: E2E_OAUTH_CLIENT_ID,
    });
    const res = await fake.handle({
      method: 'POST',
      url: '/oauth/token',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: Buffer.from(
        new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: 'rt_re_oauth_One',
          client_id: E2E_OAUTH_CLIENT_ID,
        }).toString(),
      ),
    });
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).some((k) => /chaos/i.test(k))).toBe(false);
    expect(fake.records.at(-1).chaos).toBeUndefined();
  });

  it(`pages the first ${TINY_PAGES} list responses per route by 1 in tinyPages mode`, async () => {
    const { fake, call } = chaosFake('tinyPages', {
      setup: {
        topics: ['A', 'B', 'C', 'D', 'E', 'F'].map((name) => ({ name })),
        segments: [{ name: 'S1' }, { name: 'S2' }],
      },
    });
    const sizes = [];
    for (let i = 0; i < TINY_PAGES + 1; i++) {
      const res = await call('GET', '/topics?limit=100');
      sizes.push([res.body.data.length, res.body.has_more]);
    }
    expect(sizes).toEqual([
      [1, true],
      [1, true],
      [1, true],
      [6, false],
    ]);
    expect(fake.records.map((r) => r.chaos?.pageSize)).toEqual([
      1,
      1,
      1,
      undefined,
    ]);
    // `record.query` keeps the limit the request sent.
    expect(fake.records.every((r) => r.query.limit === '100')).toBe(true);
    // Another route counts its own pages.
    const segments = await call('GET', '/segments');
    expect(fake.records.at(-1).chaos.pageSize).toBe(1);
    expect([segments.body.data.length, segments.body.has_more]).toEqual([
      1,
      true,
    ]);
  });

  it('holds slow answers back by their delay, at most MAX_DELAY_MS', async () => {
    // Seed 50 draws no delay for the case's first answer, then 107 ms.
    const { fake, call } = chaosFake('slow', {
      seed: 50,
      setup: { topics: [{ name: 'News' }] },
    });
    const took = [];
    for (let i = 0; i < 2; i++) {
      const started = performance.now();
      const res = await call('GET', '/topics');
      took.push(performance.now() - started);
      expect(res.body.data.map((t) => t.name)).toEqual(['News']);
      expect(Object.keys(res.body).sort()).toEqual([
        'data',
        'has_more',
        'object',
      ]);
    }
    const delays = fake.records.map((r) => r.chaos.delayMs);
    expect(delays[0]).toBe(0);
    expect(delays[1]).toBeGreaterThan(0);
    expect(delays[1]).toBeLessThanOrEqual(MAX_DELAY_MS);
    expect(took[1]).toBeGreaterThanOrEqual(delays[1] - 5);
    expect(chaosTally(fake.records)).toEqual({ answers: 2, changed: 1 });
  });

  it('counts a tiny page as changed only when it cut the page', async () => {
    const one = chaosFake('tinyPages', { setup: { topics: [{ name: 'A' }] } });
    const res = await one.call('GET', '/topics');
    expect([res.body.data.length, res.body.has_more]).toEqual([1, false]);
    expect(one.fake.records.at(-1).chaos).toEqual({ mode: 'tinyPages' });
    // A request for one item per page gets what it asked for.
    const six = chaosFake('tinyPages', {
      setup: {
        topics: ['A', 'B', 'C', 'D', 'E', 'F'].map((name) => ({ name })),
      },
    });
    const asked = await six.call('GET', '/topics?limit=1');
    expect([asked.body.data.length, asked.body.has_more]).toEqual([1, true]);
    expect(six.fake.records.at(-1).chaos).toEqual({ mode: 'tinyPages' });
    await six.call('GET', '/topics');
    expect(six.fake.records.at(-1).chaos).toEqual({
      mode: 'tinyPages',
      pageSize: 1,
    });
    expect(chaosTally(six.fake.records)).toEqual({ answers: 2, changed: 1 });
  });

  it('takes a tiny page only for a 2xx list answer', async () => {
    const { fake, call } = chaosFake('tinyPages', {
      setup: {
        topics: ['A', 'B', 'C', 'D', 'E', 'F'].map((name) => ({ name })),
        faults: [{ match: 'GET /topics', status: 429 }],
      },
    });
    const missing = await call(
      'GET',
      '/inboxes/00000000-0000-4000-8000-000000000000/threads',
    );
    expect(missing.status).toBe(404);
    const sizes = [];
    for (let i = 0; i < TINY_PAGES + 2; i++) {
      const res = await call('GET', '/topics');
      sizes.push(res.status === 200 ? res.body.data.length : res.status);
    }
    // The 429 and the 404 left all of the route's tiny pages.
    expect(sizes).toEqual([429, 1, 1, 1, 6]);
    expect(fake.records.map((r) => r.chaos?.pageSize)).toEqual([
      undefined,
      undefined,
      1,
      1,
      1,
      undefined,
    ]);
    const threads = fake.records[0].operationKey;
    expect(fake.records.filter((r) => r.operationKey === threads)).toHaveLength(
      1,
    );
  });

  it("replays an idempotent request's bent answer unchanged", async () => {
    const { fake } = chaosFake('extraFields');
    const post = () =>
      fake.handle({
        method: 'POST',
        url: '/topics',
        headers: {
          authorization: 'Bearer re_chaos_0',
          'content-type': 'application/json',
          'idempotency-key': 'once',
        },
        body: Buffer.from(
          JSON.stringify({ name: 'News', default_subscription: 'opt_in' }),
        ),
      });
    const first = await post();
    const replay = await post();
    expect(first.status).toBe(201);
    expect(fake.records[0].chaos.changes.length).toBeGreaterThan(0);
    expect(replay.status).toBe(first.status);
    expect(replay.body).toEqual(first.body);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    // Not bent again: no new draws, nothing new changed.
    expect(fake.records[1].chaos).toEqual({
      mode: 'extraFields',
      replayed: true,
    });
    expect(chaosTally(fake.records)).toEqual({ answers: 2, changed: 1 });
  });

  it('gives the same mutations for the same seed, whatever the case order', async () => {
    const run = async (names, order) => {
      const { fake, accounts, call } = chaosFake('nulls', {
        seed: 4,
        setup: { contacts: CONTACTS },
        names,
      });
      for (const i of order) {
        await call('GET', '/contacts', undefined, `re_chaos_${i}`);
      }
      return Object.fromEntries(
        names.map((name, i) => [
          name,
          fake.records
            .filter((r) => r.accountId === accounts[i].id)
            .map((r) => r.chaos),
        ]),
      );
    };
    const first = await run(['case A', 'case B'], [0, 0, 1, 0, 1, 1]);
    const second = await run(['case B', 'case A'], [1, 0, 0, 1, 1, 0]);
    expect(second).toEqual(first);
    expect(first['case A']).not.toEqual(first['case B']);
    expect(first['case A'].some((c) => c.changes.length > 0)).toBe(true);
  });

  it('gives an account its own chaos over the fake-wide one', async () => {
    const fake = createFake({ spec });
    const account = fake.createAccount(
      { contacts: CONTACTS },
      { name: 'x', chaos: { seed: 2, mode: 'extraFields' } },
    );
    const plain = fake.createAccount({ contacts: CONTACTS });
    fake.registerKey('re_a', { account });
    fake.registerKey('re_b', { account: plain });
    const get = (key) =>
      fake.handle({
        method: 'GET',
        url: '/contacts',
        headers: { authorization: `Bearer ${key}` },
      });
    await get('re_a');
    await get('re_b');
    expect(fake.records[0].chaos.mode).toBe('extraFields');
    expect(fake.records[1].chaos).toBeUndefined();
    expect(account.chaos).toMatchObject({
      seed: 2,
      mode: 'extraFields',
      name: 'x',
    });
    expect(plain.chaos).toBeUndefined();
  });
});

// ---------- the verdict ----------

const STEPS = [
  { name: 'Create', resource: 'topics', operation: 'create', params: {} },
  { name: 'Get', resource: 'topics', operation: 'get', params: {} },
  { name: 'Wait', clock: { advance: '1m' } },
  { name: 'List', resource: 'topics', operation: 'list', params: {} },
];
const shaped = (step, response, extra = {}) => ({
  step,
  method: 'GET',
  path: '/topics',
  operationKey: 'GET /topics',
  status: 200,
  response,
  chaos: { mode: 'nulls', changes: [] },
  ...extra,
});
const at = { file: 'topics/x.mjs', round: 0, seed: 1, mode: 'nulls' };
/** The whole verdict: `{ findings, exempted }`. */
const verdict = (steps, records, c = { name: 'topics: x', steps: STEPS }) =>
  chaosVerdict(c, { execution: { status: 'success', steps }, records, ...at });
const judge = async (...args) => (await verdict(...args)).findings;
/** A step error as n8n stores it for a step that stops on error. */
const stopped = (wraps, message, extra = {}) => ({
  message: `${wraps} (undefined)`,
  description: message,
  itemIndex: 0,
  name: 'NodeApiError',
  wraps,
  ...extra,
});

describe('chaosVerdict', () => {
  it('flags a TypeError (no httpCode) after a response as a crash', async () => {
    const message = "Cannot read properties of undefined (reading 'length')";
    const findings = await judge(
      {
        Create: {
          items: [{ error: message }],
          error: { message, itemIndex: 0 },
        },
      },
      [shaped('Create', { object: 'topic', id: 't1' })],
    );
    expect(findings).toEqual([
      expect.objectContaining({
        case: 'topics/x.mjs',
        name: 'topics: x',
        round: 0,
        seed: 1,
        mode: 'nulls',
        step: 'Create',
        operation: 'topics/create',
        kind: 'crash',
        covered: false,
        detail: expect.stringContaining(message),
        rerun: 'pnpm test:e2e --chaos --seed 1 --rounds 1 --only topics/x.mjs',
      }),
    ]);
    // A stopped node's TypeError, as n8n wraps it: still no httpCode.
    const wrapped = await judge(
      {
        Create: {
          items: [],
          error: {
            message: 'TypeError (undefined)',
            description:
              "TypeError: Cannot read properties of undefined (reading 'x')",
          },
        },
      },
      [shaped('Create', { object: 'topic', id: 't1' })],
    );
    expect(wrapped.map((f) => f.kind)).toEqual(['crash']);
  });

  it('does not count an API error, which has an httpCode', async () => {
    const findings = await judge(
      {
        Get: {
          items: [{ error: 'Not Found (404)', statusCode: 404 }],
          error: { message: 'Not Found (404)', httpCode: 404, itemIndex: 0 },
        },
      },
      [shaped('Get', { object: 'topic', id: 't1' })],
    );
    expect(findings).toEqual([]);
  });

  it('flags a node error with no 2xx answer at its step as a crash', async () => {
    // nulls gave "Get" a `name: null`; "List" read it through an expression
    // and the node threw before it sent anything.
    const message = "Cannot read properties of null (reading 'trim')";
    const get = shaped('Get', { object: 'topic', id: 't1', name: null });
    get.chaos.changes = ['null /name'];
    const findings = await judge(
      {
        Get: { items: [{ object: 'topic', id: 't1', name: null }] },
        List: { items: [], error: stopped('TypeError', message) },
      },
      [get],
    );
    expect(findings).toEqual([
      expect.objectContaining({
        step: 'List',
        operation: 'topics/list',
        kind: 'crash',
        errorClass: 'TypeError',
        covered: false,
        detail: expect.stringContaining(message),
        // The answer chaos bent last, before the error: the step's own, else
        // an earlier step's.
        request: expect.objectContaining({ step: 'Get', path: '/topics' }),
        changes: ['null /name'],
      }),
    ]);
    // With no answer chaos bent before it, the finding has no evidence.
    const bare = await judge(
      { List: { items: [], error: stopped('TypeError', message) } },
      [],
    );
    expect(bare.map((f) => [f.kind, f.errorClass, f.request])).toEqual([
      ['crash', 'TypeError', undefined],
    ]);
  });

  it('exempts a node error on its parameters before any request, and lists it', async () => {
    // dropOptional left "Batch add" without `data`: the case's expression
    // over it came out empty, and the node turned the step down.
    const error = {
      message: 'Provide at least one suppression ID to remove',
      itemIndex: 0,
      name: 'NodeOperationError',
    };
    const { findings, exempted } = await verdict(
      { List: { items: [], error } },
      [shaped('Get', { object: 'topic', id: 't1' })],
    );
    expect(findings).toEqual([]);
    expect(exempted).toEqual([
      expect.objectContaining({
        step: 'List',
        reason: 'parameters',
        errorClass: 'NodeOperationError',
        message: error.message,
      }),
    ]);
    // Once the step has called the API, the node's own error counts: it
    // may have turned down an answer.
    const answered = await judge({ List: { items: [], error } }, [
      shaped('List', { object: 'list', data: [] }),
    ]);
    expect(answered.map((f) => [f.kind, f.errorClass])).toEqual([
      ['crash', 'NodeOperationError'],
    ]);
  });

  it('exempts n8n expression errors, and lists each one', async () => {
    const message = "Referenced node doesn't exist";
    const { findings, exempted } = await verdict(
      {
        Create: { items: [], error: stopped('ExpressionError', message) },
        Get: {
          items: [],
          error: { message, itemIndex: 0, name: 'ExpressionError' },
        },
        List: {
          items: [],
          error: stopped('ExpressionExtensionError', 'toInt() only on numbers'),
        },
      },
      [shaped('Create', { object: 'topic', id: 't1' })],
    );
    expect(findings).toEqual([]);
    expect(exempted).toEqual([
      expect.objectContaining({
        case: 'topics/x.mjs',
        round: 0,
        seed: 1,
        mode: 'nulls',
        step: 'Create',
        operation: 'topics/create',
        reason: 'expression',
        errorClass: 'ExpressionError',
        message: `ExpressionError (undefined) — ${message}`,
        rerun: 'pnpm test:e2e --chaos --seed 1 --rounds 1 --only topics/x.mjs',
      }),
      expect.objectContaining({ step: 'Get', reason: 'expression' }),
      expect.objectContaining({
        step: 'List',
        reason: 'expression',
        errorClass: 'ExpressionExtensionError',
      }),
    ]);
  });

  it('does not count the error the case expects at that step', async () => {
    const message = 'Limit Wait Time is not a valid date';
    const c = {
      name: 'topics: x',
      steps: STEPS,
      expect: { steps: { Create: { error: { message: /Limit Wait Time/ } } } },
    };
    const steps = {
      Create: { items: [{ error: message }], error: { message, itemIndex: 0 } },
    };
    const records = [shaped('Create', { object: 'topic', id: 't1' })];
    const { findings, exempted } = await verdict(steps, records, c);
    expect(findings).toEqual([]);
    expect(exempted).toEqual([
      expect.objectContaining({
        step: 'Create',
        reason: 'expected',
        message,
      }),
    ]);
    const other = {
      ...c,
      expect: { steps: { Create: { error: { message: /something else/ } } } },
    };
    expect((await judge(steps, records, other)).map((f) => f.kind)).toEqual([
      'crash',
    ]);
  });

  it('flags a body key that no output item has as dropped', async () => {
    const findings = await judge(
      { Get: { items: [{ object: 'topic', id: 't1' }] } },
      [shaped('Get', { object: 'topic', id: 't1', name: null, chaos_x: 1 })],
    );
    expect(findings).toEqual([
      expect.objectContaining({
        step: 'Get',
        operation: 'topics/get',
        kind: 'dropped',
        covered: false,
        keys: ['name', 'chaos_x'],
        detail: expect.stringMatching(/name, chaos_x/),
      }),
    ]);
  });

  it("judges a list body by its items' keys, not its envelope", async () => {
    const page = (items, hasMore) => ({
      object: 'list',
      has_more: hasMore,
      data: items,
    });
    const records = [
      shaped('List', page([{ id: 'a', name: 'A' }], true)),
      shaped('List', page([{ id: 'b', name: 'B', extra: true }], false)),
    ];
    const items = [
      { id: 'a', name: 'A' },
      { id: 'b', name: 'B' },
    ];
    const findings = await judge({ List: { items } }, records);
    expect(findings.map((f) => [f.kind, f.keys])).toEqual([
      ['dropped', ['extra']],
    ]);
    expect(
      await judge({ List: { items: [...items, { extra: true }] } }, records),
    ).toEqual([]);
    // An empty list has no keys to drop.
    expect(
      await judge({ List: { items: [] } }, [shaped('List', page([], false))]),
    ).toEqual([]);
    // Nor has a list without its optional `data` (dropOptional): its
    // envelope keys aren't the node's to output.
    for (const bare of [{ object: 'list' }, { object: 'list', has_more: 0 }]) {
      expect(
        await judge({ List: { items: [] } }, [shaped('List', bare)]),
      ).toEqual([]);
    }
  });

  it('counts the items of a list an output item carries whole', async () => {
    // inboxThreads addLabels and setLabels output the answer's list
    // envelope as one item, not one item per label.
    const labels = (...items) => ({ object: 'list', data: items });
    const response = labels(
      { id: 'a', name: 'A', color: '#fff', chaos_x: null },
      { id: 'b', name: 'B', color: '#000', chaos_x: null },
    );
    const records = [shaped('List', response)];
    expect(await judge({ List: { items: [response] } }, records)).toEqual([]);
    const thin = labels({ id: 'a', name: 'A' }, { id: 'b', name: 'B' });
    const findings = await judge({ List: { items: [thin] } }, records);
    expect(findings.map((f) => [f.kind, f.keys])).toEqual([
      ['dropped', ['color', 'chaos_x']],
    ]);
  });

  it('marks dropped data of an operation that reshapes its output as covered', async () => {
    const steps = { Get: { items: [{ object: 'topic', id: 't1' }] } };
    const records = [shaped('Get', { object: 'topic', id: 't1', name: 'x' })];
    const { findings } = await chaosVerdict(
      { name: 'topics: x', steps: STEPS },
      {
        execution: { status: 'success', steps },
        records,
        transforms: { 'topics/get': true },
        ...at,
      },
    );
    expect(findings.map((f) => [f.kind, f.covered])).toEqual([
      ['dropped', true],
    ]);
  });

  it('skips steps that did not run, clock steps and requests chaos left alone', async () => {
    const findings = await judge(
      {
        Wait: { items: [], error: { message: 'boom' } },
        Get: { items: [{ id: 't1' }] },
      },
      [
        shaped('Wait', { now: 'x' }),
        // A 404 and n8n's own token refresh: no chaos, nothing to judge.
        shaped('Get', { statusCode: 404 }, { status: 404, chaos: undefined }),
        shaped('Get', { access_token: 'x' }, { chaos: undefined }),
      ],
    );
    expect(findings).toEqual([]);
  });

  it('lists transforms as resource/operation of a node operation', () => {
    const description = new Resend().description;
    const operations = new Set(
      listNodeOperations(description, latestVersion(description)).map(
        (o) => `${o.resource}/${o.operation}`,
      ),
    );
    expect(Object.keys(CHAOS_OUTPUT_TRANSFORMS).length).toBeGreaterThan(0);
    for (const [key, value] of Object.entries(CHAOS_OUTPUT_TRANSFORMS)) {
      expect(key).toMatch(/^[a-zA-Z]+\/[a-zA-Z]+$/);
      expect(operations).toContain(key);
      expect(value).toBe(true);
    }
  });

  it("covers contactProperties/update, which outputs the update's answer", async () => {
    // The node reads the property first (GET), to send a numeric fallback
    // as a number; its output is the PATCH answer, not the lookup.
    const id = 'b6d24b8e-af0b-4c3c-be0c-359bbd97381e';
    const steps = [
      {
        name: 'Update',
        resource: 'contactProperties',
        operation: 'update',
        params: {},
      },
    ];
    const property = { object: 'contact_property', id };
    const { findings } = await chaosVerdict(
      { name: 'contacts: x', steps },
      {
        execution: {
          status: 'success',
          steps: { Update: { items: [property] } },
        },
        records: [
          shaped('Update', { ...property, key: 'seats', type: 'number' }),
          shaped('Update', property, { method: 'PATCH' }),
        ],
        ...at,
      },
    );
    expect(findings.map((f) => [f.kind, f.keys, f.covered])).toEqual([
      ['dropped', ['key', 'type'], true],
    ]);
  });
});

// ---------- planning and the report ----------

describe('planChaos', () => {
  const loaded = [
    { file: 'a.mjs', case: { name: 'A', steps: [{ name: 's' }] } },
    { file: 'b.mjs', case: { name: 'B', kind: 'server', run() {} } },
    { file: 'c.mjs', error: 'cannot import' },
    { file: 'd.mjs', case: { name: 'D', steps: [{ name: 's' }] } },
  ];

  it('runs every workflow case once per round, and skips server cases', () => {
    const plan = planChaos(loaded, { seed: 6, rounds: 2 });
    expect(plan.rounds).toEqual([
      { round: 0, seed: 6, mode: 'slow' },
      { round: 1, seed: 7, mode: 'dropOptional' },
    ]);
    expect(
      plan.runs.map((r) => [r.entry.file, r.round, r.seed, r.mode]),
    ).toEqual([
      ['a.mjs', 0, 6, 'slow'],
      ['d.mjs', 0, 6, 'slow'],
      ['a.mjs', 1, 7, 'dropOptional'],
      ['d.mjs', 1, 7, 'dropOptional'],
    ]);
    expect(plan.skipped).toEqual([
      {
        file: 'b.mjs',
        name: 'B',
        reason: 'a server case has no steps to judge',
      },
    ]);
    expect(plan.broken.map((e) => e.file)).toEqual(['c.mjs']);
  });

  it('prints a command that reruns one finding exactly', () => {
    expect(rerunCommand({ seed: 3, case: 'contacts/crud.mjs' })).toBe(
      'pnpm test:e2e --chaos --seed 3 --rounds 1 --only contacts/crud.mjs',
    );
  });
});

describe('chaosCase', () => {
  it('stops a step on error unless the case expects an error there', () => {
    const c = {
      name: 'topics: x',
      steps: [
        { name: 'Create', resource: 'topics', operation: 'create' },
        { name: 'Get missing', resource: 'topics', operation: 'get' },
        { name: 'Wait', clock: { advance: '1m' } },
        {
          name: 'List',
          resource: 'topics',
          operation: 'list',
          continueOnFail: false,
        },
      ],
      expect: {
        steps: {
          'Get missing': { error: { statusCode: 404 } },
          List: { items: 0 },
        },
      },
    };
    const before = structuredClone(c);
    const chaotic = chaosCase(c);
    expect(chaotic.steps.map((step) => step.continueOnFail)).toEqual([
      false,
      undefined,
      undefined,
      false,
    ]);
    // The steps keep their names, and the case itself is left as it was.
    expect(chaotic.steps.map((step) => step.name)).toEqual(
      c.steps.map((step) => step.name),
    );
    expect(chaotic.expect).toBe(c.expect);
    expect(c).toEqual(before);
  });
});

describe('chaosTally and chaosSummary', () => {
  it('counts the answers chaos could bend and those it changed', () => {
    expect(
      chaosTally([
        { chaos: { mode: 'nulls', changes: ['null /a'] } },
        { chaos: { mode: 'nulls', changes: [] } },
        { chaos: { mode: 'tinyPages', pageSize: 1 } },
        { chaos: { mode: 'tinyPages' } },
        { chaos: { mode: 'slow', delayMs: 0 } },
        { chaos: { mode: 'slow', delayMs: 300 } },
        { status: 404 },
      ]),
    ).toEqual({ answers: 6, changed: 3 });
  });

  it('sums case runs, answers and findings up', () => {
    const results = [
      {
        status: 'passed',
        bent: { answers: 3, changed: 1 },
        findings: [],
        exempted: [{ reason: 'expected' }, { reason: 'expression' }],
      },
      {
        status: 'failed',
        bent: { answers: 2, changed: 2 },
        findings: [{ covered: false }, { covered: true }],
        exempted: [],
      },
      { status: 'case-error', findings: [] },
      { status: 'not-run', findings: [] },
    ];
    const summary = chaosSummary(results, {
      skipped: [{ file: 's.mjs' }],
      blocked: 2,
      fakeViolations: 3,
    });
    expect(summary).toEqual({
      passed: 1,
      failed: 1,
      caseError: 1,
      notRun: 1,
      blocked: 2,
      answers: 5,
      changed: 3,
      findings: 1,
      covered: 1,
      exempted: 2,
      skipped: 1,
      fakeViolations: 3,
    });
    expect(chaosSummary([]).fakeViolations).toBe(0);
    expect(
      chaosSummaryLine({
        n8n: '2.50.8',
        durationMs: 1000,
        summary,
        chaos: { seed: 4, rounds: 1, modes: chaosRounds(4, 1) },
      }),
    ).toBe(
      'chaos seed 4, 1 round (tinyPages): 2 case runs judged, 3 of 5 answers changed, 1 finding, 1 covered by CHAOS_OUTPUT_TRANSFORMS, 2 step errors not judged, 1 server case skipped, 1 case error, 1 not run, 2 blocked host request(s), 3 fake response violation(s) (n8n 2.50.8, 1.0 s)',
    );
  });
});

describe('the chaos report', () => {
  const finding = {
    case: 'topics/x.mjs',
    name: 'topics: x',
    round: 1,
    seed: 2,
    mode: 'extraFields',
    step: 'Get',
    operation: 'topics/get',
    kind: 'dropped',
    keys: ['chaos_field'],
    detail: 'keys in the response that no output item has: chaos_field',
    covered: false,
    request: { method: 'GET', path: '/topics/t1', status: 200 },
    response: '{"id":"t1","chaos_field":1}',
    changes: ['extra / chaos_field'],
    rerun: 'pnpm test:e2e --chaos --seed 2 --rounds 1 --only topics/x.mjs',
  };
  const report = {
    runId: 'r1',
    n8n: '2.50.8',
    durationMs: 61000,
    summary: {
      passed: 5,
      failed: 1,
      caseError: 0,
      notRun: 0,
      blocked: 0,
      findings: 1,
      covered: 1,
      skipped: 1,
    },
    chaos: {
      seed: 1,
      rounds: 3,
      modes: chaosRounds(1, 3),
      findings: [
        finding,
        { ...finding, operation: 'contactProperties/update', covered: true },
      ],
      skipped: [{ file: 'trigger/a.mjs', name: 'A', reason: 'server case' }],
      exempted: [0, 1, 2].map((round) => ({
        case: 'emails/x.mjs',
        round,
        seed: 1 + round,
        mode: chaosRounds(1, 3)[round].mode,
        step: 'Send and wait',
        operation: 'email/sendAndWait',
        reason: 'expected',
        errorClass: undefined,
        message: 'Limit Wait Time is in the past',
      })),
    },
    cases: [],
  };

  it('sums the run up in one line', () => {
    expect(chaosSummaryLine(report)).toBe(
      'chaos seed 1, 3 rounds (nulls, extraFields, emptyLists): 6 case runs judged, 1 finding, 1 covered by CHAOS_OUTPUT_TRANSFORMS, 1 server case skipped (n8n 2.50.8, 61.0 s)',
    );
  });

  it('lists each finding with its evidence and rerun command', () => {
    const md = formatReport(report);
    expect(md).toContain('# E2E chaos run r1');
    expect(md).toContain('## Findings');
    expect(md).toContain('### DROPPED: topics/x.mjs — step "Get" (topics/get)');
    expect(md).toContain('Round 1, seed 2, extraFields');
    expect(md).toContain('GET /topics/t1');
    expect(md).toContain('extra / chaos_field');
    expect(md).toContain(
      '`pnpm test:e2e --chaos --seed 2 --rounds 1 --only topics/x.mjs`',
    );
    expect(md).toContain('## Reshaped output (CHAOS_OUTPUT_TRANSFORMS)');
    expect(md).toContain('contactProperties/update');
    expect(md).toContain('trigger/a.mjs');
    // Each step error the verdict let pass, once per case and step.
    expect(md).toContain(
      '- emails/x.mjs — step "Send and wait", the error the case expects (nulls, extraFields, emptyLists): Limit Wait Time is in the past',
    );
  });

  it('shows a crash with no answer chaos bent before it', () => {
    const crash = {
      ...finding,
      kind: 'crash',
      errorClass: 'NodeOperationError',
      detail: 'failed with no HTTP status (NodeOperationError): boom',
      request: undefined,
      response: undefined,
      changes: undefined,
    };
    const md = formatReport({
      ...report,
      chaos: { ...report.chaos, findings: [crash] },
    });
    expect(md).toContain('### CRASH: topics/x.mjs — step "Get" (topics/get)');
    expect(md).toContain(
      '- Request: no answer that chaos bent came before the error',
    );
  });

  it('lists fake response violations and unhandled rejections without "Run stopped"', () => {
    const md = formatReport({
      ...report,
      summary: { ...report.summary, fakeViolations: 1 },
      fakeViolations: [
        {
          operationKey: 'GET /topics/{id}',
          where: 'response',
          pointer: '/created_at',
          message: 'must be string',
        },
      ],
      unhandledRejections: ['Error: stray'],
    });
    expect(md).not.toContain('Run stopped');
    expect(md).toContain(
      '1 fake response violation(s), 1 unhandled rejection(s)',
    );
    expect(md).toContain('## Fake response violations (bugs in the fake)');
    expect(md).toContain('which fails the run');
    expect(md).toContain(
      '- GET /topics/{id} response/created_at: must be string',
    );
    expect(md).toContain('## Unhandled rejections');
    expect(md).toContain('- Error: stray');
  });
});
