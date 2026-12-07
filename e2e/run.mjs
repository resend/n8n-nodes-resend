#!/usr/bin/env node
// End-to-end tests for n8n-nodes-resend against a real, local n8n and the real Resend API.
// See e2e/README.md. Usage: pnpm test:e2e [--only <name>[,<name>]] [--skip-build] [--no-trigger]
import { spawn, spawnSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import {
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const E2E = join(ROOT, 'e2e');
const CONFIG_DIR = join(homedir(), '.config', 'n8n-nodes-resend-e2e');
const N8N_VERSION = process.env.E2E_N8N_VERSION ?? '2.50.8';
const CRED_ID = 'e2eResendApi0001';
const SIGNING_CRED_ID = 'e2eSigningSec001';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const only = option('--only')
  ?.split(',')
  .map((s) => s.trim())
  .filter(Boolean);

function log(...parts) {
  console.log(`[e2e] ${parts.join(' ')}`);
}

function loadEnv() {
  const file = process.env.E2E_ENV_FILE ?? join(CONFIG_DIR, 'env');
  const env = {};
  if (existsSync(file)) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
    }
  }
  const pick = (k) => process.env[k] ?? env[k];
  const apiKey = pick('RESEND_API_KEY');
  const from = pick('RESEND_E2E_FROM');
  if (!apiKey || !from) {
    throw new Error(
      `RESEND_API_KEY and RESEND_E2E_FROM are required (env vars or ${file}). See e2e/README.md.`,
    );
  }
  return { apiKey, from, domain: from.split('@')[1] };
}

// One run at a time per machine: the tests share one Resend account and its rate limit.
// Child processes that outlive a single call (the n8n server). They are
// stopped when the runner exits for any reason, including Ctrl+C, so an
// interrupted run doesn't leave n8n holding the port and the data folder.
const children = new Set();
process.on('exit', () => {
  for (const child of children) child.kill('SIGTERM');
});

function acquireLock() {
  mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  const lock = join(CONFIG_DIR, 'run.lock');
  const started = Date.now();
  for (;;) {
    try {
      const fd = openSync(lock, 'wx');
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      const release = () => {
        try {
          if (readFileSync(lock, 'utf8') === String(process.pid))
            unlinkSync(lock);
        } catch {}
      };
      process.on('exit', release);
      for (const sig of ['SIGINT', 'SIGTERM']) {
        process.on(sig, () => {
          release();
          process.exit(130);
        });
      }
      return;
    } catch {
      let pid = 0;
      try {
        pid = Number(readFileSync(lock, 'utf8'));
      } catch {}
      let alive = false;
      if (pid) {
        try {
          process.kill(pid, 0);
          alive = true;
        } catch {}
      }
      if (!alive) {
        try {
          unlinkSync(lock);
        } catch {}
        continue;
      }
      if (Date.now() - started > 60 * 60 * 1000)
        throw new Error('Timed out waiting for the e2e lock');
      if ((Date.now() - started) % 30000 < 1000)
        log(`waiting for another e2e run (pid ${pid}) to finish...`);
      // Block for a second without a shell command, so this works on Windows.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
    }
  }
}

function nodeBin() {
  const bin = process.env.E2E_NODE_BIN ?? process.execPath;
  const major = Number(
    spawnSync(bin, ['-p', 'process.versions.node.split(".")[0]'], {
      encoding: 'utf8',
    }).stdout.trim(),
  );
  if (major !== 24) {
    throw new Error(
      `n8n ${N8N_VERSION} needs Node 24 (found ${major} at ${bin}). Set E2E_NODE_BIN to a Node 24 binary. See e2e/README.md.`,
    );
  }
  return bin;
}

