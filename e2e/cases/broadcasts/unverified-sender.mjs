import assert from 'node:assert/strict';
import { ref } from '../_helpers.mjs';
import { createBroadcast, onBroadcast } from './_common.mjs';

const SEGMENT = '5e900000-0000-4000-8000-000000000001';
const broadcast = ref('Create broadcast');

export default {
  name: 'broadcasts: sending from a domain that is not verified is refused and the broadcast stays a draft',
  setup: {
    segments: [{ id: SEGMENT, name: 'Readers' }],
    contacts: [{ email: 'delivered@resend.dev', segments: ['Readers'] }],
  },
  steps: [
    createBroadcast('Create broadcast', SEGMENT, {
      broadcastFrom: 'n8n e2e <me@unverified.test>',
    }),
    onBroadcast('Send broadcast', 'send', broadcast),
    onBroadcast('Get broadcast', 'get', broadcast),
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
    },
    state(account) {
      assert.deepEqual(account.outbox, []);
    },
  },
};
