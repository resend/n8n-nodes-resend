import assert from 'node:assert/strict';
import { fromStep, ref, rl } from '../_helpers.mjs';
import { MISSING_ID, send } from './_common.mjs';

// The fake clock starts at 2026-01-15T10:00:00.000Z (a Thursday), so every
// time here is fixed; n8n's own `$now` is the real date.
const SCHEDULED = fromStep('Send scheduled');
const NATURAL = fromStep('Send scheduled natural');
const scheduled = rl(ref('Send scheduled'));

const get = (name, step) => ({
  name,
  resource: 'email',
  operation: 'retrieve',
  params: { emailId: rl(ref(step)) },
});

export default {
  name: 'emails: schedule by date or in words, reschedule, cancel; a sent or canceled email stays put',
  steps: [
    send('Send scheduled', {
      subject: 'scheduled',
      html: '<p>scheduled</p>',
      additionalOptions: { scheduledAt: '2026-01-15T13:00:00.000Z' },
    }),
    send('Send scheduled natural', {
      subject: 'scheduled natural',
      html: '<p>natural</p>',
      additionalOptions: { scheduledAt: 'in 3 hours' },
    }),
    get('Get scheduled', 'Send scheduled'),
    get('Get scheduled natural', 'Send scheduled natural'),
    {
      name: 'Update schedule',
      resource: 'email',
      operation: 'update',
      params: { emailId: scheduled, scheduledAt: '2026-01-15T15:00:00.000Z' },
    },
    get('Get updated', 'Send scheduled'),
    {
      name: 'Update natural language',
      resource: 'email',
      operation: 'update',
      params: { emailId: scheduled, scheduledAt: 'in 4 hours' },
    },
    get('Get natural', 'Send scheduled'),
    {
      name: 'Cancel natural',
      resource: 'email',
      operation: 'cancel',
      params: { emailId: rl(ref('Send scheduled natural')) },
    },
    {
      name: 'Cancel email',
      resource: 'email',
      operation: 'cancel',
      params: { emailId: scheduled },
    },
    get('Get canceled', 'Send scheduled'),
    {
      name: 'Update canceled',
      resource: 'email',
      operation: 'update',
      params: { emailId: scheduled, scheduledAt: '2026-01-15T16:00:00.000Z' },
    },
    {
      name: 'Get missing',
      resource: 'email',
      operation: 'retrieve',
      params: { emailId: rl(MISSING_ID) },
    },
    send('Send tomorrow', {
      subject: 'tomorrow',
      html: '<p>tomorrow</p>',
      additionalOptions: { scheduledAt: 'tomorrow at 9am' },
    }),
    get('Get tomorrow', 'Send tomorrow'),
    { name: 'Wait a day', clock: { advance: '24h' } },
    get('Get delivered', 'Send tomorrow'),
    {
      name: 'Update delivered',
      resource: 'email',
      operation: 'update',
      params: {
        emailId: rl(ref('Send tomorrow')),
        scheduledAt: '2026-01-17T09:00:00.000Z',
      },
    },
  ],
  expect: {
    steps: {
      'Get scheduled': {
        json: {
          id: SCHEDULED,
          last_event: 'scheduled',
          scheduled_at: '2026-01-15T13:00:00.000Z',
        },
      },
      'Get scheduled natural': {
        json: {
          id: NATURAL,
          last_event: 'scheduled',
          scheduled_at: '2026-01-15T13:00:00.000Z',
        },
      },
      'Update schedule': { json: { id: SCHEDULED } },
      'Get updated': { json: { scheduled_at: '2026-01-15T15:00:00.000Z' } },
      'Update natural language': { json: { id: SCHEDULED } },
      'Get natural': { json: { scheduled_at: '2026-01-15T14:00:00.000Z' } },
      'Cancel natural': { json: { id: NATURAL } },
      'Cancel email': { json: { id: SCHEDULED } },
      'Get canceled': { json: { id: SCHEDULED, last_event: 'canceled' } },
      'Update canceled': {
        error: { statusCode: 422, description: /not scheduled/ },
      },
      'Get missing': {
        error: { statusCode: 404, description: /Email not found/ },
      },
      'Get tomorrow': {
        json: {
          last_event: 'scheduled',
          scheduled_at: '2026-01-16T09:00:00.000Z',
        },
      },
      'Get delivered': {
        json: { id: fromStep('Send tomorrow'), last_event: 'delivered' },
      },
      'Update delivered': {
        error: { statusCode: 422, description: /not scheduled/ },
      },
    },
    requests: [
      {
        step: 'Send scheduled natural',
        method: 'POST',
        path: '/emails',
        body: { scheduled_at: 'in 3 hours' },
        count: 1,
      },
      {
        step: 'Update natural language',
        method: 'PATCH',
        path: '/emails/{email_id}',
        body: { scheduled_at: 'in 4 hours' },
        count: 1,
      },
      {
        step: 'Cancel email',
        method: 'POST',
        path: '/emails/{email_id}/cancel',
        count: 1,
      },
    ],
    state(account) {
      const events = (subject) => {
        const email = account.outbox.find((e) => e.subject === subject);
        return account.events
          .filter((e) => e.data.email_id === email.id)
          .map((e) => e.type);
      };
      assert.deepEqual(events('scheduled'), ['email.scheduled']);
      assert.deepEqual(events('tomorrow'), [
        'email.scheduled',
        'email.sent',
        'email.delivered',
      ]);
    },
  },
};