function ensureN8n(node) {
  const dir =
    process.env.E2E_N8N_DIR ??
    join(homedir(), '.cache', 'n8n-nodes-resend-e2e', `n8n-${N8N_VERSION}`);
  const entry = join(dir, 'node_modules', 'n8n', 'bin', 'n8n');
  if (existsSync(entry)) return entry;
  log(
    `installing n8n ${N8N_VERSION} into ${dir} (one time, takes a few minutes)`,
  );
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"private":true}\n');
  const res = spawnSync(
    'npm',
    [
      'install',
      `n8n@${N8N_VERSION}`,
      '--no-audit',
      '--no-fund',
      '--loglevel=error',
    ],
    {
      cwd: dir,
      stdio: 'inherit',
      env: { ...process.env, PATH: `${dirname(node)}:${process.env.PATH}` },
    },
  );
  if (res.status !== 0 || !existsSync(entry))
    throw new Error('n8n install failed');
  return entry;
}

function build() {
  log('building the node');
  const tsdown = join(ROOT, 'node_modules', '.bin', 'tsdown');
  const res = spawnSync(tsdown, [], {
    cwd: ROOT,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  if (res.status !== 0) throw new Error('build failed');
}

function installPackage(userFolder) {
  const target = join(
    userFolder,
    '.n8n',
    'nodes',
    'node_modules',
    'n8n-nodes-resend',
  );
  mkdirSync(target, { recursive: true });
  cpSync(join(ROOT, 'dist'), join(target, 'dist'), { recursive: true });
  cpSync(join(ROOT, 'package.json'), join(target, 'package.json'));
  writeFileSync(
    join(userFolder, '.n8n', 'nodes', 'package.json'),
    JSON.stringify({
      name: 'installed-nodes',
      private: true,
      dependencies: { 'n8n-nodes-resend': '*' },
    }),
  );
}

async function freePort() {
  return new Promise((res) => {
    const srv = createServer();
    srv.listen(0, () => {
      const { port } = srv.address();
      srv.close(() => res(port));
    });
  });
}

function n8nEnv(userFolder, port) {
  return {
    ...process.env,
    N8N_USER_FOLDER: userFolder,
    N8N_PORT: String(port),
    N8N_HOST: 'localhost',
    WEBHOOK_URL: `http://localhost:${port}/`,
    N8N_DIAGNOSTICS_ENABLED: 'false',
    N8N_PERSONALIZATION_ENABLED: 'false',
    N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
    N8N_HIRING_BANNER_ENABLED: 'false',
    N8N_TEMPLATES_ENABLED: 'false',
    N8N_SECURE_COOKIE: 'false',
    N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS: 'false',
    N8N_LOG_LEVEL: process.env.E2E_N8N_LOG_LEVEL ?? 'warn',
    N8N_COMMUNITY_PACKAGES_ENABLED: 'true',
    N8N_BLOCK_ENV_ACCESS_IN_NODE: 'false',
    NODE_ENV: 'production',
  };
}

function n8nSync(ctx, cliArgs, { timeoutMs = 120000 } = {}) {
  return spawnSync(ctx.node, [ctx.n8n, ...cliArgs], {
    env: n8nEnv(ctx.userFolder, ctx.port),
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  });
}

function substitute(text, vars) {
  return text.replace(/__E2E_([A-Z_]+)__/g, (m, key) =>
    key in vars ? vars[key] : m,
  );
}

function loadWorkflows(vars) {
  const dir = join(E2E, 'workflows');
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((file) => {
      const wf = JSON.parse(
        substitute(readFileSync(join(dir, file), 'utf8'), vars),
      );
      return { file, name: basename(file, '.json'), wf };
    })
    .filter((w) => !only || only.some((o) => w.name.includes(o)));
}

function importAll(ctx, workflows, extraWorkflows) {
  const credsFile = join(ctx.runDir, 'credentials.json');
  writeFileSync(
    credsFile,
    JSON.stringify([
      {
        id: CRED_ID,
        name: 'Resend e2e',
        type: 'resendApi',
        data: { apiKey: ctx.env.apiKey },
      },
      {
        id: SIGNING_CRED_ID,
        name: 'Resend e2e signing secret',
        type: 'resendWebhookSigningSecretApi',
        data: { webhookSigningSecret: ctx.signingSecret },
      },
    ]),
    { mode: 0o600 },
  );
  let res = n8nSync(ctx, ['import:credentials', `--input=${credsFile}`]);
  rmSync(credsFile, { force: true });
  if (res.status !== 0)
    throw new Error(`import:credentials failed:\n${res.stderr}${res.stdout}`);

  const wfDir = join(ctx.runDir, 'workflows');
  mkdirSync(wfDir, { recursive: true });
  for (const w of [...workflows, ...extraWorkflows]) {
    writeFileSync(join(wfDir, `${w.wf.id}.json`), JSON.stringify(w.wf));
  }
  res = n8nSync(ctx, ['import:workflow', '--separate', `--input=${wfDir}`]);
  if (res.status !== 0)
    throw new Error(`import:workflow failed:\n${res.stderr}${res.stdout}`);
}

function lastError(text) {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const idx = lines.findIndex((l) => /error/i.test(l));
  return (idx >= 0 ? lines.slice(idx, idx + 6) : lines.slice(-6))
    .join(' | ')
    .slice(0, 1200);
}

function runWorkflow(ctx, w) {
  const started = Date.now();
  const res = n8nSync(ctx, ['execute', `--id=${w.wf.id}`, '--rawOutput'], {
    timeoutMs: 300000,
  });
  const ms = Date.now() - started;
  const out = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  writeFileSync(join(ctx.runDir, `${w.name}.log`), out);
  if (res.status === 0) return { name: w.name, ok: true, ms };
  return {
    name: w.name,
    ok: false,
    ms,
    error: res.error?.message ?? lastError(out),
  };
}

// ---------- Trigger: real webhook calls against a running n8n ----------

const sec = (s) => `whsec_${Buffer.from(s).toString('base64')}`;

function triggerWorkflow(
  id,
  name,
  typeVersion,
  parameters,
  credentials,
  staticData,
) {
  return {
    file: `${id}.json`,
    name,
    wf: {
      id,
      name: `e2e trigger: ${name}`,
      active: false,
      nodes: [
        {
          id: `${id}-t`,
          name: 'Resend Trigger',
          type: 'n8n-nodes-resend.resendTrigger',
          typeVersion,
          position: [0, 0],
          webhookId: `${id}-wh`,
          parameters,
          credentials,
        },
        {
          id: `${id}-n`,
          name: 'NoOp',
          type: 'n8n-nodes-base.noOp',
          typeVersion: 1,
          position: [220, 0],
          parameters: {},
        },
      ],
      connections: {
        'Resend Trigger': {
          main: [[{ node: 'NoOp', type: 'main', index: 0 }]],
        },
      },
      settings: { executionOrder: 'v1' },
      staticData: staticData ? { 'node:Resend Trigger': staticData } : null,
      pinData: {},
    },
  };
}

function triggerCases(ctx) {
  const signing = {
    resendWebhookSigningSecretApi: {
      id: SIGNING_CRED_ID,
      name: 'Resend e2e signing secret',
    },
  };
  const api = { resendApi: { id: CRED_ID, name: 'Resend e2e' } };
  const stored = sec(`stored-${ctx.runId}`);
  const p = (s) => `${ctx.prefix}-${s}`;
  const events = ['email.sent'];
  return [
    {
      workflow: triggerWorkflow(
        'e2eTrigA00000001',
        'v1 manual with signing secret credential',
        1,
        { path: p('a'), events },
        signing,
      ),
      path: p('a'),
      calls: [
        { what: 'valid signature', secret: ctx.signingSecret, expect: 200 },
        { what: 'wrong signature', secret: sec('wrong'), expect: 401 },
        {
          what: 'unsubscribed event is acknowledged',
          secret: ctx.signingSecret,
          type: 'email.bounced',
          expect: 200,
        },
      ],
    },
    {
      workflow: triggerWorkflow(
        'e2eTrigB00000001',
        'v1 api key only, registered earlier',
        1,
        { path: p('b'), events },
        api,
        {
          webhookId: 'wh_e2e_legacy',
          webhookSigningSecret: stored,
        },
      ),
      path: p('b'),
      calls: [
        { what: 'stored secret still verifies', secret: stored, expect: 200 },
        { what: 'wrong signature', secret: sec('wrong'), expect: 401 },
      ],
    },
    {
      workflow: triggerWorkflow(
        'e2eTrigC00000001',
        'v1 both credentials, registered earlier',
        1,
        { path: p('c'), events },
        { ...signing, ...api },
        {
          webhookId: 'wh_e2e_legacy_c',
          webhookSigningSecret: stored,
        },
      ),
      path: p('c'),
      calls: [
        {
          what: 'credential secret verifies',
          secret: ctx.signingSecret,
          expect: 200,
        },
        { what: 'stored secret verifies', secret: stored, expect: 200 },
      ],
    },
    {
      workflow: triggerWorkflow(
        'e2eTrigD00000001',
        'v1.1 manual',
        1.1,
        { webhookSetup: 'manual', path: p('d'), events },
        signing,
      ),
      path: p('d'),
      calls: [
        { what: 'valid signature', secret: ctx.signingSecret, expect: 200 },
      ],
    },
    {
      workflow: triggerWorkflow(
        'e2eTrigE00000001',
        'v1 with no secret anywhere',
        1,
        { path: p('e'), events },
        {},
      ),
      path: p('e'),
      calls: [
        {
          what: 'rejected as not configured',
          secret: ctx.signingSecret,
          expect: 401,
        },
      ],
    },
  ];
}

async function postSigned(url, secret, type = 'email.sent') {
  const body = JSON.stringify({
    type,
    created_at: new Date().toISOString(),
    data: { email_id: 'e2e' },
  });
  const id = `msg_${randomBytes(6).toString('hex')}`;
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = createHmac(
    'sha256',
    Buffer.from(secret.replace(/^whsec_/, ''), 'base64'),
  )
    .update(`${id}.${ts}.${body}`)
    .digest('base64');
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'svix-id': id,
      'svix-timestamp': ts,
      'svix-signature': `v1,${sig}`,
    },
    body,
  });
  return res.status;
}

