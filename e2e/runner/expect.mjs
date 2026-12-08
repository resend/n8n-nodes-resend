import { isDeepStrictEqual } from 'node:util';

/**
 * Checks a case's results: the matcher behind every `expect` block, and
 * `checkCase`, which runs a case's own expectations plus the implicit ones.
 *
 * Matching rules (`match(actual, expected)`):
 * - a plain object is a subset match: only the keys it names are checked;
 * - an array must have the same length, and each element must match;
 * - a RegExp tests a string;
 * - a function passes when it returns `true`, and fails when it returns
 *   anything else or throws;
 * - `absent` requires the key to be missing;
 * - `any('string' | 'number' | 'boolean' | 'object' | 'array' | 'null')`
 *   checks the type;
 * - `fromStep(step, path)` must equal that value of another step's output
 *   (deep equality; in a request's query, as text), read when the case is
 *   checked;
 * - anything else uses `===`.
 */

const ABSENT = Symbol('absent');
const FROM_STEP = Symbol('fromStep');
const MATCHER_NAME = Symbol('matcherName');

/** The key must be missing. */
export const absent = Object.freeze({ [ABSENT]: true });

const isAbsent = (value) =>
  typeof value === 'object' && value !== null && value[ABSENT] === true;

const typeOf = (value) => {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
};

/** Passes when the value has `type` (`array` and `null` count as types). */
export function any(type) {
  const matcher = (value) => typeOf(value) === type;
  matcher[MATCHER_NAME] = `any('${type}')`;
  return matcher;
}

/**
 * The value at `path` (`id`, `contact`, `data[0].id`) of item `item` of
 * step `stepName`'s output, read when the case is checked. It matches an
 * equal value only (deep equality), in `expect.steps` and in the body,
 * query and headers of `expect.requests`. A step without that output, or
 * an item without that path, is a mismatch that says which.
 */
export function fromStep(stepName, path = 'id', { item = 0 } = {}) {
  if (typeof stepName !== 'string' || stepName === '') {
    throw new TypeError('fromStep needs a step name');
  }
  if (typeof path !== 'string' || path === '') {
    throw new TypeError('fromStep needs a path such as "id" or "data[0].id"');
  }
  if (!Number.isInteger(item) || item < 0) {
    throw new TypeError('fromStep item must be a non-negative integer');
  }
  return Object.freeze({ [FROM_STEP]: { step: stepName, path, item } });
}

const stepRefOf = (value) =>
  typeof value === 'object' && value !== null ? value[FROM_STEP] : undefined;

const describeRef = (ref) =>
  `fromStep(${JSON.stringify(ref.step)}, ${JSON.stringify(ref.path)}${ref.item ? `, { item: ${ref.item} }` : ''})`;

const pathTokens = (path) =>
  path
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter((token) => token !== '');

/** `{ value }` of a `fromStep` reference in `steps`, or `{ error }`. */
function resolveRef(ref, steps) {
  if (!steps) return { error: 'there are no step outputs to read' };
  const result = steps[ref.step];
  if (!result) return { error: `step "${ref.step}" has no output` };
  const failed = (json) => {
    const message =
      result.error?.message ??
      (typeof json?.error === 'string' ? json.error : undefined);
    return message ? ` (it failed: ${message})` : '';
  };
  const item = result.items?.[ref.item];
  if (item === undefined) {
    return {
      error: `step "${ref.step}" has no item ${ref.item}${failed(item)}`,
    };
  }
  let node = item;
  for (const token of pathTokens(ref.path)) {
    if (
      node === null ||
      typeof node !== 'object' ||
      !Object.hasOwn(node, token) ||
      node[token] === undefined
    ) {
      return {
        error: `item ${ref.item} of step "${ref.step}" has no ${ref.path}${failed(item)}`,
      };
    }
    node = node[token];
  }
  return { value: node };
}

/**
 * Every `fromStep` reference inside `value` (objects and arrays), as
 * `{ step, path, item }`.
 */
