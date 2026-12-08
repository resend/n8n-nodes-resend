import { CASE_CALL_STEP } from './expect.mjs';
import { listNodeOperations } from './node-description.mjs';
import { RESEND_NODE_TYPE } from './workflow.mjs';

const RESEND_TRIGGER_TYPE = 'n8n-nodes-resend.resendTrigger';

/**
 * Coverage of one run: which node operations and which spec endpoints the
 * cases exercised. `report.json` carries it as `coverage` (and `partial:
 * true` when `--only` or `--rerun-failed` narrowed the run); the README
 * coverage maps (Task 21) read it. The shapes are stable.
 *
 * @typedef {'passing' | 'known' | 'failing' | 'uncovered'} OperationStatus
 *   Precedence, first that holds: `passing` (a passed case ran it),
 *   `known` (no passed case, but a known-issue case ran it), `failing`
 *   (only failed or errored cases ran it), `uncovered` (no case ran it).
 *
 * @typedef {object} OperationCoverage
 * @property {string} resource  the node's resource value, e.g. `topics`
 * @property {string} operation the node's operation value, e.g. `create`
 * @property {string} label     the operation's display name, e.g. `Create`
 * @property {OperationStatus} status
 * @property {string[]} cases   files of every case that ran it, any status
 *
 * @typedef {object} EndpointCoverage
 * @property {string} key   the spec operation, e.g. `GET /contacts/{id}`
 * @property {string} tag   the spec tag, e.g. `Contacts`
 * @property {'hit' | 'not-hit'} status `hit` when a passed or known-issue
 *   case's node made a request with this `operationKey` (a server case's own
 *   `t.call` requests don't count)
 * @property {string[]} cases   files of the passed or known-issue cases
 *   that hit it
 *
 * @typedef {object} Coverage
 * @property {OperationCoverage[]} operations every node operation at the
 *   node's latest version, in the node's order
 * @property {EndpointCoverage[]} endpoints every spec endpoint, in spec order
 */

/**
 * How a case result counts, in one place: the operation status a case that
 * ran an operation gives it, and (for 'passing' and 'known') whether its
 * node requests hit endpoints. A `fixed-known-issue` case passes its checks
 * (report.md tells the user to drop its `knownIssue`), so it counts as
 * passing. `not-run` cases are absent: they say nothing.
 */
const COVERAGE_STATUS = {
  passed: 'passing',
  'fixed-known-issue': 'passing',
  'known-issue': 'known',
  failed: 'failing',
  'case-error': 'failing',
};
/** A partial run lists at most this many names per line. */
const PARTIAL_LIST_MAX = 10;
const RANK = ['passing', 'known', 'failing'];

/**
 * @param {object} input
 * @param {Array<{resource: string, operation: string, label: string}>} input.operations
 *   `listNodeOperations(description, latestVersion)`
 * @param {Array<{key: string, tag: string}>} input.specOperations
 *   `loadSpec().operations`
 * @param {Array<{file: string, status: string, ran?: Array<{resource: string, operation: string}>, requests?: Array<{operationKey?: string, step?: string}>}>} input.results
 *   case results; `ran` is the Resend node operations the case used
 * @returns {Coverage}
 */
export function computeCoverage({ operations, specOperations, results }) {
  /** @type {Map<string, Array<{ file: string, status: string }>>} */
  const ranBy = new Map();
  /** @type {Map<string, Set<string>>} */
  const hitBy = new Map();
  for (const result of results) {
    // A case that never ran says nothing about what it would have covered.
    const counts = COVERAGE_STATUS[result.status] ?? undefined;
    if (!counts) continue;
    for (const { resource, operation } of result.ran ?? []) {
      const id = `${resource}/${operation}`;
      if (!ranBy.has(id)) ranBy.set(id, []);
      const list = ranBy.get(id);
      if (!list.some((r) => r.file === result.file)) {
        list.push({ file: result.file, status: counts });
      }
    }
    if (counts === 'failing') continue;
    for (const request of result.requests ?? []) {
      if (!request.operationKey || request.step === CASE_CALL_STEP) continue;
      if (!hitBy.has(request.operationKey)) {
        hitBy.set(request.operationKey, new Set());
      }
      hitBy.get(request.operationKey).add(result.file);
    }
  }
  return {
    operations: operations.map(({ resource, operation, label }) => {
      const ran = ranBy.get(`${resource}/${operation}`) ?? [];
      const status =
        RANK.find((rank) => ran.some((r) => r.status === rank)) ?? 'uncovered';
      return {
        resource,
        operation,
        label,
        status,
        cases: ran.map((r) => r.file),
      };
    }),
    endpoints: specOperations.map(({ key, tag }) => {
      const cases = [...(hitBy.get(key) ?? [])];
      return { key, tag, status: cases.length ? 'hit' : 'not-hit', cases };
    }),
  };
}

