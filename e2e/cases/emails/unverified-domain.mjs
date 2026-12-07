import assert from 'node:assert/strict';
import { send } from './_common.mjs';

export default {
  name: 'emails: a sender domain the account has not verified gets 403',
  steps: [
    send('Send from unverified domain', {
      from: 'n8n e2e <me@unverified.test>',
      subject: 'unverified',
      html: '<p>x</p>',
    }),
    send('Send from example.com', { subject: 'verified', html: '<p>x</p>' }),
  ],
  expect: {
    steps: {
      'Send from unverified domain': {
        error: {
          statusCode: 403,
          description: /unverified\.test domain is not verified/,
        },
      },
    },
    state(account) {
      assert.deepEqual(
        account.outbox.map((e) => e.subject),
        ['verified'],
      );
    },
  },
};
