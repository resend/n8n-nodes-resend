/**
 * Turns cases into n8n workflows.
 *
 * A case workflow is an Execute Workflow Trigger followed by one node per
 * step, chained in order. The dispatcher is a published Webhook that runs
 * the case workflow whose id it is posted, so every case runs in the same
 * long-lived n8n.
 */

export const TRIGGER_NAME = 'Case start';
export const RESEND_NODE_TYPE = 'n8n-nodes-resend.resend';
export const DISPATCH_PATH = 'e2e-run';
/** What a case workflow's name is: this, then the case's name. */
export const CASE_WORKFLOW_PREFIX = 'e2e: ';

const SPACING = 220;

/** Settings every e2e workflow gets: keep all run data, callable by anyone. */
export const WORKFLOW_SETTINGS = {
  executionOrder: 'v1',
  callerPolicy: 'any',
  saveDataSuccessExecution: 'all',
  saveDataErrorExecution: 'all',
  saveManualExecutions: true,
};

/** The node name of a step's `input` Code node. */
export const inputNodeName = (stepName) => `${stepName} input`;

/** The OAuth2 client id the runner's OAuth2 credentials were issued to. */
export const E2E_OAUTH_CLIENT_ID = '0e2e0000-0000-4000-8000-000000000001';

/** The refresh token the runner pairs with an OAuth2 case's access token. */
export const refreshTokenOf = (key) => `rt_${key}`;

/** Whether a case's steps sign in with OAuth2 (`credential: 'oAuth2'`). */
export const usesOAuth2 = (c) => c.credential === 'oAuth2';

/** The n8n credential type of a case's steps (`credential`, default API key). */
export const credentialTypeOf = (c) =>
  usesOAuth2(c) ? 'resendOAuth2Api' : 'resendApi';

/**
 * The n8n credential holding a step's `key`, as `POST /rest/credentials`
 * takes it: a Resend API key, or for an `oAuth2` case a Resend OAuth2
 * credential as n8n leaves it once connected (it registers itself as a
 * public client, then runs the PKCE authorization code flow), holding
 * `key` as its access token and `refreshTokenOf(key)` as its refresh
 * token. Its URLs are Resend's, which the preload sends to the fake.
 */
export function caseCredential(c, { name, key }) {
  if (credentialTypeOf(c) === 'resendApi') {
    return { name, type: 'resendApi', data: { apiKey: key } };
  }
  return {
    name,
    type: 'resendOAuth2Api',
    data: {
      serverUrl: 'https://api.resend.com',
      useDynamicClientRegistration: true,
      authUrl: 'https://api.resend.com/oauth/authorize',
      accessTokenUrl: 'https://api.resend.com/oauth/token',
      grantType: 'pkce',
      usePkce: true,
      clientId: E2E_OAUTH_CLIENT_ID,
      oauthTokenData: {
        access_token: key,
        refresh_token: refreshTokenOf(key),
        token_type: 'Bearer',
      },
    },
  };
}

/**
 * A node's `credentials` entry of `type`: `ref` is a credential id, or
 * `{ id, name }` to name it as n8n has it.
 */
const credential = (ref, type) =>
  typeof ref === 'object'
    ? { [type]: { id: ref.id, name: ref.name } }
    : { [type]: { id: ref, name: `e2e ${ref}` } };

function clockNode(c, step, credentialId) {
  return {
    name: step.name,
    type: 'n8n-nodes-base.httpRequest',
    typeVersion: 4.2,
    // The bearer token is the step's own key, through its credential.
    parameters: {
      method: 'POST',
      url: '={{ $env.E2E_FAKE_URL }}/__fake/clock',
      authentication: 'predefinedCredentialType',
      nodeCredentialType: credentialTypeOf(c),
      sendBody: true,
      specifyBody: 'json',
      jsonBody: JSON.stringify(step.clock),
      options: {},
    },
    credentials: credential(credentialId, credentialTypeOf(c)),
    executeOnce: true,
  };
}

/**
 * The Code node that emits a step's `input` items. An item's `$binary` key
 * becomes the item's binary data (`{ [field]: { data: base64, mimeType,
 * fileName } }`); the rest is its JSON.
 */
function inputNode(step) {
  return {
    name: inputNodeName(step.name),
    type: 'n8n-nodes-base.code',
    typeVersion: 2,
    parameters: {
      jsCode: `return ${JSON.stringify(step.input)}.map(({ $binary, ...json }) => ($binary ? { json, binary: $binary } : { json }));`,
    },
  };
}

