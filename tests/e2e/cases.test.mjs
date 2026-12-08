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
import { exactly, ref, step } from '../../e2e/cases/_helpers.mjs';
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
import { Resend } from '../../nodes/Resend/Resend.node';
import { spec } from './helpers/fake.mjs';

const description = new Resend().description;
const helpers = pathToFileURL(
  join(import.meta.dirname, '..', '..', 'e2e', 'cases', '_helpers.mjs'),
).href;

const caseSource = (body) => `export default ${JSON.stringify(body)};\n`;
/** A module whose default export is the JS expression `expression`. */
const exported = (expression) => `export default ${expression};\n`;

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

/** A case with a step `A` that settings can be added to. */
const stepA = { name: 'A', resource: 'topics', operation: 'list' };
const withStep = (name, settings, more = {}) => ({
  name,
  steps: [{ ...stepA, ...settings }],
  ...more,
});

/** A server case, with `extra` added to its fields. */
const serverCase = (extra = '') =>
  exported(`{ name: 'server', kind: 'server', run: async () => {}, ${extra} }`);

/** A case that has `knownIssue = source`. */
const withKnown = (source) =>
  [
    `const c = ${JSON.stringify({ ...valid, name: 'known' })};`,
    `c.knownIssue = ${source};`,
    'export default c;',
  ].join('\n');

/** Runs `use(dir)` with a new folder holding `files` (name → source). */
async function inDir(files, use) {
  const sub = mkdtempSync(join(tmpdir(), 'e2e-cases-'));
  try {
    for (const [file, source] of Object.entries(files)) {
      writeFileSync(join(sub, file), source);
    }
    return await use(sub);
  } finally {
    rmSync(sub, { recursive: true, force: true });
  }
}

/**
 * The error `loadCases` reports for one case, `undefined` if it loads. A case
 * is an object (written as JSON) or the source of a module.
 */
async function errorOf(body) {
  const source = typeof body === 'string' ? body : caseSource(body);
  return inDir({ 'case.mjs': source }, async (sub) => {
    const [result] = await loadCases(sub, { description });
    return result.error;
  });
}

/**
 * One test per row `{ title, case, error }`: `case` loads with no error
 * (`error` left out), with exactly the error `error` (a string), or with an
 * error that matches every RegExp of `error`.
 */
function itLoads(rows) {
  it.each(rows)('$title', async ({ case: body, error }) => {
    const actual = await errorOf(body);
    if (error === undefined) {
      expect(actual).toBeUndefined();
    } else if (typeof error === 'string') {
      expect(actual).toBe(error);
    } else {
      for (const pattern of [error].flat()) expect(actual).toMatch(pattern);
    }
  });
}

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
    const errorIn = (file) => errors.find((r) => r.file === file).error;
    expect(errorIn('topics/broken.mjs')).toMatch(/syntax|unexpected|end of/i);
    expect(errorIn('topics/missing-step.mjs')).toContain('Get topic');
    expect(errorIn('typo.mjs')).toContain('contactz');
  });

  it('filters by --only on the file path', async () => {
    const results = await loadCases(dir, { description, only: ['typo'] });
    expect(results.map((r) => r.file)).toEqual(['typo.mjs']);
  });

  it('loads server cases', async () => {
    const [result] = await inDir({ 'srv.mjs': serverCase() }, (sub) =>
      loadCases(sub, { description }),
    );
    expect(result.case.kind).toBe('server');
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
});

