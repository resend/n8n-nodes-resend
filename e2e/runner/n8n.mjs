import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { N8N_MAIN } from '../wait-tracker-patch.mjs';
import { PRELOAD, ROOT } from './paths.mjs';

/**
 * Installing, configuring and starting the local n8n the cases run in.
 */

export const N8N_VERSION = process.env.E2E_N8N_VERSION ?? '2.50.8';

const log = (...parts) => console.error(`[e2e] ${parts.join(' ')}`);

/**
 * Variables n8n must not inherit: proxies (any case), Node's env proxy
 * switch, and any real Resend credentials in the caller's environment.
 */
const DROPPED =
  /^(https?_proxy|no_proxy|all_proxy|node_use_env_proxy|resend_api_key|resend_e2e_from)$/i;

/** `process.env` without the `DROPPED` variables. */
const safeEnv = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !DROPPED.test(key)),
  );

/**
 * The Node major n8n runs on: what n8n's Docker images ship, so what
 * community nodes run on in production.
 */
export const N8N_NODE_MAJOR = 26;

/** The Node 26 binary n8n runs on (`E2E_NODE_BIN`, else this Node). */
export function nodeBin() {
  const bin = process.env.E2E_NODE_BIN ?? process.execPath;
  const major = Number(
    spawnSync(bin, ['-p', 'process.versions.node.split(".")[0]'], {
      encoding: 'utf8',
    }).stdout?.trim(),
  );
  if (major !== N8N_NODE_MAJOR) {
    throw new Error(
      `the e2e suite runs n8n ${N8N_VERSION} on Node ${N8N_NODE_MAJOR} (found ${major || 'nothing'} at ${bin}). Set E2E_NODE_BIN to a Node ${N8N_NODE_MAJOR} binary. See e2e/README.md.`,
    );
  }
  return bin;
}

/**
 * The directory n8n is installed in (`E2E_N8N_DIR`, else the cache). The
 * default is per Node major: n8n's native modules are built for it.
 */
export const n8nDir = () =>
  process.env.E2E_N8N_DIR ??
  join(
    homedir(),
    '.cache',
    'n8n-nodes-resend-e2e',
    `n8n-${N8N_VERSION}-node${N8N_NODE_MAJOR}`,
  );

/**
 * The native modules whose install scripts n8n needs: sqlite3 (its
 * database), isolated-vm (its expression runtime) and msgpackr-extract.
 * pnpm runs no dependency's install script it isn't told to.
 */
const N8N_BUILDS = ['sqlite3', 'isolated-vm', 'msgpackr-extract'];

/**
 * The n8n entry point, installing n8n into the cache on first use, with
 * pnpm on `node`. The hoisted linker gives the flat `node_modules` n8n
 * expects. The other dependencies' install scripts are skipped without
 * failing the install (`strict-dep-builds=false`): n8n doesn't need them
 * here.
 */
export function ensureN8n(node) {
  const dir = n8nDir();
  const entry = join(dir, 'node_modules', 'n8n', 'bin', 'n8n');
  if (existsSync(entry)) return entry;
  log(
    `installing n8n ${N8N_VERSION} into ${dir} (one time, takes a few minutes)`,
  );
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'package.json'),
    '{"name":"n8n-nodes-resend-e2e-n8n","private":true}\n',
  );
  const res = spawnSync(
    'pnpm',
    [
      'add',
      `n8n@${N8N_VERSION}`,
      '--config.node-linker=hoisted',
      '--config.strict-dep-builds=false',
      ...N8N_BUILDS.map((name) => `--allow-build=${name}`),
      '--reporter=append-only',
      '--loglevel=error',
    ],
    {
      cwd: dir,
      stdio: ['ignore', 'inherit', 'inherit'],
      env: {
        ...safeEnv(),
        PATH: `${dirname(node)}${delimiter}${process.env.PATH}`,
      },
    },
  );
  if (res.status !== 0 || !existsSync(entry)) {
    throw new Error(
      `n8n install failed${res.error ? `: ${res.error.message}` : ''}`,
    );
  }
  return entry;
}

