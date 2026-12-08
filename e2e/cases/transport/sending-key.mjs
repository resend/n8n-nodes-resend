import assert from 'node:assert/strict';
import { any } from '../_helpers.mjs';
import { send } from '../emails/_common.mjs';
import { listTopics } from './_common.mjs';

/** Resend's errors page: 401 `restricted_api_key`, with this message. */
const RESTRICTED = 'This API key is restricted to only send emails.';

export default {
  name: 'transport: a sending-only key gets a clear 401 restricted_api_key outside sending, and still sends',
  steps: [
    listTopics('List topics', { keyPermission: 'sending_access' }),
    send(
      'Send email',
      { subject: 'sent with a sending key', html: '<p>Hi</p>' },
      { keyPermission: 'sending_access' },
    ),
  ],
  expect: {
    steps: {
      'List topics': {
        items: 1,
        error: {
          statusCode: 401,
          message: 'Restricted Api Key (401)',
          description: RESTRICTED,
        },
      },
      'Send email': { items: 1, json: { id: any('string') } },
    },
    requests: [
      // n8n sends a request once more after a 401: it re-authenticates the
      // credential first (httpRequestWithAuthentication in n8n-core).
      {
        step: 'List topics',
        method: 'GET',
        path: '/topics',
        status: 401,
        count: 2,
      },
      {
        step: 'Send email',
        method: 'POST',
        path: '/emails',
        status: 200,
        count: 1,
      },
    ],
    state(account) {
      assert.deepEqual(
        account.outbox.map((email) => email.subject),
        ['sent with a sending key'],
      );
    },
  },
};
