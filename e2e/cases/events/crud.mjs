import assert from 'node:assert/strict';
import { absent, any, fromStep, ref } from '../_helpers.mjs';
import { eventStep } from './_common.mjs';

const NAME = 'user.upgraded';
const EVENT = fromStep('Create event');
const event = ref('Create event');
const SECOND = fromStep('Create second event');
const SCHEMA = {
  plan: 'string',
  trial: 'boolean',
  seats: 'number',
  renews_at: 'date',
};

export default {
  name: 'events: create with a schema, get by id or name, update, clear the schema, list, reserved name, delete',
  steps: [
    eventStep('Create event', 'create', {
      eventName: NAME,
      eventSchema: '{ "plan": "string" }',
    }),
    eventStep('Get event by ID', 'get', { eventIdentifier: event }),
    eventStep('Get event by name', 'get', { eventIdentifier: NAME }),
    eventStep('Update event', 'update', {
      eventIdentifier: event,
      eventSchema: JSON.stringify(SCHEMA),
    }),
    eventStep('Get after update', 'get', { eventIdentifier: event }),
    eventStep('Clear schema', 'update', {
      eventIdentifier: NAME,
      eventSchema: 'null',
    }),
    eventStep('Get after clear', 'get', { eventIdentifier: event }),
    eventStep('Create second event', 'create', {
      eventName: 'user.downgraded',
    }),
    eventStep('List events', 'list', { returnAll: false, limit: 20 }),
    eventStep('List events limit 1', 'list', { returnAll: false, limit: 1 }),
    eventStep('Create reserved name', 'create', {
      eventName: 'resend:upgraded',
    }),
    eventStep('Delete event', 'delete', { eventIdentifier: event }),
    eventStep('Get deleted event', 'get', { eventIdentifier: event }),
  ],
  expect: {
    steps: {
      'Create event': { json: { object: 'event', id: any('string') } },
      'Get event by ID': {
        json: {
          object: 'event',
          id: EVENT,
          name: NAME,
          schema: { plan: 'string' },
          created_at: '2026-01-15T10:00:00.000Z',
        },
      },
      'Get event by name': { json: { id: EVENT, name: NAME } },
      'Update event': { json: { object: 'event', id: EVENT } },
      'Get after update': { json: { id: EVENT, schema: SCHEMA } },
      'Clear schema': { json: { object: 'event', id: EVENT } },
      'Get after clear': { json: { id: EVENT, schema: null } },
      'Create second event': { json: { id: any('string') } },
      'List events': {
        json: [
          { id: SECOND, name: 'user.downgraded', schema: null },
          { id: EVENT, name: NAME, schema: null },
        ],
      },
      'List events limit 1': { json: [{ id: SECOND }] },
      // The spec and Resend's docs: names can't start with `resend:`.
      'Create reserved name': {
        error: { statusCode: 422, description: /reserved 'resend:' prefix/ },
      },
      'Delete event': { json: { object: 'event', id: EVENT, deleted: true } },
      'Get deleted event': {
        error: { statusCode: 404, description: /not found/i },
      },
    },
    requests: [
      {
        step: 'Create event',
        method: 'POST',
        path: '/events',
        body: { name: NAME, schema: { plan: 'string' } },
        count: 1,
      },
      {
        step: 'Get event by name',
        method: 'GET',
        path: `/events/${NAME}`,
        count: 1,
      },
      {
        step: 'Update event',
        method: 'PATCH',
        path: '/events/{identifier}',
        body: { schema: SCHEMA },
        count: 1,
      },
      {
        step: 'Clear schema',
        method: 'PATCH',
        path: `/events/${NAME}`,
        body: { schema: null },
        count: 1,
      },
      {
        step: 'Create second event',
        method: 'POST',
        path: '/events',
        body: { name: 'user.downgraded', schema: absent },
        count: 1,
      },
      {
        step: 'List events limit 1',
        method: 'GET',
        path: '/events',
        query: { limit: '1' },
        count: 1,
      },
      {
        step: 'Create reserved name',
        method: 'POST',
        path: '/events',
        body: { name: 'resend:upgraded' },
        count: 1,
      },
    ],
    state(account) {
      const names = [...account.store.collection('/events').values()].map(
        (e) => e.name,
      );
      assert.deepEqual(names, ['user.downgraded']);
    },
  },
};
