import { describe, expect, it } from 'vitest';
import { caseStatus } from '../../e2e/runner/cases.mjs';
import {
  absent,
  any,
  CASE_CALL_STEP,
  checkCase,
  checkServerCase,
  describeExpected,
  fromStep,
  fromStepRefs,
  match,
  matchAsync,
} from '../../e2e/runner/expect.mjs';

describe('match', () => {
  it('matches an object as a subset', () => {
    expect(match({ a: 1, b: 2 }, { a: 1 })).toEqual([]);
  });

  it('names the path of a mismatch', () => {
    const diff = match({ a: 1 }, { a: 2 });
    expect(diff).toHaveLength(1);
    expect(diff[0]).toEqual({ path: '$.a', expected: 2, actual: 1 });
  });

  it('walks nested objects and arrays', () => {
    expect(
      match({ a: { b: [1, { c: 'x' }] } }, { a: { b: [1, { c: 'y' }] } }),
    ).toEqual([{ path: '$.a.b[1].c', expected: 'y', actual: 'x' }]);
  });

  it('requires arrays to have the same length', () => {
    expect(match([1, 2], [1, 2])).toEqual([]);
    const diff = match([1, 2, 3], [1, 2]);
    expect(diff).toHaveLength(1);
    expect(diff[0].path).toBe('$');
    expect(match({ list: [] }, { list: [1] })[0].path).toBe('$.list');
  });

  it('absent requires the key to be missing', () => {
    expect(match({ a: 1 }, { b: absent })).toEqual([]);
    const diff = match({ a: 1, b: undefined }, { b: absent });
    expect(diff).toEqual([
      { path: '$.b', expected: 'absent', actual: undefined },
    ]);
  });

  it('tests strings with a RegExp', () => {
    expect(match({ id: 'abc-123' }, { id: /^abc-\d+$/ })).toEqual([]);
    expect(match({ id: 'xyz' }, { id: /^abc/ })).toEqual([
      { path: '$.id', expected: '/^abc/', actual: 'xyz' },
    ]);
    expect(match({ id: 42 }, { id: /42/ })).toHaveLength(1);
  });

  it('a function passes on true and fails on false or a throw', () => {
    expect(match({ n: 3 }, { n: (v) => v > 2 })).toEqual([]);
    expect(match({ n: 1 }, { n: (v) => v > 2 })).toHaveLength(1);
    const thrown = match(
      { n: 1 },
      {
        n: () => {
          throw new Error('nope');
        },
      },
    );
    expect(thrown).toHaveLength(1);
    expect(thrown[0].path).toBe('$.n');
    expect(String(thrown[0].expected)).toContain('nope');
  });

  it('any(type) checks the type', () => {
    expect(match({ a: 'x', b: [], c: null }, { a: any('string') })).toEqual([]);
    expect(match({ b: [] }, { b: any('array') })).toEqual([]);
    expect(match({ c: null }, { c: any('null') })).toEqual([]);
    expect(match({ a: 1 }, { a: any('string') })).toEqual([
      { path: '$.a', expected: "any('string')", actual: 1 },
    ]);
  });

  it('uses === for everything else', () => {
    expect(match(1, 1)).toEqual([]);
    expect(match('1', 1)).toHaveLength(1);
    expect(match(null, { a: 1 })).toEqual([
      { path: '$', expected: { a: 1 }, actual: null },
    ]);
  });
});

const topicCase = (expectBlock) => ({
  name: 'topic',
  steps: [{ name: 'Get topic', resource: 'topics', operation: 'get' }],
  expect: expectBlock,
});

const okExecution = (items = [{ id: 't1', name: 'News' }]) => ({
  status: 'success',
  steps: { 'Get topic': { items } },
});

const record = (overrides = {}) => ({
  seq: 1,
  step: 'Get topic',
  method: 'GET',
  path: '/topics/t1',
  query: {},
  headers: { 'user-agent': 'n8n-nodes-resend' },
  body: undefined,
  status: 200,
  response: { id: 't1' },
  operationKey: 'GET /topics/{topic_id}',
  violations: [],
  ...overrides,
});

