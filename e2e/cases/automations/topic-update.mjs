import { ADA_CONTACT, any, fromStep, ref, rl, step } from '../_helpers.mjs';
import { sendEvent } from '../events/_common.mjs';
import {
  automationStep,
  json,
  link,
  onAutomation,
  TEMPLATE,
  trigger,
} from './_common.mjs';

const NEWS = '70c10000-0000-4000-8000-000000000001';
const MISSING = '00000000-0000-4000-8000-000000000000';

/** A topic_update step. */
const topicUpdate = (subscription, topicId = NEWS, key = 'topic') => ({
  key,
  type: 'topic_update',
  config: { topic_id: topicId, subscription },
});

const sendOnNews = {
  key: 'news',
  type: 'send_email',
  config: { template: { id: TEMPLATE }, topic_id: NEWS },
};

const STEPS = [trigger('user.created'), topicUpdate('opt_out'), sendOnNews];
const CONNECTIONS = [link('start', 'topic'), link('topic', 'news')];

const sendForAda = (name) =>
  sendEvent(name, {
    eventName: 'user.created',
    identifyBy: 'contactId',
    contactId: ADA_CONTACT,
  });

/** When the topic_update step ends and the send is skipped. */
const UPDATED_AT = '2026-01-15T10:00:02.000Z';

export default {
  name: 'automations: a topic_update step opts a contact out of one topic and does not set a global unsubscribe',
  setup: {
    topics: [{ id: NEWS, name: 'News', default_subscription: 'opt_in' }],
    contacts: [
      { id: ADA_CONTACT, email: 'delivered+ada@resend.dev', first_name: 'Ada' },
    ],
  },
  steps: [
    automationStep('Create automation', 'create', {
      automationName: 'leave the news',
      automationSteps: json(STEPS),
      automationConnections: json(CONNECTIONS),
      additionalOptions: { status: 'enabled' },
    }),
    onAutomation('Get automation', 'get', ref('Create automation')),
    sendForAda('Send event'),
    { name: 'Wait a minute', clock: { advance: '1m' } },
    onAutomation('List runs', 'listRuns', ref('Create automation'), {
      returnAll: false,
      limit: 5,
    }),
    onAutomation('Get run', 'getRun', ref('Create automation'), {
      runId: ref('List runs'),
    }),
    step('Get contact', 'contacts', 'get', {
      contactIdentifier: rl(ADA_CONTACT),
    }),
    step('Get topics', 'contacts', 'getTopics', {
      contactIdGetTopics: rl(ADA_CONTACT),
      returnAll: true,
    }),
    // Last: a hard error keeps Resend's message, and ends the workflow.
    automationStep(
      'Create with a missing topic',
      'create',
      {
        automationName: 'missing topic',
        automationSteps: json([
          trigger('user.created'),
          topicUpdate('opt_in', MISSING),
        ]),
        automationConnections: json([link('start', 'topic')]),
      },
      { continueOnFail: false },
    ),
  ],
  expect: {
    steps: {
      'Create automation': {
        json: { object: 'automation', id: any('string') },
      },
      'Get automation': {
        json: { status: 'enabled', steps: STEPS },
      },
      'Create with a missing topic': {
        error: { statusCode: 422, description: /doesn't exist/ },
      },
      'List runs': {
        json: [{ status: 'completed', completed_at: UPDATED_AT }],
      },
      'Get run': {
        json: {
          id: fromStep('List runs'),
          status: 'completed',
          completed_at: UPDATED_AT,
          steps: [
            { key: 'start', status: 'completed' },
            {
              key: 'topic',
              type: 'topic_update',
              status: 'completed',
              completed_at: UPDATED_AT,
            },
            {
              key: 'news',
              type: 'send_email',
              status: 'skipped',
              completed_at: UPDATED_AT,
            },
          ],
        },
      },
      'Get contact': {
        json: { id: ADA_CONTACT, unsubscribed: false },
      },
      'Get topics': {
        json: [{ id: NEWS, name: 'News', subscription: 'opt_out' }],
      },
    },
  },
};
