import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatReport, toJson, writeReport } from '../../e2e/runner/report.mjs';

const request = {
  step: 'Get topic',
  method: 'GET',
  path: '/topics/t1',
  query: { limit: '5' },
  body: undefined,
  status: 200,
  response: { id: 't1', name: 'News' },
  operationKey: 'GET /topics/{id}',
};

const report = {
  runId: 'r1',
  n8n: '2.50.8',
  startedAt: '2026-12-07T10:00:00.000Z',
  durationMs: 4200,
  summary: {
    passed: 1,
    failed: 1,
    knownIssue: 0,
    fixedKnownIssue: 0,
    caseError: 0,
    notRun: 0,
    blocked: 0,
  },
  cases: [
    {
      file: 'topics/ok.mjs',
      name: 'ok',
      status: 'passed',
      ms: 10,
      failures: [],
      requests: [],
    },
    {
      file: 'topics/crud.mjs',
      name: 'crud',
      status: 'failed',
      ms: 20,
      failures: [
        {
          kind: 'step-output',
          step: 'Get topic',
          message: 'the output differs at $.name',
          diff: [{ path: '$.name', expected: 'Other', actual: 'News' }],
          request,
        },
      ],
      requests: [request],
    },
  ],
  blockedHosts: [],
  fakeViolations: [],
};

describe('report', () => {
  it('report.md names the case, step, request, response and diff', () => {
    const md = formatReport(report);
    expect(md.split('\n')[2]).toBe('1 passed, 1 failed (n8n 2.50.8, 4.2 s)');
    expect(md).toContain('topics/crud.mjs — step "Get topic" (step-output)');
    expect(md).toContain('`GET /topics/t1?limit=5`');
    expect(md).toContain('Response: 200 `{"id":"t1","name":"News"}`');
    expect(md).toContain('- $.name: expected "Other"');
    expect(md).toContain('+ $.name: actual   "News"');
    expect(md).not.toContain('topics/ok.mjs (');
  });

  it('warns when a known issue has no match, and marks known failures', () => {
    const agent = {
      kind: 'invariant',
      message: '1 request(s) without the n8n-nodes-resend user agent',
      known: true,
    };
    const result = (file, status, extra) => ({
      file,
      name: file,
      status,
      ms: 1,
      failures: [agent],
      requests: [],
      knownIssue: `pending: ${file}`,
      ...extra,
    });
    const md = formatReport({
      ...report,
      cases: [
        result('emails/loose.mjs', 'known-issue'),
        result('emails/tight.mjs', 'known-issue', {
          knownIssueMatch: '/user agent/',
        }),
        result('emails/broken.mjs', 'failed', {
          knownIssueMatch: '/user agent/',
          failures: [
            agent,
            { kind: 'request', message: 'expected 1 request(s), got 3' },
          ],
        }),
      ],
    });
    const lines = md.split('\n');
    const at = (text) => lines.findIndex((l) => l.includes(text));
    expect(lines[at('emails/loose.mjs — emails/loose.mjs:') + 1]).toMatch(
      /no `match`.*other checks are not enforced/,
    );
    expect(lines[at('emails/tight.mjs — emails/tight.mjs:') + 1]).not.toMatch(
      /not enforced/,
    );
    expect(md).toContain('emails/tight.mjs — emails/tight.mjs: pending:');
    expect(md).toContain('(matching /user agent/)');
    expect(md).toContain('#### emails/broken.mjs (invariant, known issue)');
    expect(md).toContain('#### emails/broken.mjs (request)');
  });

  it('report.json keeps objects shared between failures and requests', () => {
    const parsed = JSON.parse(toJson(report));
    expect(parsed.cases[1].requests[0]).toEqual(
      parsed.cases[1].failures[0].request,
    );
    const cyclic = { a: 1 };
    cyclic.self = cyclic;
    expect(JSON.parse(toJson({ cyclic, re: /x/i }))).toEqual({
      cyclic: { a: 1, self: '[circular]' },
      re: '/x/i',
    });
  });

  it('writes both files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-report-'));
    try {
      writeReport(dir, report);
      expect(
        JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')).runId,
      ).toBe('r1');
      expect(readFileSync(join(dir, 'report.md'), 'utf8')).toContain(
        '# E2E run r1',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('report.md has the coverage section, partial runs marked', () => {
    const coverage = {
      operations: [
        {
          resource: 'topics',
          operation: 'create',
          label: 'Create',
          status: 'passing',
          cases: ['a'],
        },
        {
          resource: 'topics',
          operation: 'delete',
          label: 'Delete',
          status: 'uncovered',
          cases: [],
        },
      ],
      endpoints: [
        { key: 'POST /topics', tag: 'Topics', status: 'hit', cases: ['a'] },
      ],
    };
    const md = formatReport({ ...report, coverage });
    expect(md).toContain(
      '## Coverage\n\n```\nCoverage: 1/2 operations passing',
    );
    expect(md).toContain('Uncovered: topics/delete');
    expect(formatReport({ ...report, coverage, partial: true })).toContain(
      'Coverage (partial run): 1/2',
    );
    expect(formatReport(report)).not.toContain('## Coverage');
  });
});
