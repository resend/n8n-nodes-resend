export default {
  name: 'contacts: a 500 from Resend fails the step once, without a retry',
  faults: [{ match: 'GET /contacts', status: 500 }],
  steps: [
    {
      name: 'List contacts',
      resource: 'contacts',
      operation: 'list',
      params: { returnAll: true },
    },
  ],
  expect: {
    steps: {
      'List contacts': {
        error: {
          statusCode: 500,
          message: /Internal Server Error/,
          // Resend's own text, from the fault's error body.
          description: /Injected fault \(GET \/contacts 500\)/,
        },
      },
    },
    requests: [
      { step: 'List contacts', method: 'GET', path: '/contacts', count: 1 },
    ],
  },
};
