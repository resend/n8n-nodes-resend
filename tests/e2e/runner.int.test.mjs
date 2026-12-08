import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

/**
 * Runs the real runner: a local n8n (Node 26, see e2e/README.md) against
 * the fake. Only with `E2E_INT=1`; it takes about 15 s per run.
 */

const ROOT = join(import.meta.dirname, '..', '..');

function runE2e(args, env = {}) {
  const res = spawnSync(process.execPath, ['e2e/run.mjs', ...args], {
    cwd: ROOT,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 240000,
    maxBuffer: 64 * 1024 * 1024,
  });
  let report;
  try {
    report = JSON.parse(res.stdout);
  } catch {}
  return { ...res, report };
}

describe('runner flags', () => {
  it.each([
    [['--chaos', '--concurrency', '0'], '--chaos'],
    [['--seed', '1'], '--seed'],
    [['--rounds', '2'], '--rounds'],
  ])('rejects %j as an unknown option', (args, flag) => {
    const res = spawnSync(process.execPath, ['e2e/run.mjs', ...args], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    expect(res.status).toBe(2);
    expect(res.stderr).toContain(`unknown option ${flag}`);
  });
});

describe.skipIf(process.env.E2E_INT !== '1')('e2e runner', () => {
  beforeAll(() => {
    const res = spawnSync(join(ROOT, 'node_modules', '.bin', 'tsdown'), [], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    expect(res.status, res.stderr).toBe(0);
  }, 120000);

  it('runs the topics case against the fake', () => {
    const res = runE2e(['--only', 'topics/crud', '--json', '--skip-build']);
    expect(res.status, res.stderr).toBe(0);
    const { report } = res;
    expect(report.summary.passed).toBe(1);
    expect(report.cases.map((c) => c.status)).toEqual(['passed']);
    expect(report.blockedHosts.filter((b) => b.source === 'node')).toEqual([]);
    expect(report.durationMs).toBeLessThan(15000);
    expect(report.preload).toMatchObject({ main: true, taskRunner: true });
  }, 240000);

  it('n8n crash mid-run writes report', () => {
    const res = runE2e(['--only', 'topics/crud', '--json', '--skip-build'], {
      E2E_TEST_KILL_N8N_AFTER_MS: '500',
    });
    expect(res.status, res.stderr).toBe(1);
    const { report } = res;
    const file = join(ROOT, 'e2e', '.runs', report.runId, 'report.json');
    expect(existsSync(file)).toBe(true);
    const written = JSON.parse(readFileSync(file, 'utf8'));
    expect(written.cases.some((c) => c.status === 'not-run')).toBe(true);
    expect(written.error).toMatch(/n8n exited/);
    expect(written.error).toContain('n8n-server.log');
  }, 240000);
});