// ---------- Send and Wait: real email, real approval link, real resume ----------

function sendAndWaitWorkflow(
  ctx,
  id,
  name,
  path,
  responseType,
  listenerPort,
  inputItems = 1,
) {
  const cred = { resendApi: { id: CRED_ID, name: 'Resend e2e' } };
  const wf = {
    file: `${id}.json`,
    name,
    wf: {
      id,
      name: `e2e send and wait: ${name}`,
      active: false,
      nodes: [
        {
          id: `${id}-w`,
          name: 'Webhook',
          type: 'n8n-nodes-base.webhook',
          typeVersion: 2,
          position: [0, 0],
          webhookId: `${id}-start`,
          parameters: {
            httpMethod: 'POST',
            path,
            responseMode: 'onReceived',
            options: {},
          },
        },
        {
          id: `${id}-s`,
          name: 'Send and Wait',
          type: 'n8n-nodes-resend.resend',
          typeVersion: 2,
          position: [220, 0],
          webhookId: `${id}-resume`,
          parameters: {
            authentication: 'apiKey',
            resource: 'email',
            operation: 'sendAndWait',
            sendFrom: ctx.env.from,
            sendTo: 'delivered@resend.dev',
            subject: `${ctx.prefix} ${name}`,
            message: 'Sent by the n8n-nodes-resend e2e tests.',
            responseType,
            options: {
              limitWaitTime: {
                values: {
                  limitType: 'afterTimeInterval',
                  resumeAmount: 10,
                  resumeUnit: 'minutes',
                },
              },
            },
          },
          credentials: cred,
        },
        {
          id: `${id}-r`,
          name: 'Report',
          type: 'n8n-nodes-base.httpRequest',
          typeVersion: 4.2,
          position: [440, 0],
          parameters: {
            method: 'POST',
            url: `http://localhost:${listenerPort}/${id}`,
            sendBody: true,
            specifyBody: 'json',
            jsonBody: '={{ JSON.stringify($json) }}',
            options: {},
          },
        },
      ],
      connections: {
        Webhook: {
          main: [[{ node: 'Send and Wait', type: 'main', index: 0 }]],
        },
        'Send and Wait': {
          main: [[{ node: 'Report', type: 'main', index: 0 }]],
        },
      },
      settings: { executionOrder: 'v1' },
      pinData: {},
    },
  };
  if (inputItems > 1) {
    wf.wf.nodes.push({
      id: `${id}-i`,
      name: 'Items',
      type: 'n8n-nodes-base.code',
      typeVersion: 2,
      position: [110, 160],
      parameters: {
        jsCode: `return Array.from({ length: ${inputItems} }, (_, i) => ({ json: { i } }));`,
      },
    });
    wf.wf.connections.Webhook = {
      main: [[{ node: 'Items', type: 'main', index: 0 }]],
    };
    wf.wf.connections.Items = {
      main: [[{ node: 'Send and Wait', type: 'main', index: 0 }]],
    };
  }
  return wf;
}

