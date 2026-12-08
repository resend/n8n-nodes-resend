import assert from 'node:assert/strict';
import dns from 'node:dns';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFake } from '../../e2e/fake/engine.mjs';
import { signSvix } from '../../e2e/fake/webhooks.mjs';
import { operationsOfWorkflows } from '../../e2e/runner/coverage.mjs';
import { CASE_CALL_STEP } from '../../e2e/runner/expect.mjs';
import { n8nRest, startN8n } from '../../e2e/runner/n8n.mjs';
import {
  createServerTest,
  failureOf,
  runServerCase,
  ServerFailure,
} from '../../e2e/runner/server.mjs';
import { E2E_OAUTH_CLIENT_ID } from '../../e2e/runner/workflow.mjs';
import { spec } from './helpers/fake.mjs';
import {
  emptyUserFolder,
  outboxFolder,
  removeUserFolders,
} from './helpers/n8n-db.mjs';
import { closeServers, receiver, triggerVerdict } from './helpers/servers.mjs';

const SECRET = 'whsec_c2VydmVyLXRlc3Qtc2VjcmV0LWtleQ==';

afterEach(closeServers);
afterEach(removeUserFolders);

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** A promise that never settles, as n8n's answer to a call that hangs. */
const never = () => new Promise(() => {});

/**
 * How `promise` settled within `ms`: `{ value }`, `{ error }`, or
 * `'still running'`, so a test can't hang on it.
 */
