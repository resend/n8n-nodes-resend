export default {
  name: 'account: Get Usage counts the emails sent today against the quota',
  quota: { daily: 5 },
  setup: {
    contacts: [{ email: 'a@example.com' }, { email: 'b@example.com' }],
    received: [{ from: 'x@sender.test', to: 'support@example.com' }],
  },
  steps: [
    {
      name: 'Send two',
      resource: 'email',
      operation: 'send',
      input: [{ n: 1 }, { n: 2 }],
      params: {
        from: 'n8n e2e <me@example.com>',
        to: 'delivered@resend.dev',
        subject: '=usage {{ $json.n }}',
        html: '<p>x</p>',
      },
    },
    { name: 'Get usage', resource: 'account', operation: 'getUsage' },
  ],
  expect: {
    steps: {
      'Get usage': {
        json: {
          object: 'usage',
          emails: {
            daily: {
              used: 2,
              sent: 2,
              received: 1,
              limit: 5,
              // The fake clock starts at 2026-01-15T10:00Z.
              resets_at: '2026-01-16T00:00:00.000Z',
            },
            monthly: { used: 2, sent: 2, received: 1 },
          },
          contacts: { used: 2 },
        },
      },
    },
    requests: [
      { step: 'Send two', method: 'POST', path: '/emails', count: 2 },
      { step: 'Get usage', method: 'GET', path: '/usage', count: 1 },
    ],
  },
};