export function fromStepRefs(value, out = [], seen = new Set()) {
  const ref = stepRefOf(value);
  if (ref) {
    out.push(ref);
    return out;
  }
  if (typeof value !== 'object' || value === null || seen.has(value)) {
    return out;
  }
  if (value instanceof RegExp) return out;
  seen.add(value);
  for (const child of Object.values(value)) fromStepRefs(child, out, seen);
  return out;
}

const isPlainObject = (value) =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  !(value instanceof RegExp);

/** `expected` as JSON-safe data for reports: matchers become strings. */
export function describeExpected(expected) {
  if (isAbsent(expected)) return 'absent';
  const ref = stepRefOf(expected);
  if (ref) return describeRef(ref);
  if (expected instanceof RegExp) return String(expected);
  if (typeof expected === 'function') {
    return (
      expected[MATCHER_NAME] ?? `function ${expected.name || '(anonymous)'}`
    );
  }
  if (Array.isArray(expected)) return expected.map(describeExpected);
  if (isPlainObject(expected)) {
    return Object.fromEntries(
      Object.entries(expected).map(([k, v]) => [k, describeExpected(v)]),
    );
  }
  return expected;
}

const keyPath = (path, key) =>
  /^[A-Za-z_$][\w$]*$/.test(key)
    ? `${path}.${key}`
    : `${path}[${JSON.stringify(key)}]`;

const isThenable = (value) =>
  value !== null &&
  (typeof value === 'object' || typeof value === 'function') &&
  typeof value.then === 'function';

/** How a value arrives in a query string: as text (lists item by item). */
const asQueryValue = (value) =>
  Array.isArray(value)
    ? value.map(asQueryValue)
    : value !== null && typeof value === 'object'
      ? value
      : String(value);

/**
 * Walks `expected` against `actual`, pushing mismatches into `out`. A
 * matcher function that returns a promise pushes `{ pending, ... }`, which
 * `match` and `matchAsync` settle. `context.steps` (the execution's step
 * results) resolves `fromStep`.
 */
function walk(actual, expected, path, out, context) {
  const miss = (detail) =>
    out.push({ path, expected: detail ?? describeExpected(expected), actual });
  if (isAbsent(expected)) {
    if (actual !== undefined) miss();
    return;
  }
  const ref = stepRefOf(expected);
  if (ref) {
    const resolved = resolveRef(ref, context?.steps);
    if (resolved.error) {
      miss(`${describeRef(ref)}, but ${resolved.error}`);
      return;
    }
    const want = context?.query ? asQueryValue(resolved.value) : resolved.value;
    if (!isDeepStrictEqual(actual, want)) {
      miss(`${describeRef(ref)} = ${JSON.stringify(resolved.value)}`);
    }
    return;
  }
  if (typeof expected === 'function') {
    let result;
    try {
      result = expected(actual);
    } catch (error) {
      miss(`${describeExpected(expected)} threw: ${error?.message}`);
      return;
    }
    if (isThenable(result)) {
      out.push({ pending: result, path, expected, actual });
    } else if (result !== true) {
      miss();
    }
    return;
  }
  if (expected instanceof RegExp) {
    expected.lastIndex = 0;
    if (typeof actual !== 'string' || !expected.test(actual)) miss();
    return;
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) {
      miss();
      return;
    }
    expected.forEach((item, i) => {
      walk(actual[i], item, `${path}[${i}]`, out, context);
    });
    return;
  }
  if (isPlainObject(expected)) {
    if (!isPlainObject(actual)) {
      miss();
      return;
    }
    for (const [key, value] of Object.entries(expected)) {
      const at = keyPath(path, key);
      if (isAbsent(value)) {
        if (Object.hasOwn(actual, key)) {
          out.push({ path: at, expected: 'absent', actual: actual[key] });
        }
      } else {
        walk(actual[key], value, at, out, context);
      }
    }
    return;
  }
  if (actual !== expected) miss();
}

