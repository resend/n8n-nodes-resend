import { describe, expect, it } from 'vitest';
import topicsCrud from '../../e2e/cases/topics/crud.mjs';
import {
  buildCaseWorkflow,
  buildDispatcher,
  caseCredential,
  E2E_OAUTH_CLIENT_ID,
} from '../../e2e/runner/workflow.mjs';
import { Resend } from '../../nodes/Resend/Resend.node';

const versions = new Resend().description.version;
const latestVersion = Math.max(...versions);
const credentialIdFor = (step) => `cred-${step}`;

describe('buildCaseWorkflow', () => {
  const wf = buildCaseWorkflow(topicsCrud, {
    id: 'e2eCase000000001',
    credentialIdFor,
    latestVersion,
  });
  const resendNodes = wf.nodes.filter(
    (n) => n.type === 'n8n-nodes-resend.resend',
  );

  it('has one node per step plus the trigger', () => {
    expect(wf.id).toBe('e2eCase000000001');
    expect(wf.nodes).toHaveLength(topicsCrud.steps.length + 1);
    expect(resendNodes.map((n) => n.name)).toEqual(
      topicsCrud.steps.map((s) => s.name),
    );
    const trigger = wf.nodes.filter(
      (n) => n.type === 'n8n-nodes-base.executeWorkflowTrigger',
    );
    expect(trigger).toHaveLength(1);
  });

  it('gives each Resend node its own credential, the latest version and continues on error', () => {
    for (const node of resendNodes) {
      expect(node.credentials).toEqual({
        resendApi: { id: `cred-${node.name}`, name: expect.any(String) },
      });
      expect(node.typeVersion).toBe(latestVersion);
      expect(node.onError).toBe('continueRegularOutput');
      expect(node.parameters.authentication).toBe('apiKey');
    }
    expect(
      new Set(resendNodes.map((n) => n.credentials.resendApi.id)).size,
    ).toBe(resendNodes.length);
  });

  it('uses the credential name it is given', () => {
    const named = buildCaseWorkflow(topicsCrud, {
      id: 'e2eCase000000003',
      credentialIdFor: (step) => ({
        id: `id-${step}`,
        name: `e2e 0.0 ${step}`,
      }),
      latestVersion,
    });
    const node = named.nodes.find((n) => n.name === 'Create topic');
    expect(node.credentials).toEqual({
      resendApi: { id: 'id-Create topic', name: 'e2e 0.0 Create topic' },
    });
  });

  it('chains the nodes in step order', () => {
    const order = [wf.nodes[0].name];
    let current = order[0];
    while (wf.connections[current]) {
      current = wf.connections[current].main[0][0].node;
      order.push(current);
    }
    expect(order.slice(1)).toEqual(topicsCrud.steps.map((s) => s.name));
  });

  it('turns a clock step into an HTTP Request node and input into a Code node', () => {
    const c = {
      name: 'clock',
      nodeVersion: 2,
      steps: [
        { name: 'Wait a day', clock: { advance: '24h' } },
        {
          name: 'List topics',
          resource: 'topics',
          operation: 'list',
          input: [{ a: 1 }, { a: 2 }],
          continueOnFail: false,
        },
      ],
    };
    const built = buildCaseWorkflow(c, {
      id: 'e2eCase000000002',
      credentialIdFor,
      latestVersion,
    });
    const clock = built.nodes.find((n) => n.name === 'Wait a day');
    expect(clock.type).toBe('n8n-nodes-base.httpRequest');
    expect(clock.parameters.method).toBe('POST');
    expect(clock.parameters.url).toContain('$env.E2E_FAKE_URL');
    expect(clock.parameters.url).toContain('/__fake/clock');
    expect(clock.credentials).toEqual({
      resendApi: { id: 'cred-Wait a day', name: expect.any(String) },
    });
    expect(JSON.parse(clock.parameters.jsonBody)).toEqual({ advance: '24h' });

    const input = built.nodes.find((n) => n.name === 'List topics input');
    expect(input.type).toBe('n8n-nodes-base.code');
    expect(built.connections['Wait a day'].main[0][0].node).toBe(
      'List topics input',
    );
    expect(built.connections['List topics input'].main[0][0].node).toBe(
      'List topics',
    );
    const list = built.nodes.find((n) => n.name === 'List topics');
    expect(list.typeVersion).toBe(2);
    expect(list.onError).toBeUndefined();
    expect(list.executeOnce).toBeFalsy();
    expect(list.alwaysOutputData).toBeUndefined();
  });

  it('lets a step always output an item, so an empty list keeps the chain going', () => {
    const built = buildCaseWorkflow(
      {
        name: 'empty list',
        steps: [
          {
            name: 'List topics',
            resource: 'topics',
            operation: 'list',
            alwaysOutputData: true,
          },
          { name: 'List again', resource: 'topics', operation: 'list' },
        ],
      },
      { id: 'e2eCase000000004', credentialIdFor, latestVersion },
    );
    const node = (name) => built.nodes.find((n) => n.name === name);
    expect(node('List topics').alwaysOutputData).toBe(true);
    expect(node('List again').alwaysOutputData).toBeUndefined();
  });

  it("sets n8n's Retry On Fail on a step that asks for it", () => {
    const list = { resource: 'topics', operation: 'list' };
    const built = buildCaseWorkflow(
      {
        name: 'retry',
        steps: [
          {
            name: 'Tuned',
            ...list,
            retryOnFail: true,
            maxTries: 2,
            waitBetweenTries: 1500,
            continueOnFail: false,
          },
          { name: 'Defaults', ...list, retryOnFail: true },
          { name: 'Plain', ...list },
        ],
      },
      { id: 'e2eCase000000006', credentialIdFor, latestVersion },
    );
    const node = (name) => built.nodes.find((n) => n.name === name);
    expect(node('Tuned')).toMatchObject({
      retryOnFail: true,
      maxTries: 2,
      waitBetweenTries: 1500,
    });
    expect(node('Tuned').onError).toBeUndefined();
    // n8n's own defaults then apply: 3 tries, 1000 ms apart.
    expect(node('Defaults').retryOnFail).toBe(true);
    expect(node('Defaults')).not.toHaveProperty('maxTries');
    expect(node('Defaults')).not.toHaveProperty('waitBetweenTries');
    expect(node('Defaults').onError).toBe('continueRegularOutput');
    for (const key of ['retryOnFail', 'maxTries', 'waitBetweenTries']) {
      expect(node('Plain')).not.toHaveProperty(key);
    }
  });

  it("turns an input item's $binary into its binary data", () => {
    const file = { data: { data: 'YQ==', mimeType: 'text/csv' } };
    const built = buildCaseWorkflow(
      {
        name: 'binary',
        steps: [
          {
            name: 'Import',
            resource: 'contacts',
            operation: 'createImport',
            input: [{ rows: 1, $binary: file }, { rows: 2 }],
          },
        ],
      },
      { id: 'e2eCase000000003', credentialIdFor, latestVersion },
    );
    const code = built.nodes.find((n) => n.name === 'Import input');
    const run = new Function(code.parameters.jsCode);
    expect(run()).toEqual([
      { json: { rows: 1 }, binary: file },
      { json: { rows: 2 } },
    ]);
  });
});

