import { absent, exactly, ref, rl } from '../_helpers.mjs';
import {
  json,
  link,
  onAutomation,
  sendEmail,
  trigger,
} from '../automations/_common.mjs';
import { sendEvent } from './_common.mjs';

const AUTOMATION = 'a0000000-0000-4000-8000-000000000001';
const NEW = 'delivered+new@resend.dev';
const PAYLOAD = { plan: 'pro', seats: '3', source: { app: 'n8n', tries: 2 } };

export default {
  name: 'events: a payload arrives as sent and drives the run, coerced to the schema; the email becomes a contact',
  setup: {
    events: [
      { name: 'user.created', schema: { plan: 'string', seats: 'number' } },
    ],
    automations: [
      {
        id: AUTOMATION,
        name: 'plans',
        status: 'enabled',
        steps: [
          trigger('user.created'),
          {
            key: 'is_pro',
            type: 'condition',
            config: {
              type: 'and',
              rules: [
                {
                  type: 'rule',
                  field: 'event.plan',
                  operator: 'eq',
                  value: 'pro',
                },
                // True only once `seats` is the number the schema says.
                {
                  type: 'rule',
                  field: 'event.seats',
                  operator: 'gt',
                  value: 2,
                },
              ],
            },
          },
          sendEmail('pro'),
          sendEmail('free'),
        ],
        connections: [
          link('start', 'is_pro'),
          link('is_pro', 'pro', 'condition_met'),
          link('is_pro', 'free', 'condition_not_met'),
        ],
      },
    ],
  },
  steps: [
    sendEvent('Send event', {
      eventName: 'user.created',
      identifyBy: 'email',
      contactEmail: NEW,
      eventPayload: json(PAYLOAD),
    }),
    { name: 'Wait a minute', clock: { advance: '1m' } },
    onAutomation('List runs', 'listRuns', AUTOMATION, {
      returnAll: false,
      limit: 5,
    }),
    onAutomation('Get run', 'getRun', AUTOMATION, {
      runId: ref('List runs'),
    }),
    {
      name: 'Get contact',
      resource: 'contacts',
      operation: 'get',
      params: { contactIdentifier: rl(NEW) },
    },
  ],
  expect: {
    steps: {
      'Send event': { json: { object: 'event', event: 'user.created' } },
      'List runs': {
        json: [
          { status: 'completed', completed_at: '2026-01-15T10:00:03.000Z' },
        ],
      },
      'Get run': {
        json: {
          status: 'completed',
          steps: [
            { key: 'start', status: 'completed' },
            { key: 'is_pro', status: 'completed' },
            { key: 'pro', status: 'completed' },
            { key: 'free', status: 'skipped' },
          ],
        },
      },
      // Resend's docs: a contact the email names is created when the
      // automation runs for it.
      'Get contact': {
        json: { email: NEW, created_at: '2026-01-15T10:00:00.000Z' },
      },
    },
    requests: [
      {
        step: 'Send event',
        method: 'POST',
        path: '/events/send',
        body: {
          event: 'user.created',
          email: NEW,
          contact_id: absent,
          payload: exactly(PAYLOAD),
        },
        count: 1,
      },
    ],
  },
};