/** Builds the node into `dist/`. */
export function build() {
  log('building the node');
  const tsdown = join(ROOT, 'node_modules', '.bin', 'tsdown');
  const res = spawnSync(tsdown, [], {
    cwd: ROOT,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  if (res.status !== 0) throw new Error('build failed');
}

/** Installs the built package as a community node in `userFolder`. */
export function installPackage(userFolder) {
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

export function freePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolvePort(port));
    });
  });
}

const shellQuote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;

/**
 * Writes `<dir>/node`, a shim that runs Node 26 with the preload and the
 * fake's URL. n8n starts its JS task runner (Code nodes) as `node` from
 * `PATH` with an allowlisted environment that drops `NODE_OPTIONS` and
 * `E2E_FAKE_URL`, so the shim, first on `PATH`, is what puts the preload
 * there. POSIX only.
 */
function writeNodeShim(dir, node, fakeUrl) {
  mkdirSync(dir, { recursive: true });
  const shim = join(dir, 'node');
  writeFileSync(
    shim,
    [
      '#!/bin/sh',
      '# Written by e2e/runner/n8n.mjs: Node 26 with the e2e preload.',
      `E2E_FAKE_URL=${shellQuote(fakeUrl ?? '')}`,
      'export E2E_FAKE_URL',
      `exec ${shellQuote(node)} --import ${shellQuote(PRELOAD)} "$@"`,
      '',
    ].join('\n'),
  );
  chmodSync(shim, 0o755);
  return dir;
}

/**
 * n8n's environment. The preload goes in `NODE_OPTIONS` for n8n and any
 * child that keeps the environment, and `shimDir` (from `writeNodeShim`)
 * goes first on `PATH` for the task runner, which doesn't. Outbound
 * features n8n has switches for are off; whatever is left is blocked by
 * the preload.
 */
function n8nEnv(userFolder, port, { fakeUrl, shimDir } = {}) {
  const base = safeEnv();
  const path = base.PATH ?? base.Path ?? '';
  return {
    ...base,
    ...(shimDir ? { PATH: `${shimDir}${delimiter}${path}` } : {}),
    NODE_OPTIONS: `--import "${PRELOAD}"`,
    E2E_FAKE_URL: fakeUrl ?? '',
    N8N_USER_FOLDER: userFolder,
    N8N_PORT: String(port),
    N8N_HOST: 'localhost',
    N8N_LISTEN_ADDRESS: '127.0.0.1',
    N8N_WEBHOOK_URL: `http://localhost:${port}/`,
    N8N_SECURE_COOKIE: 'false',
    N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS: 'false',
    N8N_LOG_LEVEL: process.env.E2E_N8N_LOG_LEVEL ?? 'warn',
    N8N_BLOCK_ENV_ACCESS_IN_NODE: 'false',
    NODE_ENV: 'production',
    // Keep the run data of every execution: the runner reads it back.
    EXECUTIONS_DATA_SAVE_ON_SUCCESS: 'all',
    EXECUTIONS_DATA_SAVE_ON_ERROR: 'all',
    // Load the package from <userFolder>/.n8n/nodes.
    N8N_COMMUNITY_PACKAGES_ENABLED: 'true',
    N8N_COMMUNITY_PACKAGES_PREVENT_LOADING: 'false',
    // Outbound features: telemetry, version and news checks, templates,
    // the verified community package registry, license renewal, AI.
    N8N_DIAGNOSTICS_ENABLED: 'false',
    N8N_PERSONALIZATION_ENABLED: 'false',
    N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
    N8N_VERSION_NOTIFICATIONS_WHATS_NEW_ENABLED: 'false',
    N8N_HIRING_BANNER_ENABLED: 'false',
    N8N_DYNAMIC_BANNERS_ENABLED: 'false',
    N8N_TEMPLATES_ENABLED: 'false',
    N8N_VERIFIED_PACKAGES_ENABLED: 'false',
    N8N_LICENSE_AUTO_RENEW_ENABLED: 'false',
    N8N_AI_ENABLED: 'false',
    N8N_INSTANCE_AI_ENABLED: 'false',
    N8N_SKILL_SYNC_ENABLED: 'false',
    N8N_PYTHON_ENABLED: 'false',
    // Fetches the MCP server catalogue from api.n8n.io on start.
    N8N_DISABLED_MODULES: 'mcp-registry',
  };
}

