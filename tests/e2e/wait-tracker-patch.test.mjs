import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFake } from '../../e2e/fake/engine.mjs';
import { listen } from '../../e2e/fake/server.mjs';
import {
  n8nDir,
  preloadCoverage,
  waitTrackerStatus,
} from '../../e2e/runner/n8n.mjs';
import { loadSpec } from '../../e2e/spec/load.mjs';
import {
  N8N_MAIN,
  PATCHED_N8N_VERSION,
  patchWaitTracker,
  WAIT_POLL_MS,
} from '../../e2e/wait-tracker-patch.mjs';

const { spec } = loadSpec();
const PRELOAD = resolve(import.meta.dirname, '../../e2e/preload.mjs');
/** `E2E_PRELOAD_NODE` runs the children on another Node (n8n's Node 24). */
const NODE = process.env.E2E_PRELOAD_NODE || process.execPath;

/** `WaitTracker.prototype.startTracking` as n8n 2.50.8 ships it. */
const START_TRACKING = `    startTracking() {
        this.mainTimer = setInterval(() => {
            void this.getWaitingExecutions();
            void this.resumeParentsOfFinishedSubExecutions();
        }, 60000);
        void this.getWaitingExecutions();
        void this.resumeParentsOfFinishedSubExecutions();
        this.logger.debug('Started tracking waiting executions');
    }`;

/**
 * A dist/wait-tracker.js shaped like n8n 2.50.8's, with `startTracking`
 * (or `method`) and another 60 s interval the patch must leave alone.
 */
const waitTrackerModule = (method = START_TRACKING) => `"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WaitTracker = void 0;
let WaitTracker = class WaitTracker {
    constructor(logger) {
        this.logger = logger;
    }
    getWaitingExecutions() { }
    resumeParentsOfFinishedSubExecutions() { }
${method}
    pruneLater() {
        this.pruneTimer = setInterval(() => { }, 60000);
    }
};
exports.WaitTracker = WaitTracker;
`;

/**
 * n8n's bin: loads the WaitTracker, records the delay of every interval
 * it sets, prints them and stays up 300 ms for the preload's report.
 */
const BIN = `const { WaitTracker } = require('../dist/wait-tracker.js');
const delays = [];
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms) => { delays.push(ms); return {}; };
const tracker = new WaitTracker({ debug() {} });
tracker.startTracking();
tracker.pruneLater();
globalThis.setInterval = realSetInterval;
setTimeout(() => process.stdout.write(JSON.stringify(delays) + '\\n'), 300);
`;

let server;
let root;
afterEach(async () => {
  await server?.close();
  server = undefined;
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

/** An n8n install of `version` in a temp dir: `{ bin, other }` scripts. */
function n8nLayout({ version, waitTracker = waitTrackerModule() }) {
  root = mkdtempSync(join(tmpdir(), 'e2e-wait-tracker-'));
  const pkg = join(root, 'node_modules', 'n8n');
  mkdirSync(join(pkg, 'dist'), { recursive: true });
  mkdirSync(join(pkg, 'bin'));
  writeFileSync(
    join(pkg, 'package.json'),
    JSON.stringify({ name: 'n8n', version }),
  );
  writeFileSync(join(pkg, 'dist', 'wait-tracker.js'), waitTracker);
  writeFileSync(join(pkg, 'bin', 'n8n'), BIN);
  // The same code, run as a script that isn't n8n's bin.
  const other = join(root, 'other.js');
  writeFileSync(
    other,
    BIN.replace(
      '../dist/wait-tracker.js',
      './node_modules/n8n/dist/wait-tracker.js',
    ),
  );
  return { bin: join(pkg, 'bin', 'n8n'), other };
}

/**
 * Runs `script` under the preload, after the `--import`s in `before`:
 * `{ delays, stderr }`.
 */
function runUnderPreload(script, { before = [] } = {}) {
  return new Promise((done, fail) => {
    const imports = before.flatMap((url) => ['--import', url]);
    const child = spawn(NODE, [...imports, '--import', PRELOAD, script], {
      env: { ...process.env, E2E_FAKE_URL: server.url },
      cwd: tmpdir(),
    });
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
      if (code !== 0) {
        fail(new Error(`child exited ${code}\n${stdout}\n${stderr}`));
        return;
      }
      done({ delays: JSON.parse(stdout.trim()), stderr });
    });
  });
}

