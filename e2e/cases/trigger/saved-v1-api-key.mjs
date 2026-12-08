import {
  expectCall,
  expectExecutions,
  NO_WEBHOOK_CALLS,
  secretOf,
  triggerWorkflow,
} from './_common.mjs';

const STORED = secretOf('e2e stored secret');

export default {
  name: 'trigger: a saved v1 workflow with an API key only verifies with the secret it stored',
  kind: 'server',
  async run(t) {
    const path = `${t.id}-b`;
    const api = await t.credential();
    // Registered by an earlier version, which kept the webhook's secret.
    const workflowId = t.workflow(
      triggerWorkflow({
        typeVersion: 1,
        parameters: { path, events: ['email.sent'] },
        credentials: { resendApi: api },
        staticData: {
          webhookId: 'wh_e2e_legacy',
          webhookSigningSecret: STORED,
        },
      }),
    );
    await t.activate();
    await expectCall(
      t,
      workflowId,
      path,
      { type: 'email.sent', data: { email_id: 'e2e' }, secret: STORED },
      { status: 200 },
    );
    await expectCall(
      t,
      workflowId,
      path,
      { type: 'email.sent', secret: secretOf('wrong') },
      { status: 401, error: 'Invalid webhook signature' },
    );
    await expectExecutions(t, workflowId, 1);
  },
  expect: { requests: NO_WEBHOOK_CALLS },
};
