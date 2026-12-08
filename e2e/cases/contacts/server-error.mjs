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
          message: 'Application Error (500)',
          // Resend's own text: the errors page's 500 message, which a fault
          // without a body answers with.
          description: 'An unexpected error occurred.',
        },
      },
    },
    requests: [
      { step: 'List contacts', method: 'GET', path: '/contacts', count: 1 },
    ],
  },
};
