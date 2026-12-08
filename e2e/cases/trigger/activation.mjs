import { any } from '../_helpers.mjs';
import { expectCall, triggerWorkflow } from './_common.mjs';

const EVENTS = ['email.sent', 'email.delivered'];

export default {
  name: 'trigger: activating registers one webhook for its events, deactivating deletes it',
  kind: 'server',
  async run(t) {
    const path = `${t.id}-activation`;
    const endpoint = `${t.n8nUrl}/webhook/${path}`;
    const api = await t.credential();
    const workflowId = t.workflow(
      triggerWorkflow({
        parameters: { webhookSetup: 'automatic', path, events: EVENTS },
        credentials: { resendApi: api },
      }),
    );
    const webhooks = () => [
      ...t.account.store.collection('/webhooks').values(),
    ];
    await t.activate();
    t.check(
      webhooks(),
      [{ id: any('string'), endpoint, events: EVENTS, status: 'enabled' }],
      'the webhooks after activating',
    );
    const [{ signing_secret: secret }] = webhooks();
    // n8n kept the secret Resend gave: it verifies the webhook's calls.
    await expectCall(
      t,
      workflowId,
      path,
      { type: 'email.sent', data: { email_id: 'e2e' } },
      { status: 200 },
    );
    await t.deactivate();
    t.check(webhooks(), [], 'the webhooks after deactivating');
    // n8n no longer listens there.
    await expectCall(
      t,
      workflowId,
      path,
      { type: 'email.sent', secret },
      { status: 404 },
    );
  },
  expect: {
    requests: [
      {
        method: 'POST',
        path: '/webhooks',
        body: {
          endpoint: /^http:\/\/localhost:\d+\/webhook\/e2e-c\d+-activation$/,
          events: EVENTS,
        },
        count: 1,
      },
      { method: 'DELETE', path: '/webhooks/{webhook_id}', count: 1 },
    ],
  },
};
