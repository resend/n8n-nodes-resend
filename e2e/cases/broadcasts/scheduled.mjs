import assert from 'node:assert/strict';
import { fromStep, ref } from '../_helpers.mjs';
import {
  broadcastEmails,
  createBroadcast,
  listRecipients,
  onBroadcast,
} from './_common.mjs';

const SEGMENT = '5e900000-0000-4000-8000-000000000001';
const broadcast = ref('Create broadcast');
// The fake clock starts at 10:00; "in 1 hour" is 11:00.
const AT_11 = '2026-01-15T11:00:00.000Z';

export default {
  name: 'broadcasts: a scheduled broadcast can be edited, and goes out at its time once the clock passes it',
  setup: {
    segments: [{ id: SEGMENT, name: 'Readers' }],
    contacts: [
      { email: 'delivered+ada@resend.dev', segments: ['Readers'] },
      { email: 'bounced@resend.dev', segments: ['Readers'] },
    ],
  },
  steps: [
    createBroadcast('Create broadcast', SEGMENT, {
      broadcastCreateOptions: { name: 'later' },
    }),
    onBroadcast('Schedule broadcast', 'send', broadcast, {
      broadcastSendOptions: { scheduledAt: 'in 1 hour' },
    }),
    onBroadcast('Get scheduled', 'get', broadcast),
    onBroadcast('Edit while scheduled', 'update', broadcast, {
      broadcastUpdateFields: { subject: 'later, edited' },
    }),
    { name: 'Wait two hours', clock: { advance: '2h' } },
    onBroadcast('Get sent', 'get', broadcast),
    listRecipients('List delivered', broadcast, 'delivered'),
  ],
  expect: {
    steps: {
      'Schedule broadcast': { json: { id: fromStep('Create broadcast') } },
      'Get scheduled': {
        json: { status: 'scheduled', scheduled_at: AT_11, sent_at: null },
      },
      'Edit while scheduled': { json: { id: fromStep('Create broadcast') } },
      'Get sent': {
        json: {
          status: 'sent',
          scheduled_at: AT_11,
          sent_at: AT_11,
          subject: 'later, edited',
        },
      },
      'List delivered': { json: [{ email: 'delivered+ada@resend.dev' }] },
    },
    requests: [
      {
        step: 'Schedule broadcast',
        method: 'POST',
        path: '/broadcasts/{id}/send',
        body: { scheduled_at: 'in 1 hour' },
        count: 1,
      },
    ],
    state(account) {
      const { id } = account.store.find('/broadcasts', () => true);
      assert.deepEqual(broadcastEmails(account, id), [
        ['delivered+ada@resend.dev', 'later, edited', 'delivered'],
        ['bounced@resend.dev', 'later, edited', 'bounced'],
      ]);
      // Sent at 11:00, not when the clock jumped to noon.
      assert.deepEqual(
        account.outbox.map((email) => email.created_at),
        [AT_11, AT_11],
      );
      assert.deepEqual(
        account.events.map((event) => [event.type, event.created_at]),
        [
          ['email.sent', AT_11],
          ['email.delivered', AT_11],
          ['email.sent', AT_11],
          ['email.bounced', AT_11],
        ],
      );
    },
  },
};
