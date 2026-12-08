import { describe, expect, it } from 'vitest';
import {
  allowedReason,
  failingBlocked,
  summarizeBlocked,
} from '../../e2e/runner/blocked.mjs';

describe('blocked hosts', () => {
  it('allows only n8n-internal hosts', () => {
    expect(allowedReason('api.n8n.io')).toMatch(/n8n/);
    expect(allowedReason('telemetry.n8n.io.')).toMatch(/n8n/);
    expect(allowedReason('internal.users.n8n.cloud')).toMatch(/n8n/);
    expect(allowedReason('api.resend.com')).toBe(false);
    expect(allowedReason('n8n.io.evil.example')).toBe(false);
    expect(allowedReason('eviln8n.io')).toBe(false);
  });

  it('fails the run on any host, whatever its source, unless n8n-sourced and allowed', () => {
    const summary = summarizeBlocked([
      { host: 'api.n8n.io', url: 'https://api.n8n.io/a', source: 'n8n' },
      { host: 'api.n8n.io', url: 'https://api.n8n.io/b', source: 'n8n' },
      { host: 'api.n8n.io', url: 'https://api.n8n.io/c', source: 'node' },
      { host: 'foo.n8n.cloud', url: 'https://foo.n8n.cloud/', source: 'node' },
      { host: 'example.com', url: 'https://example.com/', source: 'n8n' },
      { host: 'example.com', url: 'https://example.com/', source: 'node' },
    ]);
    expect(summary).toHaveLength(5);
    expect(summary[0]).toMatchObject({
      host: 'api.n8n.io',
      source: 'n8n',
      count: 2,
    });
    expect(summary[0].allowed).toMatch(/n8n/);
    expect(summary[1]).toMatchObject({
      host: 'api.n8n.io',
      source: 'node',
      count: 1,
      allowed: false,
    });
    expect(summary[2]).toMatchObject({
      host: 'foo.n8n.cloud',
      source: 'node',
      count: 1,
      allowed: false,
    });
    expect(failingBlocked(summary)).toBe(4);
  });

  it('E2E_STRICT_HOSTS fails the run on allowed hosts too', () => {
    const summary = summarizeBlocked(
      [{ host: 'api.n8n.io', url: 'https://api.n8n.io/', source: 'n8n' }],
      { strict: true },
    );
    expect(summary[0].allowed).toBe(false);
    expect(failingBlocked(summary)).toBe(1);
  });
});

describe('preloadCoverage', () => {
  it('tells n8n and its task runner apart by script', async () => {
    const { preloadCoverage } = await import('../../e2e/runner/n8n.mjs');
    const main = { pid: 1, script: '/a/node_modules/n8n/bin/n8n' };
    const runner = {
      pid: 2,
      script: '/a/node_modules/@n8n/task-runner/dist/start.js',
    };
    expect(preloadCoverage([])).toEqual({ main: false, taskRunner: false });
    expect(preloadCoverage([main])).toEqual({ main: true, taskRunner: false });
    expect(preloadCoverage([main, runner, { pid: 3, script: null }])).toEqual({
      main: true,
      taskRunner: true,
    });
  });
});
