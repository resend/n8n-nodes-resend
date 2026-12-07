import assert from 'node:assert/strict';
import { ref } from '../_helpers.mjs';
import { createBroadcast, FROM, onBroadcast } from './_common.mjs';

const SEGMENT = '5e900000-0000-4000-8000-000000000001';
const UNVERIFIED = 'n8n e2e <me@unverified.test>';
const broadcast = ref('Create broadcast');
const scheduled = ref('Create scheduled');

export default {
  name: 'broadcasts: a send from, or a scheduled broadcast moved to, a domain that is not verified is refused',
  setup: {
    segments: [{ id: SEGMENT, name: 'Readers' }],
    contacts: [{ email: 'delivered@resend.dev', segments: ['Readers'] }],
  },
  steps: [
    createBroadcast('Create broadcast', SEGMENT, {
      broadcastFrom: UNVERIFIED,
    }),
    onBroadcast('Send broadcast', 'send', broadcast),
    onBroadcast('Get broadcast', 'get', broadcast),
    createBroadcast('Create scheduled', SEGMENT),
    onBroadcast('Schedule', 'send', scheduled, {
      broadcastSendOptions: { scheduledAt: 'in 1 hour' },
    }),
    onBroadcast('Move to unverified sender', 'update', scheduled, {
      broadcastUpdateFields: { from: UNVERIFIED },
    }),
    { name: 'Wait two hours', clock: { advance: '2h' } },
    onBroadcast('Get scheduled', 'get', scheduled),
  ],
  expect: {
    steps: {
      'Send broadcast': {
        error: {
          statusCode: 403,
          description: /unverified\.test domain is not verified/,
        },
      },
      'Get broadcast': { json: { status: 'draft', sent_at: null } },
      'Move to unverified sender': {
        error: {
          statusCode: 403,
          description: /unverified\.test domain is not verified/,
        },
      },
      // It went out at 11:00 from the sender it had.
      'Get scheduled': {
        json: {
          status: 'sent',
          from: FROM,
          sent_at: '2026-01-15T11:00:00.000Z',
        },
      },
    },
    state(account) {
      assert.deepEqual(
        account.outbox.map((email) => [email.from, email.to[0]]),
        [[FROM, 'delivered@resend.dev']],
      );
    },
  },
};