function startListener() {
  const received = new Map();
  const server = createHttpServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      try {
        received.set(req.url.slice(1), JSON.parse(body || '{}'));
      } catch {
        received.set(req.url.slice(1), { raw: body });
      }
      res.end('ok');
    });
  });
  return new Promise((res) => {
    server.listen(0, () =>
      res({ server, port: server.address().port, received }),
    );
  });
}

async function resendGet(ctx, path) {
  const r = await fetch(`https://api.resend.com${path}`, {
    headers: {
      Authorization: `Bearer ${ctx.env.apiKey}`,
      'User-Agent': 'n8n-nodes-resend-e2e',
    },
  });
  if (!r.ok) throw new Error(`GET ${path} -> ${r.status}`);
  return r.json();
}

async function resendRequest(ctx, method, path) {
  const r = await fetch(`https://api.resend.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${ctx.env.apiKey}`,
      'User-Agent': 'n8n-nodes-resend-e2e',
    },
  });
  return { ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) };
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// Resources each workflow creates carry the run prefix: in a name, email,
// key, endpoint or address. Workflows delete what they create, but one that
// fails part-way stops before its cleanup. This sweep runs after every run and
// removes whatever still carries this run's prefix, so failures don't pile up
// resources or hit the account's limits. It never touches anything else.
const SWEEP = [
  {
    list: '/emails',
    del: (id) => ['POST', `/emails/${id}/cancel`],
    match: (i) => i.last_event === 'scheduled',
  },
  { list: '/broadcasts', del: (id) => ['DELETE', `/broadcasts/${id}`] },
  { list: '/automations', del: (id) => ['DELETE', `/automations/${id}`] },
  { list: '/events', del: (id) => ['DELETE', `/events/${id}`] },
  { list: '/templates', del: (id) => ['DELETE', `/templates/${id}`] },
  { list: '/contacts', del: (id) => ['DELETE', `/contacts/${id}`] },
  { list: '/segments', del: (id) => ['DELETE', `/segments/${id}`] },
  { list: '/topics', del: (id) => ['DELETE', `/topics/${id}`] },
  {
    list: '/contact-properties',
    del: (id) => ['DELETE', `/contact-properties/${id}`],
  },
  { list: '/webhooks', del: (id) => ['DELETE', `/webhooks/${id}`] },
  { list: '/inboxes', del: (id) => ['DELETE', `/inboxes/${id}`] },
  { list: '/domains', del: (id) => ['DELETE', `/domains/${id}`] },
];

