#!/usr/bin/env node
// End-to-end tests: the built node runs in a real, local n8n against a fake
// Resend API built from Resend's OpenAPI spec. Nothing goes to Resend, and
// after n8n's one-time install from npm a run needs no network.
// See e2e/README.md.
//
// pnpm test:e2e [--only a,b] [--rerun-failed] [--json] [--keep] [--skip-build]
//               [--concurrency N] [--chaos [--seed N] [--rounds N]]
import { randomBytes, randomInt } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { createFake } from './fake/engine.mjs';
import { listen } from './fake/server.mjs';
import { failingBlocked, summarizeBlocked } from './runner/blocked.mjs';
import {
  accountSetup,
  caseStatus,
  isKnownFailure,
  keyScopeOf,
  loadCases,
} from './runner/cases.mjs';
import {
  CHAOS_OUTPUT_TRANSFORMS,
  chaosCase,
  chaosSummary,
  chaosTally,
  chaosVerdict,
  DEFAULT_ROUNDS,
  planChaos,
} from './runner/chaos.mjs';
import {
  coverageSection,
  operationsOfSteps,
  operationsOfWorkflows,
  runCoverage,
  triggerVersionsOfWorkflows,
} from './runner/coverage.mjs';
import { readExecution, waitForPublished } from './runner/executions.mjs';
import {
  CASE_CALL_STEP,
  checkCase,
  checkFakeErrors,
  checkServerCase,
} from './runner/expect.mjs';
import {
  build,
  ensureN8n,
  freePort,
  installPackage,
  N8N_VERSION,
  n8nDir,
  n8nRest,
  nodeBin,
  preloadCoverage,
  ROOT,
  startN8n,
  waitTrackerStatus,
} from './runner/n8n.mjs';
import {
  latestVersion,
  loadNodeDescription,
} from './runner/node-description.mjs';
import {
  formatReport,
  runPassed,
  summaryLine,
  toJson,
  writeReport,
} from './runner/report.mjs';
import { createServerTest, failureOf } from './runner/server.mjs';
import {
  buildCaseWorkflow,
  buildDispatcher,
  caseCredential,
  DISPATCH_PATH,
  E2E_OAUTH_CLIENT_ID,
  refreshTokenOf,
  usesOAuth2,
} from './runner/workflow.mjs';
import { loadSpec } from './spec/load.mjs';

const E2E = join(ROOT, 'e2e');
const CASES_DIR = join(E2E, 'cases');
const RUNS_DIR = join(E2E, '.runs');
const DISPATCHER_ID = 'e2eDispatcher001';
const CASE_TIMEOUT_MS = 120000;
/**
 * A server case's `run(t)`: its own waits (publishing, executions) give up
 * after 10 s each, and the slowest case takes about 4 s.
 */
const SERVER_CASE_TIMEOUT_MS = 30000;

// ---------- arguments ----------

function parseArgs(argv) {
  const opts = {
    only: undefined,
    rerunFailed: false,
    json: false,
    keep: false,
    skipBuild: false,
    concurrency: availableParallelism(),
    chaos: false,
    seed: undefined,
    rounds: undefined,
  };
  const value = (i, name) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) {
      throw new Error(`${name} needs a value`);
    }
    return v;
  };
  const whole = (text, name, min) => {
    const n = Number(text);
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(n) || n < min) {
      throw new Error(`${name} must be a whole number from ${min}`);
    }
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case '--only':
        opts.only = value(i++, arg)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (opts.only.length === 0) {
          throw new Error('--only needs at least one filter');
        }
        break;
      case '--rerun-failed':
        opts.rerunFailed = true;
        break;
      case '--json':
        opts.json = true;
        break;
      case '--keep':
        opts.keep = true;
        break;
      case '--skip-build':
        opts.skipBuild = true;
        break;
      case '--concurrency': {
        const n = Number(value(i++, arg));
        if (!Number.isInteger(n) || n < 1) {
          throw new Error('--concurrency must be a positive integer');
        }
        opts.concurrency = n;
        break;
      }
      case '--chaos':
        opts.chaos = true;
        break;
      case '--seed':
        opts.seed = whole(value(i++, arg), arg, 0);
        break;
      case '--rounds':
        opts.rounds = whole(value(i++, arg), arg, 1);
        break;
      default:
        throw new Error(`unknown option ${arg}`);
    }
  }
  if (!opts.chaos) {
    for (const [name, set] of [
      ['--seed', opts.seed],
      ['--rounds', opts.rounds],
    ]) {
      if (set !== undefined) throw new Error(`${name} needs --chaos`);
    }
  } else {
    if (opts.rerunFailed) {
      throw new Error(
        '--rerun-failed reruns a normal run; a chaos finding prints the command that reruns it',
      );
    }
    // The seed is printed, so any finding can be rerun exactly.
    opts.seed ??= randomInt(1_000_000);
    opts.rounds ??= DEFAULT_ROUNDS;
  }
  return opts;
}

