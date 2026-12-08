import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXEMPTION_REASONS } from './chaos.mjs';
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

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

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
 * (or `known-issue`, outside chaos mode), no blocked request fails the
 * run, every answer of the fake kept to the spec, no rejection went
 * unhandled, and nothing stopped the run.
 */
export function runPassed(report) {
  const passing = report.chaos ? ['passed'] : ['passed', 'known-issue'];
  return (
    report.cases.every((r) => passing.includes(r.status)) &&
    !report.summary.blocked &&
    !report.fakeViolations?.length &&
    !report.unhandledRejections?.length &&
    !report.error
  );
}

/** A chaos run's summary line (`report.chaos`, runner/chaos.mjs). */
export function chaosSummaryLine(report) {
  const s = report.summary;
  const { seed, rounds, modes } = report.chaos;
  const parts = [
    plural(s.passed + s.failed, 'case run judged', 'case runs judged'),
    s.answers !== undefined &&
      `${s.changed} of ${plural(s.answers, 'answer')} changed`,
    plural(s.findings, 'finding'),
    s.covered && `${s.covered} covered by CHAOS_OUTPUT_TRANSFORMS`,
    s.exempted &&
      plural(s.exempted, 'step error not judged', 'step errors not judged'),
    s.skipped &&
      plural(s.skipped, 'server case skipped', 'server cases skipped'),
    s.caseError && plural(s.caseError, 'case error'),
    s.notRun && `${s.notRun} not run`,
    ...runProblems(report),
  ].filter(Boolean);
  return `chaos seed ${seed}, ${plural(rounds, 'round')} (${modes.map((m) => m.mode).join(', ')}): ${parts.join(', ')} (n8n ${report.n8n}, ${(report.durationMs / 1000).toFixed(1)} s)`;
}

export function summaryLine(report) {
  if (report.chaos) return chaosSummaryLine(report);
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

function formatFinding(finding) {
  const lines = [
    `### ${finding.kind.toUpperCase()}: ${finding.case} — step "${finding.step}" (${finding.operation})`,
    '',
    `Round ${finding.round}, seed ${finding.seed}, ${finding.mode}: ${finding.detail}`,
    '',
  ];
  const { request } = finding;
  if (request) {
    const from =
      request.step && request.step !== finding.step
        ? ` (step "${request.step}")`
        : '';
    lines.push(
      `- Request: \`${request.method} ${request.path}\` → ${request.status}${from}`,
      `- Response: \`${short(finding.response)}\``,
    );
    const bent = [
      ...(finding.changes ?? []),
      finding.pageSize && `page size ${finding.pageSize}`,
      finding.delayMs !== undefined && `held back ${finding.delayMs} ms`,
    ].filter(Boolean);
    lines.push(`- Chaos: ${bent.length ? bent.join('; ') : 'nothing changed'}`);
  } else {
    lines.push('- Request: no answer that chaos bent came before the error');
  }
  lines.push(`- Output: \`${short(finding.output)}\``);
  lines.push(`- Rerun: \`${finding.rerun}\``, '');
  return lines;
}

/**
 * `report.md` of a chaos run: the findings that fail it, with what the
 * fake sent, what chaos changed and the command that reruns each; those
 * `CHAOS_OUTPUT_TRANSFORMS` covers; and what wasn't judged.
 */
export function formatChaosReport(report) {
  const { chaos } = report;
  const lines = [
    `# E2E chaos run ${report.runId}`,
    '',
    summaryLine(report),
    '',
  ];
  if (report.error) lines.push(`Run stopped: ${report.error}`, '');
  lines.push(
    `Rounds: ${chaos.modes.map((m) => `${m.round} (seed ${m.seed}, ${m.mode})`).join('; ')}.`,
    '',
  );
  const open = chaos.findings.filter((f) => !f.covered);
  if (open.length) {
    lines.push('## Findings', '');
    for (const finding of open) lines.push(...formatFinding(finding));
  }
  const covered = chaos.findings.filter((f) => f.covered);
  if (covered.length) {
    lines.push('## Reshaped output (CHAOS_OUTPUT_TRANSFORMS)', '');
    const byOperation = Map.groupBy(covered, (f) => f.operation);
    for (const [operation, list] of byOperation) {
      const keys = [...new Set(list.flatMap((f) => f.keys ?? []))];
      const cases = [...new Set(list.map((f) => f.case))];
      lines.push(
        `- ${operation}: ${plural(list.length, 'finding')} (${cases.join(', ')}); keys: ${keys.join(', ')}`,
      );
    }
    lines.push('');
  }
  const unjudged = report.cases.filter((c) => FAILING.has(c.status));
  const exempted = chaos.exempted ?? [];
  if (
    chaos.skipped.length ||
    exempted.length ||
    unjudged.some((c) => c.status !== 'failed')
  ) {
    lines.push('## Not judged', '');
    if (chaos.skipped.length) {
      lines.push(
        `Server cases, skipped in chaos mode: ${chaos.skipped.map((s) => s.file).join(', ')}`,
        '',
      );
    }
    if (exempted.length) {
      lines.push(
        'Step errors without an HTTP status that the verdict let pass, each with the rounds it happened in:',
        '',
      );
      // One line per case, step and reason; the message is the first one's
      // (they differ at most in names, such as a credential's).
      const byStep = Map.groupBy(exempted, (e) =>
        [e.case, e.step, e.reason].join('\u0000'),
      );
      for (const list of byStep.values()) {
        const [e] = list;
        const modes = [...new Set(list.map((x) => x.mode))].join(', ');
        lines.push(
          `- ${e.case} — step "${e.step}", ${EXEMPTION_REASONS[e.reason]} (${modes}): ${e.message}`,
        );
      }
      lines.push('');
    }
    for (const result of unjudged.filter((c) => c.status !== 'failed')) {
      lines.push(
        `### ${result.status.toUpperCase()}: ${result.file} — ${result.name}${result.mode ? ` (round ${result.round}, ${result.mode})` : ''}`,
        '',
      );
      if (result.reason) lines.push(`Not run: ${result.reason}`, '');
      for (const failure of result.failures) {
        lines.push(...formatFailure(result, failure));
      }
    }
  }
  lines.push(...formatRunSections(report));
  return lines.join('\n');
}

/** Fake response violations report.md lists; report.json has them all. */
const MAX_VIOLATIONS = 50;

/**
 * The sections either report has: blocked outbound requests, the fake's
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
  if (report.chaos) return formatChaosReport(report);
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
