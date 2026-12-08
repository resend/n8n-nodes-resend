import assert from 'node:assert/strict';
import { FROM, TRIGGER, triggerWorkflow } from './_common.mjs';

export default {
  name: 'trigger: after a secret rotation, deliveries signed with both secrets still run the workflow',
  kind: 'server',
  async run(t) {
    const path = `${t.id}-rotation`;
    const api = await t.credential();
    const workflowId = t.workflow(
      triggerWorkflow({
        parameters: { webhookSetup: 'automatic', path, events: ['email.sent'] },
        credentials: { resendApi: api },
      }),
    );
    await t.activate();
    const [webhook] = t.account.store.collection('/webhooks').values();
    const rotated = await t.call(
      'POST',
      `/webhooks/${webhook.id}/signing-secret/rotate`,
    );
    t.check(rotated, { status: 200 }, 'the rotation');
    // For 24 hours Resend signs with the new and the previous secret; the
    // Trigger holds the previous one, so it finds its signature among two.
    await t.call('POST', '/emails', {
      from: FROM,
      to: ['delivered@resend.dev'],
      subject: 'After the rotation',
      html: '<p>Hi</p>',
    });
    const execution = await t.waitForExecution(workflowId);
    t.check(
      execution.steps[TRIGGER].items,
      [{ type: 'email.sent', data: { subject: 'After the rotation' } }],
      'the event the workflow ran for',
    );
  },
  expect: {
    state(account) {
      const [webhook] = account.store.collection('/webhooks').values();
      const [event] = account.store
        .collection(`/webhooks/${webhook.id}/events`)
        .values();
      assert.equal(webhook.previous_secrets.length, 1);
      assert.deepEqual(
        event.attempts.map((attempt) => attempt.http_status_code),
        [200],
      );
    },
  },
};