/** The environment for `ctx` (`node`, `runDir`, `userFolder`, `port`, `fakeUrl`). */
const envFor = (ctx) =>
  n8nEnv(ctx.userFolder, ctx.port, {
    fakeUrl: ctx.fakeUrl,
    shimDir: writeNodeShim(join(ctx.runDir, 'bin'), ctx.node, ctx.fakeUrl),
  });

/**
 * How long one readiness request may take. A request that times out counts
 * as "not ready yet"; the deadline cuts it short if it comes sooner.
 */
const READINESS_REQUEST_MS = 5000;

/**
 * Starts `n8n start` and resolves with the child once n8n is ready. Its
 * output goes to `<runDir>/n8n-server.log`. `onSpawn(child)` sees the
 * child before readiness, so a caller can stop it on Ctrl+C.
 */
export async function startN8n(ctx, { onSpawn, timeoutMs = 180000 } = {}) {
  const logFile = join(ctx.runDir, 'n8n-server.log');
  const out = openSync(logFile, 'a');
  const child = spawn(ctx.node, [ctx.n8n, 'start'], {
    env: envFor(ctx),
    stdio: ['ignore', out, out],
  });
  onSpawn?.(child);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`n8n exited before it was ready, see ${logFile}`);
    }
    try {
      const r = await fetch(`http://127.0.0.1:${ctx.port}/healthz/readiness`, {
        signal: AbortSignal.timeout(
          Math.min(READINESS_REQUEST_MS, deadline - Date.now()),
        ),
      });
      if (r.ok) return child;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  child.kill('SIGKILL');
  throw new Error(`n8n did not become ready, see ${logFile}`);
}

/**
 * How long a call to n8n's REST API may take. n8n answers in milliseconds
 * (it publishes through an outbox, after answering), so only a hung n8n
 * runs into it.
 */
const REST_TIMEOUT_MS = 30000;