/** `process.version` of the Node the children run on. */
function nodeVersion() {
  return new Promise((done, fail) => {
    const child = spawn(NODE, ['-p', 'process.version']);
    let out = '';
    child.stdout.on('data', (c) => {
      out += c;
    });
    child.on('error', fail);
    child.on('close', () => done(out.trim()));
  });
}

async function startFake() {
  const fake = createFake({ spec });
  server = await listen(fake);
  return fake;
}

describe('patchWaitTracker: the guard', () => {
  const source = waitTrackerModule();

  it("shortens n8n 2.50.8's startTracking interval and nothing else", () => {
    const result = patchWaitTracker(source, '2.50.8');
    expect(result).toEqual({
      applied: true,
      pollMs: WAIT_POLL_MS,
      source: expect.any(String),
    });
    expect(WAIT_POLL_MS).toBe(500);
    expect(PATCHED_N8N_VERSION).toBe('2.50.8');
    // The only change: that one 60000.
    expect(result.source).toBe(
      source.replace(
        `        }, 60000);
        void this.getWaitingExecutions();`,
        `        }, 500);
        void this.getWaitingExecutions();`,
      ),
    );
    expect(result.source).toContain(
      'this.pruneTimer = setInterval(() => { }, 60000);',
    );
  });

  it('refuses any other n8n version, leaving the source alone', () => {
    expect(patchWaitTracker(source, '2.51.0')).toEqual({
      applied: false,
      reason:
        'n8n is 2.51.0, and the e2e patch (e2e/wait-tracker-patch.mjs) is for n8n 2.50.8 only',
    });
    expect(patchWaitTracker(source, undefined)).toEqual({
      applied: false,
      reason:
        'n8n is of an unknown version, and the e2e patch (e2e/wait-tracker-patch.mjs) is for n8n 2.50.8 only',
    });
  });

  it('refuses a WaitTracker whose startTracking differs from 2.50.8', () => {
    const reason = (count) =>
      `n8n's dist/wait-tracker.js has ${count} startTracking() polling every 60 s as n8n 2.50.8 has it, so the e2e patch can't apply`;
    const changed = waitTrackerModule(START_TRACKING.replace('60000', '30000'));
    expect(patchWaitTracker(changed, '2.50.8')).toEqual({
      applied: false,
      reason: reason('no'),
    });
    expect(patchWaitTracker('module.exports = {};', '2.50.8')).toEqual({
      applied: false,
      reason: reason('no'),
    });
    const twice = waitTrackerModule(`${START_TRACKING}\n${START_TRACKING}`);
    expect(patchWaitTracker(twice, '2.50.8')).toEqual({
      applied: false,
      reason: reason(2),
    });
  });

  const installed = join(n8nDir(), 'node_modules', 'n8n');
  const installedFile = join(installed, 'dist', 'wait-tracker.js');
  const installedVersion = existsSync(installedFile)
    ? JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8')).version
    : undefined;
  it.skipIf(installedVersion !== PATCHED_N8N_VERSION)(
    'applies to the dist/wait-tracker.js of the n8n 2.50.8 the e2e suite installed',
    () => {
      const result = patchWaitTracker(
        readFileSync(installedFile, 'utf8'),
        installedVersion,
      );
      expect(result).toMatchObject({ applied: true, pollMs: 500 });
    },
  );
});