describe('checkCase', () => {
  it('throwing expect is a case failure, not a crash', async () => {
    const failures = await checkCase(
      topicCase({
        state: () => {
          throw new Error('boom');
        },
      }),
      { execution: okExecution(), records: [record()] },
    );
    expect(failures).toHaveLength(1);
    expect(failures[0].kind).toBe('case-error');
    expect(failures[0].message).toBe('boom');
  });

  it('reports an assertion thrown by state as a state failure', async () => {
    const assert = await import('node:assert/strict');
    const failures = await checkCase(
      topicCase({ state: () => assert.equal(1, 2) }),
      {
        execution: okExecution(),
        records: [record()],
      },
    );
    expect(failures.map((f) => f.kind)).toEqual(['state']);
  });

  it('passes when the step output and requests match', async () => {
    const failures = await checkCase(
      topicCase({
        steps: { 'Get topic': { json: { name: 'News' }, items: 1 } },
        requests: [{ step: 'Get topic', method: 'GET', path: /^\/topics\// }],
      }),
      { execution: okExecution(), records: [record()] },
    );
    expect(failures).toEqual([]);
  });

  it('reports a step-output diff with the request of that step', async () => {
    const failures = await checkCase(
      topicCase({ steps: { 'Get topic': { json: { name: 'Other' } } } }),
      { execution: okExecution(), records: [record()] },
    );
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({
      kind: 'step-output',
      step: 'Get topic',
      diff: [{ path: '$.name', expected: 'Other', actual: 'News' }],
      request: { path: '/topics/t1' },
    });
  });

  it('reports a step error the case did not expect', async () => {
    const execution = {
      status: 'success',
      steps: {
        'Get topic': {
          items: [{ error: 'Not found' }],
          error: { message: 'Not found', httpCode: 404, itemIndex: 0 },
        },
      },
    };
    const failures = await checkCase(topicCase({}), {
      execution,
      records: [record({ status: 404 })],
    });
    expect(failures.map((f) => f.kind)).toEqual(['step-error']);
    expect(failures[0].message).toContain('Not found');
  });

  it('matches an expected error by statusCode and message', async () => {
    const execution = {
      status: 'success',
      steps: {
        'Get topic': {
          items: [{ error: 'Not found' }],
          error: { message: 'Not found', httpCode: 404, itemIndex: 0 },
        },
      },
    };
    const records = [record({ status: 404 })];
    expect(
      await checkCase(
        topicCase({
          steps: {
            'Get topic': { error: { statusCode: 404, message: /not found/i } },
          },
        }),
        { execution, records },
      ),
    ).toEqual([]);
    const wrong = await checkCase(
      topicCase({ steps: { 'Get topic': { error: { statusCode: 422 } } } }),
      { execution, records },
    );
    expect(wrong.map((f) => f.kind)).toEqual(['step-error']);
    expect(wrong[0].diff[0].path).toBe('$.error.statusCode');
  });

  it('reports spec violations unless the case expects one', async () => {
    const records = [
      record({
        violations: [
          {
            where: 'body',
            pointer: '',
            rule: 'unknownField',
            message: 'unknown field "x"',
          },
        ],
      }),
    ];
    const failures = await checkCase(topicCase({}), {
      execution: okExecution(),
      records,
    });
    expect(failures.map((f) => f.kind)).toEqual(['spec']);
    expect(failures[0].message).toContain('unknown field "x"');
    expect(
      await checkCase(topicCase({ specViolation: true }), {
        execution: okExecution(),
        records,
      }),
    ).toEqual([]);
  });

  it('reports a request without the n8n-nodes-resend user agent', async () => {
    const failures = await checkCase(topicCase({}), {
      execution: okExecution(),
      records: [record({ headers: { 'user-agent': 'axios/1.0' } })],
    });
    expect(failures.map((f) => f.kind)).toEqual(['invariant']);
  });

  it("leaves n8n's own token refresh out of the user agent check", async () => {
    const refresh = record({
      method: 'POST',
      path: '/oauth/token',
      operationKey: 'POST /oauth/token',
      headers: { 'user-agent': 'axios/1.0' },
    });
    expect(
      await checkCase(topicCase({}), {
        execution: okExecution(),
        records: [record(), refresh],
      }),
    ).toEqual([]);
  });

  it('matches a request by the status the fake answered', async () => {
    const records = [record({ status: 401 })];
    const check = (status) =>
      checkCase(
        topicCase({
          requests: [
            { step: 'Get topic', method: 'GET', path: '/topics/t1', status },
          ],
        }),
        { execution: okExecution(), records },
      );
    expect(await check(401)).toEqual([]);
    const [failure] = await check(200);
    expect(failure.kind).toBe('request');
    expect(failure.diff).toEqual([
      { path: '$.status', expected: 200, actual: 401 },
    ]);
  });

  it('reports blocked hosts the node tried to reach', async () => {
    const failures = await checkCase(topicCase({}), {
      execution: okExecution(),
      records: [record()],
      blocked: [
        { host: 'evil.example', url: 'https://evil.example/', source: 'node' },
      ],
    });
    expect(failures.map((f) => f.kind)).toEqual(['blocked']);
    expect(failures[0].message).toContain('evil.example');
  });

  it('reports a missing expected request with the closest candidate', async () => {
    const failures = await checkCase(
      topicCase({
        requests: [
          {
            step: 'Get topic',
            method: 'GET',
            path: '/topics/t1',
            query: { limit: '5' },
          },
        ],
      }),
      { execution: okExecution(), records: [record()] },
    );
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({
      kind: 'request',
      diff: [{ path: '$.query.limit', expected: '5' }],
    });
  });

  it('counts matching requests when count is given', async () => {
    const failures = await checkCase(
      topicCase({
        requests: [{ method: 'GET', path: '/topics/t1', count: 2 }],
      }),
      { execution: okExecution(), records: [record()] },
    );
    expect(failures.map((f) => f.kind)).toEqual(['request']);
    expect(failures[0].message).toMatch(/2.*1/);
  });

  it('matches a request of any method when the expectation names none', async () => {
    const check = (records) =>
      checkCase(
        topicCase({ requests: [{ step: 'Get topic', path: /./, count: 0 }] }),
        { execution: okExecution(), records },
      );
    expect(await check([])).toEqual([]);
    for (const method of ['GET', 'DELETE']) {
      const [failure] = await check([record({ method })]);
      expect(failure.message).toBe(
        'expected 0 ANY /./ (step "Get topic") request(s), got 1',
      );
    }
  });

  it('reports a failed input node and the step that never ran', async () => {
    const c = {
      name: 'input',
      steps: [
        {
          name: 'A',
          resource: 'topics',
          operation: 'create',
          input: [{ a: 1 }],
        },
      ],
    };
    const execution = {
      status: 'error',
      error: { message: 'SyntaxError in code', node: 'A input' },
      steps: {
        'Case start': { items: [{}] },
        'A input': { items: [], error: { message: 'SyntaxError in code' } },
      },
    };
    const failures = await checkCase(c, { execution, records: [] });
    expect(failures.map((f) => [f.kind, f.step])).toEqual([
      ['step-error', 'A'],
      ['step-error', 'A input'],
    ]);
    expect(failures[0].message).toBe(
      'step "A" did not run (its input node failed: SyntaxError in code)',
    );
    expect(failures[1].message).toContain('SyntaxError in code');
  });

  it('reports steps that never ran after a step output no items', async () => {
    const c = {
      name: 'empty',
      steps: [
        { name: 'List', resource: 'topics', operation: 'list' },
        { name: 'Get', resource: 'topics', operation: 'get' },
      ],
    };
    const execution = {
      status: 'success',
      steps: { 'Case start': { items: [{}] }, List: { items: [] } },
    };
    const failures = await checkCase(c, { execution, records: [] });
    expect(failures).toEqual([
      {
        kind: 'step-error',
        step: 'Get',
        message:
          'step "Get" did not run ("List" output no items, so nothing ran after it)',
      },
    ]);
  });

  it('accepts later steps not running after an expected hard error', async () => {
    const c = {
      name: 'stop',
      steps: [
        {
          name: 'Get',
          resource: 'topics',
          operation: 'get',
          continueOnFail: false,
        },
        { name: 'After', resource: 'topics', operation: 'list' },
      ],
      expect: { steps: { Get: { error: { statusCode: 404 } } } },
    };
    const notFound = { message: 'Not Found (404)', httpCode: 404 };
    const execution = {
      status: 'error',
      error: { ...notFound, node: 'Get' },
      steps: { Get: { items: [], error: notFound } },
    };
    expect(await checkCase(c, { execution, records: [] })).toEqual([]);
  });

  describe('expect.execution', () => {
    const stopCase = (execution) => ({
      name: 'stop',
      steps: [
        {
          name: 'Create',
          resource: 'topics',
          operation: 'create',
          continueOnFail: false,
        },
      ],
      expect: { steps: { Create: { error: { statusCode: 422 } } }, execution },
    });
    const invalid = { message: 'Validation Error (422)', httpCode: 422 };
    /** The case's own execution: its workflow's, failed in its own node. */
    const failed = (error = { ...invalid, node: 'Create' }) => ({
      status: 'error',
      error,
      steps: { Create: { items: [], error: invalid } },
    });

    it("matches the case's own execution: its status and n8n's error, with httpCode and node", async () => {
      const c = stopCase({
        status: 'error',
        error: { httpCode: 422, node: 'Create', message: /Validation Error/ },
      });
      expect(await checkCase(c, { execution: failed(), records: [] })).toEqual(
        [],
      );
    });

    it('fails on another code, or on an error from a node not in the case', async () => {
      const c = stopCase({
        status: 'error',
        error: { httpCode: 422, node: 'Create' },
      });
      const failures = await checkCase(c, {
        execution: failed({ ...invalid, httpCode: 500, node: 'Execute case' }),
        records: [],
      });
      const [failure] = failures.filter((f) => f.kind === 'execution');
      expect(failure.message).toBe(
        'the execution differs at $.execution.error.httpCode, $.execution.error.node',
      );
      expect(failure.diff).toEqual([
        { path: '$.execution.error.httpCode', expected: 422, actual: 500 },
        {
          path: '$.execution.error.node',
          expected: 'Create',
          actual: 'Execute case',
        },
      ]);
    });

    it('fails when the execution succeeded, and passes absent on success', async () => {
      const ok = okExecution();
      const errorWanted = await checkCase(
        topicCase({ execution: { status: 'error', error: { httpCode: 422 } } }),
        { execution: ok, records: [record()] },
      );
      expect(errorWanted.map((f) => [f.kind, f.message])).toEqual([
        [
          'execution',
          'the execution differs at $.execution.status, $.execution.error',
        ],
      ]);
      expect(
        await checkCase(
          topicCase({ execution: { status: 'success', error: absent } }),
          { execution: ok, records: [record()] },
        ),
      ).toEqual([]);
    });
  });

  it('reports a failed execution no step error explains', async () => {
    const failures = await checkCase(topicCase({}), {
      execution: {
        ...okExecution(),
        status: 'error',
        error: { message: 'Workflow could not be started' },
      },
      records: [record()],
    });
    expect(failures.map((f) => f.kind)).toEqual(['step-error']);
    expect(failures[0].message).toBe(
      'the execution ended with status "error": Workflow could not be started',
    );
  });

  it('awaits an async state and reports its rejection', async () => {
    const assert = await import('node:assert/strict');
    const run = (state) =>
      checkCase(topicCase({ state }), {
        execution: okExecution(),
        records: [record()],
      });
    expect(await run(async () => {})).toEqual([]);
    const rejected = await run(async () => {
      throw new Error('async boom');
    });
    expect(rejected).toEqual([{ kind: 'case-error', message: 'async boom' }]);
    const asserted = await run(async () => assert.equal(1, 2));
    expect(asserted.map((f) => f.kind)).toEqual(['state']);
  });

  it('awaits async matchers and turns a rejection into a failure', async () => {
    const reject = async () => {
      throw new Error('no');
    };
    expect(
      await checkCase(
        topicCase({
          steps: { 'Get topic': { json: { name: async (v) => v === 'News' } } },
        }),
        { execution: okExecution(), records: [record()] },
      ),
    ).toEqual([]);
    const failures = await checkCase(
      topicCase({ steps: { 'Get topic': { json: { name: reject } } } }),
      { execution: okExecution(), records: [record()] },
    );
    expect(failures).toHaveLength(1);
    expect(failures[0].diff[0].expected).toContain('threw: no');
    expect(await matchAsync({ a: 1 }, { a: async () => false })).toHaveLength(
      1,
    );
    // The synchronous match() reports a promise instead of leaking it.
    expect(match({ a: 1 }, { a: reject })[0].expected).toContain(
      'returned a promise',
    );
  });
});

describe('fromStep', () => {
  const steps = {
    Create: {
      items: [{ id: 'c1', data: [{ id: 'd1' }], tags: { a: 1 } }, { id: 'c2' }],
    },
    Broken: {
      items: [{ error: 'Bad Request (400)', statusCode: '400' }],
      error: { message: 'Bad Request (400)', itemIndex: 0 },
    },
  };

  it('matches the value at a path of another step, deep-equal', () => {
    expect(
      match({ id: 'c1' }, { id: fromStep('Create') }, '$', { steps }),
    ).toEqual([]);
    expect(
      match('d1', fromStep('Create', 'data[0].id'), '$', { steps }),
    ).toEqual([]);
    expect(
      match('d1', fromStep('Create', 'data.0.id'), '$', { steps }),
    ).toEqual([]);
    expect(
      match('c2', fromStep('Create', 'id', { item: 1 }), '$', { steps }),
    ).toEqual([]);
    expect(match({ a: 1 }, fromStep('Create', 'tags'), '$', { steps })).toEqual(
      [],
    );
    // Deep equality, not a subset match.
    expect(
      match({ a: 1, b: 2 }, fromStep('Create', 'tags'), '$', { steps }),
    ).toHaveLength(1);
  });

  it('shows the value it read on a mismatch', () => {
    expect(
      match({ id: 'x' }, { id: fromStep('Create') }, '$', { steps }),
    ).toEqual([
      {
        path: '$.id',
        expected: 'fromStep("Create", "id") = "c1"',
        actual: 'x',
      },
    ]);
  });

  it('fails clearly when the step, item or path is missing', () => {
    const why = (ref) => match('c1', ref, '$', { steps })[0].expected;
    expect(why(fromStep('Nope'))).toContain('step "Nope" has no output');
    expect(why(fromStep('Create', 'id', { item: 5 }))).toContain(
      'step "Create" has no item 5',
    );
    expect(why(fromStep('Create', 'contact'))).toContain(
      'item 0 of step "Create" has no contact',
    );
    expect(why(fromStep('Broken'))).toContain('it failed: Bad Request (400)');
    expect(match('c1', fromStep('Create'))[0].expected).toContain(
      'no step outputs',
    );
  });

  it('describes itself and can be found inside expectations', () => {
    expect(describeExpected({ id: fromStep('A', 'id', { item: 2 }) })).toEqual({
      id: 'fromStep("A", "id", { item: 2 })',
    });
    expect(
      fromStepRefs({ a: [fromStep('A')], b: { c: fromStep('B', 'x') } }),
    ).toEqual([
      { step: 'A', path: 'id', item: 0 },
      { step: 'B', path: 'x', item: 0 },
    ]);
    expect(() => fromStep('')).toThrow(/step name/);
    expect(() => fromStep('A', 'id', { item: -1 })).toThrow(/item/);
  });

  it('compares a request query value as a string', async () => {
    const c = {
      name: 'query strings',
      steps: [
        { name: 'Create topic', resource: 'topics', operation: 'create' },
        { name: 'Get topic', resource: 'topics', operation: 'get' },
      ],
      expect: {
        requests: [
          {
            step: 'Get topic',
            method: 'GET',
            path: '/topics/{topic_id}',
            query: {
              limit: fromStep('Create topic', 'count'),
              on: fromStep('Create topic', 'flag'),
              ids: fromStep('Create topic', 'ids'),
            },
            body: { count: fromStep('Create topic', 'count') },
          },
        ],
      },
    };
    const execution = {
      status: 'success',
      steps: {
        'Create topic': {
          items: [{ id: 't1', count: 5, flag: true, ids: [1, 2] }],
        },
        'Get topic': { items: [{ id: 't1' }] },
      },
    };
    const run = (query, body) =>
      checkCase(c, { execution, records: [record({ query, body })] });
    expect(
      await run({ limit: '5', on: 'true', ids: ['1', '2'] }, { count: 5 }),
    ).toEqual([]);
    const [failure] = await run(
      { limit: '6', on: 'true', ids: ['1', '2'] },
      { count: '5' },
    );
    // Only the query reads values as strings; the body stays strict.
    expect(failure.diff.map((d) => d.path)).toEqual([
      '$.query.limit',
      '$.body.count',
    ]);
  });

  it('reads other steps in expect.steps and in expect.requests', async () => {
    const c = {
      name: 'cross-step',
      steps: [
        { name: 'Create topic', resource: 'topics', operation: 'create' },
        { name: 'Get topic', resource: 'topics', operation: 'get' },
      ],
      expect: {
        steps: { 'Get topic': { json: { id: fromStep('Create topic') } } },
        requests: [
          {
            step: 'Get topic',
            method: 'GET',
            path: '/topics/{topic_id}',
            query: { id: fromStep('Create topic') },
            body: { ids: [fromStep('Create topic')] },
          },
        ],
      },
    };
    const execution = (getId) => ({
      status: 'success',
      steps: {
        'Create topic': { items: [{ id: 't1' }] },
        'Get topic': { items: [{ id: getId }] },
      },
    });
    const records = (id) => [record({ query: { id }, body: { ids: [id] } })];
    expect(
      await checkCase(c, {
        execution: execution('t1'),
        records: records('t1'),
      }),
    ).toEqual([]);
    const failures = await checkCase(c, {
      execution: execution('t2'),
      records: records('t2'),
    });
    expect(failures.map((f) => f.kind).sort()).toEqual([
      'request',
      'step-output',
    ]);
    const output = failures.find((f) => f.kind === 'step-output');
    expect(output.diff[0].expected).toBe(
      'fromStep("Create topic", "id") = "t1"',
    );
    const request = failures.find((f) => f.kind === 'request');
    expect(request.diff.map((d) => d.path)).toEqual([
      '$.query.id',
      '$.body.ids[0]',
    ]);
  });
});

describe('checkServerCase', () => {
  const trigger = record({
    step: undefined,
    method: 'POST',
    path: '/webhooks',
    operationKey: 'POST /webhooks',
    body: {
      endpoint: 'http://localhost:5678/webhook/a',
      events: ['email.sent'],
    },
    status: 201,
  });
  /** A request the case made itself, as the runner's own client. */
  const own = record({
    step: CASE_CALL_STEP,
    method: 'POST',
    path: '/emails',
    operationKey: 'POST /emails',
    headers: { 'user-agent': 'e2e server case' },
  });
  const serverCase = (expectBlock) => ({
    name: 'server',
    kind: 'server',
    run: async () => {},
    expect: expectBlock,
  });

  it("passes on matching requests, and skips the user agent of the case's own calls", async () => {
    expect(
      await checkServerCase(
        serverCase({
          requests: [
            {
              method: 'POST',
              path: '/webhooks',
              body: { events: ['email.sent'] },
              count: 1,
            },
          ],
        }),
        { records: [trigger, own] },
      ),
    ).toEqual([]);
  });

  it('reports missing requests, state, spec, blocked hosts and the user agent', async () => {
    const assert = await import('node:assert/strict');
    const failures = await checkServerCase(
      serverCase({
        requests: [{ method: 'DELETE', path: '/webhooks/{webhook_id}' }],
        state: () => assert.equal(1, 2),
      }),
      {
        records: [
          {
            ...trigger,
            headers: {},
            violations: [
              {
                where: 'body',
                pointer: '/events',
                rule: 'minItems',
                message: 'too short',
              },
            ],
          },
          own,
        ],
        blocked: [
          {
            host: 'evil.example',
            url: 'https://evil.example/',
            source: 'node',
          },
        ],
        account: {},
      },
    );
    expect(failures.map((f) => f.kind)).toEqual([
      'request',
      'state',
      'spec',
      'blocked',
      'invariant',
    ]);
    expect(failures.at(-1).message).toMatch(/^1 request/);
  });

  it("keeps the case's own calls out of expectations that name no step", async () => {
    const ownDelete = record({
      step: CASE_CALL_STEP,
      method: 'DELETE',
      path: '/webhooks/w1',
      operationKey: 'DELETE /webhooks/{webhook_id}',
      headers: { 'user-agent': 'e2e server case' },
    });
    const nodeDelete = {
      ...ownDelete,
      step: undefined,
      headers: { 'user-agent': 'n8n-nodes-resend' },
    };
    const deletes = serverCase({
      requests: [
        { method: 'DELETE', path: '/webhooks/{webhook_id}', count: 1 },
      ],
    });
    // Only the case deleted the webhook: the node's delete is missing.
    expect(await checkServerCase(deletes, { records: [ownDelete] })).toEqual([
      expect.objectContaining({
        kind: 'request',
        message: 'expected 1 DELETE /webhooks/{webhook_id} request(s), got 0',
      }),
    ]);
    expect(
      await checkServerCase(deletes, { records: [ownDelete, nodeDelete] }),
    ).toEqual([]);
    // Nor does the case's own call count against "the node made none".
    const none = serverCase({
      requests: [{ method: 'DELETE', path: /^\/webhooks/, count: 0 }],
    });
    expect(await checkServerCase(none, { records: [ownDelete] })).toEqual([]);
    expect(
      (await checkServerCase(none, { records: [nodeDelete] })).map(
        (f) => f.kind,
      ),
    ).toEqual(['request']);
  });

  it('lets a case expect its own calls by naming CASE_CALL_STEP', async () => {
    const mine = serverCase({
      requests: [
        { step: CASE_CALL_STEP, method: 'POST', path: '/emails', count: 1 },
      ],
    });
    expect(await checkServerCase(mine, { records: [own] })).toEqual([]);
    expect(
      await checkServerCase(mine, {
        records: [{ ...own, step: undefined, headers: trigger.headers }],
      }),
    ).toEqual([
      expect.objectContaining({
        kind: 'request',
        message: `expected 1 POST /emails (step "${CASE_CALL_STEP}") request(s), got 0`,
      }),
    ]);
  });
});

describe('errors inside the fake', () => {
  const account = {
    fakeErrors: [
      {
        where: 'webhook delivery',
        message: 'delivering email.sent msg_1 to webhook w1 threw: boom',
      },
    ],
  };
  const failure = {
    kind: 'case-error',
    message:
      'the fake failed in webhook delivery (a bug in the fake, so the case proves nothing): delivering email.sent msg_1 to webhook w1 threw: boom',
  };

  it('fail a workflow case, which a known issue cannot excuse', async () => {
    const failures = await checkCase(topicCase(), {
      execution: okExecution(),
      records: [record()],
      account,
    });
    expect(failures).toEqual([failure]);
    const any = { knownIssue: { issue: 'pending: x', match: /./ } };
    expect(caseStatus(any, failures)).toBe('case-error');
  });

  it('fail a server case', async () => {
    expect(
      await checkServerCase(
        { name: 's', kind: 'server', run: async () => {} },
        { records: [], account },
      ),
    ).toEqual([failure]);
  });
});
