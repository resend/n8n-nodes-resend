import { automationStep } from './_common.mjs';

export default {
  name: 'automations: a status filter Resend does not have is a 422, and breaks the spec',
  steps: [
    // An expression gets past the node's options: enabled, disabled,
    // draining.
    automationStep('List paused', 'list', {
      returnAll: false,
      limit: 20,
      automationStatusFilter: '={{ "paused" }}',
    }),
  ],
  expect: {
    steps: {
      'List paused': {
        error: { statusCode: 422, message: 'Validation Error (422)' },
      },
    },
    requests: [
      {
        step: 'List paused',
        method: 'GET',
        path: '/automations',
        query: { status: 'paused' },
        count: 1,
      },
    ],
    specViolation: true,
  },
};
