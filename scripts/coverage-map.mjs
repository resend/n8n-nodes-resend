#!/usr/bin/env node
// Generates the README's two coverage maps as SVG files.
//
//   node scripts/coverage-map.mjs [--api-only] [--out <dir>] [--runs <dir>]
//
// .github/media/api-coverage.svg   which Resend API endpoints the node calls
// .github/media/test-coverage.svg  which node operations the e2e suite passes
//
// The output is a pure function of its data (no dates, no run ids), so
// regenerating from the same data gives the same bytes. The test map reads
// the newest full default e2e run; it is skipped when there is none.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSpec } from '../e2e/spec/load.mjs';
import { scanNodeEndpoints } from './node-endpoints.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RUNS_DIR = join(ROOT, 'e2e', '.runs');
const MEDIA_DIR = join(ROOT, '.github', 'media');

/** Spec tags the node does not plan to support. */
const NOT_PLANNED_TAGS = new Set(['API Keys', 'Audiences']);

const SIZE = 13;
const GAP = 3;
const PITCH = SIZE + GAP;
const SQUARES_WIDTH = 640;
const PER_LINE = Math.floor((SQUARES_WIDTH + GAP) / PITCH);
const PAD = 20;
const NAME_WIDTH = 150;
const COUNT_WIDTH = 80;
const WIDTH = PAD + NAME_WIDTH + SQUARES_WIDTH + COUNT_WIDTH + PAD;
const ROW_GAP = 12;
const TITLE_BASELINE = 30;
const ROWS_TOP = 54;

export const API_LEGEND = {
  supported: 'supported',
  missing: 'not supported yet',
  notPlanned: 'not planned',
};
export const TEST_LEGEND = {
  passing: 'passing',
  known: 'known issue',
  failing: 'failing',
  uncovered: 'not tested',
};

const STYLE = `
    .bg { fill: #ffffff; }
    .t { fill: #1f2328; font: 600 16px -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; }
    .n { fill: #1f2328; font: 13px -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; }
    .c { fill: #59636e; font: 12px -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; }
    .s-supported, .s-passing { fill: #1a7f37; }
    .s-known { fill: #9a6700; }
    .s-failing { fill: #cf222e; }
    .s-missing, .s-uncovered { fill: #8c959f; }
    .s-notPlanned { fill: #d0d7de; }
    @media (prefers-color-scheme: dark) {
      .bg { fill: #0d1117; }
      .t, .n { fill: #e6edf3; }
      .c { fill: #8b949e; }
      .s-supported, .s-passing { fill: #2ea043; }
      .s-known { fill: #d29922; }
      .s-failing { fill: #da3633; }
      .s-missing, .s-uncovered { fill: #6e7681; }
      .s-notPlanned { fill: #30363d; }
    }
  `;

const escapeXml = (text) =>
  String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const isOk = (status) => status === 'supported' || status === 'passing';

/**
 * The `ok/total` of a row's items. Items that are not planned are not
 * counted at all.
 */
export function countItems(items) {
  const counted = items.filter((i) => i.status !== 'notPlanned');
  return {
    ok: counted.filter((i) => isOk(i.status)).length,
    total: counted.length,
  };
}

/**
 * One SVG: a title line, one row per resource (name at the left, a square
 * per item, `ok/total` right-aligned; squares wrap after 640 px), then the
 * legend. `legend` maps each status shown to its label.
 *
 * @param {{ title: string, rows: Array<{ name: string, items: Array<{ label: string, status: string }> }>, legend: Record<string, string> }} input
 */
export function renderRows({ title, rows, legend }) {
  const parts = [];
  let y = ROWS_TOP;
  for (const row of rows) {
    const lines = Math.max(1, Math.ceil(row.items.length / PER_LINE));
    const { ok, total } = countItems(row.items);
    const countText = total === 0 ? 'not planned' : `${ok}/${total}`;
    parts.push(
      `  <text class="n" x="${PAD}" y="${y + SIZE - 2}">${escapeXml(row.name)}</text>`,
      `  <text class="c" x="${WIDTH - PAD}" y="${y + SIZE - 2}" text-anchor="end">${countText}</text>`,
    );
    row.items.forEach((item, i) => {
      const x = PAD + NAME_WIDTH + (i % PER_LINE) * PITCH;
      const ry = y + Math.floor(i / PER_LINE) * PITCH;
      const tip = `${item.label}: ${legend[item.status] ?? item.status}`;
      parts.push(
        `  <rect class="s-${item.status}" x="${x}" y="${ry}" width="${SIZE}" height="${SIZE}" rx="3"><title>${escapeXml(tip)}</title></rect>`,
      );
    });
    y += lines * PITCH - GAP + ROW_GAP;
  }
  // The legend, in the order given.
  const legendY = y + 8;
  let lx = PAD;
  for (const [status, label] of Object.entries(legend)) {
    parts.push(
      `  <rect class="s-${status}" x="${lx}" y="${legendY}" width="${SIZE}" height="${SIZE}" rx="3"/>`,
      `  <text class="c" x="${lx + SIZE + 6}" y="${legendY + SIZE - 2}">${escapeXml(label)}</text>`,
    );
    lx += SIZE + 6 + label.length * 7 + 22;
  }
  const height = legendY + SIZE + PAD;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}" role="img" aria-label="${escapeXml(title)}">
  <title>${escapeXml(title)}</title>
  <style>${STYLE}</style>
  <rect class="bg" width="${WIDTH}" height="${height}" rx="6"/>
  <text class="t" x="${PAD}" y="${TITLE_BASELINE}" aria-hidden="true">${escapeXml(title)}</text>
