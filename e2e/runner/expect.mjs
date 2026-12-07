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

/** Every mismatch as `{ path, expected, actual }`; `[]` when it matches. */
export function match(actual, expected, path = '$') {
  const miss = (detail) => [
    { path, expected: detail ?? describeExpected(expected), actual },
  ];
  if (isAbsent(expected)) return actual === undefined ? [] : miss();
  if (typeof expected === 'function') {
    try {
      return expected(actual) === true ? [] : miss();
    } catch (error) {
      return miss(`${describeExpected(expected)} threw: ${error?.message}`);
    }
  }
  if (expected instanceof RegExp) {
    expected.lastIndex = 0;
    return typeof actual === 'string' && expected.test(actual) ? [] : miss();
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) {
      return miss();
    }
    return expected.flatMap((item, i) =>
      match(actual[i], item, `${path}[${i}]`),
    );
  }
  if (isPlainObject(expected)) {
    if (!isPlainObject(actual)) return miss();
    return Object.entries(expected).flatMap(([key, value]) => {
      const at = keyPath(path, key);
      if (isAbsent(value)) {
        return Object.hasOwn(actual, key)
          ? [{ path: at, expected: 'absent', actual: actual[key] }]
          : [];
      }
      return match(actual[key], value, at);
    });
  }
  return actual === expected ? [] : miss();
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
function requestDiff(record, spec) {
  const diff = [];
  if (spec.query !== undefined) {
    diff.push(...match(record.query, spec.query, '$.query'));
  }
  if (spec.body !== undefined) {
    diff.push(...match(record.body, spec.body, '$.body'));
  }
  if (spec.headers !== undefined) {
    diff.push(...match(record.headers, lowerKeys(spec.headers), '$.headers'));
  }
  return diff;
}

const describeRequest = (spec) =>
  `${spec.method} ${spec.path}${spec.step ? ` (step "${spec.step}")` : ''}`;

function checkRequests(c, records) {
  const failures = [];
  for (const spec of c.expect?.requests ?? []) {
    const candidates = records.filter(
      (r) =>
        (spec.step === undefined || r.step === spec.step) &&
        r.method === spec.method.toUpperCase() &&
        pathMatches(r, spec.path),
    );
    const scored = candidates.map((record) => ({
      record,
      diff: requestDiff(record, spec),
    }));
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

function checkSteps(c, execution, records) {
  const failures = [];
  const lastRequestOf = (step) => records.filter((r) => r.step === step).at(-1);
  for (const step of c.steps ?? []) {
    const result = execution.steps?.[step.name];
    const want = c.expect?.steps?.[step.name];
    const request = lastRequestOf(step.name);
    if (!result) {
      if (want) {
        failures.push({
          kind: 'step-error',
          step: step.name,
          message: 'the step did not run',
        });
      }
      continue;
    }
    const { error, items = [] } = result;
    if (error && !want?.error) {
      failures.push({
        kind: 'step-error',
        step: step.name,
        message: `unexpected error: ${error.message}${error.httpCode ? ` (HTTP ${error.httpCode})` : ''}${error.description ? ` — ${error.description}` : ''}`,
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
        const diff = match(errorView(error), want.error, '$.error');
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
      const diff = match(actual, want.json);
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
  }
  const stepFailed = failures.some((f) => f.kind === 'step-error');
  if (
    !stepFailed &&
    execution.status !== 'success' &&
    execution.error &&
    !Object.values(execution.steps ?? {}).some((s) => s.error)
  ) {
    failures.push({
      kind: 'step-error',
      message: `the execution failed: ${execution.error.message}`,
    });
  }
  return failures;
}

function checkState(c, account) {
  if (typeof c.expect?.state !== 'function') return [];
  try {
    c.expect.state(account);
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
 * fake account handed to `expect.state`. An `expect.state` that throws an
 * assertion error is a `state` failure; any other throw is a `case-error`,
 * because the expectation itself is broken. It never throws.
 */
export function checkCase(
  c,
  { execution, records = [], blocked = [], account } = {},
) {
  try {
    if (!execution) {
      return [{ kind: 'case-error', message: 'no execution to check' }];
    }
    return [
      ...checkSteps(c, execution, records),
      ...checkRequests(c, records),
      ...checkState(c, account),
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