// ---------- helpers ----------

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

function newRunId() {
  const stamp = new Date()
    .toISOString()
    .replace(/[-:T.Z]/g, '')
    .slice(0, 14);
  return `${stamp}${randomBytes(2).toString('hex')}`;
}

/**
 * Case files to rerun from the newest earlier report of a normal run (a
 * chaos run's case runs pass or fail by another verdict).
 */
function failedFromLastRun() {
  if (!existsSync(RUNS_DIR)) throw new Error('no earlier run to rerun');
  const runs = readdirSync(RUNS_DIR)
    .filter((d) => existsSync(join(RUNS_DIR, d, 'report.json')))
    .sort()
    .reverse();
  let report;
  for (const run of runs) {
    let read;
    try {
      read = JSON.parse(
        readFileSync(join(RUNS_DIR, run, 'report.json'), 'utf8'),
      );
    } catch {
      continue;
    }
    if (!read.chaos) {
      report = read;
      break;
    }
  }
  if (!report) throw new Error('no earlier report.json to rerun');
  return report.cases
    .filter((c) => !['passed', 'known-issue'].includes(c.status))
    .map((c) => c.file);
}

/** At most `limit` of `fn(item)` at a time, in order. */
async function pool(items, limit, fn) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      await fn(item);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
}

/** Step results trimmed for the report. */
const stepsForReport = (execution) =>
  Object.fromEntries(
    Object.entries(execution?.steps ?? {}).map(([name, s]) => [
      name,
      { items: s.items.slice(0, 3), itemCount: s.items.length, error: s.error },
    ]),
  );

/**
 * The case's result skeleton and, unless it can't run, its fake account
 * and keys: `{ result, runnable? }`. `chaos` (`{ round, seed, mode }`, a
 * chaos run's) puts the account in that chaos mode, its generator seeded
 * by the round's seed and the case's name.
 */
