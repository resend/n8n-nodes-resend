import { createHmac } from 'node:crypto';
import type { ICredentialsDecrypted } from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';
import { describe, expect, it, vi } from 'vitest';
import { webhookEventOptions } from '../nodes/Resend/actions/webhook';
import { ResendTrigger } from '../nodes/Resend/ResendTrigger.node';
import { createHookMock, createWebhookMock } from './helpers/context';

const SIGNING_SECRET = `whsec_${Buffer.from('super-secret-value').toString('base64')}`;

function signPayload(
  payload: string,
  id: string,
  timestamp: string,
  secret = SIGNING_SECRET,
): string {
  const secretBytes = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const signature = createHmac('sha256', secretBytes)
    .update(`${id}.${timestamp}.${payload}`)
    .digest('base64');
  return `v1,${signature}`;
}

function signedWebhook(
  body: unknown,
  overrides: {
    headers?: Record<string, unknown>;
    events?: string[];
    timestamp?: string;
    credentials?: Record<string, Record<string, unknown>>;
    staticData?: Record<string, unknown>;
    webhookSetup?: 'automatic' | 'manual';
    /** The secret Resend signs the delivery with. */
    secret?: string;
    apiResponse?: unknown;
    requestError?: unknown;
  } = {},
) {
  const payload = JSON.stringify(body);
  const id = 'msg_1';
  const timestamp =
    overrides.timestamp ?? String(Math.floor(Date.now() / 1000));

  return createWebhookMock({
    parameters: {
      webhookSetup: overrides.webhookSetup ?? 'manual',
      events: overrides.events ?? ['email.sent'],
    },
    bodyData: body,
    request: { method: 'POST', rawBody: payload },
    headers: {
      'svix-id': id,
      'svix-timestamp': timestamp,
      'svix-signature': signPayload(payload, id, timestamp, overrides.secret),
      ...overrides.headers,
    },
    staticData: overrides.staticData ?? {
      webhookSigningSecret: SIGNING_SECRET,
    },
    credentials: overrides.credentials,
    apiResponse: overrides.apiResponse,
    requestError: overrides.requestError,
  });
}

const trigger = new ResendTrigger();

describe('ResendTrigger description', () => {
  it('registers a single POST webhook with a configurable path', () => {
    expect(trigger.description.webhooks).toEqual([
      {
        name: 'default',
        httpMethod: 'POST',
        responseMode: 'onReceived',
        path: '={{$parameter["path"]}}',
        isFullPath: true,
      },
    ]);
  });

  it('shows exactly one credential for each webhook setup', () => {
    expect(trigger.description.credentials).toEqual([
      {
        name: 'resendApi',
        required: true,
        displayOptions: { show: { webhookSetup: ['automatic'] } },
      },
      {
        name: 'resendWebhookSigningSecretApi',
        required: false,
        testedBy: 'resendWebhookSigningSecretTest',
        displayOptions: { show: { webhookSetup: ['manual'] } },
      },
    ]);
  });

  it('keeps existing v1 nodes on manual setup and defaults new nodes to automatic', () => {
    expect(trigger.description.version).toEqual([1, 1.1]);
    const setups = trigger.description.properties.filter(
      (property) => property.name === 'webhookSetup',
    );

    expect(
      setups.map((property) => ({
        default: property.default,
        versions: property.displayOptions?.show?.['@version'],
      })),
    ).toEqual([
      { default: 'manual', versions: [1] },
      { default: 'automatic', versions: [{ _cnd: { gte: 1.1 } }] },
    ]);
  });

  it('lists only namespaced event values', () => {
    const events = trigger.description.properties.find(
      (property) => property.name === 'events',
    );

    expect(events?.options?.length).toBeGreaterThan(0);
    for (const option of events?.options ?? []) {
      expect((option as { value: string }).value).toMatch(
        /^[a-z]+(\.[a-z_]+)+$/,
      );
    }
  });

  it('offers the same events as webhook create and update, including inbox events', () => {
    const events = trigger.description.properties.find(
      (property) => property.name === 'events',
    );
    const values = (events?.options ?? []).map(
      (option) => (option as { value: string }).value,
    );

    expect(values).toEqual(webhookEventOptions.map((option) => option.value));
    expect(values.filter((value) => value.startsWith('inbox.'))).toEqual([
      'inbox.created',
      'inbox.deleted',
      'inbox.draft.created',
      'inbox.draft.deleted',
      'inbox.draft.sent',
      'inbox.draft.updated',
      'inbox.email.received',
      'inbox.email.sent',
      'inbox.thread.assigned',
      'inbox.thread.created',
      'inbox.thread.folder.updated',
      'inbox.thread.labels.updated',
      'inbox.thread.unassigned',
      'inbox.updated',
    ]);
  });
});

