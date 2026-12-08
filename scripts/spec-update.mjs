#!/usr/bin/env node
// Refreshes the pinned Resend OpenAPI spec from GitHub. This is the only
// network code in the e2e work and it is not part of the test suite.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyOverlay, diffOperations } from '../e2e/spec/load.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const specPath = join(root, 'e2e/spec/resend.json');
const sourcePath = join(root, 'e2e/spec/source.json');
const overlayPath = join(root, 'e2e/spec/overlay.json');
const REPO = 'resend/resend-openapi';
const FILE = 'resend.json';

async function getJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'spec-update' } });
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  return res.text();
}

const commits = JSON.parse(
  await getJson(
    `https://api.github.com/repos/${REPO}/commits?path=${FILE}&per_page=1`,
  ),
);
const sha = commits[0]?.sha;
if (!sha) throw new Error('Could not determine the latest commit sha');

const text = await getJson(
  `https://raw.githubusercontent.com/${REPO}/${sha}/${FILE}`,
);
const next = JSON.parse(text);
const previous = JSON.parse(readFileSync(specPath, 'utf8'));
const overlay = JSON.parse(readFileSync(overlayPath, 'utf8'));

const { spec: appliedNext, report } = applyOverlay(next, overlay);
if (report.failed.length > 0) {
  console.error('Overlay entries failed against the new spec:');
  for (const entry of report.failed) {
    console.error(
      `- ${entry.op} ${entry.path}: ${entry.why} (${entry.reason})`,
    );
  }
  process.exit(1);
}

const { spec: appliedPrev } = applyOverlay(previous, overlay);
const diff = diffOperations(appliedPrev, appliedNext);

writeFileSync(specPath, text.endsWith('\n') ? text : `${text}\n`);
writeFileSync(
  sourcePath,
  `${JSON.stringify(
    {
      repo: REPO,
      path: FILE,
      commit: sha,
      version: next.info?.version,
      fetchedAt: new Date().toISOString(),
    },
    null,
    2,
  )}\n`,
);

const list = (title, items) =>
  `### ${title}\n${items.length ? items.map((i) => `- ${i}`).join('\n') : '- none'}\n`;
console.log(`## Spec update (${sha.slice(0, 7)})\n`);
console.log(list('Added operations', diff.added));
console.log(list('Removed operations', diff.removed));
console.log(list('Changed operations', diff.changed));
console.log(
  list(
    'Redundant overlay entries (upstream fixed these; remove them)',
    report.redundant.map((e) => `${e.op} ${e.path}`),
  ),
);

const coverage = join(root, 'scripts/coverage-map.mjs');
if (existsSync(coverage)) {
  const r = spawnSync(process.execPath, [coverage, '--api-only'], {
    stdio: 'inherit',
  });
  if (r.status) process.exit(r.status);
}
