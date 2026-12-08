import {
  expectCall,
  NO_WEBHOOK_CALLS,
  secretOf,
  signingCredential,
  triggerWorkflow,
} from './_common.mjs';

const SECRET = secretOf('e2e signing credential');

export default {
  name: 'trigger: a saved v1.1 workflow set to manual verifies with its signing secret credential',
  kind: 'server',
  async run(t) {
    const path = `${t.id}-d`;
    const signing = await signingCredential(t, SECRET);
    const workflowId = t.workflow(
      triggerWorkflow({
        typeVersion: 1.1,
        parameters: { webhookSetup: 'manual', path, events: ['email.sent'] },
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
  },
  expect: { requests: NO_WEBHOOK_CALLS },
};
