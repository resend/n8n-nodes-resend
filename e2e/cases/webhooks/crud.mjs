import assert from 'node:assert/strict';
import { absent, any, fromStep } from '../_helpers.mjs';
import { ENDPOINT, webhookOf, webhookStep } from './_common.mjs';

const webhookId = webhookOf('Create webhook');
const FIRST = fromStep('Create webhook');
const SECOND = fromStep('Create second webhook');
const SECRET = /^whsec_[A-Za-z0-9+/]+={0,2}$/;
const AT = '2026-01-15T10:00:00.000Z';
const HTTPS_ONLY = { message: /HTTPS/ };

export default {
  name: 'webhooks: create, get, update, refuse http, list, rotate the secret, delete',
  steps: [
    webhookStep('Create webhook', 'create', {
      webhookEndpoint: ENDPOINT,
      webhookEvents: ['email.sent', 'email.delivered'],
    }),
    webhookStep('Create second webhook', 'create', {
      webhookEndpoint: `${ENDPOINT}/second`,
      webhookEvents: ['email.sent'],
    }),
    webhookStep('Get webhook', 'get', { webhookId }),
    webhookStep('Update webhook', 'update', {
      webhookId,
      webhookUpdateFields: {
        endpoint: `${ENDPOINT}/v2`,
        events: ['email.bounced', 'contact.created', 'topic.deleted'],
        status: 'disabled',
      },
    }),
    webhookStep('Get updated webhook', 'get', { webhookId }),
    webhookStep('Update with http endpoint', 'update', {
      webhookId,
      webhookUpdateFields: { endpoint: 'http://example.com/n8n-e2e/hook' },
    }),
    webhookStep('Create with http endpoint', 'create', {
      webhookEndpoint: 'http://example.com/n8n-e2e/hook',
      webhookEvents: ['email.sent'],
    }),
    webhookStep('List webhooks', 'list', { returnAll: true }),
    webhookStep('List webhooks limit 1', 'list', {
      returnAll: false,
      limit: 1,
    }),
    webhookStep('Rotate signing secret', 'rotateSigningSecret', { webhookId }),
    webhookStep('Get rotated webhook', 'get', { webhookId }),
    webhookStep('Delete second webhook', 'delete', {
      webhookId: webhookOf('Create second webhook'),
    }),
    webhookStep('Delete webhook', 'delete', { webhookId }),
    webhookStep('Get deleted webhook', 'get', { webhookId }),
  ],
  expect: {
    steps: {
      'Create webhook': {
        items: 1,
        json: { object: 'webhook', id: any('string'), signing_secret: SECRET },
      },
      'Create second webhook': { json: { id: any('string') } },
      'Get webhook': {
        json: {
          object: 'webhook',
          id: FIRST,
          endpoint: ENDPOINT,
          events: ['email.sent', 'email.delivered'],
          status: 'enabled',
          created_at: AT,
          signing_secret: fromStep('Create webhook', 'signing_secret'),
        },
      },
      'Update webhook': { json: { object: 'webhook', id: FIRST } },
      'Get updated webhook': {
        json: {
          id: FIRST,
          endpoint: `${ENDPOINT}/v2`,
          events: ['email.bounced', 'contact.created', 'topic.deleted'],
          status: 'disabled',
        },
      },
      // The node refuses an http endpoint before calling Resend.
      'Update with http endpoint': { error: HTTPS_ONLY },
      'Create with http endpoint': { error: HTTPS_ONLY },
      // Newest first; the list leaves the secret out (the spec).
      'List webhooks': {
        json: [
          {
            id: SECOND,
            endpoint: `${ENDPOINT}/second`,
            events: ['email.sent'],
            status: 'enabled',
            created_at: AT,
            signing_secret: absent,
          },
          {
            id: FIRST,
            endpoint: `${ENDPOINT}/v2`,
            status: 'disabled',
            signing_secret: absent,
          },
        ],
      },
      'List webhooks limit 1': { json: [{ id: SECOND }] },
      'Rotate signing secret': {
        json: { object: 'webhook', id: FIRST, signing_secret: SECRET },
      },
      'Get rotated webhook': {
        json: {
          id: FIRST,
          signing_secret: fromStep('Rotate signing secret', 'signing_secret'),
        },
      },
      'Delete second webhook': {
        json: { object: 'webhook', id: SECOND, deleted: true },
      },
      'Delete webhook': {
        json: { object: 'webhook', id: FIRST, deleted: true },
      },
      'Get deleted webhook': {
        error: { statusCode: 404, description: /not found/i },
      },
    },
    requests: [
      {
        step: 'Create webhook',
        method: 'POST',
        path: '/webhooks',
        body: { endpoint: ENDPOINT, events: ['email.sent', 'email.delivered'] },
        count: 1,
      },
      {
        step: 'Update webhook',
        method: 'PATCH',
        path: '/webhooks/{webhook_id}',
        body: {
          endpoint: `${ENDPOINT}/v2`,
          events: ['email.bounced', 'contact.created', 'topic.deleted'],
          status: 'disabled',
        },
        count: 1,
      },
      {
        step: 'Update with http endpoint',
        method: 'PATCH',
        path: '/webhooks/{webhook_id}',
        count: 0,
      },
      {
        step: 'Create with http endpoint',
        method: 'POST',
        path: '/webhooks',
        count: 0,
      },
      {
        step: 'List webhooks limit 1',
        method: 'GET',
        path: '/webhooks',
        query: { limit: '1' },
        count: 1,
      },
      {
        step: 'Rotate signing secret',
        method: 'POST',
        path: '/webhooks/{webhook_id}/signing-secret/rotate',
        count: 1,
      },
    ],
    state(account) {
      assert.equal(account.store.collection('/webhooks').size, 0);
    },
  },
};