/** The Resend node operations a workflow case's steps use. */
export const operationsOfSteps = (steps) =>
  (steps ?? [])
    .filter((s) => typeof s.resource === 'string' && s.operation)
    .map(({ resource, operation }) => ({ resource, operation }));

/**
 * The Resend node operations in n8n workflows (a server case's
 * `t.workflow()` definitions). The Resend Trigger is not an operation.
 */
export const operationsOfWorkflows = (workflows) =>
  workflows.flatMap((wf) =>
    (wf.nodes ?? [])
      .filter(
        (n) =>
          n.type === RESEND_NODE_TYPE &&
          typeof n.parameters?.resource === 'string' &&
          typeof n.parameters?.operation === 'string',
      )
      .map((n) => ({
        resource: n.parameters.resource,
        operation: n.parameters.operation,
      })),
  );

/**
 * The Resend Trigger versions the workflows use, as `[{ version }]`, each
 * once (the coverage map's Trigger row reads it from the case result).
 */
export const triggerVersionsOfWorkflows = (workflows) =>
  [
    ...new Set(
      workflows.flatMap((wf) =>
        (wf.nodes ?? [])
          .filter((n) => n.type === RESEND_TRIGGER_TYPE)
          .map((n) => n.typeVersion),
      ),
    ),
  ].map((version) => ({ version }));

/** Counts by operation status, plus the endpoints hit. */
export function coverageTotals(coverage) {
  const count = (status) =>
    coverage.operations.filter((o) => o.status === status).length;
  return {
    operations: coverage.operations.length,
    passing: count('passing'),
    known: count('known'),
    failing: count('failing'),
    uncovered: count('uncovered'),
    endpoints: coverage.endpoints.length,
    hit: coverage.endpoints.filter((e) => e.status === 'hit').length,
  };
}

/**
 * The coverage block of the text output and `report.md`:
 *
 *     Coverage: 131/139 operations passing, 2 known, 4 uncovered, 2 failing
 *     Uncovered: inboxThread/search, …
 *     Spec endpoints not hit: GET /webhooks/{webhook_id}/events/…, …
 */
export function formatCoverage(coverage, { partial = false } = {}) {
  const t = coverageTotals(coverage);
  // A partial run leaves most operations unrun: counts and a short list.
  const list = (items) =>
    partial && items.length > PARTIAL_LIST_MAX
      ? `${items.slice(0, PARTIAL_LIST_MAX).join(', ')}, … ${items.length - PARTIAL_LIST_MAX} more`
      : items.join(', ');
  const names = (status) =>
    coverage.operations
      .filter((o) => o.status === status)
      .map((o) => `${o.resource}/${o.operation}`);
  const lines = [
    `Coverage${partial ? ' (partial run)' : ''}: ${t.passing}/${t.operations} operations passing, ${t.known} known, ${t.uncovered} uncovered, ${t.failing} failing`,
  ];
  for (const [label, status] of [
    ['Uncovered', 'uncovered'],
    ['Failing', 'failing'],
    ['Known issue only', 'known'],
  ]) {
    const items = names(status);
    if (items.length) lines.push(`${label}: ${list(items)}`);
  }
  const notHit = coverage.endpoints
    .filter((e) => e.status === 'not-hit')
    .map((e) => e.key);
  lines.push(`Spec endpoints hit: ${t.hit}/${t.endpoints}`);
  if (notHit.length) {
    lines.push(`Spec endpoints not hit: ${list(notHit)}`);
  }
  return lines;
}

/**
 * The coverage block as Markdown, the one format of `report.md` and the
 * text output: a `## Coverage` heading and the lines in a code fence.
 */
export function coverageSection(coverage, { partial = false } = {}) {
  return [
    '## Coverage',
    '',
    '```',
    ...formatCoverage(coverage, { partial }),
    '```',
    '',
  ];
}

/**
 * What `run.mjs` puts in the report: `{ coverage, partial? }`, `partial`
 * (true) when `--only` or `--rerun-failed` narrowed the run.
 */
export function runCoverage({
  description,
  version,
  specOperations,
  results,
  narrowed,
}) {
  return {
    coverage: computeCoverage({
      operations: listNodeOperations(description, version),
      specOperations,
      results,
    }),
    ...(narrowed ? { partial: true } : {}),
  };
}
