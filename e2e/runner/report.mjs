import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatCoverage } from './coverage.mjs';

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

export function summaryLine(report) {
  const s = report.summary;
  const parts = [
    `${s.passed} passed`,
    `${s.failed} failed`,
    s.knownIssue && `${s.knownIssue} known issue`,
    s.fixedKnownIssue && `${s.fixedKnownIssue} known issue now passing`,
    s.caseError && `${s.caseError} case error`,
    s.notRun && `${s.notRun} not run`,
    s.blocked && `${s.blocked} blocked host request(s)`,
    report.error && 'run failed (see "Run stopped")',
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
      if (!result.knownIssueMatch) {
        lines.push(
          "  Warning: this known issue has no `match`, so it excuses every failure: the case's other checks are not enforced.",
        );
      }
    }
    lines.push('');
  }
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
  if (report.fakeViolations?.length) {
    lines.push('## Fake response violations (bugs in the fake)', '');
    for (const v of report.fakeViolations.slice(0, 50)) {
      lines.push(
        `- ${v.operationKey ?? '?'} ${v.where}${v.pointer}: ${v.message}`,
      );
    }
    lines.push('');
  }
  if (report.coverage) {
    lines.push('## Coverage', '', '```');
    lines.push(...formatCoverage(report.coverage, { partial: report.partial }));
    lines.push('```', '');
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