describe('signing secret credential test', () => {
  const runTest = (webhookSigningSecret: unknown) =>
    trigger.methods.credentialTest.resendWebhookSigningSecretTest.call(
      {} as never,
      { data: { webhookSigningSecret } } as unknown as ICredentialsDecrypted,
    );

  it('accepts a well formed secret', async () => {
    await expect(runTest(SIGNING_SECRET)).resolves.toEqual({
      status: 'OK',
      message: 'Signing secret format is valid',
    });
  });

  it('rejects a secret without the whsec_ prefix', async () => {
    await expect(runTest('nope')).resolves.toMatchObject({ status: 'Error' });
  });

  it('rejects a missing secret', async () => {
    await expect(runTest(undefined)).resolves.toMatchObject({
      status: 'Error',
    });
  });

  it('rejects a secret with an empty base64 body', async () => {
    await expect(runTest('whsec_')).resolves.toEqual({
      status: 'Error',
      message: 'Signing secret is not valid base64',
    });
  });
});

describe('webhookMethods', () => {
  const {
    checkExists,
    create,
    delete: remove,
  } = trigger.webhookMethods.default;

  const automatic = (
    options: Parameters<typeof createHookMock>[0] = {},
  ): ReturnType<typeof createHookMock> =>
    createHookMock({
      ...options,
      credentials: { resendApi: { apiKey: 'x' } },
      parameters: { webhookSetup: 'automatic', ...options.parameters },
    });

  it('activates and deactivates a manual setup without an API credential', async () => {
    const { context, httpRequest, staticData } = createHookMock({
      parameters: { webhookSetup: 'manual' },
    });

    await expect(checkExists.call(context)).resolves.toBe(true);
    await expect(create.call(context)).resolves.toBe(true);
    await expect(remove.call(context)).resolves.toBe(true);
    expect(httpRequest).not.toHaveBeenCalled();
    expect(staticData).toEqual({});
  });

  it('ignores a leftover API credential and clears the data of a webhook registered before switching to manual', async () => {
    const { context, httpRequest, staticData } = createHookMock({
      parameters: { webhookSetup: 'manual' },
      credentials: { resendApi: { apiKey: 'x' } },
      staticData: { webhookId: 'wh_1', webhookSigningSecret: SIGNING_SECRET },
    });

    await expect(checkExists.call(context)).resolves.toBe(true);
    await expect(create.call(context)).resolves.toBe(true);
    expect(staticData).toEqual({
      webhookId: 'wh_1',
      webhookSigningSecret: SIGNING_SECRET,
    });
    await expect(remove.call(context)).resolves.toBe(true);
    expect(httpRequest).not.toHaveBeenCalled();
    expect(staticData).toEqual({});
  });

  it('reports no webhook when nothing was registered yet', async () => {
    const { context } = automatic({});

    await expect(checkExists.call(context)).resolves.toBe(false);
  });

  it('confirms an existing webhook', async () => {
    const { context, httpRequest } = automatic({
      staticData: { webhookId: 'wh_1' },
    });

    await expect(checkExists.call(context)).resolves.toBe(true);
    expect(httpRequest.mock.calls[0][1]).toMatchObject({
      url: 'https://api.resend.com/webhooks/wh_1',
      method: 'GET',
    });
  });

  it('forgets a webhook that no longer exists', async () => {
    const { context, staticData } = automatic({
      staticData: { webhookId: 'wh_1', webhookSigningSecret: SIGNING_SECRET },
      requestError: { httpCode: '404' },
    });

    await expect(checkExists.call(context)).resolves.toBe(false);
    expect(staticData).toEqual({});
  });

  it('surfaces other errors while checking', async () => {
    const { context } = automatic({
      staticData: { webhookId: 'wh_1' },
      requestError: { httpCode: '500' },
    });

    await expect(checkExists.call(context)).rejects.toBeInstanceOf(
      NodeApiError,
    );
  });

  it('registers the webhook and stores id and signing secret', async () => {
    const { context, httpRequest, staticData } = automatic({
      parameters: { events: ['email.sent', 'email.bounced'] },
      webhookUrl: 'https://n8n.test/webhook/resend',
      response: { id: 'wh_1', signing_secret: SIGNING_SECRET },
    });

    await expect(create.call(context)).resolves.toBe(true);
    expect(httpRequest.mock.calls[0][1]).toMatchObject({
      url: 'https://api.resend.com/webhooks',
      method: 'POST',
      body: {
        endpoint: 'https://n8n.test/webhook/resend',
        events: ['email.sent', 'email.bounced'],
      },
    });
    expect(staticData).toEqual({
      webhookId: 'wh_1',
      webhookSigningSecret: SIGNING_SECRET,
    });
  });

  it('reads the webhook id from a wrapped response', async () => {
    const { context, staticData } = automatic({
      parameters: { events: ['email.sent'] },
      response: { data: { id: 'wh_2', signing_secret: SIGNING_SECRET } },
    });

    await create.call(context);

    expect(staticData.webhookId).toBe('wh_2');
  });

  it('fails when Resend returns no webhook id', async () => {
    const { context } = automatic({
      parameters: { events: ['email.sent'] },
      response: {},
    });

    await expect(create.call(context)).rejects.toThrow(
      'Resend did not return a webhook ID',
    );
  });

  it('deletes the registered webhook and clears the stored data', async () => {
    const { context, httpRequest, staticData } = automatic({
      staticData: { webhookId: 'wh_1', webhookSigningSecret: SIGNING_SECRET },
    });

    await expect(remove.call(context)).resolves.toBe(true);
    expect(httpRequest.mock.calls[0][1]).toMatchObject({
      url: 'https://api.resend.com/webhooks/wh_1',
      method: 'DELETE',
    });
    expect(staticData).toEqual({});
  });

  it('ignores a webhook that was already removed', async () => {
    const { context, staticData } = automatic({
      staticData: { webhookId: 'wh_1' },
      requestError: { statusCode: 404 },
    });

    await expect(remove.call(context)).resolves.toBe(true);
    expect(staticData).toEqual({});
  });

  it('surfaces other errors while deleting', async () => {
    const { context } = automatic({
      staticData: { webhookId: 'wh_1' },
      requestError: { response: { status: 500 } },
    });

    await expect(remove.call(context)).rejects.toBeInstanceOf(NodeApiError);
  });

  it('does nothing when no webhook was stored', async () => {
    const { context, httpRequest } = automatic({});

    await expect(remove.call(context)).resolves.toBe(true);
    expect(httpRequest).not.toHaveBeenCalled();
  });
});

