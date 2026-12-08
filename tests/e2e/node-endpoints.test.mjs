import { describe, expect, it } from 'vitest';
import { loadSpec } from '../../e2e/spec/load.mjs';
import { extractNodeEndpoints } from '../../scripts/node-endpoints.mjs';

const norm = (path) => path.replace(/\{[^}]*\}/g, '{}');
const endpoints = extractNodeEndpoints();
const keys = endpoints.map((e) => `${e.method} ${e.path}`);

describe('extractNodeEndpoints', () => {
  it('finds at least 120 endpoints, none twice', () => {
    expect(endpoints.length).toBeGreaterThanOrEqual(120);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('includes direct, helper-built and literal-URL calls', () => {
    expect(keys).toContain('POST /emails');
    expect(keys).toContain('DELETE /contacts/{}');
    expect(keys).toContain('POST /oauth/revoke');
    expect(keys).toContain('GET /inboxes/{}/threads/{}/emails/{}');
    expect(keys).toContain('GET /contacts');
    expect(keys).toContain('GET /segments/{}/contacts');
    expect(keys).toContain('POST /webhooks');
  });

  it('only names operations in the spec', () => {
    const spec = new Set(
      loadSpec().operations.map((o) => `${o.method} ${norm(o.path)}`),
    );
    const unknown = keys.filter((k) => {
      const [method, path] = k.split(' ');
      return !spec.has(`${method} ${norm(path)}`);
    });
    expect(unknown).toEqual([]);
  });

  it('records the file of each endpoint', () => {
    const e = endpoints.find((x) => x.path === '/oauth/revoke');
    expect(e.file).toBe('nodes/Resend/actions/account/disconnect.operation.ts');
  });
});
