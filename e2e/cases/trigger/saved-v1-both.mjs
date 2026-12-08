import {
  expectCall,
  NO_WEBHOOK_CALLS,
  secretOf,
  signingCredential,
  triggerWorkflow,
} from './_common.mjs';

const SECRET = secretOf('e2e signing credential');
const STORED = secretOf('e2e stored secret');

export default {
  name: 'trigger: a saved v1 workflow with both credentials verifies with either secret',
  kind: 'server',
  async run(t) {
    const path = `${t.id}-c`;
    const signing = await signingCredential(t, SECRET);
    const api = await t.credential();
    const workflowId = t.workflow(
      triggerWorkflow({
        typeVersion: 1,
        parameters: { path, events: ['email.sent'] },
        credentials: { resendWebhookSigningSecretApi: signing, resendApi: api },
        staticData: {
          webhookId: 'wh_e2e_legacy_c',
          webhookSigningSecret: STORED,
        },
      }),
    );
    await t.activate();
    for (const secret of [SECRET, STORED]) {
      await expectCall(
        t,
        workflowId,
        path,
        { type: 'email.sent', data: { email_id: 'e2e' }, secret },
        { status: 200 },
      );
    }
  },
  expect: { requests: NO_WEBHOOK_CALLS },
};
