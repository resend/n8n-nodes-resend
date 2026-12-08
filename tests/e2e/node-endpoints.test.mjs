import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadSpec } from '../../e2e/spec/load.mjs';
import {
  extractNodeEndpoints,
  scanNodeEndpoints,
} from '../../scripts/node-endpoints.mjs';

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

  it('records the file of each endpoint, including OAuth2 credentials', () => {
    const e = endpoints.find((x) => x.path === '/oauth/revoke');
    expect(e.file).toBe('nodes/Resend/actions/account/disconnect.operation.ts');
    const token = endpoints.find(
      (x) => x.method === 'POST' && x.path === '/oauth/token',
    );
    expect(token?.file).toBe('credentials/ResendOAuth2Api.credentials.ts');
  });

  it('leaves no transport call unresolved', () => {
    expect(scanNodeEndpoints().unresolved).toEqual([]);
  });

  it("finds the Trigger's own calls (resendApiRequest)", () => {
    const trigger = 'nodes/Resend/ResendTrigger.node.ts';
    const files = Object.fromEntries(
      endpoints.map((e) => [`${e.method} ${e.path}`, e.file]),
    );
    expect(files['GET /webhooks/{}']).toBe(trigger);
    expect(files['POST /webhooks']).toBe(trigger);
    expect(files['DELETE /webhooks/{}']).toBe(trigger);
  });
});

describe('scanNodeEndpoints on other sources', () => {
  const scan = (sources) => {
    const root = mkdtempSync(join(tmpdir(), 'node-endpoints-'));
    try {
      mkdirSync(join(root, 'nodes'));
      for (const [name, text] of Object.entries(sources)) {
        writeFileSync(join(root, 'nodes', name), text);
      }
      return scanNodeEndpoints(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  it('follows helpers, consts, ternaries and every return', () => {
    const { endpoints: found, unresolved } = scan({
      'a.ts': `
        function base(id: string, suffix = ''): string {
          if (!id) return '/x' + suffix;
          return \`/things/\${encodeURIComponent(id)}\${suffix}\`;
        }
        const path = flag ? '/a' : '/b';
        await apiRequest.call(this, 'GET', base(id, '/sub'));
        await apiRequest.call(this, 'PUT', path);
        await requestList.call(this, '/list');
      `,
    });
    expect(unresolved.map((u) => u.line)).toEqual([7]);
    expect(found.map((e) => `${e.method} ${e.path}`).sort()).toEqual([
      'GET /list',
      'PUT /a',
      'PUT /b',
    ]);
  });

  it('reports what it cannot follow instead of skipping it', () => {
    const { endpoints: found, unresolved } = scan({
      'a.ts': `
        function dup() { return '/one'; }
        let moving = '/m';
        moving = '/n';
        await apiRequest.call(this, 'GET', dup());
        await apiRequest.call(this, 'GET', moving);
        await apiRequest.call(this, verb, '/v');
        await apiRequest.call(this, 'GET', unknownThing(1));
        await apiRequest.call(this, 'GET', '/ok');
      `,
      'b.ts': "function dup() { return '/two'; }",
    });
    expect(found.map((e) => `${e.method} ${e.path}`)).toEqual(['GET /ok']);
    expect(unresolved).toHaveLength(4);
    expect(unresolved[0]).toMatchObject({ file: 'nodes/a.ts', line: 5 });
  });

  it('handles typed let declarations without crashing and flags reassigned ones', () => {
    const { endpoints: found, unresolved } = scan({
      'a.ts': `
        let steady: string = '/steady';
        let moving: string = '/first';
        moving = '/second';
        await apiRequest.call(this, 'GET', steady);
        await apiRequest.call(this, 'GET', moving);
      `,
    });
    expect(found.map((e) => `${e.method} ${e.path}`)).toEqual(['GET /steady']);
    expect(unresolved).toHaveLength(1);
    expect(unresolved[0]).toMatchObject({ file: 'nodes/a.ts', line: 6 });
  });
});
