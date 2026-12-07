import assert from 'node:assert/strict';
import { any } from '../_helpers.mjs';
import { send } from './_common.mjs';

const TO = [
  'delivered+1@resend.dev',
  'delivered+2@resend.dev',
  'delivered+3@resend.dev',
];

export default {
  name: 'emails: Send runs once per input item, 3 items make 3 emails',
  steps: [
    send(
      'Send each',
      { to: '={{ $json.to }}', subject: 'per item', html: '<p>x</p>' },
      { input: TO.map((to) => ({ to })) },
    ),
  ],
  expect: {
    steps: {
      'Send each': {
        items: 3,
        json: [
          { id: any('string') },
          { id: any('string') },
          { id: any('string') },
        ],
      },
    },
    requests: [
      { step: 'Send each', method: 'POST', path: '/emails', count: 3 },
    ],
    state(account) {
      assert.deepEqual(
        account.outbox.map((e) => e.to),
        TO.map((to) => [to]),
      );
    },
  },
};