async function sweepLeftovers(ctx) {
  const marks = [ctx.prefix, ctx.prefix.replace(/-/g, '_')];
  const carriesPrefix = (item) =>
    ['name', 'email', 'key', 'endpoint', 'address', 'subject'].some(
      (field) =>
        typeof item[field] === 'string' &&
        marks.some((mark) => item[field].includes(mark)),
    );
  const removed = [];
  const failed = [];
  for (const kind of SWEEP) {
    let after;
    for (let page = 0; page < 20; page++) {
      const qs = `?limit=100${after ? `&after=${after}` : ''}`;
      const res = await resendRequest(ctx, 'GET', `${kind.list}${qs}`);
      await pause(300);
      if (!res.ok) {
        // Without the list, leftovers of this type can't be found. Report
        // it, so the run doesn't look cleaned up when it may not be.
        failed.push(`listing ${kind.list} (${res.status})`);
        break;
      }
      const items = res.body.data ?? [];
      for (const item of items) {
        if (!carriesPrefix(item) || (kind.match && !kind.match(item))) continue;
        const [method, path] = kind.del(item.id);
        const del = await resendRequest(ctx, method, path);
        await pause(300);
        (del.ok ? removed : failed).push(
          `${kind.list} ${item.id} (${del.status})`,
        );
      }
      if (!res.body.has_more || !items.length) break;
      after = items[items.length - 1].id;
    }
  }
  return { removed, failed };
}