describe('OAuth2 cases', () => {
  const c = {
    name: 'oauth',
    credential: 'oAuth2',
    steps: [
      { name: 'Usage', resource: 'account', operation: 'getUsage' },
      { name: 'Wait', clock: { advance: '1m' } },
    ],
  };

  it('signs the Resend and clock nodes in with their OAuth2 credential', () => {
    const built = buildCaseWorkflow(c, {
      id: 'e2eCase000000005',
      credentialIdFor: (step) => ({ id: `id-${step}`, name: `e2e ${step}` }),
      latestVersion,
    });
    const node = (name) => built.nodes.find((n) => n.name === name);
    expect(node('Usage').parameters.authentication).toBe('oAuth2');
    expect(node('Usage').credentials).toEqual({
      resendOAuth2Api: { id: 'id-Usage', name: 'e2e Usage' },
    });
    expect(node('Wait').parameters.nodeCredentialType).toBe('resendOAuth2Api');
    expect(node('Wait').credentials).toEqual({
      resendOAuth2Api: { id: 'id-Wait', name: 'e2e Wait' },
    });
  });

  it('makes a connected OAuth2 credential holding the key as its access token', () => {
    expect(caseCredential(c, { name: 'e2e 0.0 Usage', key: 're_k' })).toEqual({
      name: 'e2e 0.0 Usage',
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
          access_token: 're_k',
          refresh_token: 'rt_re_k',
          token_type: 'Bearer',
        },
      },
    });
  });

  it('keeps an API key credential for any other case', () => {
    expect(
      caseCredential({ name: 'k', steps: [] }, { name: 'n', key: 're_k' }),
    ).toEqual({ name: 'n', type: 'resendApi', data: { apiKey: 're_k' } });
  });
});

describe('buildDispatcher', () => {
  it('is a webhook that runs the posted workflow id and returns the last node', () => {
    const wf = buildDispatcher({ id: 'e2eDispatch00001' });
    const [hook, run] = wf.nodes;
    expect(hook.type).toBe('n8n-nodes-base.webhook');
    expect(hook.parameters).toMatchObject({
      httpMethod: 'POST',
      path: 'e2e-run',
      responseMode: 'lastNode',
    });
    expect(run.type).toBe('n8n-nodes-base.executeWorkflow');
    expect(run.parameters.source).toBe('database');
    expect(run.parameters.workflowId.value).toContain('$json.body.workflowId');
    expect(run.parameters.options.waitForSubWorkflow).toBe(true);
    expect(run.onError).toBe('continueRegularOutput');
    expect(wf.connections[hook.name].main[0][0].node).toBe(run.name);
  });
});
