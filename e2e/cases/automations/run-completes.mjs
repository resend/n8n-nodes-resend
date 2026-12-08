import { fromStep, ref } from '../_helpers.mjs';
import { sendEvent } from '../events/_common.mjs';
import { delay, link, onAutomation, sendEmail, trigger } from './_common.mjs';

const QUICK = 'a0000000-0000-4000-8000-000000000001';
const SLOW = 'a0000000-0000-4000-8000-000000000002';
const ADA = 'c0000000-0000-4000-8000-00000000000a';

const T0 = '2026-01-15T10:00:00.000Z';
const T1 = '2026-01-15T10:00:01.000Z';
const T2 = '2026-01-15T10:00:02.000Z';
/** When the slow run's hour-long delay ends. */
const HELD = '2026-01-15T11:00:01.000Z';

export default {
  name: 'automations: a run completes once its steps are done; a done run is not cancelled; disabling ends the next step',
  setup: {
    contacts: [
      { id: ADA, email: 'delivered+ada@resend.dev', first_name: 'Ada' },
    ],
    automations: [
      {
        id: QUICK,
        name: 'quick',
        status: 'enabled',
        steps: [trigger('user.created'), sendEmail('welcome')],
        connections: [link('start', 'welcome')],
      },
      {
        id: SLOW,
        name: 'slow',
        status: 'enabled',
        steps: [trigger('user.created'), delay('1 hour'), sendEmail('welcome')],
        connections: [link('start', 'hold'), link('hold', 'welcome')],
      },
    ],
  },
  steps: [
    sendEvent('Send event', {
      eventName: 'user.created',
      identifyBy: 'contactId',
      contactId: ADA,
    }),
    onAutomation('List quick runs', 'listRuns', QUICK, {
      returnAll: false,
      limit: 5,
    }),
    { name: 'Wait a minute', clock: { advance: '1m' } },
    onAutomation('List quick runs later', 'listRuns', QUICK, {
      returnAll: false,
      limit: 5,
    }),
    onAutomation('Get quick run', 'getRun', QUICK, {
      runId: ref('List quick runs'),
    }),
    onAutomation('Cancel quick run', 'cancelRun', QUICK, {
      runId: ref('List quick runs'),
    }),
    onAutomation('Disable slow', 'update', SLOW, {
      automationStatus: 'disabled',
    }),
    onAutomation('List slow runs', 'listRuns', SLOW, {
      returnAll: false,
      limit: 5,
    }),
    { name: 'Wait an hour', clock: { advance: '1h' } },
    onAutomation('Get slow run', 'getRun', SLOW, {
      runId: ref('List slow runs'),
    }),
  ],
  expect: {
    steps: {
      'Send event': { json: { object: 'event', event: 'user.created' } },
      'List quick runs': {
        json: [{ status: 'running', started_at: T0, completed_at: null }],
      },
      // Each step takes a second, as in Resend's run example.
      'List quick runs later': {
        json: [
          {
            id: fromStep('List quick runs'),
            status: 'completed',
            completed_at: T2,
          },
        ],
      },
      'Get quick run': {
        json: {
          status: 'completed',
          steps: [
            {
              key: 'start',
              status: 'completed',
              started_at: T0,
              completed_at: T1,
            },
            {
              key: 'welcome',
              status: 'completed',
              started_at: T1,
              completed_at: T2,
            },
          ],
        },
      },
      // Resend's docs: cancelling a completed run is a 422.
      'Cancel quick run': {
        error: { statusCode: 422, description: /completed/ },
      },
      'Disable slow': { json: { id: SLOW } },
      // Resend's run docs: a run in a delay shows as running until the
      // delay ends; it stops when it reaches its next step.
      'List slow runs': { json: [{ status: 'running', completed_at: null }] },
      'Get slow run': {
        json: {
          id: fromStep('List slow runs'),
          status: 'cancelled',
          completed_at: HELD,
          steps: [
            { key: 'start', status: 'completed', completed_at: T1 },
            { key: 'hold', status: 'completed', completed_at: HELD },
            { key: 'welcome', status: 'skipped', started_at: null },
          ],
        },
      },
    },
  },
};