describe('webhook', () => {
  it('emits the payload for a subscribed event', async () => {
    const body = { type: 'email.sent', data: { email_id: 'e1' } };
    const { context } = signedWebhook(body);

    await expect(trigger.webhook.call(context)).resolves.toEqual({
      workflowData: [[{ json: body }]],
    });
  });

  it('accepts title cased Svix headers', async () => {
    const body = { type: 'email.sent' };
    const payload = JSON.stringify(body);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const { context } = createWebhookMock({
      parameters: { events: ['email.sent'] },
      bodyData: body,
      request: { method: 'POST', rawBody: payload },
      headers: {
        'Svix-Id': 'msg_1',
        'Svix-Timestamp': timestamp,
        'Svix-Signature': signPayload(payload, 'msg_1', timestamp),
      },
      staticData: { webhookSigningSecret: SIGNING_SECRET },
    });

    await expect(trigger.webhook.call(context)).resolves.toHaveProperty(
      'workflowData',
    );
  });

  it('reads the signing secret from the credential when none is stored', async () => {
    const body = { type: 'email.sent' };
    const { context } = signedWebhook(body, {
      staticData: {},
      credentials: {
        resendWebhookSigningSecretApi: { webhookSigningSecret: SIGNING_SECRET },
      },
    });

    await expect(trigger.webhook.call(context)).resolves.toHaveProperty(
      'workflowData',
    );
  });

  it('still accepts the stored secret of an automatically registered webhook after switching to manual', async () => {
    const otherSecret = `whsec_${Buffer.from('other-secret').toString('base64')}`;
    const { context } = signedWebhook(
      { type: 'email.sent' },
      {
        webhookSetup: 'manual',
        staticData: { webhookSigningSecret: SIGNING_SECRET },
        credentials: {
          resendWebhookSigningSecretApi: { webhookSigningSecret: otherSecret },
        },
      },
    );

    await expect(trigger.webhook.call(context)).resolves.toHaveProperty(
      'workflowData',
    );
  });

  it('uses only the stored secret with automatic setup', async () => {
    const { context, response } = signedWebhook(
      { type: 'email.sent' },
      {
        webhookSetup: 'automatic',
        staticData: {},
        credentials: {
          resendWebhookSigningSecretApi: {
            webhookSigningSecret: SIGNING_SECRET,
          },
        },
      },
    );

    await expect(trigger.webhook.call(context)).resolves.toEqual({
      noWebhookResponse: true,
    });
    expect(response.jsonBody).toEqual({
      error: 'Webhook signing secret is not configured',
    });
  });

  it('acknowledges events the workflow is not subscribed to without running it', async () => {
    const { context } = signedWebhook(
      { type: 'email.bounced' },
      {
        events: ['email.sent'],
      },
    );

    await expect(trigger.webhook.call(context)).resolves.toEqual({});
  });

  it('acknowledges payloads without an event type without running it', async () => {
    const { context } = signedWebhook({ data: {} });

    await expect(trigger.webhook.call(context)).resolves.toEqual({});
  });

  it('answers 401 when no signing secret is configured', async () => {
    const { context, response } = signedWebhook(
      { type: 'email.sent' },
      {
        staticData: {},
      },
    );

    await expect(trigger.webhook.call(context)).resolves.toEqual({
      noWebhookResponse: true,
    });
    expect(response.statusCode).toBe(401);
    expect(response.jsonBody).toEqual({
      error: 'Webhook signing secret is not configured',
    });
  });

  describe.each(['whsec_', 'whsec_   ', 'whsec_!!!', 'whsec_=='])(
    'with the secret "%s", which decodes to an empty key',
    (emptySecret) => {
      it.each([
        {
          webhookSetup: 'manual' as const,
          staticData: {},
          credentials: {
            resendWebhookSigningSecretApi: {
              webhookSigningSecret: emptySecret,
            },
          },
        },
        {
          webhookSetup: 'automatic' as const,
          staticData: { webhookSigningSecret: emptySecret },
        },
      ])(
        'rejects a payload signed with an empty key with $webhookSetup setup',
        async (setup) => {
          const { context, response } = signedWebhook(
            { type: 'email.sent' },
            { ...setup, secret: 'whsec_' },
          );

          await expect(trigger.webhook.call(context)).resolves.toEqual({
            noWebhookResponse: true,
          });
          expect(response.statusCode).toBe(401);
        },
      );
    },
  );

  it('answers 401 when Svix headers are missing', async () => {
    const { context, response } = signedWebhook(
      { type: 'email.sent' },
      {
        headers: { 'svix-signature': '' },
      },
    );

    await trigger.webhook.call(context);

    expect(response.statusCode).toBe(401);
    expect(response.jsonBody).toEqual({
      error: 'Missing Svix signature headers',
    });
  });

  it('rejects a tampered payload', async () => {
    const { context, response } = signedWebhook({ type: 'email.sent' });
    const tampered = createWebhookMock({
      parameters: { events: ['email.sent'] },
      bodyData: { type: 'email.sent' },
      request: { method: 'POST', rawBody: '{"type":"email.opened"}' },
      headers: (
        context as unknown as { getHeaderData: () => Record<string, unknown> }
      ).getHeaderData(),
      staticData: { webhookSigningSecret: SIGNING_SECRET },
    });

    await expect(trigger.webhook.call(tampered.context)).resolves.toEqual({
      noWebhookResponse: true,
    });
    expect(tampered.response.jsonBody).toEqual({
      error: 'Invalid webhook signature',
    });
    expect(response.statusCode).toBeUndefined();
  });

  it('rejects a stale timestamp', async () => {
    const stale = String(Math.floor(Date.now() / 1000) - 60 * 60);
    const { context, response } = signedWebhook(
      { type: 'email.sent' },
      {
        timestamp: stale,
      },
    );

    await trigger.webhook.call(context);

    expect(response.jsonBody).toEqual({ error: 'Invalid webhook signature' });
  });

  it('rejects a non numeric timestamp', async () => {
    const { context, response } = signedWebhook(
      { type: 'email.sent' },
      {
        headers: { 'svix-timestamp': 'yesterday' },
      },
    );

    await trigger.webhook.call(context);

    expect(response.jsonBody).toEqual({ error: 'Invalid webhook signature' });
  });

  it('accepts millisecond timestamps', async () => {
    const { context } = signedWebhook(
      { type: 'email.sent' },
      {
        timestamp: String(Date.now()),
      },
    );

    await expect(trigger.webhook.call(context)).resolves.toHaveProperty(
      'workflowData',
    );
  });

  it('verifies a buffer raw body', async () => {
    const body = { type: 'email.sent' };
    const payload = JSON.stringify(body);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const { context } = createWebhookMock({
      parameters: { events: ['email.sent'] },
      bodyData: body,
      request: { method: 'POST', rawBody: Buffer.from(payload) },
      headers: {
        'svix-id': 'msg_1',
        'svix-timestamp': timestamp,
        'svix-signature': signPayload(payload, 'msg_1', timestamp),
      },
      staticData: { webhookSigningSecret: SIGNING_SECRET },
    });

    await expect(trigger.webhook.call(context)).resolves.toHaveProperty(
      'workflowData',
    );
  });

  it('accepts one valid signature among several', async () => {
    const body = { type: 'email.sent' };
    const payload = JSON.stringify(body);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const { context } = createWebhookMock({
      parameters: { events: ['email.sent'] },
      bodyData: body,
      request: { method: 'POST', rawBody: payload },
      headers: {
        'svix-id': 'msg_1',
        'svix-timestamp': timestamp,
        'svix-signature': `v1,${Buffer.from('wrong').toString('base64')} ${signPayload(payload, 'msg_1', timestamp)}`,
      },
      staticData: { webhookSigningSecret: SIGNING_SECRET },
    });

    await expect(trigger.webhook.call(context)).resolves.toHaveProperty(
      'workflowData',
    );
  });
});