function prepareCase(fake, entry, ci, chaos) {
  const result = {
    file: entry.file,
    name: entry.case?.name ?? entry.file,
    status: 'not-run',
    ms: 0,
    failures: [],
    requests: [],
  };
  if (chaos) {
    Object.assign(result, {
      round: chaos.round,
      seed: chaos.seed,
      mode: chaos.mode,
      findings: [],
      exempted: [],
    });
  } else {
    const known = entry.case?.knownIssue;
    if (known) {
      result.knownIssue = known.issue;
      result.knownIssueMatch = String(known.match);
    }
  }
  const caseError = (message) => {
    result.status = 'case-error';
    result.failures.push({ kind: 'case-error', message });
    return { result };
  };
  if (entry.error) return caseError(entry.error);
  const c = entry.case;
  let account;
  try {
    account = fake.createAccount(accountSetup(c), {
      name: c.name,
      chaos: chaos && { seed: chaos.seed, mode: chaos.mode },
    });
  } catch (error) {
    return caseError(`the fake rejected the case setup: ${error.message}`);
  }
  const newKey = (role) =>
    `re_e2e_${ci}_${role}_${randomBytes(6).toString('hex')}`;
  if (c.kind !== 'server') result.ran = operationsOfSteps(c.steps);
  if (c.kind === 'server') {
    // One key for the node (the n8n credentials the case makes) and one
    // for the case's own calls (`t.call`), which the checks tell apart.
    const nodeKey = newKey('node');
    const callKey = newKey('case');
    fake.registerKey(nodeKey, { account });
    fake.registerKey(callKey, { account, step: CASE_CALL_STEP });
    return {
      result,
      runnable: {
        ci,
        c,
        result,
        account,
        server: true,
        nodeKey,
        callKey,
        slug: `e2e-c${ci}`,
        // 12 characters: ServerTest adds `w001` and so on (n8n ids are 16).
        workflowIdBase: `e2eS${String(ci).padStart(8, '0')}`,
      },
    };
  }
  // An `oAuth2` case's keys are OAuth access tokens, one per step so the
  // fake can tell the steps apart, all from the case's one connection:
  // each step's n8n credential holds its token and `refreshTokenOf` it,
  // issued to the client the credential names. An API key has the scope
  // of its step's `keyPermission`.
  const oauth = usesOAuth2(c);
  const keys = new Map();
  c.steps.forEach((step, si) => {
    const key = newKey(si);
    fake.registerKey(key, {
      account,
      step: step.name,
      ...(oauth
        ? {
            kind: 'oauth',
            refreshToken: refreshTokenOf(key),
            clientId: E2E_OAUTH_CLIENT_ID,
          }
        : { scope: keyScopeOf(step) }),
    });
    keys.set(step.name, key);
  });
  return {
    result,
    runnable: {
      ci,
      // A chaos run's steps stop on error, so the verdict gets each
      // error's class (runner/chaos.mjs).
      c: chaos ? chaosCase(c) : c,
      result,
      account,
      keys,
      workflowId: `e2eCase${String(ci).padStart(9, '0')}`,
      chaos,
    },
  };
}

