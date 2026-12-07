import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFake } from '../../e2e/fake/engine.mjs';
import { listen } from '../../e2e/fake/server.mjs';
import { loadSpec } from '../../e2e/spec/load.mjs';

const { spec } = loadSpec();
const PRELOAD = resolve(import.meta.dirname, '../../e2e/preload.mjs');
/** `E2E_PRELOAD_NODE` runs the children on another Node (n8n's Node 24). */
const NODE = process.env.E2E_PRELOAD_NODE || process.execPath;
const KEY = 're_preload_0001';

let server;
let tempDir;
afterEach(async () => {
  await server?.close();
  server = undefined;
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  tempDir = undefined;
});

/** A listening fake with one account; raw request bodies land in `bodies`. */
async function start() {
  const fake = createFake({ spec });
  fake.registerKey(KEY, { account: fake.createAccount() });
  const bodies = [];
  const handle = fake.handle;
  fake.handle = (req) => {
    bodies.push(req.body?.toString('utf8'));
    return handle(req);
  };
  server = await listen(fake);
  return { fake, bodies };
}

/**
 * Runs `code` (an ES module) under the preload. It reports through
 * `out(value)`, which prints one JSON line; resolves to the last one.
 */
function run(code, { env = {}, file } = {}) {
  const prelude = `globalThis.out = (v) => console.log(JSON.stringify(v));
globalThis.KEY = ${JSON.stringify(KEY)};
globalThis.readAll = (res) => new Promise((ok, fail) => {
  const chunks = [];
  res.on('data', (c) => chunks.push(c));
  res.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
  res.on('error', fail);
});\n`;
  const args = ['--import', PRELOAD];
  if (file) {
    writeFileSync(file, prelude + code);
    args.push(file);
  } else {
    args.push('--input-type=module', '-e', prelude + code);
  }
  const childEnv = { ...process.env, ...env };
  for (const [name, value] of Object.entries(childEnv)) {
    if (value === undefined) delete childEnv[name];
  }
  return new Promise((done, fail) => {
    // A neutral cwd: `-e` frames are named after it.
    const child = spawn(NODE, args, { env: childEnv, cwd: tmpdir() });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => {
      stdout += c;
    });
    child.stderr.on('data', (c) => {
      stderr += c;
    });
    child.on('error', fail);
    child.on('close', (code) => {
      const lines = stdout.trim().split('\n').filter(Boolean);
      if (code !== 0 || lines.length === 0) {
        fail(new Error(`child exited ${code}\n${stdout}\n${stderr}`));
        return;
      }
      done(JSON.parse(lines.at(-1)));
    });
  });
}

const fakeEnv = () => ({ E2E_FAKE_URL: server.url });
const EMPTY_LIST = { object: 'list', has_more: false, data: [] };

describe('preload: api.resend.com goes to the fake', () => {
  it('https.request(url, options) returns the fake list', async () => {
    await start();
    const result = await run(
      `import https from 'node:https';
const req = https.request('https://api.resend.com/topics', {
  headers: { authorization: 'Bearer ' + KEY },
}, async (res) => out({ status: res.statusCode, body: await readAll(res) }));
req.end();`,
      { env: fakeEnv() },
    );
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body)).toEqual(EMPTY_LIST);
  });

  it('fetch(string), fetch(URL) and fetch(Request) return the fake list', async () => {
    await start();
    const result = await run(
      `const init = { headers: { authorization: 'Bearer ' + KEY } };
const a = await fetch('https://api.resend.com/topics', init);
const b = await fetch(new URL('https://api.resend.com/topics?limit=5'), init);
const c = await fetch(new Request('https://api.resend.com/topics', init));
out([
  { status: a.status, body: await a.json() },
  { status: b.status, body: await b.json() },
  { status: c.status, body: await c.json() },
]);`,
      { env: fakeEnv() },
    );
    for (const res of result) {
      expect(res).toEqual({ status: 200, body: EMPTY_LIST });
    }
  });

  it('a POST with a JSON body arrives with the identical body', async () => {
    const { fake, bodies } = await start();
    const body = JSON.stringify({
      name: 'Préload news',
      default_subscription: 'opt_in',
    });
    const result = await run(
      `import https from 'node:https';
const body = ${JSON.stringify(body)};
const req = https.request({
  protocol: 'https:',
  hostname: 'api.resend.com',
  port: 443,
  path: '/topics',
  method: 'POST',
  agent: new https.Agent({ keepAlive: true }),
  servername: 'api.resend.com',
  rejectUnauthorized: true,
  headers: {
    Host: 'api.resend.com',
    authorization: 'Bearer ' + KEY,
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
  },
}, async (res) => out({ status: res.statusCode, body: await readAll(res) }));
req.write(body.slice(0, 5));
req.end(body.slice(5));`,
      { env: fakeEnv() },
    );
    expect(result.status).toBe(201);
    expect(bodies).toEqual([body]);
    const record = fake.records.at(-1);
    expect(record).toMatchObject({ method: 'POST', path: '/topics' });
    expect(record.headers.host).toBe(`127.0.0.1:${server.port}`);
    expect(fake.violations).toEqual([]);
  });

  it('supports the other call signatures and keeps the query', async () => {
    const { fake } = await start();
    const result = await run(
      `import https from 'node:https';
import http from 'node:http';
const headers = { authorization: 'Bearer ' + KEY };
const call = (fn) => new Promise((ok, fail) => {
  const req = fn(async (res) => ok(res.statusCode + ' ' + await readAll(res)));
  req.on('error', fail);
});
const r = [];
r.push(await call((cb) => https.get(new URL('https://api.resend.com/topics?limit=2'), { headers }, cb)));
r.push(await call((cb) => https.get({ host: 'API.Resend.com', path: '/topics?limit=3', headers }, cb)));
r.push(await call((cb) => { const q = https.request({ hostname: 'api.resend.com', path: '/topics', headers }); q.on('response', cb); q.end(); return q; }));
r.push(await call((cb) => http.get('http://api.resend.com/topics?limit=4', { headers }, cb)));
// Absolute-form path, as sent to a forward proxy.
r.push(await call((cb) => http.get({ hostname: '127.0.0.1', port: 9, path: 'https://api.resend.com/topics?limit=6', headers }, cb)));
out(r);`,
      { env: fakeEnv() },
    );
    expect(result).toHaveLength(5);
    for (const line of result) expect(line).toMatch(/^200 /);
    const limits = fake.records.map((record) => record.query.limit);
    expect(limits).toEqual(['2', '3', undefined, '4', '6']);
  });

  it('http.get to the fake URL itself passes through', async () => {
    const { fake } = await start();
    const result = await run(
      `import http from 'node:http';
http.get(process.env.E2E_FAKE_URL + '/topics', {
  headers: { authorization: 'Bearer ' + KEY },
}, async (res) => out({ status: res.statusCode, body: await readAll(res) }));`,
      { env: fakeEnv() },
    );
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body)).toEqual(EMPTY_LIST);
    expect(fake.records).toHaveLength(1);
  });
});

