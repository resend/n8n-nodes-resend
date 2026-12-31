import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  apiMap,
  newestFullRun,
  renderRows,
  testMap,
  triggerVersions,
} from '../../scripts/coverage-map.mjs';

const legend = {
  supported: 'supported',
  missing: 'missing',
  known: 'known issue',
};
const input = {
  title: 'Demo <1> & "2"',
  rows: [
    {
      name: 'Emails',
      items: [
        { label: 'POST /emails', status: 'supported' },
        { label: 'GET /emails', status: 'missing' },
      ],
    },
    {
      name: 'Many',
      items: Array.from({ length: 90 }, (_, i) => ({
        label: `op ${i}`,
        status: i === 3 ? 'known' : 'supported',
      })),
    },
  ],
  legend,
};

/** Balanced, properly nested tags (no DOM parser here). */
function wellFormed(svg) {
  const stack = [];
  for (const m of svg.matchAll(/<(\/?)([a-zA-Z][\w-]*)[^>]*?(\/?)>/g)) {
    const [, close, name, selfClose] = m;
    if (selfClose) continue;
    if (close) {
      if (stack.pop() !== name) return false;
    } else stack.push(name);
  }
  return stack.length === 0;
}

describe('renderRows', () => {
  const svg = renderRows(input);

  it('is well-formed with escaped text', () => {
    expect(svg.startsWith('<svg ')).toBe(true);
    expect(wellFormed(svg)).toBe(true);
    expect(svg).toContain('Demo &lt;1&gt; &amp; &quot;2&quot;');
  });

  it('has a titled square per item and a color class for dark mode', () => {
    expect(svg.match(/<rect class="s-supported"[^>]*><title>/g)).toHaveLength(
      90,
    );
    expect(svg).toContain('<title>POST /emails: supported</title>');
    expect(svg).toContain('prefers-color-scheme');
    expect(svg).toContain('.s-known { fill: #9a6700; }');
    expect(svg).toContain('.s-known { fill: #d29922; }');
  });

  it('has no background, so the page shows through', () => {
    const rects = svg.match(/<rect [^>]*>/g);
    expect(rects.filter((r) => !r.includes('class="s-'))).toEqual([]);
  });

  it('is accessible', () => {
    expect(svg).toContain('role="img"');
    expect(svg).toMatch(/aria-label="Demo &lt;1&gt;/);
    expect(svg).toMatch(/<title>Demo &lt;1&gt;/);
  });

  it('wraps long rows within 640 px of squares', () => {
    const rects = [
      ...svg.matchAll(
        /x="(\d+)" y="(\d+)" width="13" height="13" rx="3"><title>op /g,
      ),
    ];
    const maxX = Math.max(...rects.map((m) => Number(m[1])));
    expect(maxX + 13 - 170).toBeLessThanOrEqual(640);
    expect(new Set(rects.map((m) => m[2])).size).toBe(3);
  });

  it('counts ok/total and leaves not planned out', () => {
    const out = renderRows({
      title: 't',
      rows: [
        {
          name: 'A',
          items: [
            { label: 'a', status: 'supported' },
            { label: 'b', status: 'notPlanned' },
          ],
        },
        { name: 'B', items: [{ label: 'c', status: 'notPlanned' }] },
      ],
      legend: { supported: 's' },
    });
    expect(out).toContain('>1/1</text>');
    expect(out).toContain('>not planned</text>');
  });

  it('is byte-identical for the same data', () => {
    expect(renderRows(JSON.parse(JSON.stringify(input)))).toBe(svg);
  });
});

describe('maps', () => {
  it('apiMap: supported, not planned, missing; title counts', () => {
    const map = apiMap({
      specOperations: [
        { key: 'POST /emails', tag: 'Emails' },
        { key: 'GET /emails/{id}', tag: 'Emails' },
        { key: 'GET /emails', tag: 'Emails' },
        { key: 'GET /api-keys', tag: 'API Keys' },
      ],
      nodeEndpoints: [
        { method: 'POST', path: '/emails' },
        { method: 'GET', path: '/emails/{}' },
      ],
    });
    expect(map.rows[0].items.map((i) => i.status)).toEqual([
      'supported',
      'supported',
      'missing',
    ]);
    expect(map.rows[1].items[0].status).toBe('notPlanned');
    expect(map.title).toBe('Resend API endpoints supported: 67% (2/3)');
  });

  it('testMap: known is not passing; the Trigger row lists versions', () => {
    const map = testMap({
      coverage: {
        operations: [
          {
            resource: 'email',
            operation: 'send',
            label: 'Send',
            status: 'passing',
          },
          {
            resource: 'email',
            operation: 'sendAndWait',
            label: 'Send and Wait',
            status: 'known',
          },
        ],
      },
      cases: [
        { status: 'passed', ranTriggers: [{ version: 1.1 }] },
        { status: 'failed', ranTriggers: [{ version: 1 }] },
      ],
      versions: [1, 1.1, 2],
    });
    expect(map.title).toBe('Operations tested: 50% (1/2)');
    const trigger = map.rows.at(-1);
    expect(trigger.items.map((i) => i.status)).toEqual([
      'failing',
      'passing',
      'uncovered',
    ]);
  });

  it('reads the Trigger versions from the source', () => {
    expect(triggerVersions()).toEqual([1, 1.1]);
  });
});

describe('newestFullRun', () => {
  it('skips partial and stopped runs, and runs with an unhandled rejection', () => {
    const dir = mkdtempSync(join(tmpdir(), 'runs-'));
    try {
      const put = (id, report) => {
        mkdirSync(join(dir, id));
        writeFileSync(join(dir, id, 'report.json'), JSON.stringify(report));
      };
      const coverage = { operations: [], endpoints: [] };
      put('1', { runId: 'full', coverage });
      put('2', { runId: 'only', coverage, partial: true });
      put('4', { runId: 'stopped', coverage, error: 'x' });
      put('5', {
        runId: 'unhandled',
        coverage,
        unhandledRejections: ['Error: x'],
      });
      expect(newestFullRun(dir).runId).toBe('full');
      expect(newestFullRun(join(dir, 'none'))).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('CLI', () => {
  const tracked = ['api-coverage.svg', 'test-coverage.svg'].map((f) =>
    join('.github', 'media', f),
  );
  const trackedBytes = () => tracked.map((f) => readFileSync(f, 'utf8'));
  const before = trackedBytes();
  const temp = [];
  const tmp = () => {
    const dir = mkdtempSync(join(tmpdir(), 'map-'));
    temp.push(dir);
    return dir;
  };
  afterAll(() => {
    for (const dir of temp) rmSync(dir, { recursive: true, force: true });
  });

  const fixtureRuns = () => {
    const dir = tmp();
    mkdirSync(join(dir, '1'));
    writeFileSync(
      join(dir, '1', 'report.json'),
      JSON.stringify({
        coverage: {
          operations: [
            {
              resource: 'email',
              operation: 'send',
              label: 'Send',
              status: 'passing',
            },
          ],
          endpoints: [{ key: 'POST /emails', status: 'hit' }],
        },
        cases: [],
      }),
    );
    return dir;
  };
  const cli = (...args) =>
    execFileSync('node', ['scripts/coverage-map.mjs', ...args], {
      encoding: 'utf8',
    });

  it('writes both maps into --out, identically on a second run', () => {
    const runs = fixtureRuns();
    const a = tmp();
    const b = tmp();
    cli('--out', a, '--runs', runs);
    cli('--out', b, '--runs', runs);
    for (const f of ['api-coverage.svg', 'test-coverage.svg']) {
      expect(readFileSync(join(a, f))).toEqual(readFileSync(join(b, f)));
    }
    expect(readFileSync(join(a, 'test-coverage.svg'), 'utf8')).toContain(
      'Operations tested: 100% (1/1)',
    );
  });

  it('--api-only reproduces the committed api-coverage.svg without any e2e runs', () => {
    const out = tmp();
    cli('--api-only', '--out', out, '--runs', join(tmp(), 'none'));
    expect(existsSync(join(out, 'api-coverage.svg'))).toBe(true);
    expect(existsSync(join(out, 'test-coverage.svg'))).toBe(false);
    expect(readFileSync(join(out, 'api-coverage.svg'), 'utf8')).toBe(before[0]);
  });

  it('without a full run, skips the test map and says so', () => {
    const out = tmp();
    const text = cli('--out', out, '--runs', join(tmp(), 'none'));
    expect(existsSync(join(out, 'test-coverage.svg'))).toBe(false);
    expect(text).toContain('needs a local full `pnpm test:e2e` run');
  });

  it('left the tracked SVGs untouched', () => {
    expect(trackedBytes()).toEqual(before);
  });
});