// ---------- main ----------

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const out = opts.json ? process.stderr : process.stdout;
  const log = (...parts) => out.write(`[e2e] ${parts.join(' ')}\n`);
  // A case's own async code (an expectation, a matcher) that rejects
  // unobserved must not kill the runner before it writes the report: the
  // run goes on, and the rejection fails it.
  const unhandled = [];
  process.on('unhandledRejection', (reason) => {
    const message = String(reason?.stack ?? reason);
    unhandled.push(message.split('\n')[0]);
    log(`unhandled rejection: ${message}`);
  });

  const startedAt = new Date();
  const runId = newRunId();
  const runDir = join(RUNS_DIR, runId);

  const node = nodeBin();
  const n8n = ensureN8n(node);
  if (!opts.skipBuild) build();
  const description = loadNodeDescription();
  const nodeLatest = latestVersion(description);

  let only = opts.only;
  let rerunFiles;
  if (opts.rerunFailed) {
    rerunFiles = failedFromLastRun();
    if (rerunFiles.length === 0) {
      log('the last run had no failed cases; nothing to rerun');
      return 0;
    }
    only = rerunFiles;
  }
  let loaded = await loadCases(CASES_DIR, { only, description });
  if (rerunFiles) loaded = loaded.filter((l) => rerunFiles.includes(l.file));
  if (loaded.length === 0) {
    throw new Error(`no cases match ${only ? only.join(', ') : 'anything'}`);
  }
  // A chaos run runs each workflow case once per round, each round in its
  // own chaos mode (runner/chaos.mjs).
  const plan = opts.chaos
    ? planChaos(loaded, { seed: opts.seed, rounds: opts.rounds })
    : undefined;
  if (plan && plan.runs.length + plan.broken.length === 0) {
    throw new Error(
      `no workflow cases match ${only ? only.join(', ') : 'anything'}; chaos mode skips server cases`,
    );
  }

  mkdirSync(runDir, { recursive: true });
  const fake = createFake();
  const server = await listen(fake);

  // One account per case (per case and round in a chaos run), one key per
  // step.
  const results = [];
  const runnable = [];
  const prepare = (entry, ci, chaos) => {
    const prepared = prepareCase(fake, entry, ci, chaos);
    results.push(prepared.result);
    if (prepared.runnable) runnable.push(prepared.runnable);
  };
  if (plan) {
    let ci = 0;
    for (const entry of plan.broken) prepare(entry, ci++);
    for (const run of plan.runs) prepare(run.entry, ci++, run);
  } else {
    for (const [ci, entry] of loaded.entries()) prepare(entry, ci);
  }

  log(
    `run ${runId}: ${loaded.length} case(s), n8n ${N8N_VERSION}, concurrency ${opts.concurrency}`,
  );
  if (plan) {
    log(
      `chaos seed ${opts.seed}, ${plan.rounds.length} round(s): ${plan.rounds.map((r) => `${r.mode} (seed ${r.seed})`).join(', ')}; ${plan.runs.length} case run(s)`,
    );
    if (plan.skipped.length) {
      log(
        `chaos mode skips ${plan.skipped.length} server case(s): they have no steps to judge`,
      );
    }
  }

  const userFolder = join(runDir, 'n8n');
  const run = {
    aborted: false,
    reason: undefined,
    stopping: false,
    child: undefined,
    controller: new AbortController(),
    /** Resolves when n8n has exited; `markExited` resolves it. */
    exited: undefined,
    markExited: undefined,
    /**
     * After a failed call to n8n: whether that was n8n going away. A
     * refused connection can come before the child's `exit` event.
     */
    async gone() {
      if (!run.aborted) await Promise.race([run.exited, pause(1000)]);
      return run.aborted;
    },
  };
  run.exited = new Promise((resolve) => {
    run.markExited = resolve;
  });
  const killN8n = (signal) => {
    const { child } = run;
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill(signal);
    }
  };
  const abort = (reason) => {
    if (run.aborted) return;
    run.aborted = true;
    run.reason = reason;
    log(`stopping: ${reason}`);
    run.controller.abort(new Error(reason));
    killN8n('SIGTERM');
  };
  const onSignal = (signal) => () => {
    if (run.aborted) {
      killN8n('SIGKILL');
      process.exit(1);
    }
    abort(`interrupted (${signal})`);
  };
  process.on('SIGINT', onSignal('SIGINT'));
  process.on('SIGTERM', onSignal('SIGTERM'));
  process.on('exit', () => killN8n('SIGKILL'));

  let runError;
  try {
    if (runnable.length > 0) {
      await runCases({
        opts,
        run,
        abort,
        log,
        fake,
        server,
        runnable,
        userFolder,
        node,
        n8n,
        runDir,
        nodeLatest,
      });
    }
  } catch (error) {
    // Keep the error's own detail (such as the n8n-server.log hint) when
    // it says more than the abort reason.
    runError =
      run.aborted && error.message !== run.reason
        ? `${run.reason}: ${error.message}`
        : (run.reason ?? error.message);
    if (!run.aborted) log(`error: ${error.message}`);
  } finally {
    run.stopping = true;
    // Webhook deliveries still under way go to n8n: let them end first.
    await Promise.race([fake.whenDelivered(), pause(10000)]);
    await stopN8n(run);
    // Let blocked-request reports still in flight reach the fake.
    await pause(200);
    await server.close().catch(() => {});
  }

  for (const result of results) {
    if (result.status === 'not-run' && (run.reason || runError)) {
      result.reason = runError ?? run.reason;
    }
  }
  const blocked = summarizeBlocked(fake.blocked, {
    strict: process.env.E2E_STRICT_HOSTS === '1',
  });
  const count = (status) => results.filter((r) => r.status === status).length;
  const summary = plan
    ? chaosSummary(results, {
        skipped: plan.skipped,
        blocked: failingBlocked(blocked),
        fakeViolations: fake.violations.length,
      })
    : {
        passed: count('passed'),
        failed: count('failed'),
        knownIssue: count('known-issue'),
        fixedKnownIssue: count('fixed-known-issue'),
        caseError: count('case-error'),
        notRun: count('not-run'),
        blocked: failingBlocked(blocked),
        fakeViolations: fake.violations.length,
      };
  const report = {
    runId,
    n8n: N8N_VERSION,
    startedAt: startedAt.toISOString(),
    durationMs: Date.now() - startedAt.getTime(),
    readExecutionVia: 'sqlite',
    summary,
    cases: results,
    blockedHosts: blocked,
    preload: {
      ...preloadCoverage(fake.hellos),
      waitTracker: waitTrackerStatus(fake.patches),
      processes: fake.hellos,
    },
    fakeViolations: fake.violations,
  };
  if (plan) {
    report.chaos = {
      seed: opts.seed,
      rounds: opts.rounds,
      modes: plan.rounds,
      findings: results.flatMap((r) => r.findings ?? []),
      exempted: results.flatMap((r) => r.exempted ?? []),
      skipped: plan.skipped,
      transforms: Object.keys(CHAOS_OUTPUT_TRANSFORMS),
    };
  } else {
    // `--only` and `--rerun-failed` leave most operations unrun.
    Object.assign(
      report,
      runCoverage({
        description,
        version: nodeLatest,
        specOperations: loadSpec().operations,
        results,
        narrowed: Boolean(only),
      }),
    );
  }
  const stopped = runError ?? run.reason;
  if (stopped) report.error = stopped;
  if (unhandled.length) report.unhandledRejections = [...unhandled];
  writeReport(runDir, report);
  if (!opts.keep) rmSync(userFolder, { recursive: true, force: true });

  const passed = runPassed(report);
  if (opts.json) {
    process.stdout.write(`${toJson(report)}\n`);
  } else if (
    !passed ||
    results.some((r) => r.status !== 'passed') ||
    report.chaos?.findings.length
  ) {
    out.write(`\n${formatReport(report, { caseList: false })}\n`);
  } else if (report.coverage) {
    const block = coverageSection(report.coverage, {
      partial: report.partial,
    });
    out.write(`\n${block.join('\n')}\n`);
  }
  log(summaryLine(report));
  log(`report: ${join(runDir, 'report.md')}`);
  return passed ? 0 : 1;
}