async function findSentEmail(ctx, subject) {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    const list = await resendGet(ctx, '/emails?limit=50');
    const hit = (list.data ?? []).find((e) => e.subject === subject);
    if (hit) return resendGet(ctx, `/emails/${hit.id}`);
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error(`no sent email with subject "${subject}" within 90s`);
}

async function countSentEmails(ctx, subject) {
  const list = await resendGet(ctx, '/emails?limit=100');
  return (list.data ?? []).filter((e) => e.subject === subject).length;
}

async function waitFor(fn, ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return undefined;
}

const decodeHtml = (s) =>
  s
    .replace(/&amp;/g, '&')
    .replace(/&#x3D;/g, '=')
    .replace(/&#61;/g, '=');

async function runSendAndWaitCase(ctx, c, listener) {
  const start = await fetch(`http://localhost:${ctx.port}/webhook/${c.path}`, {
    method: 'POST',
  });
  if (start.status !== 200)
    throw new Error(`starting the workflow returned ${start.status}`);
  const email = await findSentEmail(
    ctx,
    c.workflow.wf.nodes[1].parameters.subject,
  );
  const links = [...(email.html ?? '').matchAll(/href="([^"]+)"/g)].map((m) =>
    decodeHtml(m[1]),
  );
  const resume = links.find((l) => l.includes(`localhost:${ctx.port}`));
  if (!resume)
    throw new Error(`no resume link in the email (links: ${links.join(', ')})`);
  if (c.responseType === 'approval') {
    if (!resume.includes('approved=true'))
      throw new Error(`first resume link is not the approve link: ${resume}`);
    if (c.scannerUserAgent) {
      // A likely link scanner gets a confirmation page and must not resume
      // the workflow. Posting that page's form records the response.
      const page = await fetch(resume, {
        headers: { 'user-agent': c.scannerUserAgent },
        redirect: 'manual',
      });
      const html = await page.text();
      if (page.status !== 200)
        throw new Error(`approve link (scanner) returned ${page.status}`);
      if (!/<form method="POST">/.test(html))
        throw new Error('a scanner got no confirmation form');
      await new Promise((r) => setTimeout(r, 3000));
      if (listener.received.get(c.workflow.wf.id))
        throw new Error('a GET from a link scanner resumed the workflow');
      const r = await fetch(resume, {
        method: 'POST',
        headers: { 'user-agent': c.scannerUserAgent },
        redirect: 'manual',
      });
      if (r.status !== 200) throw new Error(`confirming returned ${r.status}`);
    } else {
      const r = await fetch(resume, { redirect: 'manual' });
      if (r.status !== 200)
        throw new Error(`approve link returned ${r.status}`);
    }
  } else {
    const page = await fetch(resume);
    const html = await page.text();
    if (page.status !== 200)
      throw new Error(`form link returned ${page.status}`);
    // Submit like a browser: to the form's action, or to the page's own URL when there is none.
    const rawAction = html.match(/<form[^>]*\saction="([^"]*)"/i)?.[1];
    const action = rawAction
      ? new URL(decodeHtml(rawAction), resume).href
      : resume;
    const r = await fetch(action, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ response: 'looks good' }),
      redirect: 'manual',
    });
    if (r.status !== 200)
      throw new Error(
        `submitting the form to ${action} returned ${r.status}: ${(await r.text()).slice(0, 200)}`,
      );
  }
  const got = await waitFor(
    () => listener.received.get(c.workflow.wf.id),
    30000,
  );
  if (!got) throw new Error('the workflow did not resume within 30s');
  if (c.responseType === 'approval' && got?.data?.approved !== true)
    throw new Error(`resumed with ${JSON.stringify(got)}`);
  if (c.responseType === 'freeText' && got?.data?.text !== 'looks good')
    throw new Error(`resumed with ${JSON.stringify(got)}`);
  if (c.inputItems > 1) {
    await new Promise((r) => setTimeout(r, 5000));
    const sent = await countSentEmails(
      ctx,
      c.workflow.wf.nodes[1].parameters.subject,
    );
    if (sent !== 1)
      throw new Error(
        `${c.inputItems} input items sent ${sent} emails, expected 1`,
      );
  }
}