async function settledWithin(ms, promise) {
  let timer;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve('still running'), ms);
  });
  try {
    return await Promise.race([
      promise.then(
        (value) => ({ value }),
        (error) => ({ error }),
      ),
      late,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * n8n's REST client, recording the calls and the signal each call got.
 * `onPublish(id, action)` stands for what n8n does as it answers a publish
 * or unpublish request (such as adding a publication outbox row);
 * `failPublish` makes n8n refuse them; the calls named in `hang` never get
 * an answer, whatever their signal does.
 */
function mockRest({ failCreate, failPublish, onPublish, hang = [] } = {}) {
  const calls = [];
  const signals = [];
  let n = 0;
  const answer = (name, options, value) => {
    signals.push([name, options?.signal]);
    return hang.includes(name) ? never() : value();
  };
  return {
    calls,
    signals,
    async createCredential(credential, options) {
      calls.push(['createCredential', credential]);
      return answer('createCredential', options, () => ({ id: `cred${++n}` }));
    },
    async testCredential(id, options) {
      calls.push(['testCredential', id]);
      return answer('testCredential', options, () => ({
        status: 'OK',
        message: 'Connection successful!',
      }));
    },
    async createWorkflow(workflow, options) {
      calls.push(['createWorkflow', workflow]);
      return answer('createWorkflow', options, () => {
        if (failCreate) throw new Error('n8n POST /rest/workflows -> 400: bad');
        return { id: workflow.id, versionId: `v-${workflow.id}` };
      });
    },
    async saveStaticData(workflow, staticData, options) {
      calls.push(['saveStaticData', workflow.id, staticData]);
      return answer('saveStaticData', options, () => ({
        id: workflow.id,
        versionId: `v2-${workflow.id}`,
      }));
    },
    async activateWorkflow(id, versionId, options) {
      calls.push(['activateWorkflow', id, versionId]);
      return answer('activateWorkflow', options, () => {
        if (failPublish) {
          throw new Error(
            `n8n POST /rest/workflows/${id}/activate -> 400: Cannot publish workflow`,
          );
        }
        onPublish?.(id, 'activate');
      });
    },
    async deactivateWorkflow(id, options) {
      calls.push(['deactivateWorkflow', id]);
      return answer('deactivateWorkflow', options, () => {
        onPublish?.(id, 'deactivate');
      });
    },
  };
}

/** What `createServerTest` (and `runServerCase`) take for a unit test. */
function serverTestOptions({
  n8nUrl = 'http://localhost:1',
  rest = mockRest(),
  userFolder = '/nonexistent/e2e-user-folder',
  n8nDir = '/nonexistent/n8n',
  ...more
} = {}) {
  const fake = createFake({ spec });
  const account = fake.createAccount({});
  fake.registerKey('re_node_key', { account });
  fake.registerKey('re_call_key', { account, step: CASE_CALL_STEP });
  return {
    fake,
    account,
    n8nUrl,
    rest,
    userFolder,
    n8nDir,
    nodeKey: 're_node_key',
    callKey: 're_call_key',
    slug: 'e2e-c7',
    caseName: 'trigger: unit',
    workflowIdBase: 'e2eS00000007',
    ...more,
  };
}

function setup(settings) {
  const options = serverTestOptions(settings);
  const { test: t, finish, registered } = createServerTest(options);
  const { fake, account, rest } = options;
  return { fake, account, rest, t, finish, registered };
}

/**
 * An n8n install folder whose `flatted` is JSON, so `t.waitForExecution`
 * can poll a user folder without a real n8n.
 */
function n8nDirWithFlatted() {
  const dir = emptyUserFolder('e2e-n8n-dir-');
  const flatted = join(dir, 'node_modules', 'flatted');
  mkdirSync(flatted, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"private":true}');
  writeFileSync(
    join(flatted, 'package.json'),
    '{"name":"flatted","main":"index.js"}',
  );
  writeFileSync(
    join(flatted, 'index.js'),
    'module.exports = { parse: JSON.parse };',
  );
  return dir;
}

describe('ServerTest', () => {
  it('lists the workflows it registered, for coverage', () => {
    const { t, registered } = setup();
    const wf = {
      nodes: [
        {
          name: 'Send',
          type: 'n8n-nodes-resend.resend',
          parameters: { resource: 'email', operation: 'send' },
        },
      ],
      connections: {},
    };
    t.workflow(wf);
    t.workflow({ nodes: [], connections: {} });
    expect(registered).toHaveLength(2);
    expect(registered[0]).toBe(wf);
    expect(operationsOfWorkflows(registered)).toEqual([
      { resource: 'email', operation: 'send' },
    ]);
  });

  it('registers workflows with ids and names, saving static data apart', async () => {
    const { t, rest } = setup();
    const first = t.workflow({ nodes: [], connections: {} });
    const second = t.workflow({
      nodes: [],
      connections: {},
      staticData: { 'node:Resend Trigger': { webhookId: 'wh_1' } },
    });
    expect(first).toBe('e2eS00000007w001');
    expect(second).toBe('e2eS00000007w002');
    await t.activate();
    const created = rest.calls.filter(([name]) => name === 'createWorkflow');
    expect(created.map(([, wf]) => [wf.id, wf.name, wf.active])).toEqual([
      [first, 'e2e: trigger: unit', false],
      [second, 'e2e: trigger: unit (2)', false],
    ]);
    // n8n's REST API drops staticData, so it goes through saveStaticData.
    expect(created[1][1].staticData).toBeUndefined();
    expect(created[0][1].settings).toMatchObject({
      saveDataSuccessExecution: 'all',
    });
    expect(rest.calls.filter(([name]) => name !== 'createWorkflow')).toEqual([
      [
        'saveStaticData',
        second,
        { 'node:Resend Trigger': { webhookId: 'wh_1' } },
      ],
      ['activateWorkflow', first, `v-${first}`],
      ['activateWorkflow', second, `v2-${second}`],
    ]);
    await t.activate();
    await t.deactivate();
    expect(rest.calls.slice(-2)).toEqual([
      ['deactivateWorkflow', first],
      ['deactivateWorkflow', second],
    ]);
  });

  it('surfaces a workflow n8n refused, from activate() or at the end', async () => {
    const { t, finish } = setup({ rest: mockRest({ failCreate: true }) });
    t.workflow({ nodes: [], connections: {} });
    await expect(t.activate()).rejects.toThrow(/400: bad/);
    expect(await finish()).toEqual([]);
    const other = setup({ rest: mockRest({ failCreate: true }) });
    other.t.workflow({ nodes: [], connections: {} });
    expect(await other.finish()).toEqual([
      {
        kind: 'case-error',
        message: expect.stringMatching(/workflow e2eS00000007w001.*400: bad/),
      },
    ]);
  });

  it('creates credentials, the API key one holding the node key', async () => {
    const { t, rest } = setup();
    expect(await t.credential()).toEqual({
      id: 'cred1',
      name: 'e2e e2e-c7 resendApi 1',
    });
    await t.credential('resendWebhookSigningSecretApi', {
      webhookSigningSecret: SECRET,
    });
    expect(rest.calls.map(([, c]) => [c.type, c.data])).toEqual([
      ['resendApi', { apiKey: 're_node_key' }],
      ['resendWebhookSigningSecretApi', { webhookSigningSecret: SECRET }],
    ]);
  });

  it('creates a connected OAuth2 credential whose token the fake knows', async () => {
    const { t, rest, fake, account } = setup();
    expect(await t.credential('resendOAuth2Api')).toEqual({
      id: 'cred1',
      name: 'e2e e2e-c7 resendOAuth2Api 1',
    });
    const [[, created]] = rest.calls;
    expect(created).toMatchObject({
      name: 'e2e e2e-c7 resendOAuth2Api 1',
      type: 'resendOAuth2Api',
      data: {
        serverUrl: 'https://api.resend.com',
        useDynamicClientRegistration: true,
        clientId: E2E_OAUTH_CLIENT_ID,
        oauthTokenData: {
          access_token: 're_node_key_oauth1',
          refresh_token: 'rt_re_node_key_oauth1',
        },
      },
    });
    // The token signs in to the case's account, and its refresh token
    // refreshes it for the client the credential names.
    expect(fake.findRefreshToken('rt_re_node_key_oauth1')).toMatchObject({
      accessToken: 're_node_key_oauth1',
      clientId: E2E_OAUTH_CLIENT_ID,
      entry: { account, kind: 'oauth' },
    });
    // With `data`, the credential holds that, and no token is made.
    await t.credential('resendOAuth2Api', { serverUrl: 'x' });
    expect(rest.calls[1][1].data).toEqual({ serverUrl: 'x' });
    expect(fake.findRefreshToken('rt_re_node_key_oauth2')).toBeUndefined();
  });

  it('tests a credential through n8n and returns its verdict', async () => {
    const { t, rest } = setup();
    expect(await t.testCredential({ id: 'cred9', name: 'c' })).toEqual({
      status: 'OK',
      message: 'Connection successful!',
    });
    expect(rest.calls).toEqual([['testCredential', 'cred9']]);
  });

  it('posts signed events the node verifies, and tampered ones it refuses', async () => {
    const n8n = await receiver();
    const { t, account } = setup({ n8nUrl: n8n.base });
    const res = await t.postSigned('my-path', {
      type: 'email.sent',
      data: { email_id: 'e1' },
      secret: SECRET,
    });
    expect(res).toBeInstanceOf(Response);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('{"ok":true}');
    const [sent] = n8n.received;
    expect(sent.method).toBe('POST');
    expect(sent.url).toBe('/webhook/my-path');
    expect(sent.headers.host).toBe(new URL(n8n.base).host);
    expect(JSON.parse(sent.body)).toEqual({
      type: 'email.sent',
      created_at: account.clock.iso(),
      data: { email_id: 'e1' },
    });
    expect(sent.headers['svix-signature']).toBe(
      signSvix(
        SECRET,
        sent.headers['svix-id'],
        sent.headers['svix-timestamp'],
        sent.body,
      ),
    );
    expect(await triggerVerdict(sent, SECRET)).toMatchObject({
      status: undefined,
      started: [[{ json: { type: 'email.sent' } }]],
    });
    for (const tamper of ['signature', 'body', 'timestamp']) {
      await t.postSigned('/webhook/my-path', {
        type: 'email.sent',
        secret: SECRET,
        tamper,
      });
      expect(await triggerVerdict(n8n.received.at(-1), SECRET), tamper).toEqual(
        { status: 401, started: undefined },
      );
    }
    await expect(
      t.postSigned('my-path', {
        type: 'email.sent',
        secret: SECRET,
        tamper: 'x',
      }),
    ).rejects.toThrow(/tamper/);
  });

  it("signs with the secret of the account's webhook for that URL by default", async () => {
    const n8n = await receiver();
    const { t } = setup({ n8nUrl: n8n.base });
    await expect(t.postSigned('auto', { type: 'email.sent' })).rejects.toThrow(
      /no webhook in the account/,
    );
    const created = await t.call('POST', '/webhooks', {
      endpoint: `${n8n.base}/webhook/auto`,
      events: ['email.sent'],
    });
    expect(created.status).toBe(201);
    await t.postSigned('auto', { type: 'email.sent' });
    expect(
      (await triggerVerdict(n8n.received.at(-1), created.body.signing_secret))
        .started,
    ).toBeDefined();
  });

  it("makes the case's own API calls under its own key", async () => {
    const { t, fake, account } = setup();
    const res = await t.call('POST', '/topics', {
      name: 'News',
      default_subscription: 'opt_in',
    });
    expect(res.status).toBe(201);
    const [record] = fake.records;
    expect(record.accountId).toBe(account.id);
    expect(record.step).toBe(CASE_CALL_STEP);
    t.settle();
    await t.whenDelivered();
  });

  it('opens loopback URLs only, with the user agent and form it is given', async () => {
    const n8n = await receiver(() => [302, '', { location: '/next' }]);
    const { t } = setup();
    const res = await t.open(`${n8n.base}/webhook-waiting/1?approved=true`, {
      userAgent: 'Mozilla/5.0 Teams/1.6',
    });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/next');
    expect(n8n.received[0]).toMatchObject({
      method: 'GET',
      url: '/webhook-waiting/1?approved=true',
      headers: { 'user-agent': 'Mozilla/5.0 Teams/1.6' },
    });
    await t.open(`${n8n.base}/form`, { form: { answer: 'yes' } });
    expect(n8n.received[1]).toMatchObject({
      method: 'POST',
      body: 'answer=yes',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
    });
    const lookups = [];
    const lookup = dns.lookup;
    dns.lookup = (host, ...rest) => {
      lookups.push(host);
      return lookup(host, ...rest);
    };
    try {
      await expect(t.open('https://example.com/approve')).rejects.toThrow(
        /loopback/,
      );
    } finally {
      dns.lookup = lookup;
    }
    expect(lookups).toEqual([]);
  });

  it('check() throws a ServerFailure with the diff; failureOf sorts errors', () => {
    const { t } = setup();
    t.check({ a: 1, b: 2 }, { a: 1 }, 'the thing');
    let thrown;
    try {
      t.check({ a: 1 }, { a: 2 }, 'the thing');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ServerFailure);
    expect(thrown.message).toMatch(/the thing differs at \$\.a/);
    expect(failureOf(thrown)).toEqual({
      kind: 'server',
      message: thrown.message,
      diff: [{ path: '$.a', expected: 2, actual: 1 }],
    });
    let assertion;
    try {
      assert.equal(1, 2);
    } catch (error) {
      assertion = error;
    }
    expect(failureOf(assertion).kind).toBe('server');
    expect(failureOf(new TypeError('oops'))).toEqual({
      kind: 'case-error',
      message: expect.stringMatching(/oops/),
    });
  });

  it('refuses a workflow with a Code node, which the task runner would run', () => {
    const { t, rest } = setup();
    const code = (type, parameters = {}) => ({
      nodes: [
        {
          name: 'Shape',
          type,
          typeVersion: 1,
          position: [0, 0],
          parameters,
        },
      ],
      connections: {},
    });
    expect(() => t.workflow(code('n8n-nodes-base.code'))).toThrow(
      /^t\.workflow: node "Shape" is a Code node \(n8n-nodes-base\.code\), which n8n runs in its task runner;/,
    );
    expect(() => t.workflow(code('n8n-nodes-base.aiTransform'))).toThrow(
      /node "Shape" is an AI Transform node .*task runner/,
    );
    expect(() =>
      t.workflow(code('n8n-nodes-base.sort', { type: 'code' })),
    ).toThrow(/node "Shape" sorts by code .*task runner/);
    // An AI agent's Code Tool runs its code in the task runner too.
    expect(() => t.workflow(code('@n8n/n8n-nodes-langchain.toolCode'))).toThrow(
      /node "Shape" is a Code Tool node \(@n8n\/n8n-nodes-langchain\.toolCode\), which n8n runs in its task runner/,
    );
    expect(rest.calls).toEqual([]);
    // Sorting by fields, and the old Function node (vm2, in n8n itself),
    // stay in the process the preload covers.
    expect(t.workflow(code('n8n-nodes-base.sort', { type: 'simple' }))).toBe(
      'e2eS00000007w001',
    );
    expect(t.workflow(code('n8n-nodes-base.function'))).toBe(
      'e2eS00000007w002',
    );
  });

  it("waitPollMs() gives the WaitTracker's poll, or errors the case without the patch", () => {
    expect(
      setup({ waitTracker: { applied: true, pollMs: 500 } }).t.waitPollMs(),
    ).toBe(500);
    const refused = setup({
      waitTracker: { applied: false, reason: 'n8n is 2.51.0' },
    }).t;
    let error;
    try {
      refused.waitPollMs();
    } catch (caught) {
      error = caught;
    }
    expect(error.message).toBe(
      "n8n's WaitTracker polls every 60 s in this run, too slow for a time limit to end while a server case runs: n8n is 2.51.0",
    );
    // A case error: the case proves nothing either way.
    expect(failureOf(error).kind).toBe('case-error');
    expect(() => setup().t.waitPollMs()).toThrow(
      /polls every 60 s in this run.*: the runner did not say whether the e2e preload shortened it$/,
    );
  });

  it('sentEmails() shows the settled outbox', async () => {
    const { t, account } = setup();
    await t.call('POST', '/emails', {
      from: 'Acme <me@example.com>',
      to: ['delivered@resend.dev'],
      subject: 'Later',
      html: '<p>Hi</p>',
      scheduled_at: '2026-01-15T10:05:00.000Z',
    });
    expect(t.sentEmails().map((e) => e.last_event)).toEqual(['scheduled']);
    account.clock.advance(10 * 60 * 1000);
    expect(t.sentEmails().map((e) => e.last_event)).toEqual(['delivered']);
  });
});

describe('ServerTest publishing', () => {
  const workflow = { nodes: [], connections: {} };

  it("fails with the status and message of n8n's outbox row", async () => {
    const folder = outboxFolder();
    const rest = mockRest({
      onPublish: (id) =>
        folder.add(id, 'failed', 'Missing required credential: resendApi'),
    });
    const { t } = setup({ rest, userFolder: folder.dir });
    t.workflow(workflow);
    const error = await t.activate().catch((e) => e);
    expect(error).toBeInstanceOf(ServerFailure);
    expect(error.message).toBe(
      'n8n could not activate workflow e2eS00000007w001: failed (Missing required credential: resendApi)',
    );
    folder.close();
  });

  it('fails when n8n has not finished within the timeout', async () => {
    const folder = outboxFolder();
    const rest = mockRest({ onPublish: (id) => folder.add(id, 'pending') });
    const { t } = setup({
      rest,
      userFolder: folder.dir,
      publishTimeoutMs: 200,
    });
    t.workflow(workflow);
    const started = Date.now();
    const error = await t.activate().catch((e) => e);
    expect(error).toBeInstanceOf(ServerFailure);
    expect(error.message).toBe(
      'n8n did not finish activating workflow e2eS00000007w001 within 0.2 s',
    );
    expect(Date.now() - started).toBeLessThan(2000);
    folder.close();
  });

  it('fails when n8n refuses the request', async () => {
    const { t } = setup({ rest: mockRest({ failPublish: true }) });
    t.workflow(workflow);
    await expect(t.activate()).rejects.toThrow(
      'n8n could not activate workflow e2eS00000007w001: n8n POST /rest/workflows/e2eS00000007w001/activate -> 400: Cannot publish workflow',
    );
  });

  it('waits for a deactivation as well, and says when it fails', async () => {
    const folder = outboxFolder();
    let outcome = ['completed'];
    const rest = mockRest({ onPublish: (id) => folder.add(id, ...outcome) });
    const { t } = setup({ rest, userFolder: folder.dir });
    t.workflow(workflow);
    await t.activate();
    outcome = ['failed', 'The webhook could not be deleted'];
    await expect(t.deactivate()).rejects.toThrow(
      'n8n could not deactivate workflow e2eS00000007w001: failed (The webhook could not be deleted)',
    );
    folder.close();
  });
});

describe('stopping a server case', () => {
  const workflow = { nodes: [], connections: {} };
  const stop = (controller) =>
    controller.abort(new Error('run() did not finish within 30 s'));
  /** What `t.<what>` throws once the case was stopped by `stop`. */
  const stopped = (what) => ({
    name: 'CaseStopped',
    message: `t.${what}: the case was stopped (run() did not finish within 30 s)`,
  });

  it("fails each t.* call that waits or calls out once the case's signal aborts, without calling out", async () => {
    const n8n = await receiver();
    const controller = new AbortController();
    const { t, rest, fake } = setup({
      n8nUrl: n8n.base,
      signal: controller.signal,
    });
    stop(controller);
    let thrown;
    try {
      t.workflow(workflow);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject(stopped('workflow'));
    const calls = {
      credential: () => t.credential(),
      testCredential: () => t.testCredential({ id: 'cred1' }),
      activate: () => t.activate(),
      deactivate: () => t.deactivate(),
      postSigned: () =>
        t.postSigned('hook', { type: 'email.sent', secret: SECRET }),
      waitForExecution: () => t.waitForExecution('e2eS00000007w001'),
      executions: () => t.executions('e2eS00000007w001'),
      sentEmails: () => t.sentEmails(),
      open: () => t.open(`${n8n.base}/form`),
      call: () => t.call('GET', '/topics'),
      settle: () => t.settle(),
      whenDelivered: () => t.whenDelivered(),
    };
    for (const [what, call] of Object.entries(calls)) {
      const outcome = await settledWithin(500, Promise.resolve().then(call));
      expect(outcome.error, what).toMatchObject(stopped(what));
    }
    expect(rest.calls).toEqual([]);
    expect(fake.records).toEqual([]);
    expect(n8n.received).toEqual([]);
  });

  it('ends the t.* calls under way when the case is stopped', async () => {
    const silent = await receiver(never);
    const controller = new AbortController();
    const rest = mockRest({ hang: ['createWorkflow', 'createCredential'] });
    const { t } = setup({
      n8nUrl: silent.base,
      rest,
      signal: controller.signal,
      userFolder: emptyUserFolder(),
      n8nDir: n8nDirWithFlatted(),
    });
    t.workflow(workflow);
    const pending = {
      activate: t.activate(),
      credential: t.credential(),
      postSigned: t.postSigned('hook', { type: 'email.sent', secret: SECRET }),
      open: t.open(`${silent.base}/form`),
      waitForExecution: t.waitForExecution('e2eS00000007w001', {
        timeoutMs: 10000,
      }),
    };
    await pause(50);
    stop(controller);
    for (const [what, promise] of Object.entries(pending)) {
      const outcome = await settledWithin(500, promise);
      expect(outcome.error, what).toMatchObject(stopped(what));
    }
    // Each call to n8n got the case's signal, so a real one ends as well.
    expect(rest.signals).toEqual([
      ['createWorkflow', controller.signal],
      ['createCredential', controller.signal],
    ]);
  });

  it('finish() reports a registration n8n never answers, instead of waiting for it', async () => {
    const { t, finish } = setup({
      rest: mockRest({ hang: ['createWorkflow'] }),
      finishTimeoutMs: 50,
    });
    t.workflow(workflow);
    expect(await settledWithin(2000, finish())).toEqual({
      value: [
        {
          kind: 'case-error',
          message:
            'n8n was still registering workflow e2eS00000007w001 0.05 s after run() ended',
        },
      ],
    });
  });

  it('finish() reports the registrations a stop cut short', async () => {
    const controller = new AbortController();
    const { t, finish } = setup({
      rest: mockRest({ hang: ['createWorkflow'] }),
      signal: controller.signal,
      finishTimeoutMs: 5000,
    });
    t.workflow(workflow);
    stop(controller);
    expect(await settledWithin(1000, finish())).toEqual({
      value: [
        {
          kind: 'case-error',
          message:
            'n8n had not registered workflow e2eS00000007w001 when the case was stopped',
        },
      ],
    });
  });
});

describe('runServerCase', () => {
  it('stops a case that keeps calling after its timeout, at its next t.* call', async () => {
    const options = serverTestOptions();
    let ended;
    const c = {
      name: 'loops',
      async run(t) {
        try {
          for (;;) {
            await t.call('GET', '/topics');
            await pause(5);
          }
        } catch (error) {
          ended = error;
          throw error;
        }
      },
    };
    const ran = await settledWithin(
      3000,
      runServerCase(c, { ...options, timeoutMs: 50, graceMs: 1000 }),
    );
    expect(ran.value).toMatchObject({
      outcome: 'timed-out',
      failures: [
        { kind: 'case-error', message: 'run() did not finish within 0.05 s' },
      ],
    });
    // Its run() ended before the runner went on to check the account.
    expect(ended).toMatchObject({
      name: 'CaseStopped',
      message:
        't.call: the case was stopped (run() did not finish within 0.05 s)',
    });
    const made = options.fake.records.length;
    expect(made).toBeGreaterThan(0);
    await pause(100);
    expect(options.fake.records).toHaveLength(made);
  });

  it('reports a case that ignores its stop, and registrations n8n never answers, and gets on', async () => {
    const run = (body) =>
      runServerCase(
        { name: 'stuck', run: body },
        {
          ...serverTestOptions({
            rest: mockRest({ hang: ['createWorkflow'] }),
          }),
          timeoutMs: 50,
          graceMs: 50,
          finishTimeoutMs: 50,
        },
      );
    const workflow = { nodes: [], connections: {} };
    const registering = {
      kind: 'case-error',
      message:
        'n8n had not registered workflow e2eS00000007w001 when the case was stopped',
    };
    // Waits for its registration: the stop ends that wait, and run() with it.
    const waiting = await settledWithin(
      2000,
      run(async (t) => {
        t.workflow(workflow);
        await t.activate();
      }),
    );
    expect(waiting.value).toMatchObject({
      outcome: 'timed-out',
      failures: [
        { kind: 'case-error', message: 'run() did not finish within 0.05 s' },
        registering,
      ],
    });
    // Waits for something of its own, which no stop can end.
    const stuck = await settledWithin(
      2000,
      run(async (t) => {
        t.workflow(workflow);
        await never();
      }),
    );
    expect(stuck.value).toMatchObject({
      outcome: 'timed-out',
      failures: [
        {
          kind: 'case-error',
          message:
            'run() did not finish within 0.05 s, and was still running 0.05 s after the runner stopped it',
        },
        registering,
      ],
    });
  });

  it('returns at once when the run stops, and stops the case with it', async () => {
    const runController = new AbortController();
    let ended;
    const c = {
      name: 'waits',
      async run(t) {
        try {
          for (;;) {
            await t.call('GET', '/topics');
            await pause(5);
          }
        } catch (error) {
          ended = error;
        }
      },
    };
    const running = runServerCase(c, {
      ...serverTestOptions(),
      signal: runController.signal,
      timeoutMs: 10000,
    });
    await pause(30);
    runController.abort(new Error('interrupted (SIGINT)'));
    expect(await settledWithin(500, running)).toMatchObject({
      value: { outcome: 'aborted' },
    });
    await pause(20);
    expect(ended).toMatchObject({
      name: 'CaseStopped',
      message: 't.call: the case was stopped (interrupted (SIGINT))',
    });
  });
});

describe('n8nRest', () => {
  /**
   * A stand-in n8n that sets up its owner, then answers each other call
   * with `answer(request, n)` (by default, never).
   */
  async function slowN8n(answer = never) {
    const n8n = await receiver((request, n) =>
      request.url === '/rest/owner/setup'
        ? [200, '{"data":{}}']
        : answer(request, n),
    );
    return { ...n8n, base: `http://127.0.0.1:${n8n.port}` };
  }

  it('gives up on a call n8n does not answer within its timeout', async () => {
    const n8n = await slowN8n();
    const rest = await n8nRest(n8n.base, { timeoutMs: 100 });
    const started = Date.now();
    const outcome = await settledWithin(
      2000,
      rest.createWorkflow({ id: 'w1' }),
    );
    expect(outcome.error?.message).toBe(
      'n8n POST /rest/workflows: no answer within 0.1 s',
    );
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('ends a call once its signal aborts', async () => {
    const n8n = await slowN8n();
    const rest = await n8nRest(n8n.base, { timeoutMs: 10000 });
    const controller = new AbortController();
    const { signal } = controller;
    const calls = {
      createCredential: rest.createCredential({ name: 'c' }, { signal }),
      activateWorkflow: rest.activateWorkflow('w1', 'v1', { signal }),
      // Wait for the public API key first, which other cases share.
      saveStaticData: rest.saveStaticData({ id: 'w1' }, {}, { signal }),
      testCredential: rest.testCredential('c1', { signal }),
    };
    await pause(50);
    const reason = new Error('t.activate: the case was stopped');
    controller.abort(reason);
    for (const [what, call] of Object.entries(calls)) {
      expect(await settledWithin(500, call), what).toEqual({ error: reason });
    }
  });

  it('asks for the public API key again after the call for it failed', async () => {
    let keys = 0;
    const n8n = await slowN8n((request) => {
      if (request.url === '/rest/api-keys') {
        return ++keys === 1 ? never() : [200, '{"data":{"rawApiKey":"k2"}}'];
      }
      return [200, '{"id":"w1","versionId":"v2"}'];
    });
    const rest = await n8nRest(n8n.base, { timeoutMs: 100 });
    const workflow = { id: 'w1', name: 'w', nodes: [], connections: {} };
    const first = await settledWithin(
      2000,
      rest.saveStaticData(workflow, { a: 1 }),
    );
    expect(first.error?.message).toBe(
      'n8n POST /rest/api-keys: no answer within 0.1 s',
    );
    expect(await rest.saveStaticData(workflow, { a: 1 })).toEqual({
      id: 'w1',
      versionId: 'v2',
    });
    expect(n8n.received.at(-1)).toMatchObject({
      method: 'PUT',
      url: '/api/v1/workflows/w1',
      headers: { 'x-n8n-api-key': 'k2' },
    });
  });

  it('tests a stored credential through the public API', async () => {
    const n8n = await slowN8n((request) => {
      if (request.url === '/rest/api-keys') {
        return [200, '{"data":{"rawApiKey":"k1"}}'];
      }
      if (request.url === '/api/v1/credentials/c1/test') {
        return [200, '{"status":"OK","message":"Connection successful!"}'];
      }
      return [404, '{"message":"not found"}'];
    });
    const rest = await n8nRest(n8n.base, { timeoutMs: 1000 });
    expect(await rest.testCredential('c1')).toEqual({
      status: 'OK',
      message: 'Connection successful!',
    });
    expect(n8n.received.find((r) => r.url === '/rest/api-keys')).toMatchObject({
      body: expect.stringContaining('"credential:read"'),
    });
    expect(n8n.received.at(-1)).toMatchObject({
      method: 'POST',
      url: '/api/v1/credentials/c1/test',
      headers: { 'x-n8n-api-key': 'k1' },
    });
    await expect(rest.testCredential('c2')).rejects.toThrow(
      'n8n POST /api/v1/credentials/c2/test -> 404: {"message":"not found"}',
    );
  });
});

describe('startN8n', () => {
  it('gives up at its deadline when n8n accepts the readiness check and never answers', async () => {
    const n8n = await receiver(never);
    const runDir = mkdtempSync(join(tmpdir(), 'e2e-start-'));
    const script = join(runDir, 'n8n.sh');
    // Stands in for `n8n start`: runs, but never exits.
    writeFileSync(script, 'exec sleep 30\n');
    const ctx = {
      node: '/bin/sh',
      n8n: script,
      runDir,
      userFolder: runDir,
      port: n8n.port,
      fakeUrl: '',
    };
    let child;
    try {
      const started = Date.now();
      const outcome = await settledWithin(
        3000,
        startN8n(ctx, {
          timeoutMs: 300,
          onSpawn: (spawned) => {
            child = spawned;
          },
        }),
      );
      expect(outcome.error?.message).toMatch(/^n8n did not become ready/);
      expect(Date.now() - started).toBeLessThan(1500);
      // The check reached the server, which accepted it and never answered.
      expect(n8n.received[0]).toMatchObject({
        method: 'GET',
        url: '/healthz/readiness',
      });
    } finally {
      child?.kill('SIGKILL');
      rmSync(runDir, { recursive: true, force: true });
    }
  });
});
