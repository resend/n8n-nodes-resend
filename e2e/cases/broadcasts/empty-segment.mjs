import assert from 'node:assert/strict';
import { fromStep, ref } from '../_helpers.mjs';
import { createBroadcast, listRecipients, onBroadcast } from './_common.mjs';

const NOBODY = '5e900000-0000-4000-8000-000000000002';
const broadcast = ref('Create broadcast');

export default {
  name: 'broadcasts: sending to an empty segment succeeds with no recipients',
  setup: {
    segments: [{ id: NOBODY, name: 'Nobody' }],
    // In no segment, so not a recipient.
    contacts: [{ email: 'delivered+eve@resend.dev' }],
  },
  steps: [
    createBroadcast('Create broadcast', NOBODY),
    onBroadcast('Send broadcast', 'send', broadcast),
    onBroadcast('Get sent broadcast', 'get', broadcast),
    listRecipients('List recipients', broadcast, 'sent'),
  ],
  expect: {
    steps: {
      'Send broadcast': { json: { id: fromStep('Create broadcast') } },
      'Get sent broadcast': {
        json: { status: 'sent', sent_at: '2026-01-15T10:00:00.000Z' },
      },
      // The last step, so its empty output stops nothing.
      'List recipients': { items: 0 },
    },
    state(account) {
      assert.deepEqual(account.outbox, []);
      assert.deepEqual(account.events, []);
    },
  },
};
