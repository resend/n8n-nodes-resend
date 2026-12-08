import assert from 'node:assert/strict';
import { absent, fromStep, ref } from '../_helpers.mjs';
import {
  automationStep,
  delay,
  json,
  link,
  onAutomation,
  trigger,
} from '../automations/_common.mjs';
import { eventStep, exactly, sendEvent } from './_common.mjs';

const EVENT = 'checkout.completed';
const UNKNOWN = 'checkout.abandoned';
const EMAIL = 'delivered+send@resend.dev';
const automation = ref('Create automation');
/** `20261207 + 1`, from an expression: a number the node sends as text. */
const NUMERIC_KEY = '={{ 20261207 + 1 }}';

/** A send by email with payload `{ source, n }` and the numeric key. */
const byEmail = (name, n) =>
  sendEvent(name, {
    eventName: EVENT,
    identifyBy: 'email',
    contactEmail: EMAIL,
    eventPayload: `{ "source": "n8n e2e", "n": ${n} }`,
    additionalOptions: { idempotencyKey: NUMERIC_KEY },
  });

/** A send by contact id with the key `order/1`. */
const byId = (name) =>
  sendEvent(name, {
    eventName: EVENT,
    identifyBy: 'contactId',
    contactId: ref('Create contact'),
    additionalOptions: { idempotencyKey: 'order/1' },
  });

const accepted = (event = EVENT) => ({ json: { object: 'event', event } });

export default {
  name: 'events: send by email or contact id, idempotency keys, an unknown event name',
  steps: [
    eventStep('Create event', 'create', { eventName: EVENT }),
    {
      name: 'Create contact',
      resource: 'contacts',
      operation: 'create',
      params: { email: EMAIL },
    },
    automationStep('Create automation', 'create', {
      automationName: 'send automation',
      automationSteps: json([trigger(EVENT), delay('1 day')]),
      automationConnections: json([link('start', 'hold')]),
      additionalOptions: { status: 'enabled' },
    }),
    byEmail('Send numeric key', 1),
    // Resend's docs: a retry with the key returns the first response and
    // starts no runs, even when the payload changed.
    byEmail('Send numeric key again', 2),
    byId('Send string key'),
    byId('Send string key again'),
    sendEvent('Send unknown event', {
      eventName: UNKNOWN,
      identifyBy: 'email',
      contactEmail: EMAIL,
    }),
    onAutomation('List runs', 'listRuns', automation, {
      returnAll: false,
      limit: 20,
    }),
    eventStep('Get implicit event', 'get', { eventIdentifier: UNKNOWN }),
  ],
  expect: {
    steps: {
      'Send numeric key': accepted(),
      'Send numeric key again': accepted(),
      'Send string key': accepted(),
      'Send string key again': accepted(),
      'Send unknown event': accepted(UNKNOWN),
      // Four sends with two keys: two runs.
      'List runs': {
        json: [{ status: 'running' }, { status: 'running' }],
      },
      // Sending a name Resend doesn't know creates that event (the #219
      // run, noted in the node's description).
      'Get implicit event': { json: { name: UNKNOWN, schema: null } },
    },
    requests: [
      ...[
        ['Send numeric key', 1],
        ['Send numeric key again', 2],
      ].map(([step, n]) => ({
        step,
        method: 'POST',
        path: '/events/send',
        body: {
          event: EVENT,
          email: EMAIL,
          contact_id: absent,
          payload: exactly({ source: 'n8n e2e', n }),
        },
        headers: { 'Idempotency-Key': '20261208' },
        count: 1,
      })),
      ...['Send string key', 'Send string key again'].map((step) => ({
        step,
        method: 'POST',
        path: '/events/send',
        body: {
          event: EVENT,
          contact_id: fromStep('Create contact'),
          email: absent,
          payload: absent,
        },
        headers: { 'Idempotency-Key': 'order/1' },
        count: 1,
      })),
      {
        step: 'Send unknown event',
        method: 'POST',
        path: '/events/send',
        body: { event: UNKNOWN, email: EMAIL, payload: absent },
        headers: { 'Idempotency-Key': absent },
        count: 1,
      },
    ],
    state(account) {
      // The sends by email found the contact the case created.
      assert.equal(account.store.collection('/contacts').size, 1);
      const names = [...account.store.collection('/events').values()].map(
        (e) => e.name,
      );
      assert.deepEqual(names, [EVENT, UNKNOWN]);
    },
  },
};