describe('the preload patches n8n as it loads dist/wait-tracker.js', () => {
  it("shortens n8n 2.50.8's poll in n8n's own process and reports it", async () => {
    const fake = await startFake();
    const { bin } = n8nLayout({ version: '2.50.8' });
    const { delays, stderr } = await runUnderPreload(bin);
    // startTracking's interval, then the other one, untouched.
    expect(delays).toEqual([500, 60000]);
    expect(stderr).toContain(
      "[e2e preload] n8n's WaitTracker polls every 500 ms (e2e patch for n8n 2.50.8)",
    );
    expect(fake.patches).toEqual([
      {
        pid: expect.any(Number),
        name: 'waitTracker',
        applied: true,
        pollMs: 500,
        reason: null,
      },
    ]);
  });

  it('leaves another n8n version as it is, and says why', async () => {
    const fake = await startFake();
    const { bin } = n8nLayout({ version: '2.51.0' });
    const { delays, stderr } = await runUnderPreload(bin);
    expect(delays).toEqual([60000, 60000]);
    const reason =
      'n8n is 2.51.0, and the e2e patch (e2e/wait-tracker-patch.mjs) is for n8n 2.50.8 only';
    expect(stderr).toContain(
      `[e2e preload] warning: n8n's WaitTracker still polls every 60 s: ${reason}`,
    );
    expect(fake.patches).toEqual([
      {
        pid: expect.any(Number),
        name: 'waitTracker',
        applied: false,
        pollMs: null,
        reason,
      },
    ]);
  });

  it('says so, and changes nothing, on a Node without module.registerHooks()', async () => {
    const fake = await startFake();
    const { bin } = n8nLayout({ version: '2.50.8' });
    const { delays, stderr } = await runUnderPreload(bin, {
      before: [
        `data:text/javascript,${encodeURIComponent("import m from 'node:module'; delete m.registerHooks;")}`,
      ],
    });
    expect(delays).toEqual([60000, 60000]);
    const reason = `Node ${await nodeVersion()} has no module.registerHooks(), which the e2e patch needs`;
    expect(stderr).toContain(
      `[e2e preload] warning: n8n's WaitTracker still polls every 60 s: ${reason}`,
    );
    expect(fake.patches).toEqual([
      {
        pid: expect.any(Number),
        name: 'waitTracker',
        applied: false,
        pollMs: null,
        reason,
      },
    ]);
  });

  it("touches no other process: a script that isn't n8n's bin", async () => {
    const fake = await startFake();
    const { other } = n8nLayout({ version: '2.50.8' });
    const { delays } = await runUnderPreload(other);
    expect(delays).toEqual([60000, 60000]);
    expect(fake.patches).toEqual([]);
  });
});

describe("N8N_MAIN: n8n's own process", () => {
  it("matches n8n's bin only, and preloadCoverage counts n8n by it", () => {
    const scripts = {
      '/a/node_modules/n8n/bin/n8n': true,
      'C:\\a\\node_modules\\n8n\\bin\\n8n': true,
      '/a/node_modules/@n8n/task-runner/dist/start.js': false,
      // A worker thread in n8n's process announces its own file.
      '/a/node_modules/n8n/dist/eventbus/message-event-bus-writer/message-event-bus-log-writer-worker.js': false,
      '/a/node_modules/n8n/bin/n8n.js': false,
      '/a/other.js': false,
    };
    for (const [script, main] of Object.entries(scripts)) {
      expect(N8N_MAIN.test(script), script).toBe(main);
      expect(preloadCoverage([{ pid: 1, script }]).main, script).toBe(main);
    }
  });
});

describe('waitTrackerStatus', () => {
  it("reads what n8n's process reported to the fake", () => {
    expect(
      waitTrackerStatus([
        { pid: 1, name: 'waitTracker', applied: true, pollMs: 500 },
      ]),
    ).toEqual({ applied: true, pollMs: 500 });
    expect(
      waitTrackerStatus([
        {
          pid: 1,
          name: 'waitTracker',
          applied: false,
          pollMs: null,
          reason: 'n8n is 2.51.0',
        },
      ]),
    ).toEqual({ applied: false, reason: 'n8n is 2.51.0' });
    expect(waitTrackerStatus([])).toEqual({
      applied: false,
      reason:
        'n8n never loaded dist/wait-tracker.js, which the e2e preload patches (e2e/wait-tracker-patch.mjs)',
    });
  });
});
