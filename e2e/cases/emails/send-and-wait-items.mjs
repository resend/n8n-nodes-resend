import assert from 'node:assert/strict';
import { KNOWN_ISSUE } from '../send-and-wait/_common.mjs';
import { FROM } from './_common.mjs';

export default {
  name: 'emails: Send and Wait with 3 input items sends 1 email',
  knownIssue: KNOWN_ISSUE,
  steps: [
    {
      name: 'Send and wait',
      resource: 'email',
      operation: 'sendAndWait',
      input: [{ n: 1 }, { n: 2 }, { n: 3 }],
      params: {
        sendFrom: FROM,
        sendTo: 'delivered@resend.dev',
        subject: 'Approve?',
        message: 'Please approve',
        // An unreadable limit fails the step right after the email goes
        // out, so the execution ends instead of waiting. The server cases
        // in send-and-wait/ cover the waiting itself.
        options: {
          limitWaitTime: {
            values: { limitType: 'atSpecifiedTime', maxDateAndTime: 'never' },
          },
        },
      },
    },
  ],
  expect: {
    steps: {
      'Send and wait': {
        items: 1,
        error: { message: /Limit Wait Time/ },
      },
    },
    requests: [
      {
        step: 'Send and wait',
        method: 'POST',
        path: '/emails',
        body: {
          from: FROM,
          to: 'delivered@resend.dev',
          subject: 'Approve?',
          html: /Please approve/,
        },
        count: 1,
      },
    ],
    state(account) {
      assert.equal(account.outbox.length, 1);
    },
  },
};
