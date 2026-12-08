import {
  expectCall,
  expectExecutions,
  secretOf,
  triggerWorkflow,
} from './_common.mjs';

const INVALID = 'Invalid webhook signature';

export default {
  name: 'trigger: a tampered signature, body or timestamp gets 401 and runs nothing',
  kind: 'server',
  async run(t) {
    const path = `${t.id}-tamper`;
    const api = await t.credential();
    const workflowId = t.workflow(
      triggerWorkflow({
        parameters: { webhookSetup: 'automatic', path, events: ['email.sent'] },
        credentials: { resendApi: api },
      }),
    );
    await t.activate();
    const post = { type: 'email.sent', data: { email_id: 'e2e' } };
    for (const tamper of ['signature', 'body', 'timestamp']) {
      await expectCall(
        t,
        workflowId,
        path,
        { ...post, tamper },
        { status: 401, error: INVALID },
      );
    }
    await expectCall(
      t,
      workflowId,
      path,
      { ...post, secret: secretOf('wrong') },
      { status: 401, error: INVALID },
    );
    await expectExecutions(t, workflowId, 0);
    // The same call, untampered, runs it.
    await expectCall(t, workflowId, path, post, { status: 200 });
  },
};
