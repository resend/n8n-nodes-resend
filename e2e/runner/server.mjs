import {
  loopbackTarget,
  newEventId,
  sendLoopback,
  signSvix,
} from '../fake/webhooks.mjs';
import {
  listExecutions,
  nextExecution,
  outboxMark,
  waitForOutbox,
} from './executions.mjs';
import { isAssertion, match } from './expect.mjs';
import { untilAborted } from './n8n.mjs';
import {
  CASE_WORKFLOW_PREFIX,
  caseCredential,
  E2E_OAUTH_CLIENT_ID,
  refreshTokenOf,
  WORKFLOW_SETTINGS,
} from './workflow.mjs';

/**
 * Server cases (`kind: 'server'`): a case's `run(t)` drives the running n8n
 * itself through `t`, a ServerTest. It registers its own workflows (a
 * Resend Trigger and what follows), turns them on and off, posts signed
 * webhook calls to n8n, sends through the fake API, and reads executions
 * back. A failed `t.check`, a `ServerFailure` or a node:assert error fails
 * the case (`server`); any other error is a `case-error`.
 *
 * n8n starts once per run, so turning a workflow on or off uses the REST
 * publish/unpublish calls the runner already makes, then waits for n8n's
 * publication outbox to say it took effect: no `n8n publish:workflow` CLI
 * call and no restart.
 */

const NAME_MAX = 128;
const PUBLISH_TIMEOUT_MS = 10000;
const EXECUTION_TIMEOUT_MS = 10000;
/**
 * How long a server case's `run(t)` may take: its own waits (publishing,
 * executions) give up after 10 s each, and the slowest case takes about 4 s.
 */
const SERVER_CASE_TIMEOUT_MS = 30000;
/** How long the runner waits for a stopped case's `run(t)` to end. */
const STOP_GRACE_MS = 5000;
/** How long `finish()` waits for workflow registrations still under way. */
const FINISH_TIMEOUT_MS = 10000;
/** Svix's tolerance is 5 minutes; this is past it. */
const STALE_SECONDS = 10 * 60;
/** Statuses `Response` can't carry a body with. */
const NULL_BODY = new Set([101, 204, 205, 304]);
/** Nodes n8n 2.x runs in its task runner, a process of its own. */
const TASK_RUNNER_NODES = new Map([
  ['n8n-nodes-base.code', 'is a Code node'],
  ['n8n-nodes-base.aiTransform', 'is an AI Transform node'],
  // An AI agent's Code Tool: JsTaskRunnerSandbox or PythonTaskRunnerSandbox.
  ['@n8n/n8n-nodes-langchain.toolCode', 'is a Code Tool node'],
]);
/** Nodes that run code in the task runner when they sort by code. */
const SORT_NODES = new Set(['n8n-nodes-base.sort', 'n8n-nodes-base.itemLists']);

/** A server case's check that failed: the case fails with `diff`. */
export class ServerFailure extends Error {
  constructor(message, { diff } = {}) {
    super(message);
    this.name = 'ServerFailure';
    if (diff) this.diff = diff;
  }
}

/**
 * What a `t.*` call throws once its case was stopped: it ran out of time,
 * it ended, or the run is stopping. `cause` is the stop's reason.
 */
export class CaseStopped extends Error {
  constructor(what, reason) {
    super(
      `${what}: the case was stopped (${reason?.message ?? String(reason)})`,
      { cause: reason },
    );
    this.name = 'CaseStopped';
  }
}

/** The failure a server case's `run(t)` error becomes. */
export function failureOf(error) {
  if (error instanceof ServerFailure) {
    return {
      kind: 'server',
      message: error.message,
      ...(error.diff ? { diff: error.diff } : {}),
    };
  }
  if (isAssertion(error)) {
    return {
      kind: 'server',
      message: error.message,
      ...('expected' in error || 'actual' in error
        ? {
            diff: [
              { path: '$', expected: error.expected, actual: error.actual },
            ],
          }
        : {}),
    };
  }
  const where = error?.stack?.split('\n')[1]?.trim();
  return {
    kind: 'case-error',
    message: `run() threw: ${error?.message ?? error}${where ? ` (${where})` : ''}`,
  };
}

