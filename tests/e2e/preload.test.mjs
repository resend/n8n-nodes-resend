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
const BACKSTOP = resolve(import.meta.dirname, 'helpers/connect-backstop.mjs');
const KEY = 're_preload_0001';
const PROXY_VARS = [
  'NODE_USE_ENV_PROXY',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
];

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
 * Runs `code` (an ES module) under the preload, with the backstop imported
 * first. The backstop hooks the raw TCP handle (`tcp_wrap` connect and
 * connect6) and `dns.lookup`, below every JavaScript layer, and refuses and
 * records any non-loopback address or name. The script reports through
 * `out(value)` (last call wins). Rejects if anything reached the backstop.
 * Resolves to the value, or to `{ value, stderr }` with `withStderr`.
 */
function run(code, { env = {}, file, withStderr = false } = {}) {
  const prelude = `import { writeSync as __write } from 'node:fs';
globalThis.out = (v) => { globalThis.__out = v; };
process.on('exit', () => __write(1, JSON.stringify({ value: globalThis.__out, leaks: globalThis.__leaks }) + '\\n'));
globalThis.KEY = ${JSON.stringify(KEY)};
globalThis.readAll = (res) => new Promise((ok, fail) => {
  const chunks = [];
  res.on('data', (c) => chunks.push(c));
  res.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
  res.on('error', fail);
});\n`;
  const args = ['--import', BACKSTOP, '--import', PRELOAD];
  if (file) {
    writeFileSync(file, prelude + code);
    args.push(file);
  } else {
    args.push('--input-type=module', '-e', prelude + code);
  }
  const childEnv = { ...process.env };
  for (const name of PROXY_VARS) delete childEnv[name];
  Object.assign(childEnv, env);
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
      const { value, leaks } = JSON.parse(lines.at(-1));
      if (leaks.length > 0) {
        fail(new Error(`connects got past the guard: ${leaks.join(', ')}`));
        return;
      }
      done(withStderr ? { value, stderr } : value);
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

describe('preload: announces itself', () => {
  it('posts its pid and script to the fake', async () => {
    const { fake } = await start();
    const pid = await run(
      `await new Promise((r) => setTimeout(r, 300));
out(process.pid);`,
      { env: fakeEnv() },
    );
    expect(fake.hellos).toEqual([
      { pid, argv0: expect.any(String), script: null },
    ]);
    expect(fake.records).toEqual([]);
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

/** Helpers for the scripts below: a status line or an error code. */
const RESULT = `import http from 'node:http';
import https from 'node:https';
const outcome = (req) => new Promise((ok) => {
  req.on('response', async (res) => ok(res.statusCode + ' ' + await readAll(res)));
  req.on('error', (e) => ok(e.code + ' ' + e.message));
});
const sent = (req) => { const p = outcome(req); req.end(); return p; };
const auth = { authorization: 'Bearer ' + KEY };
`;
const blockedHosts = (fake) => fake.blocked.map((b) => b.host).sort();

describe('preload: bypasses closed in review round 1', () => {
  it('absolute-form paths pass only when connection and target are loopback', async () => {
    const { fake } = await start();
    const result = await run(
      `${RESULT}
const port = new URL(process.env.E2E_FAKE_URL).port;
out([
  await sent(http.request({ hostname: 'proxy3.invalid', port: 3128, path: 'http://localhost:5678/x' })),
  await sent(http.request({ hostname: '127.0.0.1', port: 3128, path: 'http://leak3.invalid/x' })),
  await sent(http.request({ hostname: 'proxy3.invalid', port: 3128, path: 'https://API.resend.com./topics?limit=7', headers: auth })),
  await sent(http.request({ hostname: '127.0.0.1', port, path: 'http://[::1]:' + port + '/topics?limit=8', headers: auth })),
]);`,
      { env: fakeEnv() },
    );
    expect(result).toEqual([
      'E2E_BLOCKED E2E blocked request to proxy3.invalid',
      'E2E_BLOCKED E2E blocked request to leak3.invalid',
      expect.stringMatching(/^200 /),
      expect.stringMatching(/^200 /),
    ]);
    expect(fake.records.map((r) => r.query.limit)).toEqual(['7', '8']);
    expect(blockedHosts(fake)).toEqual(['leak3.invalid', 'proxy3.invalid']);
  });

  it('a falsy socketPath does not bypass the patch', async () => {
    const { fake } = await start();
    const result = await run(
      `${RESULT}
out([
  await sent(http.request({ hostname: 'leak1.invalid', socketPath: null })),
  await sent(http.request({ hostname: 'leak2.invalid', socketPath: '' })),
]);`,
      { env: fakeEnv() },
    );
    expect(result).toEqual([
      'E2E_BLOCKED E2E blocked request to leak1.invalid',
      'E2E_BLOCKED E2E blocked request to leak2.invalid',
    ]);
    expect(blockedHosts(fake)).toEqual(['leak1.invalid', 'leak2.invalid']);
  });

  it("Node's env proxy carries nothing off the machine", async () => {
    const { fake } = await start();
    const proxy = 'http://proxy9.invalid:3128';
    const { value, stderr } = await run(
      `${RESULT}
const seen = [
  (await sent(https.request('https://api.resend.com/topics', { headers: auth }))).slice(0, 3),
  (await sent(http.request(process.env.E2E_FAKE_URL + '/topics', { headers: auth }))).slice(0, 3),
  await sent(https.request('https://example.invalid/')),
];
try {
  const res = await fetch('https://api.resend.com/topics', { headers: auth });
  seen.push('fetch ' + res.status);
} catch (error) {
  seen.push('fetch ' + (error.cause?.code ?? error.code));
}
await new Promise((ok) => setTimeout(ok, 100));
out(seen);`,
      {
        env: {
          ...fakeEnv(),
          NODE_USE_ENV_PROXY: '1',
          HTTP_PROXY: proxy,
          HTTPS_PROXY: proxy,
        },
        withStderr: true,
      },
    );
    expect(value.slice(0, 3)).toEqual([
      '200',
      '200',
      'E2E_BLOCKED E2E blocked request to example.invalid',
    ]);
    // fetch goes through undici's env proxy: the guard stops it.
    expect(value[3]).toBe('fetch E2E_BLOCKED');
    expect(blockedHosts(fake)).toContain('proxy9.invalid');
    expect(stderr.match(/env proxy is on/g)).toHaveLength(1);
    expect(fake.records.filter((r) => r.path === '/topics')).toHaveLength(2);
    expect(blockedHosts(fake)).toContain('example.invalid');
    expect(blockedHosts(fake).every((h) => !h.endsWith('resend.com'))).toBe(
      true,
    );
  });

  it('the transport guard stops every other way out', async () => {
    const { fake } = await start();
    const result = await run(
      `${RESULT}
import net from 'node:net';
import tls from 'node:tls';
import http2 from 'node:http2';
const code = (emitter) => new Promise((ok) => emitter.on('error', (e) => ok(e.code)));
class UrlLike {
  get href() { return 'http://leak5.invalid/'; }
  get protocol() { return 'http:'; }
  get hostname() { return 'leak5.invalid'; }
  get pathname() { return '/'; }
  get search() { return ''; }
  get port() { return ''; }
  get hash() { return ''; }
  get username() { return ''; }
  get password() { return ''; }
}
const redirector = http.createServer((q, s) => {
  s.writeHead(302, { location: 'http://leak7.invalid/' });
  s.end();
});
await new Promise((ok) => redirector.listen(0, '127.0.0.1', ok));
const r = {};
const ctor = new http.ClientRequest('http://leak6.invalid/');
r.instance = ctor instanceof http.ClientRequest;
r.ctor = await sent(ctor);
r.urlLike = await sent(http.request(new UrlLike()));
try {
  await fetch('http://127.0.0.1:' + redirector.address().port + '/');
  r.fetchRedirect = 'no error';
} catch (error) {
  r.fetchRedirect = error.cause?.code ?? error.code;
}
redirector.close();
r.webSocket = await new Promise((ok) => {
  const ws = new WebSocket('ws://leak8.invalid/');
  ws.onerror = () => ok('error');
  ws.onopen = () => ok('open');
});
r.net = await code(net.connect(80, 'leak9.invalid'));
r.tls = await code(tls.connect({ host: 'leak10.invalid', port: 443 }));
r.http2 = await code(http2.connect('https://leak11.invalid'));
r.lookup = await code(net.connect({
  host: 'localhost',
  port: 1,
  lookup: (host, options, cb) =>
    options.all ? cb(null, [{ address: '192.0.2.1', family: 4 }]) : cb(null, '192.0.2.1', 4),
}));
await new Promise((ok) => setTimeout(ok, 100));
out(r);`,
      { env: fakeEnv() },
    );
    expect(result).toEqual({
      instance: true,
      ctor: 'E2E_BLOCKED E2E blocked request to leak6.invalid',
      urlLike: 'E2E_BLOCKED E2E blocked request to leak5.invalid',
      fetchRedirect: 'E2E_BLOCKED',
      webSocket: 'error',
      net: 'E2E_BLOCKED',
      tls: 'E2E_BLOCKED',
      http2: 'E2E_BLOCKED',
      lookup: 'E2E_BLOCKED',
    });
    expect(blockedHosts(fake)).toEqual(
      expect.arrayContaining([
        '192.0.2.1',
        'leak10.invalid',
        'leak11.invalid',
        'leak5.invalid',
        'leak6.invalid',
        'leak7.invalid',
        'leak8.invalid',
        'leak9.invalid',
      ]),
    );
  });

  it('fails closed on input it cannot parse', async () => {
    const result = await run(
      `import http from 'node:http';
const r = [];
try { http.request('not a url'); r.push('no throw'); } catch (e) { r.push(e.code); }
try { new http.ClientRequest('::'); r.push('no throw'); } catch (e) { r.push(e.code); }
try { await fetch('nope'); r.push('no reject'); } catch (e) { r.push(e.name); }
out(r);`,
    );
    expect(result).toEqual(['ERR_INVALID_URL', 'ERR_INVALID_URL', 'TypeError']);
  });

  it('passes loopback through for ::1 and [::1]', async () => {
    const result = await run(
      `${RESULT}
const server = http.createServer((q, s) => s.end('v6 ' + q.url));
await new Promise((ok) => server.listen(0, '::1', ok));
const { port } = server.address();
const r = [
  await sent(http.request('http://[::1]:' + port + '/a')),
  await sent(http.request({ hostname: '::1', port, path: '/b' })),
  await (await fetch('http://[::1]:' + port + '/c')).text(),
];
server.close();
out(r);`,
    );
    expect(result).toEqual(['200 v6 /a', '200 v6 /b', 'v6 /c']);
  });

  it('supports the (url, callback) call form', async () => {
    await start();
    const result = await run(
      `import http from 'node:http';
import https from 'node:https';
const status = (fn) => new Promise((ok) => fn((res) => { res.resume(); ok(res.statusCode); }));
out([
  await status((cb) => https.request('https://api.resend.com/topics', cb).end()),
  await status((cb) => http.get(process.env.E2E_FAKE_URL + '/topics', cb)),
]);`,
      { env: fakeEnv() },
    );
    // No key: the fake answers 401, which proves both requests reached it.
    expect(result).toEqual([401, 401]);
  });
});

describe('preload: review round 2', () => {
  it('reads connect arguments the way Node does', async () => {
    const { fake } = await start();
    const result = await run(
      `import net from 'node:net';
const code = (socket) => new Promise((ok) => {
  socket.on('error', (e) => ok(e.code));
  socket.on('connect', () => ok('CONNECTED'));
});
const unmarked = [{ path: '/tmp/e2e-preload-no.sock' }];
unmarked.host = 'leakf.invalid';
unmarked.port = 80;
out([
  await code(new net.Socket().connect('8e1', 'leakc.invalid')),
  await code(new net.Socket().connect('0x50', 'leaka.invalid')),
  await code(new net.Socket().connect('+80', 'leakg.invalid')),
  await code(net.connect('80.0', 'leakb.invalid')),
  await code(new net.Socket().connect(unmarked)),
]);`,
      { env: fakeEnv() },
    );
    expect(result).toEqual(Array(5).fill('E2E_BLOCKED'));
    expect(blockedHosts(fake)).toEqual([
      'leaka.invalid',
      'leakb.invalid',
      'leakc.invalid',
      'leakf.invalid',
      'leakg.invalid',
    ]);
  });

  it('keeps the callback of (url, undefined | null, cb) like Node', async () => {
    await start();
    const result = await run(
      `import http from 'node:http';
import https from 'node:https';
const called = (make) => new Promise((ok) => {
  let viaCallback = false;
  const req = make(() => { viaCallback = true; });
  req.on('response', (res) => { res.resume(); setImmediate(() => ok(viaCallback)); });
  req.on('error', (e) => ok(e.code));
});
const fake = process.env.E2E_FAKE_URL + '/topics';
out([
  await called((cb) => http.get(fake, undefined, cb)),
  await called((cb) => http.get(fake, null, cb)),
  await called((cb) => { const r = http.request(fake, undefined, cb); r.end(); return r; }),
  // Node's https.request drops this callback; the preload does the same.
  await called((cb) => https.get('https://api.resend.com/topics', undefined, cb)),
  await called((cb) => https.get('https://api.resend.com/topics', { headers: {} }, cb)),
]);`,
      { env: fakeEnv() },
    );
    expect(result).toEqual([true, true, true, false, true]);
  });

  it('warns about the env proxy only when Node turns it on', async () => {
    await start();
    const cases = [
      [{ NODE_USE_ENV_PROXY: '0' }, false],
      [{ NODE_USE_ENV_PROXY: '' }, false],
      [{ NODE_USE_ENV_PROXY: 'true' }, false],
      [{ NODE_USE_ENV_PROXY: '1' }, true],
      [{ NODE_OPTIONS: '--use-env-proxy' }, true],
      [{ NODE_OPTIONS: '--use-env-proxy --no-use-env-proxy' }, false],
    ];
    const warnings = [];
    for (const [env] of cases) {
      const { stderr } = await run('out(1);', {
        env: { ...fakeEnv(), ...env },
        withStderr: true,
      });
      warnings.push(/env proxy is on/.test(stderr));
    }
    expect(warnings).toEqual(cases.map(([, warns]) => warns));
  });

  it('lets fetch read data: and blob: URLs', async () => {
    const result = await run(
      `const blob = URL.createObjectURL(new Blob(['from blob']));
out([
  await (await fetch('data:text/plain,from%20data')).text(),
  await (await fetch(blob)).text(),
]);`,
    );
    expect(result).toEqual(['from data', 'from blob']);
  });

  it('keeps the prototype of a ClientRequest subclass', async () => {
    const result = await run(
      `import http from 'node:http';
class Tagged extends http.ClientRequest {
  tag() { return 'tagged'; }
}
const server = http.createServer((q, s) => s.end('ok'));
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const req = new Tagged('http://127.0.0.1:' + server.address().port + '/');
const status = await new Promise((ok) => {
  req.on('response', (res) => { res.resume(); ok(res.statusCode); });
  req.end();
});
const blocked = new Tagged('http://leakh.invalid/');
const code = await new Promise((ok) => blocked.on('error', (e) => ok(e.code)).end());
server.close();
out([req instanceof Tagged, req.tag(), status, blocked instanceof Tagged, code]);`,
    );
    expect(result).toEqual([true, 'tagged', 200, true, 'E2E_BLOCKED']);
  });
});

describe('preload: review round 3', () => {
  it('checks the host when an adopted TCP handle ignores path', async () => {
    const { fake } = await start();
    const result = await run(
      `import net from 'node:net';
const code = (socket) => new Promise((ok) => {
  socket.on('error', (e) => ok(e.code));
  socket.on('connect', () => ok('CONNECTED'));
});
const bound = () =>
  new net.Socket({ handle: new net.BoundSocket({ host: '127.0.0.1' }) });
out([
  await code(bound().connect({ path: '/tmp/e2e-no.sock', host: '192.0.2.77', port: 80 })),
  await code(bound().connect({ path: '/tmp/e2e-no.sock', host: 'leakbs.invalid', port: 80 })),
]);`,
      { env: fakeEnv() },
    );
    expect(result).toEqual(['E2E_BLOCKED', 'E2E_BLOCKED']);
    expect(blockedHosts(fake)).toEqual(['192.0.2.77', 'leakbs.invalid']);
  });

  it('hands Node the snapshot it checked (getters, Proxies)', async () => {
    const { fake } = await start();
    const result = await run(
      `import net from 'node:net';
const code = (socket) => new Promise((ok) => {
  socket.on('error', (e) => ok(e.code));
  socket.on('connect', () => ok('CONNECTED'));
});
let marker;
{
  const proto = net.Socket.prototype;
  const connect = proto.connect;
  proto.connect = function (x) {
    marker = Object.getOwnPropertySymbols(x).find((s) => x[s] === true);
    return this;
  };
  net.connect({ path: '/x' });
  proto.connect = connect;
}
const r = [];
// The first read of path says unix socket, every later one says TCP.
let reads = 0;
r.push(await code(new net.Socket().connect({
  get path() { return reads++ === 0 ? '/tmp/e2e-no.sock' : undefined; },
  host: 'leakg1.invalid',
  port: 80,
})));
// The other way round: the first read says TCP to a blocked host.
let flips = 0;
r.push(await code(new net.Socket().connect({
  get path() { return flips++ === 0 ? undefined : '/tmp/e2e-no.sock'; },
  host: 'leakg2.invalid',
  port: 80,
})));
// A Proxy array whose marker read flips from false to true.
let markerReads = 0;
const flipping = new Proxy([{ host: 'leaka6.invalid', port: 80 }, null], {
  get(target, key) {
    if (key === marker) return markerReads++ > 0;
    if (key === 'path') return '/tmp/e2e-no.sock';
    return target[key];
  },
});
r.push(await code(new net.Socket().connect(flipping)));
// A Proxy array whose marker read flips from true to false.
let markerReads2 = 0;
const flipping2 = new Proxy([{ host: 'leaka7.invalid', port: 80 }, null], {
  get(target, key) {
    if (key === marker) return markerReads2++ === 0;
    if (key === 'path') return '/tmp/e2e-no.sock';
    return target[key];
  },
});
r.push(await code(new net.Socket().connect(flipping2)));
out(r);`,
      { env: fakeEnv() },
    );
    // Unix-socket readings fail locally (ENOENT); TCP ones are blocked.
    expect(result).toEqual(['ENOENT', 'E2E_BLOCKED', 'ENOENT', 'E2E_BLOCKED']);
    expect(blockedHosts(fake)).toEqual(['leaka7.invalid', 'leakg2.invalid']);
  });
});
