import assert from 'node:assert/strict';
import { send } from './_common.mjs';

export default {
  name: 'emails: past the daily quota a send fails with 429 and says when it resets',
  quota: { daily: 1 },
  steps: [
    send('Send first', { subject: 'first', html: '<p>1</p>' }),
    send('Send second', { subject: 'second', html: '<p>2</p>' }),
  ],
  expect: {
    steps: {
      'Send second': {
        error: {
          statusCode: 429,
          // The fake clock is at 10:00 UTC, 14 hours before the reset.
          description:
            /daily email sending quota.*Resets in approximately 50400 second/,
        },
      },
    },
    requests: [
      { step: 'Send first', method: 'POST', path: '/emails', count: 1 },
      { step: 'Send second', method: 'POST', path: '/emails', count: 1 },
    ],
    state(account) {
      assert.deepEqual(
        account.outbox.map((e) => e.subject),
        ['first'],
      );
    },
  },
};
