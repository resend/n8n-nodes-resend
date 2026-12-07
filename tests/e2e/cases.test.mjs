import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadCases } from '../../e2e/runner/cases.mjs';
import { Resend } from '../../nodes/Resend/Resend.node';

const description = new Resend().description;

const caseSource = (body) => `export default ${JSON.stringify(body)};\n`;

const valid = {
  name: 'valid',
  steps: [
    {
      name: 'Create topic',
      resource: 'topics',
      operation: 'create',
      params: { topicName: 'x' },
    },
  ],
  expect: { steps: { 'Create topic': { items: 1 } } },
};

let dir;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'e2e-cases-'));
  mkdirSync(join(dir, 'topics'));
  writeFileSync(join(dir, 'topics', 'broken.mjs'), 'export default {\n');
  writeFileSync(
    join(dir, 'topics', 'missing-step.mjs'),
    caseSource({
      ...valid,
      name: 'missing step',
      expect: { steps: { 'Get topic': { items: 1 } } },
    }),
  );
  writeFileSync(
    join(dir, 'typo.mjs'),
    caseSource({
      name: 'typo',
      steps: [{ name: 'List', resource: 'contactz', operation: 'list' }],
    }),
  );
  writeFileSync(join(dir, 'topics', 'valid.mjs'), caseSource(valid));
  writeFileSync(join(dir, '_helpers.mjs'), 'export const x = 1;\n');
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('loadCases', () => {
  it('invalid case is reported, others run', async () => {
    const results = await loadCases(dir, { description });
    const errors = results.filter((r) => r.error);
    const cases = results.filter((r) => r.case);
    expect(cases.map((r) => r.file)).toEqual(['topics/valid.mjs']);
    expect(cases[0].case.name).toBe('valid');
    expect(errors.map((r) => r.file).sort()).toEqual([
      'topics/broken.mjs',
      'topics/missing-step.mjs',
      'typo.mjs',
    ]);
    const errorOf = (file) => errors.find((r) => r.file === file).error;
    expect(errorOf('topics/broken.mjs')).toMatch(/syntax|unexpected|end of/i);
    expect(errorOf('topics/missing-step.mjs')).toContain('Get topic');
    expect(errorOf('typo.mjs')).toContain('contactz');
  });

  it('filters by --only on the file path', async () => {
    const results = await loadCases(dir, { description, only: ['typo'] });
    expect(results.map((r) => r.file)).toEqual(['typo.mjs']);
  });

  it('checks operations against the node version', async () => {
    const sub = mkdtempSync(join(tmpdir(), 'e2e-cases-op-'));
    try {
      writeFileSync(
        join(sub, 'op.mjs'),
        caseSource({
          name: 'bad op',
          steps: [{ name: 'X', resource: 'topics', operation: 'explode' }],
        }),
      );
      const [result] = await loadCases(sub, { description });
      expect(result.error).toContain('explode');
    } finally {
      rmSync(sub, { recursive: true, force: true });
    }
  });

  it('rejects duplicate step names and steps without an operation', async () => {
    const sub = mkdtempSync(join(tmpdir(), 'e2e-cases-dup-'));
    try {
      writeFileSync(
        join(sub, 'dup.mjs'),
        caseSource({
          name: 'dup',
          steps: [
            { name: 'A', resource: 'topics', operation: 'list' },
            { name: 'A', resource: 'topics', operation: 'list' },
          ],
        }),
      );
      writeFileSync(
        join(sub, 'noop.mjs'),
        caseSource({ name: 'noop', steps: [{ name: 'A' }] }),
      );
      const results = await loadCases(sub, { description });
      expect(results.find((r) => r.file === 'dup.mjs').error).toMatch(
        /duplicate.*"A"/i,
      );
      expect(results.find((r) => r.file === 'noop.mjs').error).toMatch(
        /resource|clock/,
      );
    } finally {
      rmSync(sub, { recursive: true, force: true });
    }
  });

  it('reports malformed input and expect blocks as validation errors', async () => {
    const sub = mkdtempSync(join(tmpdir(), 'e2e-cases-shape-'));
    const step = { name: 'A', resource: 'topics', operation: 'list' };
    try {
      writeFileSync(
        join(sub, 'input.mjs'),
        caseSource({ name: 'input', steps: [{ ...step, input: [1] }] }),
      );
      writeFileSync(
        join(sub, 'requests.mjs'),
        caseSource({ name: 'r', steps: [step], expect: { requests: {} } }),
      );
      writeFileSync(
        join(sub, 'entry.mjs'),
        caseSource({ name: 'e', steps: [step], expect: { requests: [null] } }),
      );
      writeFileSync(
        join(sub, 'steps.mjs'),
        caseSource({ name: 's', steps: [step], expect: { steps: [] } }),
      );
      const results = await loadCases(sub, { description });
      const errorOf = (file) => results.find((r) => r.file === file).error;
      expect(errorOf('input.mjs')).toContain(
        'step "A": input must be an array of plain objects',
      );
      expect(errorOf('requests.mjs')).toBe('expect.requests must be an array');
      expect(errorOf('entry.mjs')).toBe('expect.requests[0] must be an object');
      expect(errorOf('steps.mjs')).toBe(
        'expect.steps must be an object keyed by step name',
      );
    } finally {
      rmSync(sub, { recursive: true, force: true });
    }
  });

  it('loads server cases', async () => {
    const sub = mkdtempSync(join(tmpdir(), 'e2e-cases-srv-'));
    try {
      writeFileSync(
        join(sub, 'srv.mjs'),
        "export default { name: 'srv', kind: 'server', run: async () => {} };\n",
      );
      const [result] = await loadCases(sub, { description });
      expect(result.case.kind).toBe('server');
    } finally {
      rmSync(sub, { recursive: true, force: true });
    }
  });

  it('loads the real cases without errors', async () => {
    const results = await loadCases(
      join(import.meta.dirname, '../../e2e/cases'),
      {
        description,
      },
    );
    expect(results.filter((r) => r.error)).toEqual([]);
    expect(results.map((r) => r.file)).toContain('topics/crud.mjs');
  });

  it('rejects setup keys nothing handles, naming them', async () => {
    const sub = mkdtempSync(join(tmpdir(), 'e2e-cases-setup-'));
    try {
      writeFileSync(
        join(sub, 'typo.mjs'),
        caseSource({
          ...valid,
          name: 'typo',
          setup: { contact: [{ email: 'a@example.com' }], contacts: [] },
        }),
      );
      writeFileSync(
        join(sub, 'shape.mjs'),
        caseSource({ ...valid, name: 'shape', setup: [] }),
      );
      writeFileSync(
        join(sub, 'twice.mjs'),
        caseSource({
          ...valid,
          name: 'twice',
          faults: [],
          setup: { faults: [] },
        }),
      );
      writeFileSync(
        join(sub, 'known.mjs'),
        caseSource({
          ...valid,
          name: 'known',
          setup: {
            contacts: [],
            contactProperties: [],
            segments: [],
            topics: [],
            suppressions: [],
            rateLimit: { perSecond: 2 },
            quota: { daily: 1 },
            faults: [],
          },
        }),
      );
      const results = await loadCases(sub, { description });
      const errorOf = (file) => results.find((r) => r.file === file).error;
      expect(errorOf('typo.mjs')).toMatch(/unknown setup key "contact"/);
      expect(errorOf('typo.mjs')).not.toMatch(/"contacts"/);
      expect(errorOf('shape.mjs')).toMatch(/setup must be an object/);
      expect(errorOf('twice.mjs')).toMatch(/faults/);
      expect(errorOf('known.mjs')).toBeUndefined();
    } finally {
      rmSync(sub, { recursive: true, force: true });
    }
  });

  it('rejects a fromStep that names a step the case lacks', async () => {
    const sub = mkdtempSync(join(tmpdir(), 'e2e-cases-ref-'));
    const helpers = pathToFileURL(
      join(import.meta.dirname, '..', '..', 'e2e', 'cases', '_helpers.mjs'),
    ).href;
    const withRef = (name, stepName) =>
      [
        `import { fromStep } from ${JSON.stringify(helpers)};`,
        `const c = ${JSON.stringify({ ...valid, name })};`,
        `c.expect = { steps: { 'Create topic': { json: { id: fromStep(${JSON.stringify(stepName)}) } } },`,
        `  requests: [{ method: 'GET', path: '/topics', query: { a: fromStep(${JSON.stringify(stepName)}, 'x') } }] };`,
        'export default c;',
      ].join('\n');
    try {
      writeFileSync(join(sub, 'bad.mjs'), withRef('bad', 'Get topic'));
      writeFileSync(join(sub, 'good.mjs'), withRef('good', 'Create topic'));
      const results = await loadCases(sub, { description });
      const errorOf = (file) => results.find((r) => r.file === file).error;
      expect(errorOf('bad.mjs')).toMatch(/fromStep.*"Get topic"/);
      expect(errorOf('good.mjs')).toBeUndefined();
    } finally {
      rmSync(sub, { recursive: true, force: true });
    }
  });
});