/** A fetch `Response` from `sendLoopback`'s result. */
function toResponse({ status, headers, body }) {
  const out = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    for (const v of [value].flat()) out.append(name, v);
  }
  return new Response(NULL_BODY.has(status) ? null : body, {
    status,
    headers: out,
  });
}

/**
 * Refuses a workflow with a node that runs code in n8n's task runner. The
 * runner makes workflow cases with Code nodes wait until the task runner
 * has loaded the e2e preload, which keeps its requests off the network;
 * server cases start at once, so they must not run code there.
 */
function refuseTaskRunnerNodes(wf) {
  for (const node of wf.nodes ?? []) {
    const what =
      TASK_RUNNER_NODES.get(node.type) ??
      (SORT_NODES.has(node.type) && node.parameters?.type === 'code'
        ? 'sorts by code'
        : undefined);
    if (what) {
      throw new TypeError(
        `t.workflow: node "${node.name}" ${what} (${node.type}), which n8n runs in its task runner; server cases don't wait for the task runner to load the e2e preload, so its requests could reach the network. Use a workflow case's \`input\` steps, or nodes that run in n8n itself`,
      );
    }
  }
}

/** `v1,<base64>` with its first base64 character changed. */
const tamperSignature = (signature) => {
  const sig = signature.slice(3);
  return `v1,${sig[0] === 'A' ? 'B' : 'A'}${sig.slice(1)}`;
};

/**
 * The ServerTest for one case, and `finish()`, which the runner awaits
 * after `run(t)`: it waits up to `finishTimeoutMs` for workflow
 * registrations still under way and returns, as failures, the ones that
 * failed unseen, that the case's stop cut short, or that are still going.
 *
 * `rest` is the runner's n8n REST client (n8n.mjs); `nodeKey` the key n8n
 * credentials hold, `callKey` the key `t.call` uses (registered with step
 * `CASE_CALL_STEP`); `workflowIdBase` 12 characters a workflow's id starts
 * with; `slug` a run-unique name for paths; `publishTimeoutMs` how long
 * `activate()` and `deactivate()` wait for n8n's outbox; `waitTracker`
 * whether the preload shortened n8n's poll for waiting executions
 * (`waitTrackerStatus` in n8n.mjs).
 *
 * `signal` is the case's: once it aborts, every `t.*` call that waits or
 * calls out (all but `t.check`, `t.expect` and `t.waitPollMs`) fails with a
 * `CaseStopped`, those under way too, and the calls to n8n under way are
 * aborted. So a case that runs on past its stop ends at its next call.
 */