async function startN8n(ctx) {
  const logFile = join(ctx.runDir, 'n8n-server.log');
  const child = spawn(ctx.node, [ctx.n8n, 'start'], {
    env: n8nEnv(ctx.userFolder, ctx.port),
    stdio: ['ignore', openSync(logFile, 'a'), openSync(logFile, 'a')],
  });
  children.add(child);
  child.on('exit', () => children.delete(child));
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(`n8n exited early, see ${logFile}`);
    try {
      const r = await fetch(`http://localhost:${ctx.port}/healthz/readiness`);
      if (r.ok) return child;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  child.kill('SIGTERM');
  throw new Error(`n8n did not become ready, see ${logFile}`);
}

async function runServerTests(ctx, cases, sawCases, listener) {
  for (const w of [
    ...cases.map((c) => c.workflow),
    ...sawCases.map((c) => c.workflow),
  ]) {
    const res = n8nSync(ctx, ['publish:workflow', `--id=${w.wf.id}`]);
    if (res.status !== 0) {
      return [
        {
          name: `publish ${w.name}`,
          ok: false,
          error: `publish failed: ${lastError(res.stderr + res.stdout)}`,
        },
      ];
    }
  }
  const server = await startN8n(ctx);
  const results = [];
  try {
    await new Promise((r) => setTimeout(r, 3000));
    for (const c of cases) {
      const failures = [];
      for (const call of c.calls) {
        let status;
        try {
          status = await postSigned(
            `http://localhost:${ctx.port}/webhook/${c.path}`,
            call.secret,
            call.type,
          );
        } catch (e) {
          status = `error ${e.message}`;
        }
        if (status !== call.expect)
          failures.push(`${call.what}: expected ${call.expect}, got ${status}`);
      }
      results.push({
        name: `trigger: ${c.workflow.name}`,
        ok: failures.length === 0,
        error: failures.join('; ') || undefined,
      });
    }
    for (const c of sawCases) {
      try {
        await runSendAndWaitCase(ctx, c, listener);
        results.push({ name: `send and wait: ${c.workflow.name}`, ok: true });
      } catch (e) {
        results.push({
          name: `send and wait: ${c.workflow.name}`,
          ok: false,
          error: e.message,
        });
      }
    }
  } finally {
    server.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 2000));
  }
  return results;
}

// ---------- main ----------

