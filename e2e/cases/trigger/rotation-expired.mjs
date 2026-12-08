import { FROM, TRIGGER, triggerWorkflow } from './_common.mjs';

const DAY = 24 * 60 * 60 * 1000;

export default {
  name: 'trigger: a day after a secret rotation, deliveries signed with the new secret only still run the workflow',
  kind: 'server',
  async run(t) {
    const path = `${t.id}-rotated`;
    const api = await t.credential();
    const workflowId = t.workflow(
      triggerWorkflow({
        parameters: { webhookSetup: 'automatic', path, events: ['email.sent'] },
        credentials: { resendApi: api },
      }),
    );
    await t.activate();
    const [webhook] = t.account.store.collection('/webhooks').values();
    await t.call('POST', `/webhooks/${webhook.id}/signing-secret/rotate`);
    // Past the 24 hours: Resend signs with the new secret only.
    t.account.clock.advance(DAY + 60 * 60 * 1000);
    t.settle();
    // The first delivery makes the Trigger ask Resend for the new secret;
    // the second finds it stored (see expect.requests).
    for (const [i, subject] of ['A day later', 'One more'].entries()) {
      await t.call('POST', '/emails', {
        from: FROM,
        to: ['delivered@resend.dev'],
        subject,
        html: '<p>Hi</p>',
      });
      await t.whenDelivered();
      const event = [
        ...t.account.store
          .collection(`/webhooks/${webhook.id}/events`)
          .values(),
      ][i];
      const statuses = event.attempts.map(
        (attempt) => attempt.http_status_code,
      );
      t.check(
        statuses,
        [200],
        `the attempts for "${subject}" (got HTTP ${statuses.join(', ')})`,
      );
      const execution = await t.waitForExecution(workflowId);
      t.check(
        execution.steps[TRIGGER].items,
        [{ type: 'email.sent', data: { subject } }],
        'the event the workflow ran for',
      );
    }
  },
  expect: {
    requests: [{ method: 'GET', path: '/webhooks/{webhook_id}', count: 1 }],
  },
};
