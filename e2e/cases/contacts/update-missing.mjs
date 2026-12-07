export default {
  name: 'contacts: updating by an unknown email is a 404',
  setup: { contacts: [{ email: 'someone@example.com' }] },
  steps: [
    {
      name: 'Update missing',
      resource: 'contacts',
      operation: 'update',
      params: {
        updateBy: 'email',
        contactEmail: 'nobody@example.com',
        contactUpdateFields: { firstName: 'Nobody' },
      },
    },
  ],
  expect: {
    steps: {
      'Update missing': {
        items: 1,
        error: { statusCode: 404, message: /Not Found/ },
      },
    },
    requests: [
      {
        step: 'Update missing',
        method: 'PATCH',
        path: /^\/contacts\/nobody(@|%40)example\.com$/,
        body: { first_name: 'Nobody' },
        count: 1,
      },
    ],
  },
};
