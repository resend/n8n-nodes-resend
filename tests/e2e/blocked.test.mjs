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

  it('fails the run on any host, whatever its source, unless allowed', () => {
    const summary = summarizeBlocked([
      { host: 'api.n8n.io', url: 'https://api.n8n.io/a', source: 'n8n' },
      { host: 'api.n8n.io', url: 'https://api.n8n.io/b', source: 'n8n' },
      { host: 'example.com', url: 'https://example.com/', source: 'n8n' },
      { host: 'example.com', url: 'https://example.com/', source: 'node' },
    ]);
    expect(summary).toHaveLength(3);
    expect(summary[0]).toMatchObject({ host: 'api.n8n.io', count: 2 });
    expect(failingBlocked(summary)).toBe(2);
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