async function main() {
  const env = loadEnv();
  acquireLock();
  const runId = `${new Date()
    .toISOString()
    .replace(/[-:T.Z]/g, '')
    .slice(0, 14)}${randomBytes(2).toString('hex')}`;
  const prefix = `n8n-e2e-${runId}`;
  const runDir = join(E2E, '.runs', runId);
  mkdirSync(runDir, { recursive: true });
  const node = nodeBin();
  const n8n = ensureN8n(node);
  if (!flag('--skip-build')) build();

  const userFolder = join(runDir, 'n8n');
  mkdirSync(userFolder, { recursive: true });
  installPackage(userFolder);

  const ctx = {
    env,
    node,
    n8n,
    runId,
    prefix,
    runDir,
    userFolder,
    port: await freePort(),
    signingSecret: sec(`cred-${runId}`),
  };
  const vars = {
    PREFIX: prefix,
    RUN: runId,
    FROM: env.from,
    DOMAIN: env.domain,
    TEST_DOMAIN: `${prefix}.${env.domain}`,
  };

  const workflows = loadWorkflows(vars);
  const wants = (name) => !only || only.some((o) => name.includes(o));
  const withServer = !flag('--no-trigger');
  const cases = withServer && wants('trigger') ? triggerCases(ctx) : [];
  const listener = await startListener();
  const sawCases =
    withServer && wants('send-and-wait')
      ? [
          {
            name: 'approval',
            responseType: 'approval',
            path: `${prefix}-saw-approval`,
          },
          {
            name: 'free text',
            responseType: 'freeText',
            path: `${prefix}-saw-free-text`,
          },
          {
            name: 'approval opened by a link scanner, then confirmed',
            responseType: 'approval',
            path: `${prefix}-saw-scanner`,
            scannerUserAgent:
              'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Teams/1.6',
          },
          {
            name: 'three input items, one email',
            responseType: 'approval',
            path: `${prefix}-saw-items`,
            inputItems: 3,
          },
        ].map((c, i) => ({
          ...c,
          workflow: sendAndWaitWorkflow(
            ctx,
            `e2eSendWait0000${i}`,
            c.name,
            c.path,
            c.responseType,
            listener.port,
            c.inputItems,
          ),
        }))
      : [];
  log(
    `run ${runId}: ${workflows.length} workflow(s), ${cases.length} trigger case(s), ${sawCases.length} send-and-wait case(s), n8n ${N8N_VERSION}`,
  );
  importAll(ctx, workflows, [
    ...cases.map((c) => c.workflow),
    ...sawCases.map((c) => c.workflow),
  ]);

  const results = [];
  for (const w of workflows) {
    log(`running ${w.name}...`);
    const r = runWorkflow(ctx, w);
    log(
      `${r.ok ? 'PASS' : 'FAIL'} ${w.name} (${(r.ms / 1000).toFixed(1)}s)${r.ok ? '' : `\n       ${r.error}`}`,
    );
    results.push(r);
  }
  if (cases.length || sawCases.length) {
    log('running trigger and send-and-wait cases against a live n8n...');
    for (const r of await runServerTests(ctx, cases, sawCases, listener)) {
      log(
        `${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.ok ? '' : `\n       ${r.error}`}`,
      );
      results.push(r);
    }
  }
  listener.server.close();

  const sweep = await sweepLeftovers(ctx).catch((e) => ({
    removed: [],
    failed: [`sweep: ${e.message}`],
  }));
  if (sweep.removed.length)
    log(
      `cleaned up ${sweep.removed.length} resource(s) a workflow left behind: ${sweep.removed.join(', ')}`,
    );
  if (sweep.failed.length)
    log(
      `could not clean up: ${sweep.failed.join(', ')}. Delete them by hand; they carry the prefix ${prefix}.`,
    );

  writeFileSync(
    join(runDir, 'report.json'),
    JSON.stringify({ runId, n8n: N8N_VERSION, results, sweep }, null, 2),
  );
  const failed = results.filter((r) => !r.ok);
  log(
    `${results.length - failed.length}/${results.length} passed. Logs: ${runDir}`,
  );
  if (!flag('--keep')) rmSync(userFolder, { recursive: true, force: true });
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error(`[e2e] ${e.message}`);
  process.exit(2);
});
