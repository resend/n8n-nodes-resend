import { eventStep, sendEvent } from './_common.mjs';

export default {
  name: 'events: invalid JSON in Payload or Schema is a node error naming the field; nothing is sent',
  steps: [
    sendEvent('Send with bad payload', {
      eventName: 'user.created',
      identifyBy: 'email',
      contactEmail: 'delivered@resend.dev',
      eventPayload: '{ "plan": ',
    }),
    eventStep('Create with bad schema', 'create', {
      eventName: 'user.created',
      eventSchema: "{ plan: 'string' }",
    }),
    eventStep('Update with bad schema', 'update', {
      eventIdentifier: 'user.created',
      eventSchema: '{',
    }),
  ],
  expect: {
    steps: {
      'Send with bad payload': {
        error: { message: 'Payload must be valid JSON' },
      },
      'Create with bad schema': {
        error: { message: 'Schema must be valid JSON' },
      },
      'Update with bad schema': {
        error: { message: 'Schema must be valid JSON' },
      },
    },
    requests: [
      { method: 'POST', path: '/events/send', count: 0 },
      { method: 'POST', path: '/events', count: 0 },
      { method: 'PATCH', path: '/events/{identifier}', count: 0 },
    ],
  },
};
