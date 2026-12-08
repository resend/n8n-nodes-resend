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
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exactly } from '../../e2e/cases/_helpers.mjs';
import { createFake } from '../../e2e/fake/engine.mjs';
import {
  accountSetup,
  caseStatus,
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
        caseSource({
          ...valid,
          name: 'known',
          kind: 'workflow',
          knownIssue: 'pending: x',
          credential: 'apiKey',
          faults: [],
          rateLimit: { perSecond: 2 },
          quota: { daily: 1 },
          setup: {},
        }),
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

  it('takes knownIssue as a string or { issue, match }', async () => {
    const sub = mkdtempSync(join(tmpdir(), 'e2e-cases-known-'));
    const withKnown = (name, source) =>
      [
        `const c = ${JSON.stringify({ ...valid, name })};`,
        `c.knownIssue = ${source};`,
        'export default c;',
      ].join('\n');
    const files = {
      'string.mjs': "'pending: x'",
      'object.mjs': "{ issue: 'pending: x', match: /user agent/i }",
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
      expect(errorOf('string.mjs')).toBeUndefined();
      expect(errorOf('object.mjs')).toBeUndefined();
      expect(errorOf('no-match.mjs')).toBeUndefined();
      expect(errorOf('empty.mjs')).toMatch(/knownIssue/);
      expect(errorOf('number.mjs')).toMatch(
        /knownIssue must be a string or \{ issue, match \}/,
      );
      expect(errorOf('no-issue.mjs')).toMatch(/knownIssue\.issue/);
      expect(errorOf('text-match.mjs')).toMatch(
        /knownIssue\.match must be a RegExp/,
      );
      expect(errorOf('typo.mjs')).toMatch(/unknown knownIssue key "matches"/);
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

describe('case helpers', () => {
  it('exactly matches a deeply equal value, with no extra keys', () => {
    const match = exactly({ a: 1, list: [{ b: 'x' }] });
    expect(match({ a: 1, list: [{ b: 'x' }] })).toBe(true);
    expect(match({ a: 1, list: [{ b: 'x' }], extra: true })).toBe(false);
    expect(match({ a: 1, list: [{ b: 'x', c: 1 }] })).toBe(false);
    expect(match({ a: '1', list: [{ b: 'x' }] })).toBe(false);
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

  it('a known issue without match excuses every failure', () => {
    for (const knownIssue of ['pending: x', { issue: 'pending: x' }]) {
      expect(caseStatus({ knownIssue }, [agent, count])).toBe('known-issue');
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

  it('a case error wins over a known issue', () => {
    const error = failure('case-error', 'the fake rejected the case setup');
    expect(caseStatus({ knownIssue: 'pending: x' }, [error])).toBe(
      'case-error',
    );
    expect(caseStatus(matching, [error])).toBe('case-error');
  });
});
