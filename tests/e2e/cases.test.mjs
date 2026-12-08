import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Workflow } from 'n8n-workflow';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exactly, ref } from '../../e2e/cases/_helpers.mjs';
import { readable } from '../../e2e/cases/transport/_common.mjs';
import htmlError from '../../e2e/cases/transport/html-error.mjs';
import { createFake } from '../../e2e/fake/engine.mjs';
import {
  accountSetup,
  caseStatus,
  isKnownFailure,
  keyScopeOf,
  loadCases,
} from '../../e2e/runner/cases.mjs';
import { loadSpec } from '../../e2e/spec/load.mjs';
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
        join(sub, 'always.mjs'),
        caseSource({
          name: 'always',
          steps: [{ ...step, alwaysOutputData: 'yes' }],
        }),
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
      // A request without `method` is one of any method; a path is a must.
      const requests = (request) => ({
        name: 'q',
        steps: [step],
        expect: { requests: [request] },
      });
      writeFileSync(
        join(sub, 'any-method.mjs'),
        caseSource(requests({ step: 'A', path: '/topics', count: 0 })),
      );
      writeFileSync(
        join(sub, 'bad-method.mjs'),
        caseSource(requests({ method: 5, path: '/topics' })),
      );
      writeFileSync(
        join(sub, 'no-path.mjs'),
        caseSource(requests({ method: 'GET' })),
      );
      const results = await loadCases(sub, { description });
      const errorOf = (file) => results.find((r) => r.file === file).error;
      expect(errorOf('input.mjs')).toContain(
        'step "A": input must be an array of plain objects',
      );
      expect(errorOf('always.mjs')).toContain(
        'step "A": alwaysOutputData must be true or false',
      );
      expect(errorOf('requests.mjs')).toBe('expect.requests must be an array');
      expect(errorOf('entry.mjs')).toBe('expect.requests[0] must be an object');
      expect(errorOf('steps.mjs')).toBe(
        'expect.steps must be an object keyed by step name',
      );
      expect(errorOf('any-method.mjs')).toBeUndefined();
      expect(errorOf('bad-method.mjs')).toBe(
        'expect.requests[0].method must be a string, or left out for any method',
      );
      expect(errorOf('no-path.mjs')).toBe('expect.requests[0] needs a path');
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

  it('validates server cases: run(), no steps, no step names in expect', async () => {
    const sub = mkdtempSync(join(tmpdir(), 'e2e-cases-srv-'));
    const write = (name, body) =>
      writeFileSync(join(sub, `${name}.mjs`), `export default ${body};\n`);
    try {
      write(
        'ok',
        "{ name: 'ok', kind: 'server', run: async () => {}, expect: { requests: [{ method: 'POST', path: '/webhooks', count: 1 }], state: () => {} } }",
      );
      write(
        'steps',
        "{ name: 'steps', kind: 'server', run: async () => {}, steps: [] }",
      );
      write(
        'expect-steps',
        "{ name: 'expect steps', kind: 'server', run: async () => {}, expect: { steps: { Send: {} } } }",
      );
      write(
        'own-calls',
        "{ name: 'own calls', kind: 'server', run: async () => {}, expect: { requests: [{ step: '(server case)', method: 'POST', path: '/emails', count: 1 }] } }",
      );
      write(
        'request-step',
        "{ name: 'request step', kind: 'server', run: async () => {}, expect: { requests: [{ step: 'Send', method: 'POST', path: '/emails' }] } }",
      );
      write('no-run', "{ name: 'no run', kind: 'server' }");
      write(
        'credential',
        "{ name: 'credential', kind: 'server', credential: 'oAuth2', run: async () => {} }",
      );
      write(
        'workflow-run',
        `{ ...${JSON.stringify(valid)}, name: 'workflow run', run: async () => {} }`,
      );
      const results = Object.fromEntries(
        (await loadCases(sub, { description })).map((r) => [r.file, r]),
      );
      expect(results['ok.mjs'].error).toBeUndefined();
      expect(results['steps.mjs'].error).toMatch(/server case has no steps/);
      expect(results['expect-steps.mjs'].error).toMatch(
        /a server case has no steps to expect: check what n8n did in run\(t\)/,
      );
      // The case's own calls (t.call) have a step name of their own.
      expect(results['own-calls.mjs'].error).toBeUndefined();
      expect(results['request-step.mjs'].error).toMatch(
        /names a step that doesn't exist: "Send"/,
      );
      expect(results['no-run.mjs'].error).toMatch(/needs run\(\)/);
      // Its credentials are the ones run(t) makes.
      expect(results['credential.mjs'].error).toMatch(
        /a server case makes its own credentials/,
      );
      expect(results['workflow-run.mjs'].error).toMatch(
        /only a server case has run\(\)/,
      );
    } finally {
      rmSync(sub, { recursive: true, force: true });
    }
  });

  it("rejects fromStep in a server case, which has no step outputs to read, even CASE_CALL_STEP's", async () => {
    const sub = mkdtempSync(join(tmpdir(), 'e2e-cases-srv-ref-'));
    const helpers = pathToFileURL(
      join(import.meta.dirname, '..', '..', 'e2e', 'cases', '_helpers.mjs'),
    ).href;
    // `count: 0` with a reference that never resolves would pass whatever
    // the node sent, so the case must not load.
    const withRef = (name, ref) =>
      [
        `import { CASE_CALL_STEP, fromStep } from ${JSON.stringify(helpers)};`,
        `export default { name: ${JSON.stringify(name)}, kind: 'server', run: async () => {},`,
        `  expect: { requests: [{ method: 'POST', path: '/emails', count: 0, body: { to: ${ref} } }] } };`,
      ].join('\n');
    try {
      writeFileSync(
        join(sub, 'call-step.mjs'),
        withRef('call step', 'fromStep(CASE_CALL_STEP)'),
      );
      writeFileSync(
        join(sub, 'other-step.mjs'),
        withRef('other step', "fromStep('Send', 'to')"),
      );
      writeFileSync(
        join(sub, 'call-request.mjs'),
        withRef('call request', "'a@example.com'").replace(
          "{ method: 'POST'",
          "{ step: CASE_CALL_STEP, method: 'POST'",
        ),
      );
      const results = await loadCases(sub, { description });
      const errorOf = (file) => results.find((r) => r.file === file).error;
      expect(errorOf('call-step.mjs')).toBe(
        'fromStep("(server case)"): a server case has no step outputs to read; check values in run(t)',
      );
      expect(errorOf('other-step.mjs')).toBe(
        'fromStep("Send"): a server case has no step outputs to read; check values in run(t)',
      );
      // CASE_CALL_STEP stays a request's step.
      expect(errorOf('call-request.mjs')).toBeUndefined();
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

  it("writes Send and Wait's user-agent known issue once, for every case that has it", async () => {
    const root = join(import.meta.dirname, '../../e2e/cases');
    const { USER_AGENT_ISSUE } = await import(
      pathToFileURL(join(root, 'send-and-wait', '_common.mjs')).href
    );
    expect(USER_AGENT_ISSUE).toMatch(/\S/);
    // Filing the bug changes the text in one place.
    const writers = readdirSync(root, { recursive: true })
      .filter((file) => file.endsWith('.mjs'))
      .filter((file) =>
        readFileSync(join(root, file), 'utf8').includes(USER_AGENT_ISSUE),
      );
    expect(writers).toEqual([join('send-and-wait', '_common.mjs')]);
    const results = await loadCases(root, { description });
    const carriers = results
      .filter((r) => r.case?.knownIssue?.issue === USER_AGENT_ISSUE)
      .map((r) => r.file);
    expect(carriers).toContain('emails/send-and-wait-items.mjs');
    expect(carriers).toContain('send-and-wait/time-limit.mjs');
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

  it('rejects a name n8n would refuse as a workflow name with the prefix', async () => {
    const sub = mkdtempSync(join(tmpdir(), 'e2e-cases-name-'));
    // n8n 2.50.8 takes workflow names of at most 128 characters, and the
    // runner names a case's workflow "e2e: <case name>".
    const longest = 'n'.repeat(128 - 'e2e: '.length);
    try {
      writeFileSync(
        join(sub, 'fits.mjs'),
        caseSource({ ...valid, name: longest }),
      );
      writeFileSync(
        join(sub, 'long.mjs'),
        caseSource({ ...valid, name: `${longest}x` }),
      );
      const results = await loadCases(sub, { description });
      const errorOf = (file) => results.find((r) => r.file === file).error;
      expect(errorOf('fits.mjs')).toBeUndefined();
      expect(errorOf('long.mjs')).toMatch(
        /the case name is 124 characters; n8n takes 123 at most/,
      );
    } finally {
      rmSync(sub, { recursive: true, force: true });
    }
  });

  it('rejects top-level keys the runner does not read, naming them', async () => {
    const sub = mkdtempSync(join(tmpdir(), 'e2e-cases-keys-'));
    try {
      writeFileSync(
        join(sub, 'typo.mjs'),
        caseSource({
          ...valid,
          name: 'typo',
          fault: [{ match: 'GET /topics', status: 500 }],
          ratelimit: { perSecond: 1 },
        }),
      );
      writeFileSync(
        join(sub, 'known.mjs'),
        [
          `const c = ${JSON.stringify({
            ...valid,
            name: 'known',
            kind: 'workflow',
            credential: 'apiKey',
            nodeVersion: 2.1,
            faults: [],
            rateLimit: { perSecond: 2 },
            quota: { daily: 1 },
            pageSize: 1,
            setup: {},
          })};`,
          "c.knownIssue = { issue: 'pending: x', match: /x/ };",
          'export default c;',
        ].join('\n'),
      );
      const results = await loadCases(sub, { description });
      const errorOf = (file) => results.find((r) => r.file === file).error;
      expect(errorOf('typo.mjs')).toMatch(/unknown case key "fault"/);
      expect(errorOf('typo.mjs')).toMatch(/unknown case key "ratelimit"/);
      expect(errorOf('known.mjs')).toBeUndefined();
    } finally {
      rmSync(sub, { recursive: true, force: true });
    }
  });

  it('takes knownIssue only as { issue, match }, match a RegExp', async () => {
    const sub = mkdtempSync(join(tmpdir(), 'e2e-cases-known-'));
    const withKnown = (name, source) =>
      [
        `const c = ${JSON.stringify({ ...valid, name })};`,
        `c.knownIssue = ${source};`,
        'export default c;',
      ].join('\n');
    const files = {
      'object.mjs': "{ issue: 'pending: x', match: /user agent/i }",
      // Without `match`, it would excuse every failure of the case.
      'string.mjs': "'pending: x'",
      'no-match.mjs': "{ issue: 'pending: x' }",
      'empty.mjs': "''",
      'number.mjs': '42',
      'no-issue.mjs': '{ match: /x/ }',
      'text-match.mjs': "{ issue: 'pending: x', match: 'agent' }",
      'typo.mjs': "{ issue: 'pending: x', matches: /x/ }",
    };
    try {
      for (const [file, source] of Object.entries(files)) {
        writeFileSync(join(sub, file), withKnown(file, source));
      }
      const results = await loadCases(sub, { description });
      const errorOf = (file) => results.find((r) => r.file === file).error;
      const why = 'without match it would excuse every failure of the case';
      expect(errorOf('object.mjs')).toBeUndefined();
      expect(errorOf('string.mjs')).toBe(
        `knownIssue must be { issue, match }, not a string: ${why}`,
      );
      expect(errorOf('empty.mjs')).toBe(errorOf('string.mjs'));
      expect(errorOf('no-match.mjs')).toBe(
        `knownIssue needs match, a RegExp for the failure messages it excuses: ${why}`,
      );
      expect(errorOf('number.mjs')).toBe('knownIssue must be { issue, match }');
      expect(errorOf('no-issue.mjs')).toBe(
        'knownIssue.issue must be a non-empty string',
      );
      expect(errorOf('text-match.mjs')).toBe(
        'knownIssue.match must be a RegExp',
      );
      expect(errorOf('typo.mjs')).toBe(
        `unknown knownIssue key "matches" (known: issue, match); knownIssue needs match, a RegExp for the failure messages it excuses: ${why}`,
      );
    } finally {
      rmSync(sub, { recursive: true, force: true });
    }
  });

  it("checks nodeVersion against the node's versions, also without a Resend step", async () => {
    const step = { name: 'A', resource: 'topics', operation: 'list' };
    const clock = { name: 'Wait', clock: { advance: '1s' } };
    const has = '(it has 1, 2, 2.1)';
    const errors = await errorsOf({
      'ok.mjs': { name: 'ok', nodeVersion: 2, steps: [step] },
      'bad.mjs': {
        name: 'bad',
        nodeVersion: 3,
        steps: [step, { ...step, name: 'B' }],
      },
      'clock-only.mjs': { name: 'clock', nodeVersion: 3, steps: [clock] },
      'text.mjs': { name: 'text', nodeVersion: '2', steps: [clock] },
      'step.mjs': { name: 'step', steps: [{ ...step, version: 3 }] },
      'server.mjs':
        "{ name: 'server', kind: 'server', nodeVersion: 2, run: async () => {} }",
    });
    expect(errors['ok.mjs']).toBeUndefined();
    // Once, for the case: not again for each step that takes it.
    expect(errors['bad.mjs']).toBe(
      `nodeVersion: the node has no version 3 ${has}`,
    );
    expect(errors['clock-only.mjs']).toBe(
      `nodeVersion: the node has no version 3 ${has}`,
    );
    expect(errors['text.mjs']).toBe(
      `nodeVersion: the node has no version "2" ${has}`,
    );
    expect(errors['step.mjs']).toBe(
      `step "A": the node has no version 3 ${has}`,
    );
    expect(errors['server.mjs']).toBe(
      "a server case has no steps for nodeVersion: set each node's typeVersion in the workflows its run(t) registers",
    );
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

/** Loads `files` (file name → case) from a new folder: errors by file. */
async function errorsOf(files) {
  const sub = mkdtempSync(join(tmpdir(), 'e2e-cases-errors-'));
  try {
    for (const [file, body] of Object.entries(files)) {
      writeFileSync(
        join(sub, file),
        typeof body === 'string'
          ? `export default ${body};\n`
          : caseSource(body),
      );
    }
    const results = await loadCases(sub, { description });
    return Object.fromEntries(results.map((r) => [r.file, r.error]));
  } finally {
    rmSync(sub, { recursive: true, force: true });
  }
}

describe('step settings', () => {
  const step = { name: 'A', resource: 'topics', operation: 'list' };
  const withStep = (name, settings, more = {}) => ({
    name,
    steps: [{ ...step, ...settings }],
    ...more,
  });

  it("takes n8n's on-error and retry settings, as n8n 2.50.8 applies them", async () => {
    const errors = await errorsOf({
      'most.mjs': withStep('most', {
        continueOnFail: false,
        retryOnFail: true,
        maxTries: 5,
        waitBetweenTries: 5000,
      }),
      'least.mjs': withStep('least', {
        retryOnFail: true,
        maxTries: 2,
        waitBetweenTries: 1,
      }),
      'types.mjs': withStep('types', { continueOnFail: 'no', retryOnFail: 1 }),
      'many-tries.mjs': withStep('many', { retryOnFail: true, maxTries: 6 }),
      'one-try.mjs': withStep('one', { retryOnFail: true, maxTries: 1.5 }),
      'no-wait.mjs': withStep('no wait', {
        retryOnFail: true,
        waitBetweenTries: 0,
      }),
      'long-wait.mjs': withStep('long wait', {
        retryOnFail: true,
        waitBetweenTries: 5001,
      }),
      'no-retry.mjs': withStep('no retry', {
        maxTries: 3,
        waitBetweenTries: 500,
      }),
      'retry-off.mjs': withStep('retry off', {
        retryOnFail: false,
        maxTries: 3,
      }),
    });
    expect(errors['most.mjs']).toBeUndefined();
    expect(errors['least.mjs']).toBeUndefined();
    expect(errors['types.mjs']).toBe(
      'step "A": continueOnFail must be true or false; step "A": retryOnFail must be true or false',
    );
    const tries =
      'step "A": maxTries must be a whole number from 2 to 5 (n8n tries a node 2 to 5 times)';
    expect(errors['many-tries.mjs']).toBe(tries);
    expect(errors['one-try.mjs']).toBe(tries);
    const wait =
      'step "A": waitBetweenTries must be a whole number of milliseconds from 1 to 5000 (n8n waits 1000 for 0)';
    expect(errors['no-wait.mjs']).toBe(wait);
    expect(errors['long-wait.mjs']).toBe(wait);
    expect(errors['no-retry.mjs']).toBe(
      'step "A": maxTries needs retryOnFail: true; step "A": waitBetweenTries needs retryOnFail: true',
    );
    expect(errors['retry-off.mjs']).toBe(
      'step "A": maxTries needs retryOnFail: true',
    );
  });

  it("takes keyPermission on an API key step, named as Resend names a key's permission", async () => {
    const errors = await errorsOf({
      'sending.mjs': withStep('sending', { keyPermission: 'sending_access' }),
      'full.mjs': withStep('full', { keyPermission: 'full_access' }),
      'bad.mjs': withStep('bad', { keyPermission: 'sending' }),
      'oauth.mjs': withStep(
        'oauth',
        { keyPermission: 'sending_access' },
        { credential: 'oAuth2' },
      ),
    });
    expect(errors['sending.mjs']).toBeUndefined();
    expect(errors['full.mjs']).toBeUndefined();
    expect(errors['bad.mjs']).toBe(
      'step "A": keyPermission must be "full_access" or "sending_access"',
    );
    expect(errors['oauth.mjs']).toBe(
      'step "A": keyPermission is an API key\'s permission; an oAuth2 case\'s steps sign in with OAuth tokens',
    );
  });

  it("gives a step's key the fake's scope for its keyPermission", async () => {
    const fake = createFake({ spec: loadSpec().spec });
    const account = fake.createAccount();
    const listTopics = async (step) => {
      const key = `re_scope_${step.name}`;
      fake.registerKey(key, {
        account,
        step: step.name,
        scope: keyScopeOf(step),
      });
      const res = await fake.handle({
        method: 'GET',
        url: '/topics',
        headers: { authorization: `Bearer ${key}` },
      });
      return [res.status, res.body.name];
    };
    expect(keyScopeOf({ name: 'plain' })).toBe('full');
    expect(await listTopics({ name: 'plain' })).toEqual([200, undefined]);
    expect(
      await listTopics({ name: 'full', keyPermission: 'full_access' }),
    ).toEqual([200, undefined]);
    expect(
      await listTopics({ name: 'sending', keyPermission: 'sending_access' }),
    ).toEqual([401, 'restricted_api_key']);
  });

  it('rejects step keys the runner does not read, and node settings on a clock step', async () => {
    const errors = await errorsOf({
      'typo.mjs': withStep('typo', { retryOnFial: true }),
      'clock.mjs': {
        name: 'clock',
        steps: [
          {
            name: 'Wait',
            clock: { advance: '1m' },
            continueOnFail: false,
            keyPermission: 'sending_access',
          },
        ],
      },
    });
    expect(errors['typo.mjs']).toMatch(
      /^step "A": unknown step key "retryOnFial" \(known: name, resource, operation, /,
    );
    expect(errors['clock.mjs']).toBe(
      'step "Wait": a clock step takes only name and clock, not continueOnFail, keyPermission',
    );
  });

  it("takes the clock steps the fake's clock control takes, in order from the account clock's start", async () => {
    const clocks = (name, ...moves) => ({
      name,
      steps: moves.map((clock, i) => ({ name: `Clock ${i + 1}`, clock })),
    });
    const errors = await errorsOf({
      'good.mjs': clocks(
        'good',
        { advance: '2m' },
        { advance: 120000 },
        { advance: '1.5h' },
        { set: '2026-03-01T00:00:00.000Z' },
        { advance: 0 },
      ),
      'null.mjs': clocks('null', { advance: null }),
      'negative.mjs': clocks('negative', { advance: -1 }),
      'words.mjs': clocks('words', { advance: 'tomorrow' }),
      'days.mjs': clocks('days', { advance: '2d' }),
      'infinite.mjs':
        "{ name: 'infinite', steps: [{ name: 'Clock 1', clock: { advance: Infinity } }] }",
      'bad-set.mjs': clocks('bad set', { set: 'not a date' }),
      'too-far.mjs': clocks('too far', { advance: 9e15 }),
      'past-last.mjs': clocks(
        'past last',
        { set: '+275760-09-13T00:00:00.000Z' },
        { advance: 1 },
      ),
    });
    expect(errors['good.mjs']).toBeUndefined();
    const duration = (shown) =>
      `step "Clock 1": Invalid duration ${shown}: use milliseconds or a string like 250ms, 3s, 2m or 1h`;
    expect(errors['null.mjs']).toBe(duration('null'));
    expect(errors['negative.mjs']).toBe(duration('-1'));
    expect(errors['words.mjs']).toBe(duration('"tomorrow"'));
    expect(errors['days.mjs']).toBe(duration('"2d"'));
    expect(errors['infinite.mjs']).toBe(duration('Infinity'));
    expect(errors['bad-set.mjs']).toBe(
      'step "Clock 1": Invalid clock time not a date',
    );
    expect(errors['too-far.mjs']).toMatch(
      /^step "Clock 1": Cannot advance the clock by 9000000000000000 ms from 2026-01-15T10:00:00\.000Z: /,
    );
    // The step before moved the clock to the last date a JS Date holds.
    expect(errors['past-last.mjs']).toMatch(
      /^step "Clock 2": Cannot advance the clock by 1 ms from \+275760-09-13T00:00:00\.000Z: /,
    );
  });
});

describe('expect.execution', () => {
  it("takes the status and error of a workflow case's execution", async () => {
    const errors = await errorsOf({
      'ok.mjs': {
        ...valid,
        name: 'ok',
        expect: {
          execution: {
            status: 'error',
            error: { httpCode: 422, node: 'Create topic' },
          },
        },
      },
      'shape.mjs': { ...valid, name: 'shape', expect: { execution: [] } },
      'key.mjs': {
        ...valid,
        name: 'key',
        expect: { execution: { code: 422 } },
      },
      'server.mjs':
        "{ name: 'server', kind: 'server', run: async () => {}, expect: { execution: { status: 'success' } } }",
    });
    expect(errors['ok.mjs']).toBeUndefined();
    expect(errors['shape.mjs']).toBe(
      'expect.execution must be an object: { status?, error? }',
    );
    expect(errors['key.mjs']).toBe(
      'unknown expect.execution key "code" (known: status, error)',
    );
    expect(errors['server.mjs']).toBe(
      'a server case has no one execution to expect: check what n8n did in run(t)',
    );
  });

  it('rejects expect keys the checks do not read, naming them', async () => {
    const errors = await errorsOf({
      'typo.mjs': {
        ...valid,
        name: 'typo',
        expect: { step: {}, executions: {} },
      },
    });
    expect(errors['typo.mjs']).toBe(
      'unknown expect key "step" (known: steps, requests, state, specViolation, execution); unknown expect key "executions" (known: steps, requests, state, specViolation, execution)',
    );
  });

  it('rejects keys inside a step or request expectation that the checks do not read', async () => {
    const stepKeys = '(known: items, json, error)';
    const requestKeys =
      '(known: step, method, path, status, query, body, headers, count)';
    const every = {
      step: 'Create topic',
      method: 'POST',
      path: '/topics',
      status: 201,
      query: {},
      body: { name: 'x' },
      headers: { 'user-agent': 'n8n-nodes-resend' },
      count: 1,
    };
    const errors = await errorsOf({
      'every.mjs': {
        ...valid,
        name: 'every',
        expect: {
          steps: { 'Create topic': { items: 1, json: {}, error: {} } },
          requests: [every],
        },
      },
      'typos.mjs': {
        ...valid,
        name: 'typos',
        expect: {
          steps: { 'Create topic': { item: 1, statusCode: 422 } },
          requests: [{ path: '/topics', bodi: { name: 'x' }, times: 1 }],
        },
      },
      'server.mjs': `{ name: 'server', kind: 'server', run: async () => {}, expect: { requests: [{ path: '/topics', stauts: 200 }] } }`,
    });
    expect(errors['every.mjs']).toBeUndefined();
    expect(errors['typos.mjs']).toBe(
      [
        `unknown expect.steps["Create topic"] key "item" ${stepKeys}`,
        `unknown expect.steps["Create topic"] key "statusCode" ${stepKeys}`,
        `unknown expect.requests[0] key "bodi" ${requestKeys}`,
        `unknown expect.requests[0] key "times" ${requestKeys}`,
      ].join('; '),
    );
    expect(errors['server.mjs']).toBe(
      `unknown expect.requests[0] key "stauts" ${requestKeys}`,
    );
  });
});

describe('case helpers', () => {
  /**
   * What n8n's own expression engine (n8n-workflow's, which runs a node's
   * parameters) makes of `expression` in the node after step `step`, whose
   * one output item is `json`.
   */
  function evaluateAfter(step, json, expression) {
    const type = { name: 'e2e.step', properties: [], inputs: ['main'] };
    const nodeTypes = {
      getByName: () => ({ description: type }),
      getByNameAndVersion: () => ({
        description: { ...type, outputs: ['main'] },
      }),
      getKnownTypes: () => ({}),
    };
    const next = 'e2e next step';
    const workflow = new Workflow({
      id: 'e2e',
      nodes: [step, next].map((name, i) => ({
        id: String(i),
        name,
        type: 'e2e.step',
        typeVersion: 1,
        position: [i * 220, 0],
        parameters: {},
      })),
      connections: {
        [step]: { main: [[{ node: next, type: 'main', index: 0 }]] },
      },
      active: false,
      nodeTypes,
    });
    const run = {
      startTime: 0,
      executionTime: 0,
      executionIndex: 0,
      source: [],
    };
    const runExecutionData = {
      resultData: {
        runData: { [step]: [{ ...run, data: { main: [[{ json }]] } }] },
      },
    };
    return workflow.expression.getParameterValue(
      expression,
      runExecutionData,
      0,
      0,
      next,
      [{ json: {} }],
      'manual',
      {},
    );
  }

  it("ref reads an earlier step's output in n8n, whatever the step's name holds", () => {
    for (const step of [
      'Create topic',
      "Bob's step",
      'say "hi"',
      'back\\slash',
      'a }} b',
      'a \\}} b',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a name that looks like a template
      '${x}',
      'line\nbreak',
    ]) {
      const json = { id: `id of ${step}`, domain_id: `domain of ${step}` };
      expect(evaluateAfter(step, json, ref(step)), step).toBe(json.id);
      expect(evaluateAfter(step, json, ref(step, 'domain_id')), step).toBe(
        json.domain_id,
      );
    }
  });

  it("ref reads every real case's steps in n8n", async () => {
    const results = await loadCases(
      join(import.meta.dirname, '../../e2e/cases'),
      { description },
    );
    const names = results.flatMap(
      (r) => r.case?.steps?.map((s) => s.name) ?? [],
    );
    expect(names.length).toBeGreaterThan(100);
    for (const step of names) {
      expect(evaluateAfter(step, { id: 'x' }, ref(step)), step).toBe('x');
    }
  });

  it('exactly matches a deeply equal value, with no extra keys', () => {
    const match = exactly({ a: 1, list: [{ b: 'x' }] });
    expect(match({ a: 1, list: [{ b: 'x' }] })).toBe(true);
    expect(match({ a: 1, list: [{ b: 'x' }], extra: true })).toBe(false);
    expect(match({ a: 1, list: [{ b: 'x', c: 1 }] })).toBe(false);
    expect(match({ a: '1', list: [{ b: 'x' }] })).toBe(false);
  });

  it("readable takes n8n's error for an HTML 500, not what a broken error shows", () => {
    // What n8n 2.50.8 shows for transport/html-error.mjs's page.
    expect(readable('The service was not able to process your request')).toBe(
      true,
    );
    expect(readable('Request failed with status code 500')).toBe(true);
    const page = htmlError.faults[0].body;
    const broken = [
      // Built from a missing field.
      'undefined',
      'null',
      'Undefined (500)',
      'Null (500)',
      'NaN (500)',
      'Request failed: undefined',
      // An object turned into text.
      '[object Object]',
      'Error: [object Object]',
      // The page shown as is, raw or escaped as the node escapes text.
      page,
      page.replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
      '<h1>Internal Server Error</h1>',
      // No words at all.
      '',
      '  ',
      '500',
      undefined,
      null,
      { message: 'Internal Server Error' },
    ];
    for (const text of broken) {
      expect(readable(text), String(text)).toBe(false);
    }
  });
});

describe('accountSetup', () => {
  const fake = createFake({ spec: loadSpec().spec });
  const faults = [{ match: 'GET /topics', status: 500 }];

  it('passes rateLimit, quota and faults from the top level to the account', () => {
    const account = fake.createAccount(
      accountSetup({
        name: 'top',
        rateLimit: { perSecond: 3 },
        quota: { daily: 2 },
        faults,
        setup: { topics: [{ name: 'News' }] },
      }),
    );
    expect(account.config).toEqual({
      rateLimit: { perSecond: 3 },
      quota: { daily: 2 },
      faults,
    });
    expect(account.store.collection('/topics').size).toBe(1);
  });

  it('passes them from setup too', () => {
    const account = fake.createAccount(
      accountSetup({
        name: 'nested',
        setup: { rateLimit: { perSecond: 4 }, quota: { daily: 3 }, faults },
      }),
    );
    expect(account.config).toEqual({
      rateLimit: { perSecond: 4 },
      quota: { daily: 3 },
      faults,
    });
  });

  it('leaves them unset when the case has none', () => {
    expect(fake.createAccount(accountSetup({ name: 'none' })).config).toEqual({
      rateLimit: undefined,
      quota: undefined,
      faults: [],
    });
  });

  it('passes pageSize from the top level or from setup', () => {
    for (const c of [
      { name: 'top', pageSize: 2 },
      { name: 'nested', setup: { pageSize: 2 } },
    ]) {
      expect(fake.createAccount(accountSetup(c)).config.pageSize).toBe(2);
    }
    expect(
      fake.createAccount(accountSetup({ name: 'none' })).config.pageSize,
    ).toBeUndefined();
  });
});

describe('caseStatus', () => {
  const failure = (kind, message) => ({ kind, message });
  const agent = failure(
    'invariant',
    '1 request(s) without the n8n-nodes-resend user agent (first: POST /emails sent "n8n")',
  );
  const count = failure(
    'request',
    'expected 1 POST /emails (step "Send and wait") request(s), got 3',
  );
  const matching = {
    knownIssue: {
      issue: 'pending: no user agent',
      match: /without the n8n-nodes-resend user agent/,
    },
  };

  it('passes or fails a case without a known issue', () => {
    expect(caseStatus({}, [])).toBe('passed');
    expect(caseStatus({}, [count])).toBe('failed');
  });

  it('a known issue without a RegExp match, which validation rejects, excuses nothing', () => {
    for (const knownIssue of ['pending: x', { issue: 'pending: x' }]) {
      expect(caseStatus({ knownIssue }, [agent])).toBe('failed');
      expect(caseStatus({ knownIssue }, [])).toBe('fixed-known-issue');
    }
  });

  it('with match, excuses only the failures whose message matches', () => {
    expect(caseStatus(matching, [agent])).toBe('known-issue');
    expect(caseStatus(matching, [agent, count])).toBe('failed');
    expect(caseStatus(matching, [count])).toBe('failed');
    expect(caseStatus(matching, [])).toBe('fixed-known-issue');
  });

  it('gives the same answer every time for a global match', () => {
    const c = { knownIssue: { issue: 'pending: x', match: /user agent/g } };
    expect(caseStatus(c, [agent, agent])).toBe('known-issue');
    expect(caseStatus(c, [agent, agent])).toBe('known-issue');
  });

  it('a case error wins over a known issue and is never marked known', () => {
    const error = failure('case-error', 'the fake rejected the case setup');
    const any = { knownIssue: { issue: 'pending: x', match: /./ } };
    expect(caseStatus(any, [error])).toBe('case-error');
    expect(caseStatus(matching, [error])).toBe('case-error');
    expect(isKnownFailure(any, error)).toBe(false);
  });
});
