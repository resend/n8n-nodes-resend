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

/** `ref` is a credential id, or `{ id, name }` to name it as n8n has it. */
const credential = (ref) =>
  typeof ref === 'object'
    ? { resendApi: { id: ref.id, name: ref.name } }
    : { resendApi: { id: ref, name: `e2e ${ref}` } };

function clockNode(step, credentialId) {
  return {
    name: step.name,
    type: 'n8n-nodes-base.httpRequest',
    typeVersion: 4.2,
    // The bearer token is the step's own key, through its credential.
    parameters: {
      method: 'POST',
      url: '={{ $env.E2E_FAKE_URL }}/__fake/clock',
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'resendApi',
      sendBody: true,
      specifyBody: 'json',
      jsonBody: JSON.stringify(step.clock),
      options: {},
    },
    credentials: credential(credentialId),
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
      authentication: 'apiKey',
      resource: step.resource,
      operation: step.operation,
      ...(step.params ?? {}),
    },
    credentials: credential(credentialId),
  };
  if (step.continueOnFail !== false) node.onError = 'continueRegularOutput';
  // Without `input`, a step runs once, whatever the step before returned.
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
 * gives the n8n credential holding that step's key: its id, or
 * `{ id, name }` so the reference carries the credential's real name.
 * `latestVersion` is
 * the node version used when neither the step nor the case sets one.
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
      nodes.push(clockNode(step, credentialId));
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
