import { modeOf } from '../fake/chaos.mjs';
import { isExpectedError } from './expect.mjs';

/**
 * Chaos runs (`pnpm test:e2e --chaos [--seed N] [--rounds N]`): which case
 * runs each round, and the verdict on each, which ignores the case's
 * `expect` (it assumes usual answers). A case run has a finding when a
 * step:
 * - `crash`: fails without an HTTP status (not an API error), whether or
 *   not that step got an answer chaos bent: an earlier step's bent output
 *   reaches it through its parameters too. Exempted, each one listed in
 *   the run's `exempted` (`EXEMPTION_REASONS`):
 *   - `expression`: an n8n expression error (`ExpressionError`,
 *     `ExpressionExtensionError`): a parameter's expression failed on that
 *     output before the node could use it;
 *   - `parameters`: a NodeOperationError at a step that sent no request:
 *     the node turned its parameters down on purpose before it called the
 *     API. Bent output only reaches parameters through the case's
 *     expressions, and n8n evaluates one that throws a TypeError on it
 *     (reading a dropped `data`, say) to undefined;
 *   - `expected`: the error the case itself expects at that step.
 *   A TypeError the node throws on such a parameter is still a crash. The
 *   class comes from n8n (`name`, and `wraps` for what a NodeApiError
 *   wraps; executions.mjs), so a chaos run's steps stop on error
 *   (`chaosCase`).
 * - `dropped`: succeeds, but a top-level key of a body it was answered
 *   (of each item, for a list: `{ object: 'list', data }`) is in none of
 *   its output items, compared with the bent body the node got. An output
 *   item that carries a list whole counts with its list items' keys.
 *   Unless `CHAOS_OUTPUT_TRANSFORMS` lists its operation, which then only
 *   marks the finding `covered`.
 */

/**
 * Operations that reshape their output on purpose, as
 * `'resource/operation': true`; each entry says why. A `dropped` finding of
 * one is `covered`: reported, but it doesn't fail the run.
 */
export const CHAOS_OUTPUT_TRANSFORMS = {
  // Reads the property first (GET /contact-properties/{id}) only to learn
  // its type, so that a numeric fallback goes out as a number: Resend
  // rejects "42" for a number property. Its output is the update's answer
  // (PATCH, `{ object, id }`), so the lookup's other keys are never output.
  'contactProperties/update': true,
};

export const DEFAULT_ROUNDS = 3;

const MAX_PREVIEW = 1500;
const MAX_CHANGES = 20;

const isObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const preview = (value) => {
  const text =
    value === undefined
      ? 'undefined'
      : typeof value === 'string'
        ? value
        : JSON.stringify(value);
  return text.length > MAX_PREVIEW ? `${text.slice(0, MAX_PREVIEW)}…` : text;
};

/**
 * The rounds of a chaos run: round `r` of seed `s` has seed `s + r` and
 * mode `MODES[(s + r) % 7]`, so it reruns alone as round 0 of `s + r`.
 */
export const chaosRounds = (seed, rounds) =>
  Array.from({ length: rounds }, (_, round) => ({
    round,
    seed: seed + round,
    mode: modeOf(seed + round),
  }));

/**
 * What a chaos run runs: `runs`, every workflow case once per round
 * (`{ entry, round, seed, mode }`, round by round in load order);
 * `skipped`, the server cases (`{ file, name, reason }`): they drive n8n
 * themselves, with no steps whose output the verdict could read; `broken`,
 * the case files that didn't load.
 */
export function planChaos(loaded, { seed, rounds }) {
  const plan = {
    rounds: chaosRounds(seed, rounds),
    runs: [],
    skipped: [],
    broken: [],
  };
  const workflows = [];
  for (const entry of loaded) {
    if (entry.error) plan.broken.push(entry);
    else if (entry.case.kind === 'server') {
      plan.skipped.push({
        file: entry.file,
        name: entry.case.name,
        reason: 'a server case has no steps to judge',
      });
    } else workflows.push(entry);
  }
  for (const round of plan.rounds) {
    for (const entry of workflows) plan.runs.push({ entry, ...round });
  }
  return plan;
}

