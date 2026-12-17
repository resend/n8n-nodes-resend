import { ADA_CONTACT, any, fromStep, ref } from '../_helpers.mjs';
import { sendEvent } from '../events/_common.mjs';
import {
  automationStep,
  json,
  link,
  onAutomation,
  sendEmail,
  trigger,
} from './_common.mjs';

/** A skip_repeats step. */
const skipRepeats = (config, key = 'once') => ({
  key,
  type: 'skip_repeats',
  config,
});

const STEPS = [
  trigger('user.created'),
  skipRepeats({ skip: 'for', duration: '1 day' }),
  sendEmail('welcome'),
];
const CONNECTIONS = [link('start', 'once'), link('once', 'welcome')];

const sendForAda = (name) =>
  sendEvent(name, {
    eventName: 'user.created',
    identifyBy: 'contactId',
    contactId: ADA_CONTACT,
  });

/** When the second run reaches the skip_repeats step. */
const BLOCKED_AT = '2026-01-15T10:01:01.000Z';

export default {
  name: 'automations: a skip_repeats step lets a contact through once per window; the next run ends skipped',
  setup: {
    contacts: [
      { id: ADA_CONTACT, email: 'delivered+ada@resend.dev', first_name: 'Ada' },
    ],
  },
  steps: [
    automationStep('Create automation', 'create', {
      automationName: 'once a day',
      automationSteps: json(STEPS),
      automationConnections: json(CONNECTIONS),
      additionalOptions: { status: 'enabled' },
    }),
    onAutomation('Get automation', 'get', ref('Create automation')),
    automationStep('Create with a 91-day window', 'create', {
      automationName: 'too long',
      automationSteps: json([
        trigger('user.created'),
        skipRepeats({ skip: 'for', duration: '91 days' }),
      ]),
      automationConnections: json([link('start', 'once')]),
    }),
    sendForAda('Send event'),
    { name: 'Wait a minute', clock: { advance: '1m' } },
    sendForAda('Send event again'),
    { name: 'Wait another minute', clock: { advance: '1m' } },
    onAutomation('List runs', 'listRuns', ref('Create automation'), {
      returnAll: false,
      limit: 5,
    }),
    onAutomation('Get skipped run', 'getRun', ref('Create automation'), {
      runId: ref('List runs'),
    }),
  ],
  expect: {
    steps: {
      'Create automation': {
        json: { object: 'automation', id: any('string') },
      },
      'Get automation': {
        json: { status: 'enabled', steps: STEPS },
      },
      // Resend's API: a window lasts 1 hour to 90 days.
      'Create with a 91-day window': {
        error: { statusCode: 422, description: /between 1 hour and 90 days/ },
      },
      'List runs': {
        json: [
          { status: 'skipped', status_reason: 'skip_repeats' },
          { status: 'completed' },
        ],
      },
      'Get skipped run': {
        json: {
          id: fromStep('List runs'),
          status: 'skipped',
          status_reason: 'skip_repeats',
          completed_at: BLOCKED_AT,
          steps: [
            { key: 'start', status: 'completed' },
            {
              key: 'once',
              type: 'skip_repeats',
              status: 'skipped',
              output: {
                skipped: true,
                reason: 'skip_repeats',
                blocking_run_id: fromStep('List runs', 'id', { item: 1 }),
                contact_id: ADA_CONTACT,
              },
            },
            { key: 'welcome', status: 'skipped', started_at: null },
          ],
        },
      },
    },
  },
};