export function createServerTest({
  fake,
  account,
  n8nUrl,
  rest,
  userFolder,
  n8nDir,
  nodeKey,
  callKey,
  slug,
  caseName,
  workflowIdBase,
  signal,
  publishTimeoutMs = PUBLISH_TIMEOUT_MS,
  finishTimeoutMs = FINISH_TIMEOUT_MS,
  waitTracker,
}) {
  /**
   * `{ id, versionId, active, ready, state, error, awaited }` per
   * registered workflow; `state` is `pending`, `registered` or `failed`.
   */
  const workflows = [];
  /** Every workflow definition `t.workflow()` took, for coverage. */
  const registered = [];
  /** The last execution `waitForExecution` returned, per workflow. */
  const cursors = new Map();
  let credentials = 0;

  /** Throws a CaseStopped, naming the call, once the case is stopped. */
  const live = (what) => {
    if (signal?.aborted) throw new CaseStopped(what, signal.reason);
  };
  /** Rejects with the stop's reason once the case is stopped. */
  const stopping = untilAborted(new Promise(() => {}), signal);
  stopping.catch(() => {});
  /** `promise`, unless the case is stopped first: then a CaseStopped. */
  const orStop = (what, promise) =>
    Promise.race([promise, stopping]).catch((error) => {
      live(what);
      throw error;
    });

  const ready = async (entry, what) => {
    entry.awaited = true;
    await orStop(what, entry.ready);
  };

  /** Activates or deactivates `entry` and waits until n8n has done it. */
  async function publish(entry, action) {
    const what = `t.${action}`;
    live(what);
    const mark = outboxMark({ userFolder, workflowId: entry.id });
    try {
      await orStop(
        what,
        action === 'activate'
          ? rest.activateWorkflow(entry.id, entry.versionId, { signal })
          : rest.deactivateWorkflow(entry.id, { signal }),
      );
    } catch (error) {
      if (error instanceof CaseStopped) throw error;
      throw new ServerFailure(
        `n8n could not ${action} workflow ${entry.id}: ${error.message}`,
      );
    }
    // n8n answers before its triggers are on (or off): the publication
    // outbox says when they are.
    const row = await orStop(
      what,
      waitForOutbox({
        userFolder,
        workflowId: entry.id,
        mark,
        timeoutMs: publishTimeoutMs,
        signal,
      }),
    );
    live(what);
    if (row === undefined) {
      throw new ServerFailure(
        `n8n did not finish ${action === 'activate' ? 'activating' : 'deactivating'} workflow ${entry.id} within ${publishTimeoutMs / 1000} s`,
      );
    }
    if (row && row.status !== 'completed') {
      throw new ServerFailure(
        `n8n could not ${action} workflow ${entry.id}: ${row.status}${row.errorMessage ? ` (${row.errorMessage})` : ''}`,
      );
    }
  }

  /** The secret of the account's webhook whose endpoint is `url`. */
  function secretFor(url) {
    for (const webhook of account.store.collection('/webhooks').values()) {
      if (webhook.endpoint === url) return webhook.signing_secret;
    }
    throw new TypeError(
      `postSigned: no secret given, and no webhook in the account points at ${url}`,
    );
  }

  const t = {
    fake,
    account,
    /** n8n's base URL as its webhooks see it: `http://localhost:<port>`. */
    n8nUrl,
    /** A name unique in the run, for webhook paths. */
    id: slug,
    expect: match,

    /**
     * Registers a workflow (n8n JSON) in n8n, unpublished until `activate()`.
     * Returns its id (`wf.id`, or one made up), at once: the registration
     * runs meanwhile. `staticData` (such as a Resend Trigger's saved
     * webhook) is saved too. Defaults: the case's name, the e2e settings.
     * Throws for a node that would run code in n8n's task runner (a Code
     * node, say): see `refuseTaskRunnerNodes`.
     */
    workflow(wf) {
      live('t.workflow');
      refuseTaskRunnerNodes(wf);
      const n = workflows.length + 1;
      const id = wf.id ?? `${workflowIdBase}w${String(n).padStart(3, '0')}`;
      const { staticData, ...fields } = wf;
      const name = `${CASE_WORKFLOW_PREFIX}${caseName}${n > 1 ? ` (${n})` : ''}`;
      const body = {
        ...fields,
        id,
        name: wf.name ?? name.slice(0, NAME_MAX),
        settings: { ...WORKFLOW_SETTINGS, ...(wf.settings ?? {}) },
        pinData: wf.pinData ?? {},
        active: false,
      };
      const entry = { id, active: false, awaited: false, state: 'pending' };
      entry.ready = (async () => {
        const created = await orStop(
          't.workflow',
          rest.createWorkflow(body, { signal }),
        );
        entry.versionId = created.versionId;
        if (staticData) {
          const saved = await orStop(
            't.workflow',
            rest.saveStaticData(body, staticData, { signal }),
          );
          entry.versionId = saved.versionId ?? entry.versionId;
        }
      })();
      // Seen by activate() or finish(), never unhandled.
      entry.ready.then(
        () => {
          entry.state = 'registered';
        },
        (error) => {
          entry.state = 'failed';
          entry.error = error;
        },
      );
      workflows.push(entry);
      registered.push(wf);
      return id;
    },

    /**
     * An n8n credential of `type` (`resendApi` by default, holding the
     * case's API key unless `data` says otherwise). A `resendOAuth2Api`
     * one without `data` is connected, as in an `oAuth2` case: it holds a
     * new access token of the account's OAuth connection, `<node key>_oauth<n>`,
     * and its refresh token. Returns `{ id, name }`, as a node's
     * `credentials` entry names it.
     */
    async credential(type, data) {
      live('t.credential');
      const kind = type ?? 'resendApi';
      const n = ++credentials;
      const name = `e2e ${slug} ${kind} ${n}`;
      let body = { name, type: kind, data: data ?? {} };
      if (data === undefined && kind === 'resendApi') {
        body.data = { apiKey: nodeKey };
      } else if (data === undefined && kind === 'resendOAuth2Api') {
        const key = `${nodeKey}_oauth${n}`;
        fake.registerKey(key, {
          account,
          kind: 'oauth',
          refreshToken: refreshTokenOf(key),
          clientId: E2E_OAUTH_CLIENT_ID,
        });
        body = caseCredential({ credential: 'oAuth2' }, { name, key });
      }
      const created = await orStop(
        't.credential',
        rest.createCredential(body, { signal }),
      );
      return { id: created.id, name };
    },

    /**
     * Tests a credential `t.credential()` made, with what n8n has stored
     * (n8n's public API, `POST /api/v1/credentials/{id}/test`). Resolves
     * with n8n's verdict, `{ status: 'OK' | 'Error', message }`.
     */
    async testCredential({ id }) {
      live('t.testCredential');
      return await orStop(
        't.testCredential',
        rest.testCredential(id, { signal }),
      );
    },

    /** Publishes every registered workflow not on yet; resolves once on. */
    async activate() {
      live('t.activate');
      for (const entry of workflows) {
        await ready(entry, 't.activate');
        if (entry.active) continue;
        await publish(entry, 'activate');
        entry.active = true;
      }
    },

    /** Unpublishes every workflow `activate()` turned on; resolves once off. */
    async deactivate() {
      live('t.deactivate');
      for (const entry of workflows) {
        if (!entry.active) continue;
        await publish(entry, 'deactivate');
        entry.active = false;
      }
    },

    /**
     * POSTs a Svix-signed `{ type, created_at, data }` to n8n: to
     * `/webhook/<path>`, or to `path` itself when it starts with `/`.
     * `secret` defaults to that of the account's webhook pointing there
     * (one an active Trigger registered). `tamper`: `'signature'` changes
     * the signature, `'body'` the body after signing, `'timestamp'` signs
     * with a time past Svix's 5-minute tolerance. Resolves with n8n's
     * `Response`.
     */
    async postSigned(path, { type, data = {}, secret, tamper } = {}) {
      live('t.postSigned');
      if (typeof type !== 'string') {
        throw new TypeError('postSigned needs { type }');
      }
      if (![undefined, 'signature', 'body', 'timestamp'].includes(tamper)) {
        throw new TypeError(
          `postSigned: unknown tamper ${JSON.stringify(tamper)} (signature, body or timestamp)`,
        );
      }
      const url = path.startsWith('/')
        ? `${n8nUrl}${path}`
        : `${n8nUrl}/webhook/${path}`;
      const target = loopbackTarget(url);
      if (!target) throw new TypeError(`postSigned: ${url} is not loopback`);
      const key = secret ?? secretFor(url);
      const id = newEventId();
      const payload = { type, created_at: account.clock.iso(), data };
      const body = JSON.stringify(payload);
      let timestamp = Math.floor(Date.now() / 1000);
      if (tamper === 'timestamp') timestamp -= STALE_SECONDS;
      let signature = signSvix(key, id, timestamp, body);
      if (tamper === 'signature') signature = tamperSignature(signature);
      const sent =
        tamper === 'body'
          ? JSON.stringify({ ...payload, data: { ...data, tampered: true } })
          : body;
      const res = await orStop(
        't.postSigned',
        sendLoopback(target, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'svix-id': id,
            'svix-timestamp': String(timestamp),
            'svix-signature': signature,
          },
          body: sent,
          signal,
        }),
      );
      return toResponse(res);
    },

    /**
     * The next execution of `workflowId` (after the one this returned
     * last), in id order, once finished: `{ id, status, steps, error? }`.
     * Throws a ServerFailure when none comes within `timeoutMs`.
     */
    async waitForExecution(
      workflowId,
      { timeoutMs = EXECUTION_TIMEOUT_MS } = {},
    ) {
      live('t.waitForExecution');
      const afterId = cursors.get(workflowId) ?? 0;
      const execution = await orStop(
        't.waitForExecution',
        nextExecution({
          userFolder,
          n8nDir,
          workflowId,
          afterId,
          timeoutMs,
          signal,
        }),
      );
      if (!execution) {
        live('t.waitForExecution');
        throw new ServerFailure(
          `no execution of workflow ${workflowId}${afterId ? ` after #${afterId}` : ''} finished within ${timeoutMs} ms`,
        );
      }
      cursors.set(workflowId, execution.id);
      return execution;
    },

    /** Every execution of `workflowId` so far: `{ id, status, finished }`. */
    async executions(workflowId) {
      live('t.executions');
      return listExecutions({ userFolder, workflowId });
    },

    /**
     * How often, in ms, n8n looks for waiting executions whose time limit
     * is up: n8n's 60 s, which the preload shortens
     * (e2e/wait-tracker-patch.mjs). Throws, a case error, when it could
     * not: a time limit would then outlast the case.
     */
    waitPollMs() {
      if (waitTracker?.applied) return waitTracker.pollMs;
      throw new Error(
        `n8n's WaitTracker polls every 60 s in this run, too slow for a time limit to end while a server case runs: ${waitTracker?.reason ?? 'the runner did not say whether the e2e preload shortened it'}`,
      );
    },

    /** The account's emails, settled to its clock (copies). */
    sentEmails() {
      live('t.sentEmails');
      fake.settle(account);
      return account.outbox.map((email) => structuredClone(email));
    },

    /**
     * Opens a loopback URL (such as a link in a sent email) as a person's
     * browser would, without following redirects: GET, or POST with `form`
     * fields; no user agent unless `userAgent` is given. Any other URL
     * throws without a connection. Resolves with the `Response`.
     */
    async open(url, { userAgent, method, form } = {}) {
      live('t.open');
      const target = loopbackTarget(url);
      if (!target) {
        throw new TypeError(`open() reaches loopback URLs only, not ${url}`);
      }
      const headers = {};
      if (userAgent !== undefined) headers['user-agent'] = userAgent;
      let body;
      if (form !== undefined) {
        body = new URLSearchParams(form).toString();
        headers['content-type'] = 'application/x-www-form-urlencoded';
      }
      const res = await orStop(
        't.open',
        sendLoopback(target, {
          method: method ?? (form === undefined ? 'GET' : 'POST'),
          headers,
          body,
          signal,
        }),
      );
      return toResponse(res);
    },

    /**
     * Calls the fake Resend API as the account, as the case itself (not
     * the node): `{ status, body, headers }`.
     */
    async call(method, path, body) {
      live('t.call');
      const res = await orStop(
        't.call',
        fake.handle({
          method,
          url: path,
          headers: {
            authorization: `Bearer ${callKey}`,
            'user-agent': 'e2e server case',
            ...(body === undefined
              ? {}
              : { 'content-type': 'application/json' }),
          },
          body:
            body === undefined ? undefined : Buffer.from(JSON.stringify(body)),
        }),
      );
      return { status: res.status, body: res.body, headers: res.headers };
    },

    /** Fails the case unless `actual` matches `expected` (`match` rules). */
    check(actual, expected, what = 'the value') {
      const diff = match(actual, expected);
      if (diff.length > 0) {
        throw new ServerFailure(
          `${what} differs at ${diff.map((d) => d.path).join(', ')}`,
          { diff },
        );
      }
    },

    /** Settles the account to its clock (fake.settle). */
    settle() {
      live('t.settle');
      fake.settle(account);
    },

    /** Resolves once the account's webhook deliveries are done. */
    async whenDelivered() {
      live('t.whenDelivered');
      await orStop('t.whenDelivered', fake.whenDelivered(account));
    },
  };

  async function finish() {
    const pending = workflows.filter((entry) => entry.state === 'pending');
    if (pending.length > 0) {
      let timer;
      await Promise.race([
        Promise.allSettled(pending.map((entry) => entry.ready)),
        new Promise((resolve) => {
          timer = setTimeout(resolve, finishTimeoutMs);
        }),
      ]);
      clearTimeout(timer);
    }
    const failures = [];
    for (const entry of workflows) {
      let message;
      if (entry.state === 'pending') {
        message = `n8n was still registering workflow ${entry.id} ${finishTimeoutMs / 1000} s after run() ended`;
      } else if (entry.error instanceof CaseStopped) {
        // Whether or not activate() waited for it: the case only saw the stop.
        message = `n8n had not registered workflow ${entry.id} when the case was stopped`;
      } else if (entry.state === 'failed' && !entry.awaited) {
        message = `n8n rejected workflow ${entry.id}: ${entry.error.message}`;
      }
      if (message) failures.push({ kind: 'case-error', message });
    }
    return failures;
  }

  return { test: t, finish, registered };
}