${parts.join('\n')}
</svg>
`;
}

const pct = (n, total) => (total === 0 ? 0 : Math.round((n / total) * 100));
const norm = (path) => path.replace(/\{[^}]*\}/g, '{}');
const normKey = (key) => {
  const [method, path] = key.split(' ');
  return `${method} ${norm(path)}`;
};

/** The API map's input: spec tags as rows, spec operations as items. */
export function apiMap({ specOperations, nodeEndpoints, hitKeys = [] }) {
  const supported = new Set([
    ...nodeEndpoints.map((e) => `${e.method} ${norm(e.path)}`),
    ...hitKeys.map(normKey),
  ]);
  const rows = [];
  const byTag = new Map();
  for (const op of specOperations) {
    if (!byTag.has(op.tag)) {
      const row = { name: op.tag, items: [] };
      byTag.set(op.tag, row);
      rows.push(row);
    }
    byTag.get(op.tag).items.push({
      label: op.key,
      status: supported.has(normKey(op.key))
        ? 'supported'
        : NOT_PLANNED_TAGS.has(op.tag)
          ? 'notPlanned'
          : 'missing',
    });
  }
  const { ok, total } = countItems(rows.flatMap((r) => r.items));
  return {
    title: `Resend API endpoints supported: ${pct(ok, total)}% (${ok}/${total})`,
    rows,
    legend: API_LEGEND,
  };
}

/** `receivingEmails` becomes `Receiving Emails`. */
const resourceName = (value) =>
  value
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^./, (c) => c.toUpperCase());

const PASSED = new Set(['passed', 'fixed-known-issue']);

/** Versions the Resend Trigger declares, read from its source. */
export function triggerVersions(root = ROOT) {
  const src = readFileSync(
    join(root, 'nodes', 'Resend', 'ResendTrigger.node.ts'),
    'utf8',
  );
  const list = /version:\s*\[([^\]]+)\]/.exec(src)?.[1];
  if (!list) throw new Error('could not read the Trigger versions');
  return list.split(',').map((v) => Number(v.trim()));
}

/** The test map's input from a run's `coverage` and its case results. */
export function testMap({ coverage, cases, versions }) {
  const rows = [];
  const byResource = new Map();
  for (const op of coverage.operations) {
    if (!byResource.has(op.resource)) {
      const row = { name: resourceName(op.resource), items: [] };
      byResource.set(op.resource, row);
      rows.push(row);
    }
    byResource
      .get(op.resource)
      .items.push({ label: op.label, status: op.status });
  }
  const { ok, total } = countItems(rows.flatMap((r) => r.items));
  const statusOf = (version) => {
    const using = cases.filter((c) =>
      (c.ranTriggers ?? []).some((t) => t.version === version),
    );
    if (using.some((c) => PASSED.has(c.status))) return 'passing';
    if (using.some((c) => c.status === 'known-issue')) return 'known';
    if (using.length) return 'failing';
    return 'uncovered';
  };
  rows.push({
    name: 'Trigger',
    items: versions.map((v) => ({
      label: `Trigger v${v}`,
      status: statusOf(v),
    })),
  });
  return {
    title: `Operations tested: ${pct(ok, total)}% (${ok}/${total})`,
    rows,
    legend: TEST_LEGEND,
  };
}

/**
 * The newest run report that is a full default run (not `--only`,
 * `--rerun-failed`, `--chaos`, a stopped run or one with an unhandled
 * rejection), or undefined.
 */
export function newestFullRun(runsDir = RUNS_DIR) {
  if (!existsSync(runsDir)) return undefined;
  const ids = readdirSync(runsDir).sort().reverse();
  for (const id of ids) {
    const file = join(runsDir, id, 'report.json');
    if (!existsSync(file)) continue;
    let report;
    try {
      report = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    if (
      report.coverage &&
      !report.partial &&
      !report.chaos &&
      !report.error &&
      !report.unhandledRejections?.length
    ) {
      return report;
    }
  }
  return undefined;
}

/**
 * Writes the maps into `outDir` (default `.github/media`), reading the test
 * data from the runs in `runsDir` (default `e2e/.runs`). Returns the lines
 * it would print.
 */
export function generate({
  outDir = MEDIA_DIR,
  runsDir = RUNS_DIR,
  apiOnly = false,
  log = console.log,
} = {}) {
  const report = newestFullRun(runsDir);
  mkdirSync(outDir, { recursive: true });
  const { endpoints, unresolved } = scanNodeEndpoints(ROOT);
  for (const u of unresolved) {
    console.warn(`unresolved call: ${u.file}:${u.line} ${u.call}`);
  }
  const api = apiMap({
    specOperations: loadSpec().operations,
    nodeEndpoints: endpoints,
    hitKeys: (report?.coverage.endpoints ?? [])
      .filter((e) => e.status === 'hit')
      .map((e) => e.key),
  });
  writeFileSync(join(outDir, 'api-coverage.svg'), renderRows(api));
  log(`wrote api-coverage.svg: ${api.title}`);
  if (apiOnly) return;
  if (!report) {
    log(
      'no test map written: the test map needs a local full `pnpm test:e2e` run (not --only, --rerun-failed or --chaos); CI has none, so it refreshes only the API map',
    );
    return;
  }
  const test = testMap({
    coverage: report.coverage,
    cases: report.cases,
    versions: triggerVersions(),
  });
  writeFileSync(join(outDir, 'test-coverage.svg'), renderRows(test));
  log(`wrote test-coverage.svg: ${test.title}`);
}

function main() {
  const args = process.argv.slice(2);
  const value = (flag) => {
    const i = args.indexOf(flag);
    if (i < 0) return undefined;
    if (!args[i + 1]) throw new Error(`${flag} needs a directory`);
    return resolve(args[i + 1]);
  };
  generate({
    outDir: value('--out'),
    runsDir: value('--runs'),
    apiOnly: args.includes('--api-only'),
  });
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
