import assert from 'node:assert/strict';
import { any, fromStep, ref, rl } from '../_helpers.mjs';
import { ENDPOINT, webhookOf, webhookStep } from './_common.mjs';

const webhookId = webhookOf('Create webhook');
const webhookEventId = ref('List events');
const TOPIC = fromStep('Create topic');
const EVENT = fromStep('List events');
const AT = '2026-01-15T10:00:00.000Z';
const EVENT_ID = /^msg_[0-9A-Za-z]{27}$/;
/**
 * What the fake records for an endpoint off loopback, which it never
 * reaches: Resend's first retry is 5 s on.
 */
const NOT_REACHED = {
  status: 'attempting',
  next_attempt_at: '2026-01-15T10:00:05.000Z',
};
const MISSING_EVENT = 'msg_1srOrx2ZWZBpBUvZwXKQmoEYga2';

export default {
  name: 'webhooks: topic events, list them, get one, its attempts, replay, missing and blank ids',
  steps: [
    webhookStep('Create webhook', 'create', {
      webhookEndpoint: `${ENDPOINT}/events`,
      webhookEvents: ['topic.created', 'topic.updated', 'topic.deleted'],
    }),
    {
      name: 'Create topic',
      resource: 'topics',
      operation: 'create',
      params: {
        topicName: 'Webhook topic',
        topicDefaultSubscription: 'opt_in',
        topicCreateOptions: {},
      },
    },
    {
      name: 'Update topic',
      resource: 'topics',
      operation: 'update',
      params: {
        topicId: rl(ref('Create topic')),
        topicUpdateFields: { name: 'Webhook topic renamed' },
      },
    },
    {
      name: 'Delete topic',
      resource: 'topics',
      operation: 'delete',
      params: { topicId: rl(ref('Create topic')) },
    },
    webhookStep('List events', 'listEvents', {
      webhookId,
      returnAll: false,
      limit: 2,
    }),
    webhookStep('List all events', 'listEvents', {
      webhookId,
      returnAll: true,
    }),
    webhookStep('Get event', 'getEvent', { webhookId, webhookEventId }),
    webhookStep('List event attempts', 'listEventAttempts', {
      webhookId,
      webhookEventId,
      returnAll: true,
    }),
    webhookStep('Replay event', 'replayEvent', { webhookId, webhookEventId }),
    webhookStep('List attempts after replay', 'listEventAttempts', {
      webhookId,
      webhookEventId,
      returnAll: true,
    }),
    webhookStep('Get missing event', 'getEvent', {
      webhookId,
      webhookEventId: MISSING_EVENT,
    }),
    webhookStep('Get event blank id', 'getEvent', {
      webhookId,
      webhookEventId: '   ',
    }),
    webhookStep('Delete webhook', 'delete', { webhookId }),
  ],
  expect: {
    steps: {
      'Create webhook': { json: { id: any('string') } },
      'Create topic': { json: { id: any('string') } },
      'Delete topic': { json: { id: TOPIC, deleted: true } },
      // Three events, newest first; limit 2 cuts the list.
      'List events': {
        json: [
          {
            id: EVENT_ID,
            type: 'topic.deleted',
            created_at: AT,
            status: 'attempting',
          },
          { id: EVENT_ID, type: 'topic.updated', status: 'attempting' },
        ],
      },
      'List all events': {
        json: [
          { id: EVENT, type: 'topic.deleted' },
          {
            id: fromStep('List events', 'id', { item: 1 }),
            type: 'topic.updated',
          },
          { id: EVENT_ID, type: 'topic.created', status: 'attempting' },
        ],
      },
      'Get event': {
        json: {
          object: 'webhook_event',
          id: EVENT,
          type: 'topic.deleted',
          created_at: AT,
          ...NOT_REACHED,
          payload: {
            type: 'topic.deleted',
            created_at: AT,
            data: {
              id: TOPIC,
              name: 'Webhook topic renamed',
              description: null,
              default_subscription: 'opt_in',
              deleted: true,
              created_at: AT,
              updated_at: AT,
            },
          },
        },
      },
      'List event attempts': {
        json: [
          {
            id: /^atmpt_[0-9A-Za-z]{27}$/,
            http_status_code: 0,
            response: /only delivers to loopback endpoints/,
            sent_at: AT,
          },
        ],
      },
      'Replay event': { json: { object: 'webhook_event', id: EVENT } },
      // The replay is one more attempt, newest first.
      'List attempts after replay': {
        json: [
          { id: /^atmpt_/, http_status_code: 0, sent_at: AT },
          { id: fromStep('List event attempts'), http_status_code: 0 },
        ],
      },
      'Get missing event': {
        error: { statusCode: 404, description: /not found/i },
      },
      // The node refuses a blank event id before calling Resend.
      'Get event blank id': { error: { message: 'Event ID is required' } },
      'Delete webhook': {
        json: {
          object: 'webhook',
          id: fromStep('Create webhook'),
          deleted: true,
        },
      },
    },
    requests: [
      {
        step: 'List events',
        method: 'GET',
        path: '/webhooks/{webhook_id}/events',
        query: { limit: '2' },
        count: 1,
      },
      {
        step: 'Replay event',
        method: 'POST',
        path: '/webhooks/{webhook_id}/events/{event_id}/replay',
        count: 1,
      },
      {
        step: 'Get missing event',
        method: 'GET',
        path: new RegExp(`^/webhooks/[^/]+/events/${MISSING_EVENT}$`),
        count: 1,
      },
      {
        step: 'Get event blank id',
        method: 'GET',
        path: '/webhooks/{webhook_id}/events/{event_id}',
        count: 0,
      },
    ],
    state(account) {
      // The topic's events; the webhook took its own with it.
      assert.deepEqual(
        account.events.map((event) => event.type),
        ['topic.created', 'topic.updated', 'topic.deleted'],
      );
      assert.equal(account.store.collection('/webhooks').size, 0);
    },
  },
};
