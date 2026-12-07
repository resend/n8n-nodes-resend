import assert from 'node:assert/strict';
import { FROM } from './_common.mjs';

const emails = Array.from({ length: 101 }, (_, i) => ({
  from: FROM,
  to: 'delivered@resend.dev',
  subject: `batch ${i}`,
  html: '<p>x</p>',
}));

export default {
  name: 'emails: a batch of 101 gets 422 and sends nothing',
  steps: [
    {
      name: 'Send batch of 101',
      resource: 'email',
      operation: 'sendBatch',
      params: { emails: { emails } },
    },
  ],
  expect: {
    steps: {
      'Send batch of 101': {
        error: { statusCode: 422, description: /at most 100 emails/ },
      },
    },
    requests: [
      {
        step: 'Send batch of 101',
        method: 'POST',
        path: '/emails/batch',
        body: (body) => Array.isArray(body) && body.length === 101,
        count: 1,
      },
    ],
    state(account) {
      assert.equal(account.outbox.length, 0);
    },
  },
};