/** `promise`, or a rejection with `signal`'s reason once it aborts first. */
export function untilAborted(promise, signal) {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/**
 * A client for the running n8n's REST API, signed in as the instance owner
 * it sets up. Creating credentials and workflows and publishing them here
 * takes milliseconds; each `n8n import:*` or `publish:workflow` CLI call
 * boots n8n again and takes seconds.
 *
 * Each call gives up after `timeoutMs`, and once the `signal` it is given
 * (`{ signal }`, its last argument) aborts: then it rejects with the
 * signal's reason.
 */
export async function n8nRest(baseUrl, { timeoutMs = REST_TIMEOUT_MS } = {}) {
  let cookie = '';
  /** Fetches `path` under `baseUrl` and reads the body: `{ res, text }`. */
  const send = async (method, path, init, signal) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const res = await fetch(`${baseUrl}${path}`, {
        ...init,
        method,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      return { res, text: await res.text() };
    } catch (error) {
      if (timeout.aborted && !signal?.aborted) {
        throw new Error(
          `n8n ${method} ${path}: no answer within ${timeoutMs / 1000} s`,
        );
      }
      throw error;
    }
  };
  const call = async (method, path, body, { signal } = {}) => {
    const { res, text } = await send(
      method,
      `/rest${path}`,
      {
        headers: {
          'content-type': 'application/json',
          ...(cookie ? { cookie } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      signal,
    );
    if (!res.ok) {
      throw new Error(
        `n8n ${method} /rest${path} -> ${res.status}: ${text.slice(0, 500)}`,
      );
    }
    const setCookie = res.headers.getSetCookie?.() ?? [];
    const auth = setCookie.find((c) => c.startsWith('n8n-auth='));
    if (auth) cookie = auth.split(';')[0];
    return text ? JSON.parse(text).data : undefined;
  };
  await call('POST', '/owner/setup', {
    email: 'e2e-owner@example.invalid',
    firstName: 'E2E',
    lastName: 'Runner',
    password: 'E2e-runner-only-locally-1',
  });
  /**
   * A key for n8n's public API, made on first use and shared by every
   * case, so no one case's signal ends the call for it. A failed call is
   * made again the next time.
   */
  let apiKey;
  const publicApiKey = () => {
    apiKey ??= call('POST', '/api-keys', {
      label: 'e2e public API',
      scopes: ['workflow:update', 'credential:read'],
      expiresAt: null,
    }).then(
      (data) => data.rawApiKey,
      (error) => {
        apiKey = undefined;
        throw error;
      },
    );
    return apiKey;
  };
  return {
    createCredential: (credential, options) =>
      call('POST', '/credentials', credential, options),
    createWorkflow: (workflow, options) =>
      call('POST', '/workflows', workflow, options),
    activateWorkflow: (id, versionId, options) =>
      call('POST', `/workflows/${id}/activate`, { versionId }, options),
    deactivateWorkflow: (id, options) =>
      call('POST', `/workflows/${id}/deactivate`, {}, options),
    /**
     * Tests the stored credential `id` through n8n's public API
     * (`POST /api/v1/credentials/{id}/test`), which tests what n8n has
     * stored, an OAuth2 credential's tokens too. Resolves with n8n's
     * verdict, `{ status, message }`.
     */
    async testCredential(id, { signal } = {}) {
      const key = await untilAborted(publicApiKey(), signal);
      const path = `/api/v1/credentials/${id}/test`;
      const { res, text } = await send(
        'POST',
        path,
        { headers: { 'x-n8n-api-key': key } },
        signal,
      );
      if (!res.ok) {
        throw new Error(
          `n8n POST ${path} -> ${res.status}: ${text.slice(0, 500)}`,
        );
      }
      return JSON.parse(text);
    },
    /**
     * Saves `staticData` (what a trigger keeps between activations, such as
     * the Resend Trigger's webhook id and secret) on `workflow`, created
     * before: n8n's REST API drops it, its public API keeps it. Resolves
     * with the saved workflow (`{ id, versionId, … }`).
     */
    async saveStaticData(workflow, staticData, { signal } = {}) {
      const key = await untilAborted(publicApiKey(), signal);
      const { id, name, nodes, connections, settings } = workflow;
      const path = `/api/v1/workflows/${id}`;
      const { res, text } = await send(
        'PUT',
        path,
        {
          headers: {
            'content-type': 'application/json',
            'x-n8n-api-key': key,
          },
          body: JSON.stringify({
            name,
            nodes,
            connections,
            settings,
            staticData,
          }),
        },
        signal,
      );
      if (!res.ok) {
        throw new Error(
          `n8n PUT ${path} -> ${res.status}: ${text.slice(0, 500)}`,
        );
      }
      return JSON.parse(text);
    },
  };
}

/**
 * Whether the preload shortened the poll of n8n's WaitTracker (it reports
 * to the fake's `patches` as n8n loads the file, e2e/wait-tracker-patch.mjs):
 * `{ applied: true, pollMs }` or `{ applied: false, reason }`.
 */
export function waitTrackerStatus(patches) {
  const report = patches.find((p) => p.name === 'waitTracker');
  if (!report) {
    return {
      applied: false,
      reason:
        'n8n never loaded dist/wait-tracker.js, which the e2e preload patches (e2e/wait-tracker-patch.mjs)',
    };
  }
  return report.applied
    ? { applied: true, pollMs: report.pollMs }
    : { applied: false, reason: report.reason ?? 'no reason given' };
}

/**
 * Which n8n processes announced that they loaded the preload (the
 * preload's `POST /__fake/hello`): n8n itself and its JS task runner,
 * which runs Code nodes.
 */
export function preloadCoverage(hellos) {
  const scripts = hellos.map((h) => h.script ?? '');
  return {
    main: scripts.some((s) => N8N_MAIN.test(s)),
    taskRunner: scripts.some((s) =>
      /[\\/]task-runner[\\/]dist[\\/]start\.js$/.test(s),
    ),
  };
}