function resendNode(c, step, credentialId, latestVersion) {
  const node = {
    name: step.name,
    type: RESEND_NODE_TYPE,
    typeVersion: step.version ?? c.nodeVersion ?? latestVersion,
    parameters: {
      authentication: usesOAuth2(c) ? 'oAuth2' : 'apiKey',
      resource: step.resource,
      operation: step.operation,
      ...(step.params ?? {}),
    },
    credentials: credential(credentialId, credentialTypeOf(c)),
  };
  if (step.continueOnFail !== false) node.onError = 'continueRegularOutput';
  // n8n's Retry On Fail: after a failure the node runs again, `maxTries`
  // times in all, `waitBetweenTries` ms apart (n8n's defaults: 3 and 1000).
  // A node that continues on fail is retried too: n8n reruns it while its
  // first output item has an `error`.
  if (step.retryOnFail) {
    node.retryOnFail = true;
    if (step.maxTries !== undefined) node.maxTries = step.maxTries;
    if (step.waitBetweenTries !== undefined) {
      node.waitBetweenTries = step.waitBetweenTries;
    }
  }
  // Without `input`, a step runs once, however many items the step before
  // returned; after one that returned none, n8n doesn't run it at all.
  if (!step.input) node.executeOnce = true;
  // An empty output (an empty list) then becomes one empty item, so the
  // steps after it still run.
  if (step.alwaysOutputData) node.alwaysOutputData = true;
  return node;
}

function chain(nodes) {
  const connections = {};
  nodes.forEach((node, i) => {
    node.id = `n${i}`;
    node.position = [i * SPACING, 0];
    const next = nodes[i + 1];
    if (next) {
      connections[node.name] = {
        main: [[{ node: next.name, type: 'main', index: 0 }]],
      };
    }
  });
  return connections;
}

/**
 * The workflow for a `kind: 'workflow'` case. `credentialIdFor(stepName)`
 * gives the n8n credential holding that step's key (`caseCredential`, of
 * the case's `credentialTypeOf`): its id, or `{ id, name }` so the
 * reference carries the credential's real name. `latestVersion` is the
 * node version used when neither the step nor the case sets one.
 */
export function buildCaseWorkflow(c, { id, credentialIdFor, latestVersion }) {
  const nodes = [
    {
      name: TRIGGER_NAME,
      type: 'n8n-nodes-base.executeWorkflowTrigger',
      typeVersion: 1.1,
      parameters: { inputSource: 'passthrough' },
    },
  ];
  for (const step of c.steps) {
    const credentialId = credentialIdFor(step.name);
    if (step.clock) {
      nodes.push(clockNode(c, step, credentialId));
      continue;
    }
    if (step.input) nodes.push(inputNode(step));
    nodes.push(resendNode(c, step, credentialId, latestVersion));
  }
  const connections = chain(nodes);
  return {
    id,
    name: `${CASE_WORKFLOW_PREFIX}${c.name}`,
    nodes,
    connections,
    settings: WORKFLOW_SETTINGS,
    pinData: {},
    active: false,
  };
}

/**
 * `POST /webhook/e2e-run` with `{ workflowId }` runs that workflow, waits
 * for it and answers with its last node's first item.
 */
export function buildDispatcher({ id }) {
  const nodes = [
    {
      name: 'Run case',
      type: 'n8n-nodes-base.webhook',
      typeVersion: 2,
      webhookId: `${id}-hook`,
      parameters: {
        httpMethod: 'POST',
        path: DISPATCH_PATH,
        responseMode: 'lastNode',
        options: {},
      },
    },
    {
      name: 'Execute case',
      type: 'n8n-nodes-base.executeWorkflow',
      typeVersion: 1.2,
      parameters: {
        source: 'database',
        workflowId: {
          __rl: true,
          mode: 'id',
          value: '={{ $json.body.workflowId }}',
        },
        mode: 'once',
        options: { waitForSubWorkflow: true },
      },
      onError: 'continueRegularOutput',
    },
  ];
  return {
    id,
    name: 'e2e: dispatcher',
    nodes,
    connections: chain(nodes),
    settings: WORKFLOW_SETTINGS,
    pinData: {},
    active: false,
  };
}
