import { describe, expect, it } from 'vitest';
import {
  computeCoverage,
  coverageSection,
  formatCoverage,
  operationsOfSteps,
  operationsOfWorkflows,
  runCoverage,
  triggerVersionsOfWorkflows,
} from '../../e2e/runner/coverage.mjs';
import { CASE_CALL_STEP } from '../../e2e/runner/expect.mjs';
import { listNodeOperations } from '../../e2e/runner/node-description.mjs';
import { Resend } from '../../nodes/Resend/Resend.node';
import { operations as specEndpoints } from './helpers/fake.mjs';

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

  it('counts a fixed known issue as passing, with its endpoints hit', () => {
    const c = run([
      {
        file: 'fixed',
        status: 'fixed-known-issue',
        ran: [{ resource: 'topics', operation: 'create' }],
        requests: [{ operationKey: 'POST /topics', step: 'Create' }],
      },
    ]);
    expect(statusOf(c, 'create')).toBe('passing');
    expect(c.endpoints[0].status).toBe('hit');
    expect(formatCoverage(c).join('\n')).not.toContain('Failing:');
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
    ]);
    expect(c.endpoints.map((e) => [e.status, e.cases])).toEqual([
      ['hit', ['ok']],
      ['hit', ['known']],
    ]);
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
    const ran = (operation) => [{ resource: 'topics', operation }];
    const c = run([
      {
        file: 'a',
        status: 'passed',
        ran: ran('create'),
        requests: [{ operationKey: 'POST /topics', step: 'S' }],
      },
      { file: 'b', status: 'known-issue', ran: ran('get') },
      { file: 'c', status: 'failed', ran: ran('list') },
    ]);
    expect(formatCoverage(c)).toEqual([
      'Coverage: 1/4 operations passing, 1 known, 1 uncovered, 1 failing',
      'Uncovered: topics/delete',
      'Failing: topics/list',
      'Known issue only: topics/get',
      'Spec endpoints hit: 1/2',
      'Spec endpoints not hit: DELETE /topics/{topic_id}',
    ]);
    expect(formatCoverage(c, { partial: true })[0]).toMatch(
      /^Coverage \(partial run\): /,
    );
  });

  it('caps the lists of a partial run', () => {
    const many = Array.from({ length: 25 }, (_, i) => ({
      resource: 'r',
      operation: `op${i}`,
      label: `Op ${i}`,
    }));
    const specMany = many.map((o) => ({
      key: `GET /${o.operation}`,
      tag: 'T',
    }));
    const c = computeCoverage({
      operations: many,
      specOperations: specMany,
      results: [],
    });
    const full = formatCoverage(c);
    expect(full[1].split(', ')).toHaveLength(25);
    const partial = formatCoverage(c, { partial: true });
    expect(partial[1]).toBe(
      `Uncovered: ${many
        .slice(0, 10)
        .map((o) => `r/${o.operation}`)
        .join(', ')}, … 15 more`,
    );
    expect(partial.at(-1)).toMatch(/, … 15 more$/);
    expect(partial).toContain('Spec endpoints hit: 0/25');
  });

  it('wraps the block as a report.md section, in one format', () => {
    const c = run([]);
    expect(coverageSection(c)).toEqual([
      '## Coverage',
      '',
      '```',
      ...formatCoverage(c),
      '```',
      '',
    ]);
  });

  it('builds the run report data, flagging narrowed runs', () => {
    const input = {
      description,
      version: 2.1,
      specOperations,
      results: [],
    };
    const full = runCoverage({ ...input, narrowed: false });
    expect(full.partial).toBeUndefined();
    expect(full.coverage.operations.length).toBeGreaterThan(100);
    expect(full.coverage.endpoints).toHaveLength(2);
    expect(runCoverage({ ...input, narrowed: true }).partial).toBe(true);
  });

  it('works on the real node and spec', () => {
    const c = computeCoverage({
      operations: listNodeOperations(description, 2.1),
      specOperations: specEndpoints,
      results: [],
    });
    expect(c.operations.length).toBeGreaterThan(100);
    expect(c.endpoints.every((e) => e.status === 'not-hit')).toBe(true);
  });
});

describe('triggerVersionsOfWorkflows', () => {
  it('lists each Trigger version once and ignores other nodes', () => {
    const trigger = (typeVersion) => ({
      type: 'n8n-nodes-resend.resendTrigger',
      typeVersion,
    });
    expect(
      triggerVersionsOfWorkflows([
        {
          nodes: [
            trigger(1),
            { type: 'n8n-nodes-resend.resend', typeVersion: 2 },
            { type: 'n8n-nodes-base.noOp', typeVersion: 1 },
          ],
        },
        { nodes: [trigger(1.1), trigger(1)] },
        {},
      ]),
    ).toEqual([{ version: 1 }, { version: 1.1 }]);
  });
});
