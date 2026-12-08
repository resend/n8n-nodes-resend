import { describe, expect, it } from 'vitest';
import {
  applyOverlay,
  diffOperations,
  loadSpec,
} from '../../e2e/spec/load.mjs';

const base = { a: { b: 1, list: [1] }, paths: {} };
const run = (entry) =>
  applyOverlay(base, { entries: [{ reason: 'test', ...entry }] });

describe('applyOverlay', () => {
  it('add to a missing path is applied', () => {
    const { spec, report } = run({ op: 'add', path: '/a/c', value: 2 });
    expect(report.applied).toHaveLength(1);
    expect(spec.a.c).toBe(2);
    expect(base.a.c).toBeUndefined();
  });

  it('add with an equal existing value is redundant', () => {
    const { report } = run({ op: 'add', path: '/a/b', value: 1 });
    expect(report.redundant).toHaveLength(1);
  });

  it('add with a different existing value fails', () => {
    const { report } = run({ op: 'add', path: '/a/b', value: 9 });
    expect(report.failed).toHaveLength(1);
    expect(report.failed[0].why).toContain('upstream now defines');
  });

  it('replace on a missing target fails', () => {
    const { report } = run({ op: 'replace', path: '/a/x', value: 1 });
    expect(report.failed).toHaveLength(1);
  });

  it('merge on a missing target fails', () => {
    const { report } = run({ op: 'merge', path: '/a/x', value: { q: 1 } });
    expect(report.failed).toHaveLength(1);
  });

  it('replace with an equal value is redundant', () => {
    const { report } = run({ op: 'replace', path: '/a/b', value: 1 });
    expect(report.redundant).toHaveLength(1);
  });

  it('replace with a different value is applied', () => {
    const { spec, report } = run({ op: 'replace', path: '/a/b', value: 5 });
    expect(report.applied).toHaveLength(1);
    expect(spec.a.b).toBe(5);
  });

  it('remove on a missing target is redundant', () => {
    const { report } = run({ op: 'remove', path: '/a/zzz' });
    expect(report.redundant).toHaveLength(1);
  });

  it('merge that changes nothing is redundant', () => {
    const { report } = run({ op: 'merge', path: '/a', value: { b: 1 } });
    expect(report.redundant).toHaveLength(1);
  });

  it('merge deep-merges objects and replaces arrays', () => {
    const { spec, report } = run({
      op: 'merge',
      path: '/a',
      value: { c: 3, list: [7, 8] },
    });
    expect(report.applied).toHaveLength(1);
    expect(spec.a).toEqual({ b: 1, c: 3, list: [7, 8] });
  });

  it('honours ~0 and ~1 escapes in pointers', () => {
    const { spec } = run({ op: 'add', path: '/paths/~1x~0y', value: {} });
    expect(spec.paths['/x~y']).toEqual({});
  });

  it('rejects negative and empty array indices', () => {
    expect(
      run({ op: 'replace', path: '/a/list/-1', value: 9 }).report.failed,
    ).toHaveLength(1);
    expect(
      run({ op: 'replace', path: '/a/list/', value: 9 }).report.failed,
    ).toHaveLength(1);
  });
});

describe('diffOperations', () => {
  const mk = (schema) => ({
    components: { schemas: { S: schema } },
    paths: {
      '/a': {
        get: {
          responses: {
            200: {
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/S' },
                },
              },
            },
          },
        },
      },
    },
  });

  it('reports added, removed and changed operations', () => {
    const oldSpec = mk({ type: 'string' });
    const newSpec = mk({ type: 'number' });
    newSpec.paths['/b'] = { post: {} };
    expect(diffOperations(oldSpec, newSpec)).toEqual({
      added: ['POST /b'],
      removed: [],
      changed: ['GET /a'],
    });
    expect(diffOperations(newSpec, oldSpec).removed).toEqual(['POST /b']);
  });
});

describe('loadSpec', () => {
  it('applies the real overlay without failures', () => {
    const { operations, overlayReport, spec } = loadSpec();
    expect(overlayReport.failed).toEqual([]);
    const keys = operations.map((o) => o.key);
    expect(keys).toContain('POST /oauth/revoke');
    expect(keys).toContain('POST /emails');
    const revoke = operations.find((o) => o.key === 'POST /oauth/revoke');
    expect(revoke.tag).toBe('OAuth');
    expect(spec.components.schemas.SendEmailRequest.required).toEqual(['to']);
  });
});
