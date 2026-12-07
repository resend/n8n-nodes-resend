import { describe, expect, it } from 'vitest';
import { absent, any, checkCase, match } from '../../e2e/runner/expect.mjs';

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
  it('throwing expect is a case failure, not a crash', () => {
    const failures = checkCase(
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
    const failures = checkCase(topicCase({ state: () => assert.equal(1, 2) }), {
      execution: okExecution(),
      records: [record()],
    });
    expect(failures.map((f) => f.kind)).toEqual(['state']);
  });

  it('passes when the step output and requests match', () => {
    const failures = checkCase(
      topicCase({
        steps: { 'Get topic': { json: { name: 'News' }, items: 1 } },
        requests: [{ step: 'Get topic', method: 'GET', path: /^\/topics\// }],
      }),
      { execution: okExecution(), records: [record()] },
    );
    expect(failures).toEqual([]);
  });

  it('reports a step-output diff with the request of that step', () => {
    const failures = checkCase(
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

  it('reports a step error the case did not expect', () => {
    const execution = {
      status: 'success',
      steps: {
        'Get topic': {
          items: [{ error: 'Not found' }],
          error: { message: 'Not found', httpCode: 404, itemIndex: 0 },
        },
      },
    };
    const failures = checkCase(topicCase({}), {
      execution,
      records: [record({ status: 404 })],
    });
    expect(failures.map((f) => f.kind)).toEqual(['step-error']);
    expect(failures[0].message).toContain('Not found');
  });

  it('matches an expected error by statusCode and message', () => {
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
      checkCase(
        topicCase({
          steps: {
            'Get topic': { error: { statusCode: 404, message: /not found/i } },
          },
        }),
        { execution, records },
      ),
    ).toEqual([]);
    const wrong = checkCase(
      topicCase({ steps: { 'Get topic': { error: { statusCode: 422 } } } }),
      { execution, records },
    );
    expect(wrong.map((f) => f.kind)).toEqual(['step-error']);
    expect(wrong[0].diff[0].path).toBe('$.error.statusCode');
  });

  it('reports spec violations unless the case expects one', () => {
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
    const failures = checkCase(topicCase({}), {
      execution: okExecution(),
      records,
    });
    expect(failures.map((f) => f.kind)).toEqual(['spec']);
    expect(failures[0].message).toContain('unknown field "x"');
    expect(
      checkCase(topicCase({ specViolation: true }), {
        execution: okExecution(),
        records,
      }),
    ).toEqual([]);
  });

  it('reports a request without the n8n-nodes-resend user agent', () => {
    const failures = checkCase(topicCase({}), {
      execution: okExecution(),
      records: [record({ headers: { 'user-agent': 'axios/1.0' } })],
    });
    expect(failures.map((f) => f.kind)).toEqual(['invariant']);
  });

  it('reports blocked hosts the node tried to reach', () => {
    const failures = checkCase(topicCase({}), {
      execution: okExecution(),
      records: [record()],
      blocked: [
        { host: 'evil.example', url: 'https://evil.example/', source: 'node' },
      ],
    });
    expect(failures.map((f) => f.kind)).toEqual(['blocked']);
    expect(failures[0].message).toContain('evil.example');
  });

  it('reports a missing expected request with the closest candidate', () => {
    const failures = checkCase(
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

  it('counts matching requests when count is given', () => {
    const failures = checkCase(
      topicCase({
        requests: [{ method: 'GET', path: '/topics/t1', count: 2 }],
      }),
      { execution: okExecution(), records: [record()] },
    );
    expect(failures.map((f) => f.kind)).toEqual(['request']);
    expect(failures[0].message).toMatch(/2.*1/);
  });
});