/**
 * Every mismatch as `{ path, expected, actual }`; `[]` when it matches.
 * A matcher that returns a promise is a mismatch here (its rejection is
 * caught); `matchAsync` awaits it instead. `context.steps` is the
 * execution's step results, which `fromStep` reads.
 */
export function match(actual, expected, path = '$', context = {}) {
  const out = [];
  walk(actual, expected, path, out, context);
  return out.map((m) => {
    if (!m.pending) return m;
    m.pending.then(
      () => {},
      () => {},
    );
    return {
      path: m.path,
      expected: `${describeExpected(m.expected)} returned a promise; match() needs a synchronous matcher`,
      actual: m.actual,
    };
  });
}

/** `match`, awaiting matcher functions that return a promise. */
export async function matchAsync(actual, expected, path = '$', context = {}) {
  const out = [];
  walk(actual, expected, path, out, context);
  const settled = await Promise.all(
    out.map(async (m) => {
      if (!m.pending) return m;
      const name = describeExpected(m.expected);
      try {
        const result = await m.pending;
        return result === true
          ? undefined
          : { path: m.path, expected: name, actual: m.actual };
      } catch (error) {
        return {
          path: m.path,
          expected: `${name} threw: ${error?.message}`,
          actual: m.actual,
        };
      }
    }),
  );
  return settled.filter(Boolean);
}

/** Whether `error` is a failed assertion (node:assert), not a broken check. */
export const isAssertion = (error) =>
  error?.code === 'ERR_ASSERTION' || error?.name === 'AssertionError';

/**
 * The step a server case's own API calls (`t.call`) are recorded under:
 * requests the case makes, not the node. An `expect.requests` entry that
 * names no step leaves them out; one with this step name checks them.
 */
export const CASE_CALL_STEP = '(server case)';

/** Violations of the request (path, query, body), not of the fake's reply. */
const requestViolations = (record) =>
  (record.violations ?? []).filter(
    (v) => v.where !== 'response' && v.where !== 'fake',
  );

const lowerKeys = (object) =>
  Object.fromEntries(
    Object.entries(object).map(([k, v]) => [k.toLowerCase(), v]),
  );

const templateOf = (record) => record.operationKey?.split(' ')[1];

function pathMatches(record, path) {
  if (path instanceof RegExp) {
    path.lastIndex = 0;
    return path.test(record.path);
  }
  return record.path === path || templateOf(record) === path;
}

/** The mismatches of a record against an expected request's matchers. */
async function requestDiff(record, spec, context) {
  const diff = [];
  if (spec.status !== undefined) {
    diff.push(
      ...(await matchAsync(record.status, spec.status, '$.status', context)),
    );
  }
  if (spec.query !== undefined) {
    // A query value is text, so `fromStep` compares it as text there.
    diff.push(
      ...(await matchAsync(record.query, spec.query, '$.query', {
        ...context,
        query: true,
      })),
    );
  }
  if (spec.body !== undefined) {
    diff.push(...(await matchAsync(record.body, spec.body, '$.body', context)));
  }
  if (spec.headers !== undefined) {
    diff.push(
      ...(await matchAsync(
        record.headers,
        lowerKeys(spec.headers),
        '$.headers',
        context,
      )),
    );
  }
  return diff;
}

/** `METHOD path (step "…")`; `ANY` for an expectation of any method. */
const describeRequest = (spec) =>
  `${spec.method ?? 'ANY'} ${spec.path}${spec.step ? ` (step "${spec.step}")` : ''}`;