async function stopN8n(run) {
  const { child } = run;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((r) => child.once('exit', r));
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 10000);
  await exited;
  clearTimeout(timer);
}

async function runCases(ctx) {
  const { opts, run, abort, log, server, runnable, userFolder, runDir } = ctx;
  // Workflow cases get their workflow made and published up front; server
  // cases make their own as they run.
  const workflowCases = runnable.filter((entry) => !entry.server);
  const serverCases = runnable.filter((entry) => entry.server);
  if (run.aborted) throw new Error(run.reason);
  installPackage(userFolder);
  const port = await freePort();
  const n8nCtx = {
    node: ctx.node,
    n8n: ctx.n8n,
    runDir,
    userFolder,
    port,
    fakeUrl: server.url,
  };
  const base = `http://127.0.0.1:${port}`;
  const t0 = Date.now();
  await startN8n(n8nCtx, {
    onSpawn: (child) => {
      run.child = child;
      child.on('exit', (code, signal) => {
        run.markExited();
        if (!run.stopping)
          abort(`n8n exited unexpectedly (${signal ?? `code ${code}`})`);
      });
      const killAfter = Number(process.env.E2E_TEST_KILL_N8N_AFTER_MS);
      if (killAfter > 0) {
        // Test hook: n8n crashes this long after it was started.
        setTimeout(() => child.kill('SIGKILL'), killAfter).unref();
      }
    },
  });
  if (run.aborted) throw new Error(run.reason);
  log(`n8n ready in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

  // Credentials, workflows and publishing through n8n's REST API.
  const t1 = Date.now();
  let rest;
  try {
    rest = await n8nRest(base);
    const dispatcher = await rest.createWorkflow(
      buildDispatcher({ id: DISPATCHER_ID }),
    );
    await rest.activateWorkflow(dispatcher.id, dispatcher.versionId);
  } catch (error) {
    if (await run.gone()) throw new Error(run.reason);
    throw error;
  }
  const ready = [];
  await pool(workflowCases, 8, async (entry) => {
    if (run.aborted) return;
    const { c, ci, result } = entry;
    try {
      const names = c.steps.map((step, si) => `e2e ${ci}.${si} ${step.name}`);
      // An OAuth2 credential goes in connected, with its tokens: n8n's
      // internal REST API keeps `oauthTokenData` on create (it drops it on
      // update only), so the one long-lived n8n needs no restart and no
      // `n8n import:credentials`, which boots n8n again for seconds.
      const credentials = await Promise.all(
        c.steps.map((step, si) =>
          rest.createCredential(
            caseCredential(c, {
              name: names[si],
              key: entry.keys.get(step.name),
            }),
          ),
        ),
      );
      // The workflow refers to each credential by its id and its real name.
      const credentialRefs = new Map(
        c.steps.map((step, si) => [
          step.name,
          { id: credentials[si].id, name: names[si] },
        ]),
      );
      const workflow = buildCaseWorkflow(c, {
        id: entry.workflowId,
        credentialIdFor: (name) => credentialRefs.get(name),
        latestVersion: ctx.nodeLatest,
      });
      const created = await rest.createWorkflow(workflow);
      await rest.activateWorkflow(created.id, created.versionId);
      ready.push(entry);
    } catch (error) {
      if (await run.gone()) return;
      result.status = 'case-error';
      result.failures.push({
        kind: 'case-error',
        message: `n8n rejected the case workflow: ${error.message}`,
      });
    }
  });
  if (run.aborted) throw new Error(run.reason);
  ready.sort((a, b) => a.ci - b.ci);
  const unpublished = new Set(
    await waitForPublished({
      userFolder: ctx.userFolder,
      workflowIds: ready.map((entry) => entry.workflowId),
      signal: run.controller.signal,
    }),
  );
  if (run.aborted) throw new Error(run.reason);
  for (const entry of ready) {
    if (!unpublished.has(entry.workflowId)) continue;
    entry.result.status = 'case-error';
    entry.result.failures.push({
      kind: 'case-error',
      message: 'n8n did not publish the case workflow within 20 s',
    });
  }
  const published = ready.filter((e) => !unpublished.has(e.workflowId));
  log(
    `published ${published.length} case workflow(s) in ${((Date.now() - t1) / 1000).toFixed(1)} s`,
  );
  const runnableNow = await checkPreload(ctx, published);
  const waitTracker = await checkWaitTracker(ctx);

  const n8n = { rest, url: `http://localhost:${port}`, waitTracker };
  const toRun = [...runnableNow, ...serverCases].sort((a, b) => a.ci - b.ci);
  await pool(toRun, opts.concurrency, async (entry) => {
    if (run.aborted) return;
    if (entry.server) await runServerOne(ctx, n8n, entry);
    else await runOne(ctx, base, entry);
  });
  if (run.aborted) throw new Error(run.reason);
}

/**
 * Every n8n process that can make requests must have loaded the preload,
 * which says so with `POST /__fake/hello`. n8n itself must have; without
 * it nothing runs. Cases with Code nodes (`input`) run only once the task
 * runner has too. Returns the cases that may run.
 */
async function checkPreload(ctx, ready) {
  const { fake, run, log } = ctx;
  const waitFor = async (key, ms) => {
    const deadline = Date.now() + ms;
    while (!preloadCoverage(fake.hellos)[key] && Date.now() < deadline) {
      if (run.aborted) throw new Error(run.reason);
      await pause(100);
    }
    return preloadCoverage(fake.hellos)[key];
  };
  if (!(await waitFor('main', 2000))) {
    throw new Error(
      'n8n did not announce the e2e preload (no POST /__fake/hello), so its requests are not contained; no case ran',
    );
  }
  const withCode = ready.filter((e) => e.c.steps.some((s) => s.input));
  if (withCode.length === 0 || (await waitFor('taskRunner', 15000))) {
    return ready;
  }
  const message =
    "n8n's task runner (Code nodes) did not announce the e2e preload within 15 s, so cases with `input` steps did not run: their Code nodes could reach the network";
  log(message);
  for (const entry of withCode) {
    entry.result.status = 'case-error';
    entry.result.failures.push({ kind: 'case-error', message });
  }
  return ready.filter((e) => !withCode.includes(e));
}

/**
 * Whether the preload shortened the 60 s poll of n8n's WaitTracker
 * (e2e/wait-tracker-patch.mjs), as `waitTrackerStatus` says. n8n loads the
 * file as it starts, so the preload's report is in, or comes within 2 s.
 * Without the patch the run goes on, and a server case that needs short
 * waits errors (`t.waitPollMs()`).
 */
async function checkWaitTracker(ctx) {
  const { fake, run, log } = ctx;
  const deadline = Date.now() + 2000;
  while (
    !fake.patches.some((p) => p.name === 'waitTracker') &&
    Date.now() < deadline
  ) {
    if (run.aborted) throw new Error(run.reason);
    await pause(100);
  }
  const status = waitTrackerStatus(fake.patches);
  if (!status.applied) {
    log(
      `warning: n8n's WaitTracker still polls every 60 s (${status.reason}); a server case that needs a short wait (t.waitPollMs()) will error`,
    );
  }
  return status;
}

async function runOne(ctx, base, entry) {
  const { run, fake, log, userFolder } = ctx;
  const { c, result, account, workflowId } = entry;
  const started = Date.now();
  const blockedFrom = fake.blocked.length;
  let dispatched;
  try {
    const res = await fetch(`${base}/webhook/${DISPATCH_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workflowId }),
      signal: AbortSignal.any([
        run.controller.signal,
        AbortSignal.timeout(CASE_TIMEOUT_MS),
      ]),
    });
    dispatched = `${res.status} ${(await res.text()).slice(0, 300)}`;
  } catch (error) {
    if (await run.gone()) return;
    dispatched = `failed: ${error.message}`;
  }
  let execution;
  try {
    execution = await readExecution({
      userFolder,
      n8nDir: n8nDir(),
      workflowId,
      timeoutMs: 10000,
      signal: run.controller.signal,
    });
  } catch (error) {
    if (run.aborted) return;
    dispatched += `; reading the execution failed: ${error.message}`;
  }
  if (run.aborted) return;
  // The account as its clock has it, and the webhook deliveries the case
  // set off done, before the checks read it.
  fake.settle(account);
  await fake.whenDelivered(account);
  result.ms = Date.now() - started;
  const records = fake.records.filter((r) => r.accountId === account.id);
  result.requests = records;
  if (!execution) {
    result.status = 'case-error';
    result.failures.push(
      {
        kind: 'case-error',
        message: `no finished execution of ${workflowId} (dispatcher: ${dispatched})`,
      },
      ...checkFakeErrors(account),
    );
  } else if (entry.chaos) {
    result.executionId = execution.id;
    await judgeChaos(entry, execution, records);
  } else {
    result.executionId = execution.id;
    result.failures = await checkCase(c, {
      execution,
      records,
      blocked: fake.blocked.slice(blockedFrom),
      account,
    });
    result.status = caseStatus(c, result.failures);
    for (const failure of result.failures) {
      if (isKnownFailure(c, failure)) failure.known = true;
    }
    if (result.status !== 'passed') result.steps = stepsForReport(execution);
  }
  logResult(log, result);
}

/**
 * A chaos run's verdict on a case run (runner/chaos.mjs), not its
 * `expect`: `failed` with a finding `CHAOS_OUTPUT_TRANSFORMS` doesn't
 * cover; the step errors it let pass go in `exempted`. An error inside the
 * fake makes it a case error, since a broken fake proves nothing. Only
 * case runs with findings keep their requests in the report: a chaos run
 * makes three times a full run's.
 */
async function judgeChaos(entry, execution, records) {
  const { c, result, account, chaos } = entry;
  result.bent = chaosTally(records);
  result.failures = checkFakeErrors(account);
  if (result.failures.length === 0) {
    const verdict = await chaosVerdict(c, {
      execution,
      records,
      file: result.file,
      round: chaos.round,
      seed: chaos.seed,
      mode: chaos.mode,
    });
    result.findings = verdict.findings;
    result.exempted = verdict.exempted;
  }
  result.status = result.failures.length
    ? 'case-error'
    : result.findings.some((f) => !f.covered)
      ? 'failed'
      : 'passed';
  if (result.status !== 'passed') result.steps = stepsForReport(execution);
  if (result.status === 'passed' && result.findings.length === 0) {
    result.requests = undefined;
  }
}

const logResult = (log, result) => {
  const mark =
    result.status === 'passed' ? 'PASS' : result.status.toUpperCase();
  const round = result.mode ? ` [${result.mode}, seed ${result.seed}]` : '';
  log(`${mark} ${result.file}${round} (${(result.ms / 1000).toFixed(1)} s)`);
  for (const finding of result.findings ?? []) {
    if (finding.covered) continue;
    log(`  ${finding.kind} at step "${finding.step}": ${finding.detail}`);
  }
};

/**
 * A server case: its `run(t)` drives n8n through a ServerTest
 * (runner/server.mjs); then, with the account settled and its webhook
 * deliveries done, the runner checks `expect` and what the fake saw.
 * `n8n` is `{ rest, url, waitTracker }`: the REST client, n8n's webhook
 * base URL, and whether its WaitTracker polls fast (`checkWaitTracker`).
 */
async function runServerOne(ctx, n8n, entry) {
  const { run, fake, log, userFolder } = ctx;
  const { c, result, account } = entry;
  const started = Date.now();
  const blockedFrom = fake.blocked.length;
  const { test, finish, registered } = createServerTest({
    fake,
    account,
    n8nUrl: n8n.url,
    rest: n8n.rest,
    userFolder,
    n8nDir: n8nDir(),
    nodeKey: entry.nodeKey,
    callKey: entry.callKey,
    slug: entry.slug,
    caseName: c.name,
    workflowIdBase: entry.workflowIdBase,
    signal: run.controller.signal,
    waitTracker: n8n.waitTracker,
  });
  const failures = [];
  const timedOut = Symbol('timed out');
  const aborted = Symbol('aborted');
  let timer;
  let onAbort;
  const abortPromise = new Promise((resolve) => {
    if (run.controller.signal.aborted) {
      resolve(aborted);
      return;
    }
    onAbort = () => resolve(aborted);
    run.controller.signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    const outcome = await Promise.race([
      c.run(test),
      abortPromise,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(timedOut), SERVER_CASE_TIMEOUT_MS);
      }),
    ]);
    if (outcome === aborted || run.aborted) return;
    if (outcome === timedOut) {
      failures.push({
        kind: 'case-error',
        message: `run() did not finish within ${SERVER_CASE_TIMEOUT_MS / 1000} s`,
      });
    }
  } catch (error) {
    const failure = failureOf(error);
    // A broken call to n8n can be n8n going away: then the run reports it.
    if (failure.kind === 'case-error' && (await run.gone())) return;
    if (run.aborted) return;
    failures.push(failure);
  } finally {
    clearTimeout(timer);
    if (onAbort) {
      run.controller.signal.removeEventListener('abort', onAbort);
    }
  }
  failures.push(...(await finish()));
  result.ran = operationsOfWorkflows(registered);
  result.ranTriggers = triggerVersionsOfWorkflows(registered);
  if (run.aborted) return;
  fake.settle(account);
  await fake.whenDelivered(account);
  result.ms = Date.now() - started;
  const records = fake.records.filter((r) => r.accountId === account.id);
  result.requests = records;
  failures.push(
    ...(await checkServerCase(c, {
      records,
      blocked: fake.blocked.slice(blockedFrom),
      account,
    })),
  );
  result.failures = failures;
  result.status = caseStatus(c, failures);
  for (const failure of failures) {
    if (isKnownFailure(c, failure)) failure.known = true;
  }
  logResult(log, result);
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(`[e2e] ${error.message}`);
    process.exit(2);
  });
