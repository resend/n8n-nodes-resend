import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setupKeys } from '../fake/overrides/index.mjs';
import { ENGINE_SETUP_KEYS } from '../fake/store.mjs';
import { CASE_CALL_STEP, fromStepRefs } from './expect.mjs';
import {
  latestVersion,
  listNodeOperations,
  loadNodeDescription,
} from './node-description.mjs';
import {
  CASE_WORKFLOW_PREFIX,
  inputNodeName,
  TRIGGER_NAME,
} from './workflow.mjs';

/**
 * Loads case files: every `*.mjs` under the cases directory whose name
 * doesn't start with `_`. A case that can't be imported or doesn't validate
 * becomes `{ file, error }`; the others become `{ file, case }`.
 */

const KINDS = ['workflow', 'server'];
const CREDENTIALS = ['apiKey', 'oAuth2'];
/**
 * The longest workflow name n8n 2.50.8 saves: `WORKFLOW_NAME_MAX_LENGTH` in
 * @n8n/api-types (a zod `max`, counting UTF-16 units as `length` does) and
 * the `@Length(1, 128)` on @n8n/db's WorkflowEntity.
 */
const N8N_WORKFLOW_NAME_MAX = 128;
/** The longest case name, once the runner's prefix is added. */
const CASE_NAME_MAX = N8N_WORKFLOW_NAME_MAX - CASE_WORKFLOW_PREFIX.length;
const SETUP_KEYS = new Set(setupKeys);
/** The top-level keys a case may have; any other is a typo. */
const CASE_KEYS = new Set([
  'name',
  'kind',
  'knownIssue',
  'credential',
  'nodeVersion',
  'setup',
  ...ENGINE_SETUP_KEYS,
  'steps',
  'run',
  'expect',
]);

function listFiles(dir) {
  const out = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name.startsWith('_') || entry.name.startsWith('.')) continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.mjs')) out.push(full);
    }
  };
  walk(dir);
  return out.sort();
}

const isObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const quote = (name) => JSON.stringify(name);

function validateStep(step, i, c, operationsAt) {
  const problems = [];
  const label =
    isObject(step) && typeof step.name === 'string'
      ? `step ${quote(step.name)}`
      : `step ${i + 1}`;
  if (!isObject(step)) return [`${label} is not an object`];
  if (typeof step.name !== 'string' || step.name === '') {
    problems.push(`${label} has no name`);
  }
  if (step.clock !== undefined) {
    const { advance, set } = isObject(step.clock) ? step.clock : {};
    const ok =
      (advance !== undefined && set === undefined) ||
      (set !== undefined && advance === undefined && typeof set === 'string');
    if (!ok) {
      problems.push(`${label}: clock takes { advance } or { set: iso }`);
    }
    return problems;
  }
  if (typeof step.resource !== 'string' || typeof step.operation !== 'string') {
    problems.push(`${label} needs resource and operation, or clock`);
    return problems;
  }
  const version = step.version ?? c.nodeVersion;
  const operations = operationsAt(version);
  if (!operations) {
    problems.push(`${label}: the node has no version ${version}`);
    return problems;
  }
  const resourceOps = operations.filter((o) => o.resource === step.resource);
  if (resourceOps.length === 0) {
    problems.push(`${label}: unknown resource ${quote(step.resource)}`);
  } else if (!resourceOps.some((o) => o.operation === step.operation)) {
    problems.push(
      `${label}: unknown operation ${quote(step.operation)} for resource ${quote(step.resource)}${version === undefined ? '' : ` at version ${version}`}`,
    );
  }
  if (
    step.input !== undefined &&
    (!Array.isArray(step.input) || !step.input.every(isObject))
  ) {
    problems.push(`${label}: input must be an array of plain objects`);
  }
  if (step.params !== undefined && !isObject(step.params)) {
    problems.push(`${label}: params must be an object`);
  }
  if (
    step.alwaysOutputData !== undefined &&
    typeof step.alwaysOutputData !== 'boolean'
  ) {
    problems.push(`${label}: alwaysOutputData must be true or false`);
  }
  return problems;
}

/**
 * Problems with a case's `expect` block, each naming the field.
 * `stepNames` are the steps `expect.steps` and `expect.requests[].step`
 * may name; `outputs` the steps whose output `fromStep` may read (the
 * same by default, none in a server case).
 */
