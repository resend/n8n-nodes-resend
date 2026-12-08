import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { coverageSection } from './coverage.mjs';

/**
 * `report.json` and `report.md` for a run. The Markdown is for people and
 * agents: a summary line, then each failure with the case file, step,
 * request, response and diff.
 */

const MAX_BODY = 600;

/**
 * JSON for a report: RegExps and functions become strings, and a real
 * cycle becomes `'[circular]'`. An object shared by two places (a request
 * in `requests` and in a failure) is written in both.
 */
function toJson(value) {
  const ancestors = [];
  return JSON.stringify(
    value,
    function replacer(_key, v) {
      if (v instanceof RegExp) return String(v);
      if (typeof v === 'function') return `[function ${v.name || 'anonymous'}]`;
      if (typeof v === 'bigint') return String(v);
      if (typeof v !== 'object' || v === null) return v;
      // `this` is the object holding `v`; drop finished siblings' subtrees.
      while (ancestors.length > 0 && ancestors.at(-1) !== this) {
        ancestors.pop();
      }
      if (ancestors.includes(v)) return '[circular]';
      ancestors.push(v);
      return v;
    },
    2,
  );
}

const short = (value) => {
  if (value === undefined) return '(none)';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > MAX_BODY ? `${text.slice(0, MAX_BODY)}…` : text;
};

const show = (value) =>
  value === undefined ? 'undefined' : (JSON.stringify(value) ?? String(value));

/**
 * The summary line's parts for what fails a run besides its cases: blocked
 * requests, the fake's answers that broke the spec, unhandled rejections
 * and a stopped run.
 */
const runProblems = (report) => {
  const s = report.summary;
  const unhandled = report.unhandledRejections?.length;
  return [
    s.blocked && `${s.blocked} blocked host request(s)`,
    s.fakeViolations && `${s.fakeViolations} fake response violation(s)`,
    unhandled && `${unhandled} unhandled rejection(s)`,
    report.error && 'run failed (see "Run stopped")',
  ];
};

/**
 * Whether a run passes, which is exit code 0: every case run is `passed`
 * (or `known-issue`), no blocked request fails the run, every answer of
 * the fake kept to the spec, no rejection went unhandled, and nothing
 * stopped the run.
 */
export function runPassed(report) {
  return (
    report.cases.every((r) => ['passed', 'known-issue'].includes(r.status)) &&
    !report.summary.blocked &&
    !report.fakeViolations?.length &&
    !report.unhandledRejections?.length &&
    !report.error
  );
}

export function summaryLine(report) {
  const s = report.summary;
  const parts = [
    `${s.passed} passed`,
    `${s.failed} failed`,
    s.knownIssue && `${s.knownIssue} known issue`,
    s.fixedKnownIssue && `${s.fixedKnownIssue} known issue now passing`,
    s.caseError && `${s.caseError} case error`,
    s.notRun && `${s.notRun} not run`,
    ...runProblems(report),
  ].filter(Boolean);
  return `${parts.join(', ')} (n8n ${report.n8n}, ${(report.durationMs / 1000).toFixed(1)} s)`;
}

function formatFailure(result, failure) {
  const lines = [];
  const where = failure.step ? ` — step "${failure.step}"` : '';
  const known = failure.known ? ', known issue' : '';
  lines.push(`#### ${result.file}${where} (${failure.kind}${known})`);
  lines.push('');
  lines.push(failure.message);
  const req = failure.request;
  if (req) {
    const query = new URLSearchParams(req.query ?? {}).toString();
    lines.push('');
    lines.push(
      `- Request: \`${req.method} ${req.path}${query ? `?${query}` : ''}\`${req.operationKey ? ` (${req.operationKey})` : ''}`,
    );
    if (req.body !== undefined) lines.push(`- Body: \`${short(req.body)}\``);
    lines.push(`- Response: ${req.status} \`${short(req.response)}\``);
  }
  if (failure.diff?.length) {
    lines.push('');
    lines.push('```diff');
    for (const d of failure.diff.slice(0, 10)) {
      lines.push(`- ${d.path}: expected ${short(show(d.expected))}`);
      lines.push(`+ ${d.path}: actual   ${short(show(d.actual))}`);
    }
    if (failure.diff.length > 10) {
      lines.push(`  … ${failure.diff.length - 10} more`);
    }
    lines.push('```');
  }
  lines.push('');
  return lines;
}