describe('case validation', () => {
  itLoads([
    {
      title: 'checks operations against the node version',
      case: {
        name: 'bad op',
        steps: [{ name: 'X', resource: 'topics', operation: 'explode' }],
      },
      error: /explode/,
    },
    {
      title: 'rejects duplicate step names',
      case: {
        name: 'dup',
        steps: [
          { name: 'A', resource: 'topics', operation: 'list' },
          { name: 'A', resource: 'topics', operation: 'list' },
        ],
      },
      error: /duplicate.*"A"/i,
    },
    {
      title: 'rejects a step without an operation',
      case: { name: 'noop', steps: [{ name: 'A' }] },
      error: /resource|clock/,
    },
    {
      title: 'rejects an input that is not an array of objects',
      case: withStep('input', { input: [1] }),
      error: /step "A": input must be an array of plain objects/,
    },
    {
      title: 'rejects an alwaysOutputData that is not a boolean',
      case: withStep('always', { alwaysOutputData: 'yes' }),
      error: /step "A": alwaysOutputData must be true or false/,
    },
    {
      title: 'rejects expect.requests that is not an array',
      case: { name: 'r', steps: [stepA], expect: { requests: {} } },
      error: 'expect.requests must be an array',
    },
    {
      title: 'rejects an expect.requests entry that is not an object',
      case: { name: 'e', steps: [stepA], expect: { requests: [null] } },
      error: 'expect.requests[0] must be an object',
    },
    {
      title: 'rejects expect.steps that is not an object',
      case: { name: 's', steps: [stepA], expect: { steps: [] } },
      error: 'expect.steps must be an object keyed by step name',
    },
    {
      title: 'takes a request without a method, which is one of any method',
      case: {
        name: 'q',
        steps: [stepA],
        expect: { requests: [{ step: 'A', path: '/topics', count: 0 }] },
      },
    },
    {
      title: 'rejects a request method that is not a string',
      case: {
        name: 'q',
        steps: [stepA],
        expect: { requests: [{ method: 5, path: '/topics' }] },
      },
      error:
        'expect.requests[0].method must be a string, or left out for any method',
    },
    {
      title: 'rejects a request without a path',
      case: {
        name: 'q',
        steps: [stepA],
        expect: { requests: [{ method: 'GET' }] },
      },
      error: 'expect.requests[0] needs a path',
    },
  ]);

  describe('names', () => {
    // n8n 2.50.8 takes workflow names of at most 128 characters, and the
    // runner names a case's workflow "e2e: <case name>".
    const longest = 'n'.repeat(128 - 'e2e: '.length);
    itLoads([
      {
        title: 'takes the longest name n8n takes with the prefix',
        case: { ...valid, name: longest },
      },
      {
        title: 'rejects a name one character past that',
        case: { ...valid, name: `${longest}x` },
        error: /the case name is 124 characters; n8n takes 123 at most/,
      },
    ]);
  });

  describe('server cases', () => {
    const requests = (...entries) =>
      `expect: { requests: [${entries.join(', ')}] }`;
    itLoads([
      {
        title: 'takes run(), requests and a state check',
        case: serverCase(
          "expect: { requests: [{ method: 'POST', path: '/webhooks', count: 1 }], state: () => {} }",
        ),
      },
      {
        title: 'rejects steps',
        case: serverCase('steps: []'),
        error: /server case has no steps/,
      },
      {
        title: 'rejects step names in expect',
        case: serverCase('expect: { steps: { Send: {} } }'),
        error:
          /a server case has no steps to expect: check what n8n did in run\(t\)/,
      },
      {
        // The case's own calls (t.call) have a step name of their own.
        title: "takes a request of the case's own calls",
        case: serverCase(
          requests(
            "{ step: '(server case)', method: 'POST', path: '/emails', count: 1 }",
          ),
        ),
      },
      {
        title: 'rejects a request that names a step',
        case: serverCase(
          requests("{ step: 'Send', method: 'POST', path: '/emails' }"),
        ),
        error: /names a step that doesn't exist: "Send"/,
      },
      {
        title: 'needs run()',
        case: exported("{ name: 'no run', kind: 'server' }"),
        error: /needs run\(\)/,
      },
      {
        // Its credentials are the ones run(t) makes.
        title: 'rejects a credential',
        case: serverCase("credential: 'oAuth2'"),
        error: /a server case makes its own credentials/,
      },
      {
        title: 'rejects run() in a workflow case',
        case: exported(
          `{ ...${JSON.stringify(valid)}, name: 'workflow run', run: async () => {} }`,
        ),
        error: /only a server case has run\(\)/,
      },
      {
        title: 'rejects an execution check',
        case: serverCase("expect: { execution: { status: 'success' } }"),
        error:
          'a server case has no one execution to expect: check what n8n did in run(t)',
      },
      {
        title: 'rejects nodeVersion, which it has no steps for',
        case: serverCase('nodeVersion: 2'),
        error:
          "a server case has no steps for nodeVersion: set each node's typeVersion in the workflows its run(t) registers",
      },
      {
        title: 'rejects a typo in a request expectation',
        case: serverCase(requests("{ path: '/topics', stauts: 200 }")),
        error:
          'unknown expect.requests[0] key "stauts" (known: step, method, path, status, query, body, headers, count)',
      },
    ]);

    describe('fromStep, which has no step outputs to read', () => {
      // `count: 0` with a reference that never resolves would pass whatever
      // the node sent, so the case must not load.
      const withRef = (to, request = '{ method') =>
        [
          `import { CASE_CALL_STEP, fromStep } from ${JSON.stringify(helpers)};`,
          `export default { name: 'ref', kind: 'server', run: async () => {},`,
          `  expect: { requests: [${request}: 'POST', path: '/emails', count: 0, body: { to: ${to} } }] } };`,
        ].join('\n');
      itLoads([
        {
          title: "rejects fromStep(CASE_CALL_STEP), the case's own calls' step",
          case: withRef('fromStep(CASE_CALL_STEP)'),
          error:
            'fromStep("(server case)"): a server case has no step outputs to read; check values in run(t)',
        },
        {
          title: 'rejects fromStep of another step',
          case: withRef("fromStep('Send', 'to')"),
          error:
            'fromStep("Send"): a server case has no step outputs to read; check values in run(t)',
        },
        {
          title: 'keeps CASE_CALL_STEP as the step of a request',
          case: withRef("'a@example.com'", '{ step: CASE_CALL_STEP, method'),
        },
      ]);
    });
  });

  describe('setup', () => {
    it('rejects a setup key nothing handles, naming only it', async () => {
      const actual = await errorOf({
        ...valid,
        name: 'typo',
        setup: { contact: [{ email: 'a@example.com' }], contacts: [] },
      });
      expect(actual).toMatch(/unknown setup key "contact"/);
      expect(actual).not.toMatch(/"contacts"/);
    });

    itLoads([
      {
        title: 'rejects a setup that is not an object',
        case: { ...valid, name: 'shape', setup: [] },
        error: /setup must be an object/,
      },
      {
        title: 'rejects faults given at the top level and in setup',
        case: { ...valid, name: 'twice', faults: [], setup: { faults: [] } },
        error: /faults/,
      },
      {
        title: 'takes every setup key that is handled',
        case: {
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
        },
      },
    ]);
  });

  describe('top-level keys', () => {
    itLoads([
      {
        title: 'rejects keys the runner does not read, naming them',
        case: {
          ...valid,
          name: 'typo',
          fault: [{ match: 'GET /topics', status: 500 }],
          ratelimit: { perSecond: 1 },
        },
        error: [/unknown case key "fault"/, /unknown case key "ratelimit"/],
      },
      {
        title: 'takes every key it reads',
        case: [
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
      },
    ]);
  });

  describe('knownIssue, only as { issue, match } with match a RegExp', () => {
    // Without `match`, it would excuse every failure of the case.
    const why = 'without match it would excuse every failure of the case';
    const notAnObject = `knownIssue must be { issue, match }, not a string: ${why}`;
    itLoads([
      {
        title: 'takes an object with issue and a RegExp match',
        case: withKnown("{ issue: 'pending: x', match: /user agent/i }"),
      },
      {
        title: 'rejects a string',
        case: withKnown("'pending: x'"),
        error: notAnObject,
      },
      {
        title: 'rejects an empty string like any string',
        case: withKnown("''"),
        error: notAnObject,
      },
      {
        title: 'needs match',
        case: withKnown("{ issue: 'pending: x' }"),
        error: `knownIssue needs match, a RegExp for the failure messages it excuses: ${why}`,
      },
      {
        title: 'rejects a number',
        case: withKnown('42'),
        error: 'knownIssue must be { issue, match }',
      },
      {
        title: 'needs issue',
        case: withKnown('{ match: /x/ }'),
        error: 'knownIssue.issue must be a non-empty string',
      },
      {
        title: 'rejects a match that is text',
        case: withKnown("{ issue: 'pending: x', match: 'agent' }"),
        error: 'knownIssue.match must be a RegExp',
      },
      {
        title: 'rejects a typo in a key, naming it',
        case: withKnown("{ issue: 'pending: x', matches: /x/ }"),
        error: `unknown knownIssue key "matches" (known: issue, match); knownIssue needs match, a RegExp for the failure messages it excuses: ${why}`,
      },
    ]);
  });

  describe('nodeVersion, also without a Resend step', () => {
    const clock = { name: 'Wait', clock: { advance: '1s' } };
    const has = '(it has 1, 2, 2.1)';
    itLoads([
      {
        title: 'takes a version the node has',
        case: { name: 'ok', nodeVersion: 2, steps: [stepA] },
      },
      {
        // Once, for the case: not again for each step that takes it.
        title: 'rejects a version it lacks, once for the case',
        case: {
          name: 'bad',
          nodeVersion: 3,
          steps: [stepA, { ...stepA, name: 'B' }],
        },
        error: `nodeVersion: the node has no version 3 ${has}`,
      },
      {
        title: 'rejects a version it lacks in a case of clock steps only',
        case: { name: 'clock', nodeVersion: 3, steps: [clock] },
        error: `nodeVersion: the node has no version 3 ${has}`,
      },
      {
        title: 'rejects a version that is text',
        case: { name: 'text', nodeVersion: '2', steps: [clock] },
        error: `nodeVersion: the node has no version "2" ${has}`,
      },
      {
        title: "rejects a step's version it lacks",
        case: { name: 'step', steps: [{ ...stepA, version: 3 }] },
        error: `step "A": the node has no version 3 ${has}`,
      },
    ]);
  });

  describe('fromStep', () => {
    const withRef = (stepName) =>
      [
        `import { fromStep } from ${JSON.stringify(helpers)};`,
        `const c = ${JSON.stringify({ ...valid, name: 'ref' })};`,
        `c.expect = { steps: { 'Create topic': { json: { id: fromStep(${JSON.stringify(stepName)}) } } },`,
        `  requests: [{ method: 'GET', path: '/topics', query: { a: fromStep(${JSON.stringify(stepName)}, 'x') } }] };`,
        'export default c;',
      ].join('\n');
    itLoads([
      {
        title: 'rejects a step the case lacks',
        case: withRef('Get topic'),
        error: /fromStep.*"Get topic"/,
      },
      { title: 'takes a step the case has', case: withRef('Create topic') },
    ]);
  });
});

describe('step settings', () => {
  describe("n8n's on-error and retry settings, as n8n 2.50.8 applies them", () => {
    const tries =
      'step "A": maxTries must be a whole number from 2 to 5 (n8n tries a node 2 to 5 times)';
    const wait =
      'step "A": waitBetweenTries must be a whole number of milliseconds from 1 to 5000 (n8n waits 1000 for 0)';
    itLoads([
      {
        title: 'takes the most',
        case: withStep('most', {
          continueOnFail: false,
          retryOnFail: true,
          maxTries: 5,
          waitBetweenTries: 5000,
        }),
      },
      {
        title: 'takes the least',
        case: withStep('least', {
          retryOnFail: true,
          maxTries: 2,
          waitBetweenTries: 1,
        }),
      },
      {
        title: 'rejects settings that are not booleans',
        case: withStep('types', { continueOnFail: 'no', retryOnFail: 1 }),
        error:
          'step "A": continueOnFail must be true or false; step "A": retryOnFail must be true or false',
      },
      {
        title: 'rejects more than 5 tries',
        case: withStep('many', { retryOnFail: true, maxTries: 6 }),
        error: tries,
      },
      {
        title: 'rejects a number of tries that is not whole',
        case: withStep('one', { retryOnFail: true, maxTries: 1.5 }),
        error: tries,
      },
      {
        title: 'rejects a wait of 0',
        case: withStep('no wait', { retryOnFail: true, waitBetweenTries: 0 }),
        error: wait,
      },
      {
        title: 'rejects a wait of more than 5000',
        case: withStep('long wait', {
          retryOnFail: true,
          waitBetweenTries: 5001,
        }),
        error: wait,
      },
      {
        title: 'rejects tries and a wait without retryOnFail',
        case: withStep('no retry', { maxTries: 3, waitBetweenTries: 500 }),
        error:
          'step "A": maxTries needs retryOnFail: true; step "A": waitBetweenTries needs retryOnFail: true',
      },
      {
        title: 'rejects tries with retryOnFail false',
        case: withStep('retry off', { retryOnFail: false, maxTries: 3 }),
        error: 'step "A": maxTries needs retryOnFail: true',
      },
    ]);
  });

  describe("keyPermission, named as Resend names a key's permission", () => {
    itLoads([
      {
        title: 'takes sending_access',
        case: withStep('sending', { keyPermission: 'sending_access' }),
      },
      {
        title: 'takes full_access',
        case: withStep('full', { keyPermission: 'full_access' }),
      },
      {
        title: 'rejects another name',
        case: withStep('bad', { keyPermission: 'sending' }),
        error:
          'step "A": keyPermission must be "full_access" or "sending_access"',
      },
      {
        title: 'rejects it in an oAuth2 case',
        case: withStep(
          'oauth',
          { keyPermission: 'sending_access' },
          { credential: 'oAuth2' },
        ),
        error:
          'step "A": keyPermission is an API key\'s permission; an oAuth2 case\'s steps sign in with OAuth tokens',
      },
    ]);
  });

  it("gives a step's key the fake's scope for its keyPermission", async () => {
    const fake = createFake({ spec });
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

  itLoads([
    {
      title: 'rejects a step key the runner does not read',
      case: withStep('typo', { retryOnFial: true }),
      error:
        /^step "A": unknown step key "retryOnFial" \(known: name, resource, operation, /,
    },
    {
      title: 'rejects node settings on a clock step',
      case: {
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
      error:
        'step "Wait": a clock step takes only name and clock, not continueOnFail, keyPermission',
    },
  ]);

  describe("the clock steps the fake's clock control takes, in order from the account clock's start", () => {
    const clocks = (name, ...moves) => ({
      name,
      steps: moves.map((clock, i) => ({ name: `Clock ${i + 1}`, clock })),
    });
    const duration = (shown) =>
      `step "Clock 1": Invalid duration ${shown}: use milliseconds or a string like 250ms, 3s, 2m or 1h`;
    itLoads([
      {
        title: 'takes durations, a time to set and 0',
        case: clocks(
          'good',
          { advance: '2m' },
          { advance: 120000 },
          { advance: '1.5h' },
          { set: '2026-03-01T00:00:00.000Z' },
          { advance: 0 },
        ),
      },
      {
        title: 'rejects an advance of null',
        case: clocks('null', { advance: null }),
        error: duration('null'),
      },
      {
        title: 'rejects a negative advance',
        case: clocks('negative', { advance: -1 }),
        error: duration('-1'),
      },
      {
        title: 'rejects an advance in words',
        case: clocks('words', { advance: 'tomorrow' }),
        error: duration('"tomorrow"'),
      },
      {
        title: 'rejects an advance in days',
        case: clocks('days', { advance: '2d' }),
        error: duration('"2d"'),
      },
      {
        title: 'rejects an infinite advance',
        case: exported(
          "{ name: 'infinite', steps: [{ name: 'Clock 1', clock: { advance: Infinity } }] }",
        ),
        error: duration('Infinity'),
      },
      {
        title: 'rejects a time that is not a date',
        case: clocks('bad set', { set: 'not a date' }),
        error: 'step "Clock 1": Invalid clock time not a date',
      },
      {
        title: 'rejects an advance past the last date',
        case: clocks('too far', { advance: 9e15 }),
        error:
          /^step "Clock 1": Cannot advance the clock by 9000000000000000 ms from 2026-01-15T10:00:00\.000Z: /,
      },
      {
        // The step before moved the clock to the last date a JS Date holds.
        title: 'rejects an advance from the last date',
        case: clocks(
          'past last',
          { set: '+275760-09-13T00:00:00.000Z' },
          { advance: 1 },
        ),
        error:
          /^step "Clock 2": Cannot advance the clock by 1 ms from \+275760-09-13T00:00:00\.000Z: /,
      },
    ]);
  });
});

describe('expect.execution', () => {
  const stepKeys = '(known: items, json, error)';
  const requestKeys =
    '(known: step, method, path, status, query, body, headers, count)';
  const expectKeys =
    '(known: steps, requests, state, specViolation, execution)';
  const withExpect = (expectation) => ({
    ...valid,
    name: 'expect',
    expect: expectation,
  });
  itLoads([
    {
      title: "takes the status and error of a workflow case's execution",
      case: withExpect({
        execution: {
          status: 'error',
          error: { httpCode: 422, node: 'Create topic' },
        },
      }),
    },
    {
      title: 'rejects an execution that is not an object',
      case: withExpect({ execution: [] }),
      error: 'expect.execution must be an object: { status?, error? }',
    },
    {
      title: 'rejects an execution key it does not read',
      case: withExpect({ execution: { code: 422 } }),
      error: 'unknown expect.execution key "code" (known: status, error)',
    },
    {
      title: 'rejects expect keys the checks do not read, naming them',
      case: withExpect({ step: {}, executions: {} }),
      error: `unknown expect key "step" ${expectKeys}; unknown expect key "executions" ${expectKeys}`,
    },
    {
      title: 'takes every key of a step and a request expectation',
      case: withExpect({
        steps: { 'Create topic': { items: 1, json: {}, error: {} } },
        requests: [
          {
            step: 'Create topic',
            method: 'POST',
            path: '/topics',
            status: 201,
            query: {},
            body: { name: 'x' },
            headers: { 'user-agent': 'n8n-nodes-resend' },
            count: 1,
          },
        ],
      }),
    },
    {
      title: 'rejects keys of a step or request expectation it does not read',
      case: withExpect({
        steps: { 'Create topic': { item: 1, statusCode: 422 } },
        requests: [{ path: '/topics', bodi: { name: 'x' }, times: 1 }],
      }),
      error: [
        `unknown expect.steps["Create topic"] key "item" ${stepKeys}`,
        `unknown expect.steps["Create topic"] key "statusCode" ${stepKeys}`,
        `unknown expect.requests[0] key "bodi" ${requestKeys}`,
        `unknown expect.requests[0] key "times" ${requestKeys}`,
      ].join('; '),
    },
  ]);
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

  it('step() builds a Resend step and passes step keys through', () => {
    expect(
      step(
        'Get',
        'contacts',
        'get',
        { a: 1 },
        { alwaysOutputData: true, keyPermission: 'sending_access' },
      ),
    ).toEqual({
      name: 'Get',
      resource: 'contacts',
      operation: 'get',
      params: { a: 1 },
      alwaysOutputData: true,
      keyPermission: 'sending_access',
    });
    expect(step('List', 'topics', 'getAll')).toEqual({
      name: 'List',
      resource: 'topics',
      operation: 'getAll',
      params: {},
    });
  });

  it('a case built with step() passes validation', async () => {
    const body = {
      name: 'built with step',
      steps: [
        step('Create topic', 'topics', 'create', { topicName: 'x' }),
        step('List topics', 'topics', 'list', {}, { alwaysOutputData: true }),
      ],
      expect: { steps: { 'Create topic': { items: 1 } } },
    };
    expect(await errorOf(body)).toBeUndefined();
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
  const fake = createFake({ spec });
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