function validateExpect(expect, stepNames, outputs = stepNames) {
  if (expect === undefined) return [];
  if (!isObject(expect)) return ['expect must be an object'];
  const problems = [];
  if (expect.steps !== undefined) {
    if (!isObject(expect.steps)) {
      problems.push('expect.steps must be an object keyed by step name');
    } else {
      for (const [name, want] of Object.entries(expect.steps)) {
        if (!stepNames.has(name)) {
          problems.push(
            `expect.steps names a step that doesn't exist: ${quote(name)}`,
          );
        } else if (!isObject(want)) {
          problems.push(`expect.steps[${quote(name)}] must be an object`);
        }
      }
    }
  }
  if (expect.requests !== undefined) {
    if (!Array.isArray(expect.requests)) {
      problems.push('expect.requests must be an array');
    } else {
      expect.requests.forEach((request, i) => {
        const at = `expect.requests[${i}]`;
        if (!isObject(request)) {
          problems.push(`${at} must be an object`);
          return;
        }
        if (request.step !== undefined && !stepNames.has(request.step)) {
          problems.push(
            `${at} names a step that doesn't exist: ${quote(request.step)}`,
          );
        }
        // Without `method`, it is a request of any method.
        if (
          request.method !== undefined &&
          typeof request.method !== 'string'
        ) {
          problems.push(
            `${at}.method must be a string, or left out for any method`,
          );
        }
        if (request.path === undefined) problems.push(`${at} needs a path`);
      });
    }
  }
  if (expect.state !== undefined && typeof expect.state !== 'function') {
    problems.push('expect.state must be a function');
  }
  const refs = fromStepRefs([expect.steps, expect.requests]);
  for (const name of new Set(refs.map((ref) => ref.step))) {
    if (outputs.has(name)) continue;
    // A reference that never resolves never matches, so inside a
    // `count: 0` request it would pass whatever was sent.
    problems.push(
      outputs.size === 0
        ? `fromStep(${quote(name)}): a server case has no step outputs to read; check values in run(t)`
        : `fromStep names a step that doesn't exist: ${quote(name)}`,
    );
  }
  return problems;
}

/**
 * Problems with a case's `setup`: a key no part of the fake handles (it
 * would be ignored, leaving the account empty), or an engine key set both
 * there and at the top level.
 */
function validateSetup(c) {
  if (c.setup === undefined) return [];
  if (!isObject(c.setup)) return ['setup must be an object'];
  const problems = [];
  for (const key of Object.keys(c.setup)) {
    if (!SETUP_KEYS.has(key)) {
      problems.push(
        `unknown setup key ${quote(key)} (known: ${[...SETUP_KEYS].join(', ')})`,
      );
    }
  }
  for (const key of ENGINE_SETUP_KEYS) {
    if (c.setup[key] !== undefined && c[key] !== undefined) {
      problems.push(`${key} is set twice: at the top level and in setup`);
    }
  }
  return problems;
}

const KNOWN_ISSUE_KEYS = ['issue', 'match'];

/**
 * Problems with a case's `knownIssue`: a non-empty string, or
 * `{ issue, match? }` with `match` a RegExp.
 */
function validateKnownIssue(known) {
  if (known === undefined) return [];
  if (typeof known === 'string') {
    return known.trim() ? [] : ['knownIssue is an empty string'];
  }
  if (!isObject(known) || known instanceof RegExp) {
    return ['knownIssue must be a string or { issue, match }'];
  }
  const problems = [];
  for (const key of Object.keys(known)) {
    if (!KNOWN_ISSUE_KEYS.includes(key)) {
      problems.push(
        `unknown knownIssue key ${quote(key)} (known: ${KNOWN_ISSUE_KEYS.join(', ')})`,
      );
    }
  }
  if (typeof known.issue !== 'string' || !known.issue.trim()) {
    problems.push('knownIssue.issue must be a non-empty string');
  }
  if (known.match !== undefined && !(known.match instanceof RegExp)) {
    problems.push('knownIssue.match must be a RegExp');
  }
  return problems;
}

/** A case's `knownIssue` as `{ issue, match? }`; undefined without one. */
export function knownIssueOf(c) {
  const known = c?.knownIssue;
  if (known === undefined) return undefined;
  return typeof known === 'string' ? { issue: known } : known;
}

/**
 * Whether the case's known issue excuses `failure`: every failure when it
 * has no `match`, otherwise those whose message matches `match`.
 */
export function isKnownFailure(c, failure) {
  const known = knownIssueOf(c);
  if (!known) return false;
  if (!known.match) return true;
  // `search` ignores `lastIndex`, so a /g RegExp answers the same each time.
  return String(failure.message ?? '').search(known.match) !== -1;
}

/**
 * A checked case's status. A case error wins. A case with a known issue
 * is `known-issue` when the known issue excuses every failure,
 * `fixed-known-issue` with no failure, and `failed` when any failure isn't
 * excused; any other case is `passed` or `failed`.
 */
export function caseStatus(c, failures) {
  if (failures.some((f) => f.kind === 'case-error')) return 'case-error';
  if (!knownIssueOf(c)) return failures.length ? 'failed' : 'passed';
  if (failures.length === 0) return 'fixed-known-issue';
  return failures.every((f) => isKnownFailure(c, f)) ? 'known-issue' : 'failed';
}

/**
 * What `fake.createAccount` gets for a case: its `setup`, with the engine
 * keys (`rateLimit`, `quota`, `faults`) from the top level or from `setup`
 * (`validateCase` rejects a key set in both).
 */
