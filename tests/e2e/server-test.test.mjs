import assert from 'node:assert/strict';
import dns from 'node:dns';
import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createFake } from '../../e2e/fake/engine.mjs';
import { signSvix } from '../../e2e/fake/webhooks.mjs';
import { CASE_CALL_STEP } from '../../e2e/runner/expect.mjs';
import {
  createServerTest,
  failureOf,
  ServerFailure,
} from '../../e2e/runner/server.mjs';
import { loadSpec } from '../../e2e/spec/load.mjs';
import { ResendTrigger } from '../../nodes/Resend/ResendTrigger.node';
import { createWebhookMock } from '../helpers/context';

const { spec } = loadSpec();
const SECRET = 'whsec_c2VydmVyLXRlc3Qtc2VjcmV0LWtleQ==';

const servers = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise((resolve) => {
          server.closeAllConnections?.();
          server.close(resolve);
        }),
    ),
  );
});

/** A local server standing in for n8n; records requests, answers 200. */
async function fakeN8n(respond = () => [200, '{"message":"ok"}']) {
  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const request = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      received.push(request);
      const [status, body, headers = {}] = respond(request);
      res.writeHead(status, { 'content-type': 'text/plain', ...headers });
      res.end(body);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return { received, url: `http://localhost:${server.address().port}` };
}

/** n8n's REST client, recording the calls. */
function mockRest({ failCreate } = {}) {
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
    },
    async deactivateWorkflow(id) {
      calls.push(['deactivateWorkflow', id]);
    },
  };
}

function setup({ n8nUrl = 'http://localhost:1', rest = mockRest() } = {}) {
  const fake = createFake({ spec });
  const account = fake.createAccount({});
  fake.registerKey('re_node_key', { account });
  fake.registerKey('re_call_key', { account, step: CASE_CALL_STEP });
  const { test: t, finish } = createServerTest({
    fake,
    account,
    n8nUrl,
    rest,
    userFolder: '/nonexistent/e2e-user-folder',
    n8nDir: '/nonexistent/n8n',
    nodeKey: 're_node_key',
    callKey: 're_call_key',
    slug: 'e2e-c7',
    caseName: 'trigger: unit',
    workflowIdBase: 'e2eS00000007',
  });
  return { fake, account, rest, t, finish };
}

/** What the node's Trigger answers for `request`, given `secret`. */
async function triggerVerdict(request, secret) {
  const { context, response } = createWebhookMock({
    parameters: { webhookSetup: 'automatic', events: ['email.sent'] },
    bodyData: JSON.parse(request.body),
    headers: request.headers,
    request: { method: 'POST', rawBody: request.body },
    staticData: { webhookSigningSecret: secret },
  });
  const result = await new ResendTrigger().webhook.call(context);
  return response.statusCode ?? (result.workflowData ? 'started' : 'ignored');
}

describe('ServerTest', () => {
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
    const n8n = await fakeN8n();
    const { t, account } = setup({ n8nUrl: n8n.url });
    const res = await t.postSigned('my-path', {
      type: 'email.sent',
      data: { email_id: 'e1' },
      secret: SECRET,
    });
    expect(res).toBeInstanceOf(Response);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('{"message":"ok"}');
    const [sent] = n8n.received;
    expect(sent.method).toBe('POST');
    expect(sent.url).toBe('/webhook/my-path');
    expect(sent.headers.host).toBe(new URL(n8n.url).host);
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
    expect(await triggerVerdict(sent, SECRET)).toBe('started');
    for (const tamper of ['signature', 'body', 'timestamp']) {
      await t.postSigned('/webhook/my-path', {
        type: 'email.sent',
        secret: SECRET,
        tamper,
      });
      expect(await triggerVerdict(n8n.received.at(-1), SECRET), tamper).toBe(
        401,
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
    const n8n = await fakeN8n();
    const { t } = setup({ n8nUrl: n8n.url });
    await expect(t.postSigned('auto', { type: 'email.sent' })).rejects.toThrow(
      /no webhook in the account/,
    );
    const created = await t.call('POST', '/webhooks', {
      endpoint: `${n8n.url}/webhook/auto`,
      events: ['email.sent'],
    });
    expect(created.status).toBe(201);
    await t.postSigned('auto', { type: 'email.sent' });
    expect(
      await triggerVerdict(n8n.received.at(-1), created.body.signing_secret),
    ).toBe('started');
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
    const n8n = await fakeN8n(() => [302, '', { location: '/next' }]);
    const { t } = setup();
    const res = await t.open(`${n8n.url}/webhook-waiting/1?approved=true`, {
      userAgent: 'Mozilla/5.0 Teams/1.6',
    });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/next');
    expect(n8n.received[0]).toMatchObject({
      method: 'GET',
      url: '/webhook-waiting/1?approved=true',
      headers: { 'user-agent': 'Mozilla/5.0 Teams/1.6' },
    });
    await t.open(`${n8n.url}/form`, { form: { answer: 'yes' } });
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
