import {
  expectCall,
  expectExecutions,
  NO_WEBHOOK_CALLS,
  secretOf,
  signingCredential,
  triggerWorkflow,
} from './_common.mjs';

const SECRET = secretOf('e2e signing credential');

export default {
  name: 'trigger: a saved v1 workflow, manual, with a signing secret credential',
  kind: 'server',
  async run(t) {
    const path = `${t.id}-a`;
    const signing = await signingCredential(t, SECRET);
    // v1 had no Webhook Setup choice: manual is its default.
    const workflowId = t.workflow(
      triggerWorkflow({
        typeVersion: 1,
        parameters: { path, events: ['email.sent'] },
        credentials: { resendWebhookSigningSecretApi: signing },
      }),
    );
    await t.activate();
    await expectCall(
      t,
      workflowId,
      path,
      { type: 'email.sent', data: { email_id: 'e2e' }, secret: SECRET },
      { status: 200 },
    );
    await expectCall(
      t,
      workflowId,
      path,
      { type: 'email.sent', secret: secretOf('wrong') },
      { status: 401, error: 'Invalid webhook signature' },
    );
    // An event it doesn't listen for is acknowledged, and runs nothing.
    await expectCall(
      t,
      workflowId,
      path,
      { type: 'email.bounced', secret: SECRET },
      { status: 200, runs: false },
    );
    await expectExecutions(t, workflowId, 1);
  },
  expect: { requests: NO_WEBHOOK_CALLS },
};