export function accountSetup(c) {
  const setup = { ...(c.setup ?? {}) };
  for (const key of ENGINE_SETUP_KEYS) setup[key] = c[key] ?? c.setup?.[key];
  return setup;
}

/** Every problem with a case, as messages; `[]` when it is valid. */
export function validateCase(c, operationsAt) {
  if (!isObject(c)) return ['the default export is not a case object'];
  const problems = [];
  for (const key of Object.keys(c)) {
    if (!CASE_KEYS.has(key)) {
      problems.push(
        `unknown case key ${quote(key)} (known: ${[...CASE_KEYS].join(', ')})`,
      );
    }
  }
  if (typeof c.name !== 'string' || c.name === '') {
    problems.push('the case has no name');
  } else if (c.name.length > CASE_NAME_MAX) {
    problems.push(
      `the case name is ${c.name.length} characters; n8n takes ${CASE_NAME_MAX} at most, as it saves the workflow as ${quote(CASE_WORKFLOW_PREFIX)} + the name (${N8N_WORKFLOW_NAME_MAX} characters at most)`,
    );
  }
  const kind = c.kind ?? 'workflow';
  if (!KINDS.includes(kind)) problems.push(`unknown kind ${quote(c.kind)}`);
  if (c.credential !== undefined && !CREDENTIALS.includes(c.credential)) {
    problems.push(`unknown credential ${quote(c.credential)}`);
  }
  problems.push(...validateKnownIssue(c.knownIssue));
  problems.push(...validateSetup(c));
  if (kind === 'server') {
    if (typeof c.run !== 'function') problems.push('a server case needs run()');
    if (c.credential !== undefined) {
      problems.push(
        'a server case makes its own credentials with t.credential(); `credential` is for workflow cases',
      );
    }
    if (c.steps !== undefined) {
      problems.push('a server case has no steps: its run(t) drives n8n');
    }
    if (isObject(c.expect) && c.expect.steps !== undefined) {
      problems.push(
        'a server case has no steps to expect: check what n8n did in run(t)',
      );
    }
    // Its requests are the node's, or with this step name the case's own;
    // no step has an output for `fromStep` to read.
    problems.push(
      ...validateExpect(
        isObject(c.expect) ? { ...c.expect, steps: undefined } : c.expect,
        new Set([CASE_CALL_STEP]),
        new Set(),
      ),
    );
    return problems;
  }
  if (c.run !== undefined) {
    problems.push('only a server case has run() (set kind: "server")');
  }
  if (!Array.isArray(c.steps) || c.steps.length === 0) {
    problems.push('the case has no steps');
    return problems;
  }
  const nodeNames = new Set([TRIGGER_NAME]);
  c.steps.forEach((step, i) => {
    problems.push(...validateStep(step, i, c, operationsAt));
    if (typeof step?.name !== 'string') return;
    const names = step.input
      ? [inputNodeName(step.name), step.name]
      : [step.name];
    for (const name of names) {
      if (nodeNames.has(name)) {
        problems.push(`duplicate step name ${quote(name)}`);
      }
      nodeNames.add(name);
    }
  });
  const stepNames = new Set(c.steps.map((s) => s?.name));
  problems.push(...validateExpect(c.expect, stepNames));
  return problems;
}

/**
 * `{ file, case }` or `{ file, error }` per case file under `dir`, `file`
 * being the path relative to `dir` with `/` separators. `only` keeps the
 * files whose path contains one of its strings; `description` defaults to
 * the built node's. It never throws.
 */
export async function loadCases(dir, { only, description } = {}) {
  let files;
  try {
    files = listFiles(dir);
  } catch (error) {
    return [{ file: dir, error: `cannot read the cases: ${error.message}` }];
  }
  const relativeOf = (full) => relative(dir, full).split(sep).join('/');
  const wanted = files.filter(
    (full) => !only?.length || only.some((o) => relativeOf(full).includes(o)),
  );
  let operationsAt;
  try {
    const desc = description ?? loadNodeDescription();
    const versions = [desc.version].flat();
    const cache = new Map();
    operationsAt = (version = latestVersion(desc)) => {
      if (!versions.includes(version)) return undefined;
      if (!cache.has(version)) {
        cache.set(version, listNodeOperations(desc, version));
      }
      return cache.get(version);
    };
  } catch (error) {
    return wanted.map((full) => ({
      file: relativeOf(full),
      error: `cannot load the node description: ${error.message}`,
    }));
  }
  const results = [];
  for (const full of wanted) {
    const file = relativeOf(full);
    try {
      const mod = await import(pathToFileURL(full).href);
      const problems = validateCase(mod.default, operationsAt);
      results.push(
        problems.length
          ? { file, error: problems.join('; ') }
          : { file, case: mod.default },
      );
    } catch (error) {
      results.push({
        file,
        error: `cannot import: ${error?.message ?? error}`,
      });
    }
  }
  return results;
}