/** The command that reruns one case of one round, as it ran. */
export const rerunCommand = ({ seed, case: file }) =>
  `pnpm test:e2e --chaos --seed ${seed} --rounds 1 --only ${file}`;

/**
 * The case as a chaos run builds its workflow: each step the case doesn't
 * expect an error at stops on error, so n8n keeps the error's class for
 * the verdict; a step that continues on fail outputs only the message. A
 * step that does expect one keeps going as the case has it, so the steps
 * after it still run. The steps keep their names; `c` is left as it is.
 */
export function chaosCase(c) {
  const expectsError = (step) =>
    c.expect?.steps?.[step.name]?.error !== undefined;
  return {
    ...c,
    steps: (c.steps ?? []).map((step) =>
      typeof step.resource === 'string' && !expectsError(step)
        ? { ...step, continueOnFail: false }
        : step,
    ),
  };
}

/** n8n's errors from evaluating an expression in a step's parameters. */
const EXPRESSION_ERRORS = new Set([
  'ExpressionError',
  'ExpressionExtensionError',
]);

const isExpressionError = (error) =>
  EXPRESSION_ERRORS.has(error.name) || EXPRESSION_ERRORS.has(error.wraps);

/**
 * A step error's class: the error a NodeApiError wraps, else n8n's own;
 * undefined for one a step output as it continued on fail (message only).
 */
const classOf = (error) => error.wraps ?? error.name;

const describeError = (error) =>
  `${error.message}${error.description ? ` — ${error.description}` : ''}`;

/** How the report says why a step error wasn't judged. */
export const EXEMPTION_REASONS = {
  expression: 'an n8n expression error',
  parameters: 'the node turned its parameters down before any request',
  expected: 'the error the case expects',
};

/**
 * The keys a body gives a step's output: each item's, for a list (the
 * node outputs its items, or the list whole), else the body's own. A list
 * whose optional `data` is missing (dropOptional) has no items, so none.
 */
function keysOf(body) {
  if (!isObject(body)) return [];
  if (body.object !== 'list') return Object.keys(body);
  const items = Array.isArray(body.data) ? body.data.filter(isObject) : [];
  return [...new Set(items.flatMap(Object.keys))];
}

/** What a finding shows of the answer that led to it. */
const evidence = (record) => ({
  request: {
    step: record.step,
    method: record.method,
    path: record.path,
    status: record.status,
    operationKey: record.operationKey,
  },
  response: preview(record.response),
  changes:
    (record.chaos.changes?.length ?? 0) > MAX_CHANGES
      ? [
          ...record.chaos.changes.slice(0, MAX_CHANGES),
          `… ${record.chaos.changes.length - MAX_CHANGES} more`,
        ]
      : (record.chaos.changes ?? []),
  ...(record.chaos.pageSize ? { pageSize: record.chaos.pageSize } : {}),
  ...(record.chaos.delayMs !== undefined
    ? { delayMs: record.chaos.delayMs }
    : {}),
});

/**
 * The verdict on one case run: `{ findings, exempted }`. Findings are
 * `{ case, name, round, seed, mode, step, operation, kind, detail,
 * covered, request?, response?, changes?, output, rerun }` (and `keys`,
 * for `dropped`; `errorClass`, for `crash`). A crash shows the last answer
 * chaos bent at that step or before it, if any. `exempted` lists the step
 * errors without an HTTP status the verdict let pass, as `{ case, name,
 * round, seed, mode, step, operation, reason, errorClass, message, rerun }`
 * (`reason`: `expression`, `parameters` or `expected`). `case` is the
 * case file; `records` are the fake's records for the case's account,
 * those chaos bent carrying `record.chaos`. Steps that didn't run, and
 * clock steps, have nothing to judge.
 */
