import assert from 'node:assert/strict';
import { CLOCK_START } from '../_helpers.mjs';
import { FROM, TRIGGER, triggerWorkflow } from './_common.mjs';

const EVENTS = ['email.sent', 'email.delivered'];

export default {
  name: 'trigger: an email to delivered@resend.dev runs the workflow for email.sent and email.delivered',
  kind: 'server',
  async run(t) {
    const path = `${t.id}-delivery`;
    const api = await t.credential();
    const workflowId = t.workflow(
      triggerWorkflow({
        parameters: { webhookSetup: 'automatic', path, events: EVENTS },
        credentials: { resendApi: api },
      }),
    );
    await t.activate();
    // The case sends the email itself: the Trigger is what's under test.
    const sent = await t.call('POST', '/emails', {
      from: FROM,
      to: ['delivered@resend.dev'],
      subject: 'Trigger e2e',
      html: '<p>Hi</p>',
    });
    t.check(sent, { status: 200, body: { id: /./ } }, 'the send');
    const data = {
      email_id: sent.body.id,
      from: FROM,
      to: ['delivered@resend.dev'],
      subject: 'Trigger e2e',
    };
    const runs = [
      await t.waitForExecution(workflowId),
      await t.waitForExecution(workflowId),
    ];
    // The fake delivers sent, then delivered; n8n numbers the executions
    // as it saves them, which needn't keep that order.
    const order = (run) =>
      EVENTS.indexOf(run.steps[TRIGGER]?.items[0]?.type ?? '');
    runs.sort((a, b) => order(a) - order(b));
    t.check(
      runs,
      EVENTS.map((type) => {
        const event = { type, created_at: CLOCK_START, data };
        return {
          status: 'success',
          steps: { [TRIGGER]: { items: [event] }, NoOp: { items: [event] } },
        };
      }),
      'the executions',
    );
  },
  expect: {
    requests: [
      {
        method: 'POST',
        path: '/webhooks',
        body: { endpoint: /\/webhook\/e2e-c\d+-delivery$/, events: EVENTS },
        count: 1,
      },
    ],
    // Checked once the deliveries are done: each event reached n8n once.
    state(account) {
      const [webhook, ...others] = account.store
        .collection('/webhooks')
        .values();
      assert.equal(others.length, 0);
      const events = [
        ...account.store.collection(`/webhooks/${webhook.id}/events`).values(),
      ];
      assert.deepEqual(
        events.map((event) => ({
          type: event.type,
          status: event.status,
          codes: event.attempts.map((attempt) => attempt.http_status_code),
        })),
        EVENTS.map((type) => ({ type, status: 'success', codes: [200] })),
      );
    },
  },
};
