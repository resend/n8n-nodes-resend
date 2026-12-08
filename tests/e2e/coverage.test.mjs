import { describe, expect, it } from 'vitest';
import {
  computeCoverage,
  formatCoverage,
  operationsOfSteps,
  operationsOfWorkflows,
} from '../../e2e/runner/coverage.mjs';
import { CASE_CALL_STEP } from '../../e2e/runner/expect.mjs';
import { listNodeOperations } from '../../e2e/runner/node-description.mjs';
import { loadSpec } from '../../e2e/spec/load.mjs';
import { Resend } from '../../nodes/Resend/Resend.node';

const description = new Resend().description;
const operations = [
  { resource: 'topics', operation: 'create', label: 'Create' },
  { resource: 'topics', operation: 'delete', label: 'Delete' },
  { resource: 'topics', operation: 'get', label: 'Get' },
  { resource: 'topics', operation: 'list', label: 'List' },
];
const specOperations = [
  { key: 'POST /topics', tag: 'Topics' },
  { key: 'DELETE /topics/{topic_id}', tag: 'Topics' },
];
const run = (results) =>
  computeCoverage({ operations, specOperations, results });
const statusOf = (coverage, operation) =>
  coverage.operations.find((o) => o.operation === operation).status;

describe('computeCoverage', () => {
  it('marks what a passed case ran passing and the rest uncovered', () => {
    const c = run([
      {
        file: 'topics/crud.mjs',
        status: 'passed',
        ran: [{ resource: 'topics', operation: 'create' }],
        requests: [{ operationKey: 'POST /topics', step: 'Create' }],
      },
    ]);
    expect(c.operations[0]).toEqual({
      resource: 'topics',
      operation: 'create',
      label: 'Create',
      status: 'passing',
      cases: ['topics/crud.mjs'],
    });
    expect(statusOf(c, 'delete')).toBe('uncovered');
    expect(c.endpoints).toEqual([
      {
        key: 'POST /topics',
        tag: 'Topics',
        status: 'hit',
        cases: ['topics/crud.mjs'],
      },
      {
        key: 'DELETE /topics/{topic_id}',
        tag: 'Topics',
        status: 'not-hit',
        cases: [],
      },
    ]);
  });

  it('orders passing, known, failing, uncovered', () => {
    const ran = (operation) => [{ resource: 'topics', operation }];
    const c = run([
      { file: 'a', status: 'failed', ran: ran('create') },
      { file: 'b', status: 'passed', ran: ran('create') },
      { file: 'c', status: 'known-issue', ran: ran('delete') },
      { file: 'd', status: 'failed', ran: ran('delete') },
      { file: 'e', status: 'case-error', ran: ran('get') },
      { file: 'f', status: 'not-run', ran: ran('list') },
    ]);
    expect(statusOf(c, 'create')).toBe('passing');
    expect(statusOf(c, 'delete')).toBe('known');
    expect(statusOf(c, 'get')).toBe('failing');
    expect(statusOf(c, 'list')).toBe('uncovered');
    expect(c.operations[0].cases).toEqual(['a', 'b']);
  });

  it("counts requests of passed and known-issue cases, not a case's own calls", () => {
    const req = (operationKey, step = 'Step') => ({ operationKey, step });
    const c = run([
      { file: 'ok', status: 'passed', requests: [req('POST /topics')] },
      {
        file: 'known',
        status: 'known-issue',
        requests: [req('DELETE /topics/{topic_id}')],
      },
      { file: 'bad', status: 'failed', requests: [req('GET /x')] },
    ]);
    expect(c.endpoints.map((e) => e.status)).toEqual(['hit', 'hit']);
    const own = run([
      {
        file: 'srv',
        status: 'passed',
        requests: [req('POST /topics', CASE_CALL_STEP)],
      },
    ]);
    expect(own.endpoints[0].status).toBe('not-hit');
    const failed = run([
      { file: 'bad', status: 'failed', requests: [req('POST /topics')] },
    ]);
    expect(failed.endpoints[0].status).toBe('not-hit');
  });

  it('reads operations from steps and from server workflows', () => {
    expect(
      operationsOfSteps([
        { name: 'a', resource: 'topics', operation: 'get' },
        { name: 'tick', clock: { advance: '1m' } },
      ]),
    ).toEqual([{ resource: 'topics', operation: 'get' }]);
    expect(
      operationsOfWorkflows([
        {
          nodes: [
            {
              type: 'n8n-nodes-resend.resend',
              parameters: { resource: 'email', operation: 'send' },
            },
            { type: 'n8n-nodes-resend.resendTrigger', parameters: {} },
            { type: 'n8n-nodes-base.set', parameters: {} },
          ],
        },
      ]),
    ).toEqual([{ resource: 'email', operation: 'send' }]);
  });

  it('formats the coverage block', () => {
    const c = run([
      {
        file: 'a',
        status: 'passed',
        ran: [{ resource: 'topics', operation: 'create' }],
      },
    ]);
    const lines = formatCoverage(c);
    expect(lines[0]).toBe(
      'Coverage: 1/4 operations passing, 0 known, 3 uncovered, 0 failing',
    );
    expect(lines).toContain(
      'Uncovered: topics/delete, topics/get, topics/list',
    );
    expect(lines.at(-1)).toBe(
      'Spec endpoints not hit: POST /topics, DELETE /topics/{topic_id}',
    );
    expect(formatCoverage(c, { partial: true })[0]).toMatch(
      /^Coverage \(partial run\): /,
    );
  });

  it('works on the real node and spec', () => {
    const c = computeCoverage({
      operations: listNodeOperations(description, 2.1),
      specOperations: loadSpec().operations,
      results: [],
    });
    expect(c.operations.length).toBeGreaterThan(100);
    expect(c.endpoints.every((e) => e.status === 'not-hit')).toBe(true);
  });
});