async function checkRequests(c, records, context) {
  const failures = [];
  for (const spec of c.expect?.requests ?? []) {
    const candidates = records.filter(
      (r) =>
        (spec.step === undefined
          ? r.step !== CASE_CALL_STEP
          : r.step === spec.step) &&
        (spec.method === undefined || r.method === spec.method.toUpperCase()) &&
        pathMatches(r, spec.path),
    );
    const scored = [];
    for (const record of candidates) {
      scored.push({ record, diff: await requestDiff(record, spec, context) });
    }
    const full = scored.filter((s) => s.diff.length === 0);
    const closest = [...scored].sort((a, b) => a.diff.length - b.diff.length);
    if (spec.count !== undefined) {
      if (full.length !== spec.count) {
        failures.push({
          kind: 'request',
          step: spec.step,
          message: `expected ${spec.count} ${describeRequest(spec)} request(s), got ${full.length}`,
          diff: full.length === 0 ? closest[0]?.diff : undefined,
          request: full[0]?.record ?? closest[0]?.record,
        });
      }
      continue;
    }
    if (full.length > 0) continue;
    failures.push({
      kind: 'request',
      step: spec.step,
      message: candidates.length
        ? `no ${describeRequest(spec)} request matched; closest shown`
        : `no ${describeRequest(spec)} request was made`,
      diff: closest[0]?.diff,
      request: closest[0]?.record,
    });
  }
  return failures;
}

/** The step's error in the shape `expect.steps[x].error` matches. */
const errorView = (error) => ({
  message: error.message,
  description: error.description,
  statusCode: error.httpCode,
  itemIndex: error.itemIndex,
});

const describeError = (error) =>
  `${error.message}${error.httpCode ? ` (HTTP ${error.httpCode})` : ''}${error.description ? ` — ${error.description}` : ''}`;

/**
 * Whether a step's decoded `error` is the one `want` (a case's
 * `expect.steps[step].error`) describes, matched as `checkCase` matches
 * it; false without a `want`. `context.steps` resolves `fromStep`.
 */
export async function isExpectedError(error, want, context = {}) {
  if (want === undefined || error === undefined) return false;
  const diff = await matchAsync(errorView(error), want, '$.error', context);
  return diff.length === 0;
}

/** Why a step has no run data, from the nodes before it. */
function didNotRunHint(c, index, runData) {
  const step = c.steps[index];
  const input = runData[`${step.name} input`];
  if (input?.error) return ` (its input node failed: ${input.error.message})`;
  for (let i = index - 1; i >= 0; i--) {
    const before = c.steps[i];
    const result = runData[before.name];
    if (!result) continue;
    if (result.error) return ` (after "${before.name}" failed)`;
    if (result.items.length === 0) {
      return ` ("${before.name}" output no items, so nothing ran after it)`;
    }
    return '';
  }
  return '';
}

async function checkStep(step, result, want, request, context) {
  const failures = [];
  const { error, items = [] } = result;
  if (error && !want?.error) {
    failures.push({
      kind: 'step-error',
      step: step.name,
      message: `unexpected error: ${describeError(error)}`,
      request,
    });
  }
  if (want?.error) {
    if (!error) {
      failures.push({
        kind: 'step-error',
        step: step.name,
        message: 'expected an error, but the step succeeded',
        diff: [
          {
            path: '$.error',
            expected: describeExpected(want.error),
            actual: undefined,
          },
        ],
        request,
      });
    } else {
      const diff = await matchAsync(
        errorView(error),
        want.error,
        '$.error',
        context,
      );
      if (diff.length) {
        failures.push({
          kind: 'step-error',
          step: step.name,
          message: `the error differs: ${error.message}`,
          diff,
          request,
        });
      }
    }
  }
  if (want?.items !== undefined && items.length !== want.items) {
    failures.push({
      kind: 'step-output',
      step: step.name,
      message: `expected ${want.items} item(s), got ${items.length}`,
      diff: [{ path: '$.items', expected: want.items, actual: items.length }],
      request,
    });
  }
  if (want?.json !== undefined) {
    // An array checks every item; anything else checks the first item.
    const actual = Array.isArray(want.json) ? items : items[0];
    const diff = await matchAsync(actual, want.json, '$', context);
    if (diff.length) {
      failures.push({
        kind: 'step-output',
        step: step.name,
        message: `the output differs at ${diff.map((d) => d.path).join(', ')}`,
        diff,
        request,
      });
    }
  }
  return failures;
}

