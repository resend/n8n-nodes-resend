import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  type ICredentialsDecrypted,
  type ICredentialTestFunctions,
  type IDataObject,
  type IHookFunctions,
  type IHttpRequestMethods,
  type INode,
  type INodeCredentialTestResult,
  type INodeType,
  type INodeTypeDescription,
  type IWebhookFunctions,
  type IWebhookResponseData,
  type JsonObject,
  NodeApiError,
  NodeConnectionTypes,
  NodeOperationError,
} from 'n8n-workflow';
import { webhookEventOptions } from './actions/webhook/events';

const WEBHOOK_TOLERANCE_MS = 5 * 60 * 1000;

function getHeaderValue(
  headers: Record<string, unknown>,
  name: string,
): string {
  const exactMatch = headers[name];
  const titleCaseMatch =
    headers[
      name
        .split('-')
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join('-')
    ];
  const raw = exactMatch ?? titleCaseMatch;
  return ((Array.isArray(raw) ? raw[0] : raw) as string) || '';
}

function parseSvixTimestamp(timestamp: string): number | null {
  const numeric = Number(timestamp);
  if (!Number.isFinite(numeric)) {
    return null;
  }
  return numeric > 1e12 ? numeric : numeric * 1000;
}

function isTimestampFresh(svixTimestamp: string): boolean {
  const timestampMs = parseSvixTimestamp(svixTimestamp);
  return (
    !!timestampMs && Math.abs(Date.now() - timestampMs) <= WEBHOOK_TOLERANCE_MS
  );
}

async function verifySvixSignature(
  payload: string,
  svixId: string,
  svixTimestamp: string,
  svixSignature: string,
  webhookSigningSecret: string,
  node: INode,
): Promise<void> {
  if (!isTimestampFresh(svixTimestamp)) {
    throw new NodeOperationError(
      node,
      'Webhook signature timestamp is outside the allowed tolerance',
    );
  }

  const secret = webhookSigningSecret.replace(/^whsec_/, '');
  const secretBytes = Buffer.from(secret, 'base64');
  if (secretBytes.length === 0) {
    throw new NodeOperationError(node, 'Webhook signing secret is empty');
  }

  const signedPayload = `${svixId}.${svixTimestamp}.${payload}`;
  const expectedSignature = createHmac('sha256', secretBytes)
    .update(signedPayload)
    .digest('base64');
  const expectedBytes = Buffer.from(expectedSignature, 'base64');

  const signatures = svixSignature.split(' ');

  for (const sig of signatures) {
    const [version, signature] = sig.split(',');
    if (version === 'v1') {
      const signatureBytes = Buffer.from(signature, 'base64');
      if (
        signatureBytes.length === expectedBytes.length &&
        timingSafeEqual(signatureBytes, expectedBytes)
      ) {
        return;
      }
    }
  }
  throw new NodeOperationError(node, 'Invalid webhook signature');
}