const TIMED_OUT = Symbol('timed out');
const ABORTED = Symbol('aborted');

/**
 * What `promise` resolves to; `TIMED_OUT` once `ms` pass first, `ABORTED`
 * once `signal` aborts first.
 */
async function firstOf(promise, ms, signal) {
  let timer;
  let onAbort;
  try {
    return await Promise.race([
      promise,
      new Promise((resolve) => {
        timer = setTimeout(resolve, ms, TIMED_OUT);
      }),
      new Promise((resolve) => {
        if (!signal) return;
        onAbort = () => resolve(ABORTED);
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

/**
 * Runs server case `c`: its `run(t)` with a ServerTest made from `options`
 * (`createServerTest`'s), for at most `timeoutMs`, then `finish()`.
 *
 * The case's ServerTest gets a signal of the case's own, which aborts when
 * `signal` (the run's) does, when the case runs out of time, and when it
 * ends: every `t.*` call that waits or calls out then fails, those under
 * way too. So a case that runs on past its time stops at its next call;
 * the runner waits up to `graceMs` for its `run(t)` to end, then for
 * `finish()`, which gives up on what it still waits for after
 * `finishTimeoutMs`. Nothing the case started is left going.
 *
 * Resolves with `{ outcome, error, failures, registered }`: `outcome` is
 * `returned`, `threw` (with `error`), `timed-out` or `aborted` (the run's
 * signal; then at once, without `finish()`); `failures` are the timeout's
 * and `finish()`'s.
 */
export async function runServerCase(
  c,
  {
    signal,
    timeoutMs = SERVER_CASE_TIMEOUT_MS,
    graceMs = STOP_GRACE_MS,
    ...options
  },
) {
  const stop = new AbortController();
  const { test, finish, registered } = createServerTest({
    ...options,
    signal: signal ? AbortSignal.any([signal, stop.signal]) : stop.signal,
  });
  const aborted = { outcome: 'aborted', failures: [], registered };
  // Settles once run(t) does; never rejects.
  const running = (async () => c.run(test))().then(
    () => ({ outcome: 'returned' }),
    (error) => ({ outcome: 'threw', error }),
  );
  try {
    const ended = await firstOf(running, timeoutMs, signal);
    if (ended === ABORTED) return aborted;
    if (ended !== TIMED_OUT) {
      return { ...ended, failures: await finish(), registered };
    }
    const limit = `run() did not finish within ${timeoutMs / 1000} s`;
    stop.abort(new Error(limit));
    const settled = await firstOf(running, graceMs, signal);
    if (settled === ABORTED) return aborted;
    const failures = [
      {
        kind: 'case-error',
        message:
          settled === TIMED_OUT
            ? `${limit}, and was still running ${graceMs / 1000} s after the runner stopped it`
            : limit,
      },
    ];
    failures.push(...(await finish()));
    return { outcome: 'timed-out', failures, registered };
  } finally {
    // What the case left under way (a call it didn't wait for, a
    // registration finish() gave up on) ends with it.
    stop.abort(new Error('the case has ended'));
  }
}