/**
 * The steps' own expectations, plus: every step must have run (unless a
 * step before it stopped the workflow with an expected error), no node may
 * fail unexpectedly (input Code nodes included), and a failed execution
 * must be explained by an expected step error.
 */
async function checkSteps(c, execution, records) {
  const failures = [];
  const runData = execution.steps ?? {};
  const steps = c.steps ?? [];
  const stepNames = new Set(steps.map((s) => s.name));
  const lastRequestOf = (step) => records.filter((r) => r.step === step).at(-1);
  /** Nodes whose error is accounted for: expected, or already reported. */
  const expectedErrors = new Set();
  const reportedErrors = new Set();
  let stoppedBy;
  for (const [index, step] of steps.entries()) {
    const result = runData[step.name];
    const want = c.expect?.steps?.[step.name];
    if (!result) {
      if (!stoppedBy) {
        failures.push({
          kind: 'step-error',
          step: step.name,
          message: `step "${step.name}" did not run${didNotRunHint(c, index, runData)}`,
        });
      }
      continue;
    }
    if (result.error) {
      (want?.error ? expectedErrors : reportedErrors).add(step.name);
      // An expected hard error ends the workflow on purpose.
      if (want?.error && step.continueOnFail === false) stoppedBy ??= step.name;
    }
    failures.push(
      ...(await checkStep(step, result, want, lastRequestOf(step.name), {
        steps: runData,
      })),
    );
  }
  for (const [name, result] of Object.entries(runData)) {
    if (stepNames.has(name) || !result.error) continue;
    reportedErrors.add(name);
    failures.push({
      kind: 'step-error',
      step: name,
      message: `node "${name}" failed: ${describeError(result.error)}`,
    });
  }
  const failed = execution.status !== 'success' || execution.error;
  if (failed) {
    const error = execution.error;
    const sameAs = (names) =>
      error &&
      (error.node
        ? names.has(error.node)
        : [...names].some((n) => runData[n]?.error?.message === error.message));
    if (!sameAs(expectedErrors) && !sameAs(reportedErrors)) {
      failures.push({
        kind: 'step-error',
        message: `the execution ended with status "${execution.status}"${error ? `: ${describeError(error)}` : ''}`,
      });
    }
  }
  return failures;
}

/**
 * `expect.execution` against the case's own execution: its workflow's,
 * which the runner reads by that workflow's id, not the dispatcher's that
 * ran it as a sub-workflow. It matches `{ status, error }`, `error` being
 * n8n's as `{ message, description?, httpCode?, itemIndex?, node? }`, with
 * `node` the node the execution failed in.
 */
async function checkExecution(c, execution, context) {
  const want = c.expect?.execution;
  if (want === undefined) return [];
  const actual = { status: execution.status };
  // Without an error the key is missing, so `error: absent` matches.
  if (execution.error !== undefined) actual.error = execution.error;
  const diff = await matchAsync(actual, want, '$.execution', context);
  if (diff.length === 0) return [];
  return [
    {
      kind: 'execution',
      message: `the execution differs at ${diff.map((d) => d.path).join(', ')}`,
      diff,
    },
  ];
}

async function checkState(c, account) {
  if (typeof c.expect?.state !== 'function') return [];
  try {
    await c.expect.state(account);
    return [];
  } catch (error) {
    if (isAssertion(error)) {
      const diff =
        'expected' in error || 'actual' in error
          ? [{ path: '$', expected: error.expected, actual: error.actual }]
          : undefined;
      return [{ kind: 'state', message: error.message, diff }];
    }
    return [{ kind: 'case-error', message: error?.message ?? String(error) }];
  }
}

function checkSpec(c, records) {
  const offending = records.filter((r) => requestViolations(r).length > 0);
  if (c.expect?.specViolation) {
    return offending.length
      ? []
      : [
          {
            kind: 'spec',
            message: 'expected a request that breaks the spec, but none did',
          },
        ];
  }
  return offending.map((record) => ({
    kind: 'spec',
    step: record.step,
    message: `${record.method} ${record.path} breaks the spec: ${requestViolations(
      record,
    )
      .map((v) => `${v.where}${v.pointer}: ${v.message}`)
      .join('; ')}`,
    request: record,
  }));
}

