import assert from 'node:assert/strict';
import { absent, any, fromStep, ref } from '../_helpers.mjs';
import { eventStep } from '../events/_common.mjs';
import {
  automationStep,
  delay,
  json,
  link,
  onAutomation,
  trigger,
  typed,
} from './_common.mjs';

const EVENT = 'user.signed_up';
const STEPS = [trigger(EVENT), delay('1 day')];
const CONNECTIONS = [link('start', 'hold')];
const LONGER = [trigger(EVENT), delay('2 days'), delay('1 hour', 'hold2')];
const LONGER_CONNECTIONS = [link('start', 'hold'), link('hold', 'hold2')];

const AUTOMATION = fromStep('Create automation');
const automation = ref('Create automation');
const DUPLICATE = fromStep('Duplicate automation');
const duplicate = ref('Duplicate automation');

export default {
  name: 'automations: create, get, update, list by status, duplicate, enable, the enabled graph lock, disable, delete',
  steps: [
    eventStep('Create event', 'create', { eventName: EVENT }),
    automationStep('Create automation', 'create', {
      automationName: 'automation',
      automationSteps: json(STEPS),
      automationConnections: json(CONNECTIONS),
    }),
    onAutomation('Get automation', 'get', automation),
    onAutomation('Update graph', 'update', automation, {
      automationUpdateFields: {
        name: 'automation renamed',
        steps: json(LONGER),
        connections: json(LONGER_CONNECTIONS),
      },
    }),
    onAutomation('Get after update', 'get', automation),
    // The node refuses this itself: Resend takes steps and connections
    // together only.
    onAutomation('Update steps only', 'update', automation, {
      automationUpdateFields: { steps: json(STEPS) },
    }),
    automationStep('List disabled', 'list', {
      returnAll: false,
      limit: 20,
      automationStatusFilter: 'disabled',
    }),
    onAutomation('Duplicate automation', 'duplicate', automation),
    automationStep('List limit 1', 'list', { returnAll: false, limit: 1 }),
    onAutomation('Get duplicate', 'get', duplicate),
    onAutomation('Delete duplicate', 'delete', duplicate),
    onAutomation('Enable automation', 'update', automation, {
      automationStatus: 'enabled',
    }),
    onAutomation('Get enabled', 'get', automation),
    automationStep('List enabled', 'list', {
      returnAll: false,
      limit: 20,
      automationStatusFilter: 'enabled',
    }),
    onAutomation('Update graph while enabled', 'update', automation, {
      automationUpdateFields: {
        steps: json(STEPS),
        connections: json(CONNECTIONS),
      },
    }),
    onAutomation('Disable automation', 'update', automation, {
      automationStatus: 'disabled',
    }),
    onAutomation('Delete automation', 'delete', automation),
    eventStep('Delete event', 'delete', {
      eventIdentifier: ref('Create event'),
    }),
    onAutomation('Get deleted automation', 'get', automation),
  ],
  expect: {
    steps: {
      'Create event': { json: { object: 'event', id: any('string') } },
      'Create automation': {
        json: { object: 'automation', id: any('string') },
      },
      'Get automation': {
        json: {
          object: 'automation',
          id: AUTOMATION,
          name: 'automation',
          // Resend's default for a new automation.
          status: 'disabled',
          created_at: '2026-01-15T10:00:00.000Z',
          steps: STEPS,
          connections: typed(CONNECTIONS),
        },
      },
      'Update graph': { json: { object: 'automation', id: AUTOMATION } },
      'Get after update': {
        json: {
          id: AUTOMATION,
          name: 'automation renamed',
          steps: LONGER,
          connections: typed(LONGER_CONNECTIONS),
        },
      },
      'Update steps only': {
        error: { message: 'Steps and Connections must be provided together' },
      },
      'List disabled': {
        json: [
          { id: AUTOMATION, name: 'automation renamed', status: 'disabled' },
        ],
      },
      'Duplicate automation': {
        json: { object: 'automation', id: any('string') },
      },
      'List limit 1': { json: [{ id: DUPLICATE }] },
      'Get duplicate': {
        json: {
          id: DUPLICATE,
          name: 'automation renamed (copy)',
          status: 'disabled',
          steps: LONGER,
          connections: typed(LONGER_CONNECTIONS),
        },
      },
      'Delete duplicate': {
        json: { object: 'automation', id: DUPLICATE, deleted: true },
      },
      'Enable automation': { json: { id: AUTOMATION } },
      'Get enabled': { json: { id: AUTOMATION, status: 'enabled' } },
      'List enabled': { json: [{ id: AUTOMATION, status: 'enabled' }] },
      'Update graph while enabled': {
        error: {
          statusCode: 422,
          description: /graph of an enabled Automation/,
        },
      },
      'Disable automation': { json: { id: AUTOMATION } },
      'Delete automation': {
        json: { object: 'automation', id: AUTOMATION, deleted: true },
      },
      'Delete event': {
        json: { object: 'event', id: fromStep('Create event'), deleted: true },
      },
      'Get deleted automation': {
        error: { statusCode: 404, description: /Automation not found/ },
      },
    },
    requests: [
      {
        step: 'Create automation',
        method: 'POST',
        path: '/automations',
        // The node always sends the graph (Resend's docs make it optional).
        body: {
          name: 'automation',
          steps: STEPS,
          connections: CONNECTIONS,
          status: absent,
        },
        count: 1,
      },
      {
        step: 'Update graph',
        method: 'PATCH',
        path: '/automations/{automation_id}',
        body: {
          name: 'automation renamed',
          steps: LONGER,
          connections: LONGER_CONNECTIONS,
          status: absent,
        },
        count: 1,
      },
      {
        step: 'Update steps only',
        method: 'PATCH',
        path: '/automations/{automation_id}',
        count: 0,
      },
      {
        step: 'List disabled',
        method: 'GET',
        path: '/automations',
        query: { status: 'disabled', limit: '20' },
        count: 1,
      },
      {
        step: 'List limit 1',
        method: 'GET',
        path: '/automations',
        query: { limit: '1', status: absent },
        count: 1,
      },
      {
        step: 'Enable automation',
        method: 'PATCH',
        path: '/automations/{automation_id}',
        body: {
          status: 'enabled',
          name: absent,
          steps: absent,
          connections: absent,
        },
        count: 1,
      },
      {
        step: 'Update graph while enabled',
        method: 'PATCH',
        path: '/automations/{automation_id}',
        body: { steps: STEPS, connections: CONNECTIONS, status: absent },
        count: 1,
      },
    ],
    state(account) {
      assert.equal(account.store.collection('/automations').size, 0);
      assert.equal(account.store.collection('/events').size, 0);
    },
  },
};