export async function chaosVerdict(
  c,
  {
    execution,
    records = [],
    file,
    round,
    seed,
    mode,
    transforms = CHAOS_OUTPUT_TRANSFORMS,
  },
) {
  const runData = execution?.steps ?? {};
  const steps = c.steps ?? [];
  const findings = [];
  const exempted = [];
  const rerun = rerunCommand({ seed, case: file });
  for (const [index, step] of steps.entries()) {
    if (typeof step.resource !== 'string') continue;
    const result = runData[step.name];
    if (!result) continue;
    const operation = `${step.resource}/${step.operation}`;
    const base = {
      case: file,
      name: c.name,
      round,
      seed,
      mode,
      step: step.name,
      operation,
    };
    const { error } = result;
    if (error) {
      if (error.httpCode) continue;
      const errorClass = classOf(error);
      const want = c.expect?.steps?.[step.name]?.error;
      const asked = records.some((r) => r.step === step.name);
      const reason = (await isExpectedError(error, want, { steps: runData }))
        ? 'expected'
        : isExpressionError(error)
          ? 'expression'
          : error.name === 'NodeOperationError' && !asked
            ? 'parameters'
            : undefined;
      if (reason) {
        exempted.push({
          ...base,
          reason,
          errorClass,
          message: describeError(error),
          rerun,
        });
        continue;
      }
      // Records are in request order: the last bent one up to this step.
      const upTo = new Set(steps.slice(0, index + 1).map((s) => s.name));
      const before = records.findLast((r) => r.chaos && upTo.has(r.step));
      findings.push({
        ...base,
        kind: 'crash',
        errorClass,
        detail: `failed with no HTTP status${errorClass ? ` (${errorClass})` : ''}: ${describeError(error)}`,
        covered: false,
        ...(before ? evidence(before) : {}),
        output: preview(error),
        rerun,
      });
      continue;
    }
    const bent = records.filter((r) => r.step === step.name && r.chaos);
    if (bent.length === 0) continue;
    const items = (result.items ?? []).filter(isObject);
    // An item can carry the answer's list whole (inboxThreads addLabels
    // outputs `{ object: 'list', data }`): its list items' keys count too.
    const output = new Set(
      items.flatMap((item) => [...Object.keys(item), ...keysOf(item)]),
    );
    const missing = [];
    let first;
    for (const record of bent) {
      const lost = keysOf(record.response).filter((key) => !output.has(key));
      if (lost.length > 0) first ??= record;
      for (const key of lost) if (!missing.includes(key)) missing.push(key);
    }
    if (missing.length === 0) continue;
    findings.push({
      ...base,
      kind: 'dropped',
      keys: missing,
      detail: `keys in the response that no output item has: ${missing.join(', ')}`,
      covered: transforms[operation] === true,
      ...evidence(first),
      output: preview(items.slice(0, 2)),
      rerun,
    });
  }
  return { findings, exempted };
}

/**
 * How much chaos a case run got: `answers`, the 2xx answers chaos could
 * bend (`record.chaos`), and how many of them it `changed` (a body, a page
 * it cut short, or a delay). A run whose answers chaos never changed
 * proves nothing either way.
 */
export function chaosTally(records) {
  const bent = records.filter((r) => r.chaos);
  const changed = bent.filter(
    ({ chaos }) =>
      (chaos.changes?.length ?? 0) > 0 || chaos.pageSize || chaos.delayMs > 0,
  );
  return { answers: bent.length, changed: changed.length };
}

/**
 * A chaos run's summary: case runs `passed` (no finding outside
 * `CHAOS_OUTPUT_TRANSFORMS`) and `failed`, the answers chaos could bend and
 * `changed` (summed `bent` tallies), `findings` that fail the run and
 * those `covered`, step errors the verdict `exempted`, server cases
 * `skipped`, what couldn't be judged (`caseError`, `notRun`) or got out
 * (`blocked`), and the fake's answers that broke the spec
 * (`fakeViolations`).
 */
export function chaosSummary(
  results,
  { skipped = [], blocked = 0, fakeViolations = 0 } = {},
) {
  const count = (status) => results.filter((r) => r.status === status).length;
  const sum = (key) => results.reduce((n, r) => n + (r.bent?.[key] ?? 0), 0);
  const findings = results.flatMap((r) => r.findings ?? []);
  return {
    passed: count('passed'),
    failed: count('failed'),
    caseError: count('case-error'),
    notRun: count('not-run'),
    blocked,
    answers: sum('answers'),
    changed: sum('changed'),
    findings: findings.filter((f) => !f.covered).length,
    covered: findings.filter((f) => f.covered).length,
    exempted: results.reduce((n, r) => n + (r.exempted?.length ?? 0), 0),
    skipped: skipped.length,
    fakeViolations,
  };
}
