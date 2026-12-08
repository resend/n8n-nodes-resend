import { FROM, TRIGGER, triggerWorkflow } from './_common.mjs';

const DAY = 24 * 60 * 60 * 1000;

export default {
  name: 'trigger: a day after a secret rotation, deliveries signed with the new secret only still run the workflow',
  kind: 'server',
  knownIssue: {
    issue:
      'pending: an automatic Resend Trigger keeps the signing secret it got on activation, so from 24 h after a rotation it answers every delivery 401 until the workflow is reactivated',
    match: /^the attempts 25 h after the rotation differs/,
  },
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
    await t.call('POST', '/emails', {
      from: FROM,
      to: ['delivered@resend.dev'],
      subject: 'A day later',
      html: '<p>Hi</p>',
    });
    await t.whenDelivered();
    const [event] = t.account.store
      .collection(`/webhooks/${webhook.id}/events`)
      .values();
    t.check(
      event.attempts.map((attempt) => attempt.http_status_code),
      [200],
      'the attempts 25 h after the rotation',
    );
    const execution = await t.waitForExecution(workflowId);
    t.check(
      execution.steps[TRIGGER].items,
      [{ type: 'email.sent', data: { subject: 'A day later' } }],
      'the event the workflow ran for',
    );
  },
};
