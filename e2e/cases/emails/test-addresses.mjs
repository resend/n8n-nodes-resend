import assert from 'node:assert/strict';
import { send } from './_common.mjs';

const TO = [
  'bounced@resend.dev',
  'complained@resend.dev',
  'suppressed@resend.dev',
  'delivered+label@resend.dev',
];

export default {
  name: 'emails: the resend.dev test addresses end bounced, complained, suppressed or delivered',
  steps: [
    send(
      'Send to test addresses',
      { to: '={{ $json.to }}', subject: '={{ $json.to }}', html: '<p>x</p>' },
      { input: TO.map((to) => ({ to })) },
    ),
    {
      name: 'List emails',
      resource: 'email',
      operation: 'list',
      params: { returnAll: false, limit: 4 },
    },
  ],
  expect: {
    steps: {
      'Send to test addresses': { items: 4 },
      'List emails': {
        json: [
          { to: ['delivered+label@resend.dev'], last_event: 'delivered' },
          { to: ['suppressed@resend.dev'], last_event: 'suppressed' },
          { to: ['complained@resend.dev'], last_event: 'complained' },
          { to: ['bounced@resend.dev'], last_event: 'bounced' },
        ],
      },
    },
    requests: [
      {
        step: 'Send to test addresses',
        method: 'POST',
        path: '/emails',
        count: 4,
      },
    ],
    state(account) {
      const events = Object.fromEntries(
        account.outbox.map((email) => [
          email.to[0],
          account.events
            .filter((e) => e.data.email_id === email.id)
            .map((e) => e.type),
        ]),
      );
      assert.deepEqual(events, {
        'bounced@resend.dev': ['email.sent', 'email.bounced'],
        'complained@resend.dev': [
          'email.sent',
          'email.delivered',
          'email.complained',
        ],
        'suppressed@resend.dev': ['email.suppressed'],
        'delivered+label@resend.dev': ['email.sent', 'email.delivered'],
      });
    },
  },
};