/**
 * Requests n8n makes itself, not the node: its OAuth2 client refreshing a
 * credential's token after a 401.
 */
const N8N_OPERATIONS = new Set(['POST /oauth/token']);

function checkInvariants(records) {
  const bad = records.filter(
    (r) =>
      r.step !== CASE_CALL_STEP &&
      !N8N_OPERATIONS.has(r.operationKey) &&
      !String(r.headers?.['user-agent'] ?? '').startsWith('n8n-nodes-resend'),
  );
  if (bad.length === 0) return [];
  return [
    {
      kind: 'invariant',
      step: bad[0].step,
      message: `${bad.length} request(s) without the n8n-nodes-resend user agent (first: ${bad[0].method} ${bad[0].path} sent ${JSON.stringify(bad[0].headers?.['user-agent'] ?? null)})`,
      request: bad[0],
    },
  ];
}

/**
 * Errors inside the fake while it served the account outside a request
 * (`account.fakeErrors`, such as a webhook delivery that threw): a case
 * error, since a broken fake proves nothing, and no known issue excuses it.
 */
export const checkFakeErrors = (account) =>
  (account?.fakeErrors ?? []).map((error) => ({
    kind: 'case-error',
    message: `the fake failed in ${error.where} (a bug in the fake, so the case proves nothing): ${error.message}`,
  }));

const checkBlocked = (blocked) =>
  blocked
    .filter((b) => b.source === 'node')
    .map((b) => ({
      kind: 'blocked',
      message: `the node tried to reach ${b.host} (${b.url}); only api.resend.com is allowed`,
    }));

/**
 * All failures of one case. `records` are the fake's records for the case's
 * account, `blocked` the blocked requests attributed to it, `account` the
 * fake account handed to `expect.state` (whose `fakeErrors` fail the case
 * too). `expect.state` and matcher functions may be async. A `state` that
 * throws or rejects with an assertion error is a `state` failure; any
 * other throw is a `case-error`, because the expectation itself is broken.
 * It never rejects.
 */
export async function checkCase(
  c,
  { execution, records = [], blocked = [], account } = {},
) {
  try {
    if (!execution) {
      return [
        { kind: 'case-error', message: 'no execution to check' },
        ...checkFakeErrors(account),
      ];
    }
    const context = { steps: execution.steps ?? {} };
    return [
      ...(await checkSteps(c, execution, records)),
      ...(await checkExecution(c, execution, context)),
      ...(await checkRequests(c, records, context)),
      ...(await checkState(c, account)),
      ...checkSpec(c, records),
      ...checkBlocked(blocked),
      ...checkInvariants(records),
      ...checkFakeErrors(account),
    ];
  } catch (error) {
    return [
      {
        kind: 'case-error',
        message: `checking the case failed: ${error?.message ?? error}`,
      },
    ];
  }
}

/**
 * All failures of a server case after its `run(t)`: its `expect.requests`
 * (the node's requests, or the case's own with `step: CASE_CALL_STEP`) and
 * `expect.state`, plus the implicit checks (spec, blocked hosts, the
 * node's user agent on every request but the case's own calls, errors
 * inside the fake). Same contract as `checkCase`; it never rejects.
 */
export async function checkServerCase(
  c,
  { records = [], blocked = [], account } = {},
) {
  try {
    return [
      ...(await checkRequests(c, records, { steps: {} })),
      ...(await checkState(c, account)),
      ...checkSpec(c, records),
      ...checkBlocked(blocked),
      ...checkInvariants(records),
      ...checkFakeErrors(account),
    ];
  } catch (error) {
    return [
      {
        kind: 'case-error',
        message: `checking the case failed: ${error?.message ?? error}`,
      },
    ];
  }
}