describe('preload: every other host is blocked', () => {
  it('blocked request errors within 100 ms', async () => {
    const { fake } = await start();
    const result = await run(
      `import https from 'node:https';
const t0 = performance.now();
let errors = 0;
const req = https.get('https://example.org/');
req.on('error', (error) => {
  errors += 1;
  const ms = performance.now() - t0;
  setTimeout(() => out({ ms, errors, message: error.message, code: error.code }), 50);
});`,
      { env: fakeEnv() },
    );
    expect(result.ms).toBeLessThan(100);
    expect(result).toMatchObject({
      errors: 1,
      message: 'E2E blocked request to example.org',
      code: 'E2E_BLOCKED',
    });
    expect(fake.blocked).toEqual([
      { host: 'example.org', url: 'https://example.org/', source: 'n8n' },
    ]);
    expect(fake.records).toEqual([]);
  });

  it('blocks writes, fetch and http.request without crashing', async () => {
    const { fake } = await start();
    const result = await run(
      `import http from 'node:http';
const seen = [];
await new Promise((ok) => {
  const req = http.request({ host: 'telemetry.n8n.io', method: 'POST', path: '/v1/batch' });
  req.on('error', (e) => { seen.push(e.code); ok(); });
  req.write('{"a":1}');
  req.end();
});
try {
  await fetch('https://api.github.com/repos', { method: 'POST', body: 'x' });
} catch (error) {
  seen.push(error.code + ' ' + error.message);
}
out(seen);`,
      { env: fakeEnv() },
    );
    expect(result).toEqual([
      'E2E_BLOCKED',
      'E2E_BLOCKED E2E blocked request to api.github.com',
    ]);
    expect(fake.blocked.map((b) => b.host).sort()).toEqual([
      'api.github.com',
      'telemetry.n8n.io',
    ]);
  });

  it("names the source 'node' only for a n8n-nodes-resend directory", async () => {
    const { fake } = await start();
    tempDir = mkdtempSync(join(tmpdir(), 'preload-'));
    const call = (host) => `import https from 'node:https';
https.get('https://${host}/x').on('error', (e) => out(e.code));`;
    for (const [name, host] of [
      ['n8n-nodes-resend', 'hooks.example.com'],
      ['n8n-nodes-resend-e2e', 'telemetry.example.com'],
    ]) {
      const dir = join(tempDir, 'node_modules', name);
      mkdirSync(dir, { recursive: true });
      const result = await run(call(host), {
        env: fakeEnv(),
        file: join(dir, 'call.mjs'),
      });
      expect(result).toBe('E2E_BLOCKED');
    }
    expect(fake.blocked).toEqual([
      {
        host: 'hooks.example.com',
        url: 'https://hooks.example.com/x',
        source: 'node',
      },
      {
        host: 'telemetry.example.com',
        url: 'https://telemetry.example.com/x',
        source: 'n8n',
      },
    ]);
  });

  it('fails closed without E2E_FAKE_URL, api.resend.com included', async () => {
    const result = await run(
      `import https from 'node:https';
const seen = [];
await new Promise((ok) => https.get('https://api.resend.com/topics').on('error', (e) => { seen.push(e.message); ok(); }));
await new Promise((ok) => https.get('https://example.org/').on('error', (e) => { seen.push(e.message); ok(); }));
try { await fetch('https://api.resend.com/emails'); } catch (e) { seen.push(e.message); }
out(seen);`,
      { env: { E2E_FAKE_URL: undefined } },
    );
    expect(result).toEqual([
      'E2E blocked request to api.resend.com',
      'E2E blocked request to example.org',
      'E2E blocked request to api.resend.com',
    ]);
  });

  it('ignores a non-loopback E2E_FAKE_URL and blocks', async () => {
    const result = await run(
      `import https from 'node:https';
https.get('https://api.resend.com/topics').on('error', (e) => out(e.message));`,
      { env: { E2E_FAKE_URL: 'http://example.org:8080' } },
    );
    expect(result).toBe('E2E blocked request to api.resend.com');
  });
});