const FAILING = new Set([
  'failed',
  'case-error',
  'not-run',
  'fixed-known-issue',
]);

/** Fake response violations report.md lists; report.json has them all. */
const MAX_VIOLATIONS = 50;

/**
 * The sections that follow the cases: blocked outbound requests, the fake's
 * answers that broke the spec, and unhandled rejections.
 */
function formatRunSections(report) {
  const lines = [];
  if (report.blockedHosts?.length) {
    lines.push('## Blocked outbound requests', '');
    for (const b of report.blockedHosts) {
      const verdict = b.allowed ? `allowed: ${b.allowed}` : 'FAILS THE RUN';
      lines.push(
        `- ${b.host} (${b.source ?? 'unknown'} source, ${b.count}×): ${b.url} — ${verdict}`,
      );
    }
    lines.push('');
  }
  const violations = report.fakeViolations ?? [];
  if (violations.length) {
    lines.push(
      '## Fake response violations (bugs in the fake)',
      '',
      'The fake answered outside the spec, which fails the run: the cases proved nothing against these answers. Fix the fake, or the overlay if the spec is wrong.',
      '',
    );
    for (const v of violations.slice(0, MAX_VIOLATIONS)) {
      lines.push(
        `- ${v.operationKey ?? '?'} ${v.where}${v.pointer}: ${v.message}`,
      );
    }
    if (violations.length > MAX_VIOLATIONS) {
      lines.push(
        `- … ${violations.length - MAX_VIOLATIONS} more in report.json`,
      );
    }
    lines.push('');
  }
  if (report.unhandledRejections?.length) {
    lines.push(
      '## Unhandled rejections',
      '',
      "A promise rejected with nothing to handle it, such as one a case's own async code started and didn't await, which fails the run. The run went on; the runner's console output has each stack.",
      '',
    );
    for (const message of report.unhandledRejections) {
      lines.push(`- ${message}`);
    }
    lines.push('');
  }
  return lines;
}

/** `report.md` as a string; `caseList: false` leaves out the case list. */
export function formatReport(report, { caseList = true } = {}) {
  const lines = [`# E2E run ${report.runId}`, '', summaryLine(report), ''];
  if (report.error) lines.push(`Run stopped: ${report.error}`, '');
  if (report.readExecutionVia) {
    lines.push(`Executions read via ${report.readExecutionVia}.`, '');
  }
  const failing = report.cases.filter((c) => FAILING.has(c.status));
  if (failing.length) {
    lines.push('## Failures', '');
    for (const result of failing) {
      lines.push(
        `### ${result.status.toUpperCase()}: ${result.file} — ${result.name}`,
        '',
      );
      if (result.reason) lines.push(`Not run: ${result.reason}`, '');
      if (result.status === 'fixed-known-issue') {
        lines.push(
          `Passes now; remove \`knownIssue\` (${result.knownIssue}).`,
          '',
        );
      }
      for (const failure of result.failures) {
        lines.push(...formatFailure(result, failure));
      }
    }
  }
  const known = report.cases.filter((c) => c.status === 'known-issue');
  if (known.length) {
    lines.push('## Known issues', '');
    for (const result of known) {
      const matching = result.knownIssueMatch
        ? ` (matching ${result.knownIssueMatch})`
        : '';
      lines.push(
        `- ${result.file} — ${result.name}: ${result.knownIssue}${matching} (${result.failures.length} failure(s))`,
      );
    }
    lines.push('');
  }
  lines.push(...formatRunSections(report));
  if (report.coverage) {
    lines.push(
      ...coverageSection(report.coverage, { partial: report.partial }),
    );
  }
  if (caseList) {
    lines.push('## Cases', '');
    for (const result of report.cases) {
      lines.push(
        `- ${result.status} ${result.file} — ${result.name} (${result.ms} ms)`,
      );
    }
    lines.push('');
  }
  return lines.join('\n');
}

/** Writes `report.json` and `report.md` into `runDir`. */
export function writeReport(runDir, report) {
  writeFileSync(join(runDir, 'report.json'), `${toJson(report)}\n`);
  writeFileSync(join(runDir, 'report.md'), formatReport(report));
}

export { toJson };