async function verifySvixSignatureWithAny(
  payload: string,
  svixId: string,
  svixTimestamp: string,
  svixSignature: string,
  webhookSigningSecrets: string[],
  node: INode,
): Promise<void> {
  let lastError: unknown;
  for (const secret of webhookSigningSecrets) {
    try {
      await verifySvixSignature(
        payload,
        svixId,
        svixTimestamp,
        svixSignature,
        secret,
        node,
      );
      return;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

async function resendApiRequest(
  this: IHookFunctions | IWebhookFunctions,
  method: IHttpRequestMethods,
  endpoint: string,
  body?: IDataObject,
): Promise<IDataObject> {
  return (await this.helpers.httpRequestWithAuthentication.call(
    this,
    'resendApi',
    {
      url: `https://api.resend.com${endpoint}`,
      method,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'n8n-nodes-resend',
      },
      json: true,
      ...(body ? { body } : {}),
    },
  )) as IDataObject;
}

/** The signing secret in Resend's reply about a webhook, if any. */
function readSigningSecret(response: IDataObject): string | undefined {
  const secret =
    response.signing_secret ??
    (response.data as IDataObject | undefined)?.signing_secret;
  return typeof secret === 'string' ? secret : undefined;
}

function isNotFoundError(error: unknown): boolean {
  const e = error as {
    httpCode?: string | number;
    statusCode?: string | number;
    response?: { status?: number };
  };
  const code = e?.httpCode ?? e?.statusCode ?? e?.response?.status;
  return String(code) === '404';
}

type WebhookSetup = 'automatic' | 'manual';

function getWebhookSetup(
  context: IHookFunctions | IWebhookFunctions,
): WebhookSetup {
  return context.getNodeParameter('webhookSetup', 'manual') === 'automatic'
    ? 'automatic'
    : 'manual';
}

const SECRET_REFRESH_INTERVAL_MS = 60 * 1000;
/**
 * The webhooks this process asked Resend about in the last minute, and
 * when. Each n8n process that receives webhooks keeps its own: nodes get
 * no shared store, so with several the limit is once a minute per process.
 */
const secretRefreshes = new Map<string, number>();

/**
 * The webhook's current signing secret, asked from Resend, for a delivery
 * the stored secret doesn't verify. A rotation (Webhook → Rotate Signing
 * Secret, or the dashboard) gives the webhook a new secret, and from 24
 * hours later Resend signs with that one only. Undefined with manual setup,
 * for a delivery outside the timestamp tolerance, when this process asked
 * Resend about this webhook less than a minute ago, or when the request
 * fails. The once-a-minute limit keeps forged deliveries from turning into
 * a stream of API requests.
 */
async function fetchCurrentSigningSecret(
  context: IWebhookFunctions,
  webhookData: IDataObject,
  svixTimestamp: string,
): Promise<string | undefined> {
  const webhookId = webhookData.webhookId;
  if (
    getWebhookSetup(context) !== 'automatic' ||
    typeof webhookId !== 'string' ||
    !isTimestampFresh(svixTimestamp)
  ) {
    return undefined;
  }
  const now = Date.now();
  for (const [id, askedAt] of secretRefreshes) {
    if (now - askedAt >= SECRET_REFRESH_INTERVAL_MS) {
      secretRefreshes.delete(id);
    }
  }
  if (secretRefreshes.has(webhookId)) {
    return undefined;
  }
  secretRefreshes.set(webhookId, now);
  try {
    return readSigningSecret(
      await resendApiRequest.call(
        context,
        'GET',
        `/webhooks/${encodeURIComponent(webhookId)}`,
      ),
    );
  } catch {
    return undefined;
  }
}

const webhookSetupOptions = [
  {
    name: 'Automatic',
    value: 'automatic',
    description:
      'Use a Resend API key to create the webhook in Resend when the workflow is activated and delete it when it is deactivated. The signing secret is stored automatically.',
  },
  {
    name: 'Manual',
    value: 'manual',
    description:
      'Copy the webhook URL into your Resend dashboard yourself and add the webhook signing secret from Resend as a credential',
  },
];

export class ResendTrigger implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'Resend Trigger',
    name: 'resendTrigger',
    icon: {
      light: 'file:resend-icon-black.svg',
      dark: 'file:resend-icon-white.svg',
    },
    group: ['trigger'],
    version: [1, 1.1],
    description:
      'Triggers workflows when Resend events occur, such as emails being sent, delivered, opened, or bounced or contacts and domains changing. Includes secure webhook signature verification.',
    subtitle:
      '={{(() => { const events = $parameter["events"] ?? []; const actionLabels = { created: "create", deleted: "delete", updated: "update", sent: "send", opened: "open", clicked: "click", bounced: "bounce", complained: "complain", delivered: "deliver", delivery_delayed: "delay", failed: "fail", received: "receive", scheduled: "schedule", suppressed: "suppress", added: "add", removed: "remove", assigned: "assign", unassigned: "unassign" }; return events.map((event) => { const parts = event.split("."); const action = parts.pop(); const resource = parts.join("."); if (!resource || !action) { return event; } const actionLabel = actionLabels[action] ?? action.replace(/_/g, " "); return actionLabel + ": " + resource; }).join(", "); })() }}',
    defaults: {
      name: 'Resend Trigger',
    },
    credentials: [
      {
        name: 'resendApi',
        required: true,
        displayOptions: {
          show: {
            webhookSetup: ['automatic'],
          },
        },
      },
      {
        name: 'resendWebhookSigningSecretApi',
        required: false,
        testedBy: 'resendWebhookSigningSecretTest',
        displayOptions: {
          show: {
            webhookSetup: ['manual'],
          },
        },
      },
    ],
    triggerPanel: {
      header:
        'With Webhook Setup set to Automatic, the webhook is created in Resend when you listen for a test event or activate the workflow. With Manual, copy the webhook URL below into your Resend dashboard webhook configuration.',
      executionsHelp: {
        inactive:
          'Webhooks have two modes: test and production.<br><br><b>Use test mode while you build your workflow</b>. Click the "Listen for test event" button, then paste the test URL into your Resend webhook configuration. The webhook executions will show up in the editor.<br><br><b>Use production mode to run your workflow automatically</b>. Activate the workflow, then paste the production URL into your Resend webhook configuration. These executions will show up in the executions list, but not in the editor.',
        active:
          'Webhooks have two modes: test and production.<br><br><b>Use test mode while you build your workflow</b>. Click the "Listen for test event" button, then paste the test URL into your Resend webhook configuration. The webhook executions will show up in the editor.<br><br><b>Use production mode to run your workflow automatically</b>. Since the workflow is activated, you can paste the production URL into your Resend webhook configuration. These executions will show up in the executions list, but not in the editor.',
      },
      activationHint:
        "Once you've finished building your workflow, activate it to use the production webhook URL in your Resend dashboard.",
    },
    inputs: [],
    outputs: [NodeConnectionTypes.Main],
    webhooks: [
      {
        name: 'default',
        httpMethod: 'POST',
        responseMode: 'onReceived',
        path: '={{$parameter["path"]}}',
        isFullPath: true,
      },
    ],
    properties: [
      {
        displayName: 'Webhook Setup',
        name: 'webhookSetup',
        type: 'options',
        noDataExpression: true,
        required: true,
        options: webhookSetupOptions,
        default: 'manual',
        description: 'How the webhook is registered in Resend',
        displayOptions: {
          show: {
            '@version': [1],
          },
        },
      },
      {
        displayName: 'Webhook Setup',
        name: 'webhookSetup',
        type: 'options',
        noDataExpression: true,
        required: true,
        options: webhookSetupOptions,
        default: 'automatic',
        description: 'How the webhook is registered in Resend',
        displayOptions: {
          show: {
            '@version': [{ _cnd: { gte: 1.1 } }],
          },
        },
      },
      {
        displayName: 'Path',
        name: 'path',
        type: 'string',
        default: 'resend',
        placeholder: 'resend',
        required: true,
        description:
          'The path for the webhook URL. This will completely replace the UUID segment in the webhook URL. For example, if you set this to "test1", your webhook URL will be https://your-n8n-domain/webhook-test/test1',
      },
      {
        displayName: 'Events',
        name: 'events',
        type: 'multiOptions',
        required: true,
        default: ['email.sent'],
        options: webhookEventOptions,
        description: 'Select the Resend event types to listen for',
      },
    ],
  };

  methods = {
    credentialTest: {
      async resendWebhookSigningSecretTest(
        this: ICredentialTestFunctions,
        credential: ICredentialsDecrypted,
      ): Promise<INodeCredentialTestResult> {
        const secret =
          typeof credential.data?.webhookSigningSecret === 'string'
            ? credential.data.webhookSigningSecret.trim()
            : '';
        if (!secret.startsWith('whsec_')) {
          return {
            status: 'Error',
            message:
              'Signing secret must start with "whsec_". Copy it from the webhook settings page in your Resend dashboard.',
          };
        }
        const encoded = secret.slice('whsec_'.length);
        if (!encoded || Buffer.from(encoded, 'base64').length === 0) {
          return {
            status: 'Error',
            message: 'Signing secret is not valid base64',
          };
        }
        return { status: 'OK', message: 'Signing secret format is valid' };
      },
    },
  };

  webhookMethods = {
    default: {
      async checkExists(this: IHookFunctions): Promise<boolean> {
        if (getWebhookSetup(this) === 'manual') {
          return true;
        }
        const webhookData = this.getWorkflowStaticData('node');
        if (!webhookData.webhookId) {
          return false;
        }
        try {
          await resendApiRequest.call(
            this,
            'GET',
            `/webhooks/${encodeURIComponent(String(webhookData.webhookId))}`,
          );
          return true;
        } catch (error) {
          if (isNotFoundError(error)) {
            delete webhookData.webhookId;
            delete webhookData.webhookSigningSecret;
            return false;
          }
          throw new NodeApiError(this.getNode(), error as JsonObject);
        }
      },
      async create(this: IHookFunctions): Promise<boolean> {
        if (getWebhookSetup(this) === 'manual') {
          return true;
        }
        const webhookUrl = this.getNodeWebhookUrl('default');
        const events = this.getNodeParameter('events') as string[];
        const response = await resendApiRequest.call(
          this,
          'POST',
          '/webhooks',
          {
            endpoint: webhookUrl,
            events,
          },
        );
        const webhookId =
          (response.id as string | undefined) ??
          ((response.data as IDataObject | undefined)?.id as
            | string
            | undefined);
        if (!webhookId) {
          throw new NodeOperationError(
            this.getNode(),
            'Resend did not return a webhook ID when creating the webhook',
          );
        }
        const signingSecret = readSigningSecret(response);
        const webhookData = this.getWorkflowStaticData('node');
        webhookData.webhookId = webhookId;
        if (signingSecret) {
          webhookData.webhookSigningSecret = signingSecret;
        }
        return true;
      },
      async delete(this: IHookFunctions): Promise<boolean> {
        const webhookData = this.getWorkflowStaticData('node');
        if (webhookData.webhookId && getWebhookSetup(this) === 'automatic') {
          try {
            await resendApiRequest.call(
              this,
              'DELETE',
              `/webhooks/${encodeURIComponent(String(webhookData.webhookId))}`,
            );
          } catch (error) {
            if (!isNotFoundError(error)) {
              throw new NodeApiError(this.getNode(), error as JsonObject);
            }
          }
        }
        delete webhookData.webhookId;
        delete webhookData.webhookSigningSecret;
        return true;
      },
    },
  };

  async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
    const bodyData = this.getBodyData();
    const headers = this.getHeaderData();
    const request = this.getRequestObject();
    const subscribedEvents = this.getNodeParameter('events') as string[];
    const webhookData = this.getWorkflowStaticData('node');
    const signingSecrets: string[] = [];
    if (getWebhookSetup(this) === 'manual') {
      const credentials = await this.getCredentials(
        'resendWebhookSigningSecretApi',
      ).catch(() => undefined);
      if (typeof credentials?.webhookSigningSecret === 'string') {
        signingSecrets.push(credentials.webhookSigningSecret.trim());
      }
    }
    if (typeof webhookData.webhookSigningSecret === 'string') {
      signingSecrets.push(webhookData.webhookSigningSecret.trim());
    }
    const candidateSecrets = [...new Set(signingSecrets.filter(Boolean))];
    if (candidateSecrets.length === 0) {
      const res = this.getResponseObject();
      res
        .status(401)
        .json({ error: 'Webhook signing secret is not configured' });
      return {
        noWebhookResponse: true,
      };
    }
    try {
      const rawBody =
        (request as { rawBody?: unknown }).rawBody ??
        (request as { body?: unknown }).body;
      const payload =
        typeof rawBody === 'string'
          ? rawBody
          : Buffer.isBuffer(rawBody)
            ? rawBody.toString('utf8')
            : JSON.stringify(bodyData ?? {});

      const svixId = getHeaderValue(headers, 'svix-id');
      const svixTimestamp = getHeaderValue(headers, 'svix-timestamp');
      const svixSignature = getHeaderValue(headers, 'svix-signature');

      if (!svixId || !svixTimestamp || !svixSignature) {
        const res = this.getResponseObject();
        res.status(401).json({ error: 'Missing Svix signature headers' });
        return {
          noWebhookResponse: true,
        };
      }

      const verify = async (secrets: string[]) =>
        await verifySvixSignatureWithAny(
          payload,
          svixId,
          svixTimestamp,
          svixSignature,
          secrets,
          this.getNode(),
        );
      try {
        await verify(candidateSecrets);
      } catch {
        const currentSecret = await fetchCurrentSigningSecret(
          this,
          webhookData,
          svixTimestamp,
        );
        if (!currentSecret || candidateSecrets.includes(currentSecret)) {
          throw new NodeOperationError(
            this.getNode(),
            'Invalid webhook signature',
          );
        }
        await verify([currentSecret]);
        // n8n saves the static data a webhook call changes, so the next
        // delivery verifies without asking Resend.
        webhookData.webhookSigningSecret = currentSecret;
      }
    } catch {
      const res = this.getResponseObject();
      res.status(401).json({ error: 'Invalid webhook signature' });
      return {
        noWebhookResponse: true,
      };
    }

    if (!bodyData || typeof bodyData !== 'object' || !('type' in bodyData)) {
      return {};
    }

    const eventType = (bodyData as { type: string }).type;

    if (subscribedEvents.includes(eventType)) {
      return {
        workflowData: [this.helpers.returnJsonArray([bodyData])],
      };
    }
    return {};
  }
}
