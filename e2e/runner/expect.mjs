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
 * - anything else uses `===`.
 */

const ABSENT = Symbol('absent');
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

const isPlainObject = (value) =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  !(value instanceof RegExp);

/** `expected` as JSON-safe data for reports: matchers become strings. */
export function describeExpected(expected) {
  if (isAbsent(expected)) return 'absent';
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

/**
 * Walks `expected` against `actual`, pushing mismatches into `out`. A
 * matcher function that returns a promise pushes `{ pending, ... }`, which
 * `match` and `matchAsync` settle.
 */
function walk(actual, expected, path, out) {
  const miss = (detail) =>
    out.push({ path, expected: detail ?? describeExpected(expected), actual });
  if (isAbsent(expected)) {
    if (actual !== undefined) miss();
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
      walk(actual[i], item, `${path}[${i}]`, out);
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
        walk(actual[key], value, at, out);
      }
    }
    return;
  }
  if (actual !== expected) miss();
}

/**
 * Every mismatch as `{ path, expected, actual }`; `[]` when it matches.
 * A matcher that returns a promise is a mismatch here (its rejection is
 * caught); `matchAsync` awaits it instead.
 */
export function match(actual, expected, path = '$') {
  const out = [];
  walk(actual, expected, path, out);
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
export async function matchAsync(actual, expected, path = '$') {
  const out = [];
  walk(actual, expected, path, out);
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

const isAssertion = (error) =>
  error?.code === 'ERR_ASSERTION' || error?.name === 'AssertionError';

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
async function requestDiff(record, spec) {
  const diff = [];
  if (spec.query !== undefined) {
    diff.push(...(await matchAsync(record.query, spec.query, '$.query')));
  }
  if (spec.body !== undefined) {
    diff.push(...(await matchAsync(record.body, spec.body, '$.body')));
  }
  if (spec.headers !== undefined) {
    diff.push(
      ...(await matchAsync(
        record.headers,
        lowerKeys(spec.headers),
        '$.headers',
      )),
    );
  }
  return diff;
}

const describeRequest = (spec) =>
  `${spec.method} ${spec.path}${spec.step ? ` (step "${spec.step}")` : ''}`;

async function checkRequests(c, records) {
  const failures = [];
  for (const spec of c.expect?.requests ?? []) {
    const candidates = records.filter(
      (r) =>
        (spec.step === undefined || r.step === spec.step) &&
        r.method === spec.method.toUpperCase() &&
        pathMatches(r, spec.path),
    );
    const scored = [];
    for (const record of candidates) {
      scored.push({ record, diff: await requestDiff(record, spec) });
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

async function checkStep(step, result, want, request) {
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
      const diff = await matchAsync(errorView(error), want.error, '$.error');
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
    const diff = await matchAsync(actual, want.json);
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
      ...(await checkStep(step, result, want, lastRequestOf(step.name))),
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

function checkInvariants(records) {
  const bad = records.filter(
    (r) =>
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
 * fake account handed to `expect.state`. `expect.state` and matcher
 * functions may be async. A `state` that throws or rejects with an
 * assertion error is a `state` failure; any other throw is a `case-error`,
 * because the expectation itself is broken. It never rejects.
 */
export async function checkCase(
  c,
  { execution, records = [], blocked = [], account } = {},
) {
  try {
    if (!execution) {
      return [{ kind: 'case-error', message: 'no execution to check' }];
    }
    return [
      ...(await checkSteps(c, execution, records)),
      ...(await checkRequests(c, records)),
      ...(await checkState(c, account)),
      ...checkSpec(c, records),
      ...checkBlocked(blocked),
      ...checkInvariants(records),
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