describe('webhook after a signing secret rotation', () => {
  const ROTATED_SECRET = `whsec_${Buffer.from('rotated-secret').toString('base64')}`;
  const body = { type: 'email.sent' };

  // From 24 hours after a rotation, Resend signs with the new secret only,
  // while the Trigger still holds the one it got on activation. Each test
  // uses its own webhook id: the Trigger remembers when it last asked
  // Resend about a webhook.
  const afterRotation = (
    webhookId: string,
    overrides: Parameters<typeof signedWebhook>[1] = {},
  ) =>
    signedWebhook(body, {
      webhookSetup: 'automatic',
      secret: ROTATED_SECRET,
      staticData: { webhookId, webhookSigningSecret: SIGNING_SECRET },
      apiResponse: {
        object: 'webhook',
        id: webhookId,
        signing_secret: ROTATED_SECRET,
      },
      ...overrides,
    });

  it('asks Resend for the current secret, runs the workflow and keeps the secret', async () => {
    const { context, httpRequest, staticData } = afterRotation('wh_rotated');

    await expect(trigger.webhook.call(context)).resolves.toEqual({
      workflowData: [[{ json: body }]],
    });
    expect(httpRequest).toHaveBeenCalledTimes(1);
    expect(httpRequest.mock.calls[0][0]).toBe('resendApi');
    expect(httpRequest.mock.calls[0][1]).toMatchObject({
      url: 'https://api.resend.com/webhooks/wh_rotated',
      method: 'GET',
    });
    expect(staticData).toEqual({
      webhookId: 'wh_rotated',
      webhookSigningSecret: ROTATED_SECRET,
    });
  });

  it('replaces a stored secret that decodes to an empty key', async () => {
    const { context, staticData } = afterRotation('wh_empty_secret', {
      staticData: {
        webhookId: 'wh_empty_secret',
        webhookSigningSecret: 'whsec_',
      },
    });

    await expect(trigger.webhook.call(context)).resolves.toHaveProperty(
      'workflowData',
    );
    expect(staticData.webhookSigningSecret).toBe(ROTATED_SECRET);
  });

  it('does not ask Resend when the stored secret verifies the delivery', async () => {
    const { context, httpRequest } = afterRotation('wh_current', {
      secret: SIGNING_SECRET,
    });

    await expect(trigger.webhook.call(context)).resolves.toHaveProperty(
      'workflowData',
    );
    expect(httpRequest).not.toHaveBeenCalled();
  });

  it('asks Resend at most once a minute about the same webhook', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const first = afterRotation('wh_throttled');
      await trigger.webhook.call(first.context);
      expect(first.httpRequest).toHaveBeenCalledTimes(1);

      const second = afterRotation('wh_throttled');
      await expect(trigger.webhook.call(second.context)).resolves.toEqual({
        noWebhookResponse: true,
      });
      expect(second.httpRequest).not.toHaveBeenCalled();
      expect(second.response.statusCode).toBe(401);

      vi.setSystemTime(Date.now() + 60 * 1000);
      const third = afterRotation('wh_throttled');
      await expect(trigger.webhook.call(third.context)).resolves.toHaveProperty(
        'workflowData',
      );
      expect(third.httpRequest).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not ask Resend with manual setup', async () => {
    const { context, httpRequest, response } = afterRotation('wh_manual', {
      webhookSetup: 'manual',
    });

    await trigger.webhook.call(context);

    expect(httpRequest).not.toHaveBeenCalled();
    expect(response.statusCode).toBe(401);
  });

  it('does not ask Resend about a delivery with a stale timestamp', async () => {
    const { context, httpRequest, response } = afterRotation('wh_stale', {
      timestamp: String(Math.floor(Date.now() / 1000) - 60 * 60),
    });

    await trigger.webhook.call(context);

    expect(httpRequest).not.toHaveBeenCalled();
    expect(response.statusCode).toBe(401);
  });

  it('answers 401 when Resend cannot be asked, and waits a minute before asking again', async () => {
    const first = afterRotation('wh_unreachable', {
      requestError: { httpCode: '500' },
    });

    await expect(trigger.webhook.call(first.context)).resolves.toEqual({
      noWebhookResponse: true,
    });
    expect(first.httpRequest).toHaveBeenCalledTimes(1);
    expect(first.response.statusCode).toBe(401);
    expect(first.response.jsonBody).toEqual({
      error: 'Invalid webhook signature',
    });
    expect(first.staticData.webhookSigningSecret).toBe(SIGNING_SECRET);

    // The next delivery, with the same stored data: the failed request
    // counts toward the once-a-minute limit.
    const second = afterRotation('wh_unreachable', {
      staticData: first.staticData,
      requestError: { httpCode: '500' },
    });
    await expect(trigger.webhook.call(second.context)).resolves.toEqual({
      noWebhookResponse: true,
    });
    expect(second.httpRequest).not.toHaveBeenCalled();
    expect(second.response.statusCode).toBe(401);
  });

  it('answers 401 and keeps the stored secret when the current one does not verify the delivery either', async () => {
    const otherSecret = `whsec_${Buffer.from('other-secret').toString('base64')}`;
    const { context, response, staticData } = afterRotation('wh_forged', {
      secret: otherSecret,
    });

    await expect(trigger.webhook.call(context)).resolves.toEqual({
      noWebhookResponse: true,
    });
    expect(response.statusCode).toBe(401);
    expect(response.jsonBody).toEqual({ error: 'Invalid webhook signature' });
    expect(staticData.webhookSigningSecret).toBe(SIGNING_SECRET);
  });
});
