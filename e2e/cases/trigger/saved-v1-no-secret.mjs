import {
  expectCall,
  expectExecutions,
  NO_WEBHOOK_CALLS,
  secretOf,
  triggerWorkflow,
} from './_common.mjs';

export default {
  name: 'trigger: a saved v1 workflow with no secret anywhere refuses every call',
  kind: 'server',
  async run(t) {
    const path = `${t.id}-e`;
    const workflowId = t.workflow(
      triggerWorkflow({
        typeVersion: 1,
        parameters: { path, events: ['email.sent'] },
      }),
    );
    await t.activate();
    await expectCall(
      t,
      workflowId,
      path,
      { type: 'email.sent', secret: secretOf('e2e signing credential') },
      { status: 401, error: 'Webhook signing secret is not configured' },
    );
    await expectExecutions(t, workflowId, 0);
  },
  expect: { requests: NO_WEBHOOK_CALLS },
};
