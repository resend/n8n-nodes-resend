import assert from 'node:assert/strict';
import dns from 'node:dns';
import { afterEach, describe, expect, it } from 'vitest';
import { createFake } from '../../e2e/fake/engine.mjs';
import { signSvix } from '../../e2e/fake/webhooks.mjs';
import { operationsOfWorkflows } from '../../e2e/runner/coverage.mjs';
import { CASE_CALL_STEP } from '../../e2e/runner/expect.mjs';
import {
  createServerTest,
  failureOf,
  ServerFailure,
} from '../../e2e/runner/server.mjs';
import { loadSpec } from '../../e2e/spec/load.mjs';
import { outboxFolder, removeUserFolders } from './helpers/n8n-db.mjs';
import { closeServers, receiver, triggerVerdict } from './helpers/servers.mjs';

const { spec } = loadSpec();
const SECRET = 'whsec_c2VydmVyLXRlc3Qtc2VjcmV0LWtleQ==';

afterEach(closeServers);
afterEach(removeUserFolders);

/**
 * n8n's REST client, recording the calls. `onPublish(id, action)` stands
 * for what n8n does as it answers a publish or unpublish request (such as
 * adding a publication outbox row); `failPublish` makes n8n refuse them.
 */
function mockRest({ failCreate, failPublish, onPublish } = {}) {
  const calls = [];
  let n = 0;
  return {
    calls,
    async createCredential(credential) {
      calls.push(['createCredential', credential]);
      return { id: `cred${++n}` };
    },
    async createWorkflow(workflow) {
      calls.push(['createWorkflow', workflow]);
      if (failCreate) throw new Error('n8n POST /rest/workflows -> 400: bad');
      return { id: workflow.id, versionId: `v-${workflow.id}` };
    },
    async saveStaticData(workflow, staticData) {
      calls.push(['saveStaticData', workflow.id, staticData]);
      return { id: workflow.id, versionId: `v2-${workflow.id}` };
    },
    async activateWorkflow(id, versionId) {
      calls.push(['activateWorkflow', id, versionId]);
      if (failPublish) {
        throw new Error(
          `n8n POST /rest/workflows/${id}/activate -> 400: Cannot publish workflow`,
        );
      }
      onPublish?.(id, 'activate');
    },
    async deactivateWorkflow(id) {
      calls.push(['deactivateWorkflow', id]);
      onPublish?.(id, 'deactivate');
    },
  };
}

function setup({
  n8nUrl = 'http://localhost:1',
  rest = mockRest(),
  userFolder = '/nonexistent/e2e-user-folder',
  publishTimeoutMs,
  waitTracker,
} = {}) {
  const fake = createFake({ spec });
  const account = fake.createAccount({});
  fake.registerKey('re_node_key', { account });
  fake.registerKey('re_call_key', { account, step: CASE_CALL_STEP });
  const {
    test: t,
    finish,
    registered,
  } = createServerTest({
    fake,
    account,
    n8nUrl,
    rest,
    userFolder,
    n8nDir: '/nonexistent/n8n',
    nodeKey: 're_node_key',
    callKey: 're_call_key',
    slug: 'e2e-c7',
    caseName: 'trigger: unit',
    workflowIdBase: 'e2eS00000007',
    publishTimeoutMs,
    waitTracker,
  });
  return { fake, account, rest, t, finish, registered };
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
