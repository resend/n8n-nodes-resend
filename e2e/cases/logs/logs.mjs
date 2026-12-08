import { any, fromStep, MISSING_ID, step } from '../_helpers.mjs';

export default {
  name: 'logs: every request is logged, newest first, with its bodies',
  steps: [
    step('Send marker', 'email', 'send', {
      from: 'n8n e2e <me@example.com>',
      to: 'delivered@resend.dev',
      subject: 'logs marker',
      html: '<p>logs</p>',
      additionalOptions: {
        headers: {
          headers: [{ name: 'X-Entity-Ref-ID', value: 'logs-marker' }],
        },
      },
    }),
    step('List logs', 'logs', 'list', { returnAll: false, limit: 10 }),
    step('Get log', 'logs', 'retrieve', {
      logId:
        "={{ $('List logs').all().find((i) => i.json.endpoint === '/emails' && i.json.method === 'POST')?.json.id }}",
    }),
    step('Get log missing', 'logs', 'retrieve', { logId: MISSING_ID }),
    step('List newest logs', 'logs', 'list', { returnAll: false, limit: 3 }),
  ],
  expect: {
    steps: {
      // A request is logged once answered, so a list never shows itself.
      'List logs': {
        json: [
          {
            id: any('string'),
            created_at: '2026-01-15T10:00:00.000Z',
            endpoint: '/emails',
            method: 'POST',
            response_status: 200,
            user_agent: /^n8n-nodes-resend/,
          },
        ],
      },
      'Get log': {
        json: {
          object: 'log',
          id: fromStep('List logs'),
          endpoint: '/emails',
          method: 'POST',
          response_status: 200,
          request_body: {
            subject: 'logs marker',
            headers: { 'X-Entity-Ref-ID': 'logs-marker' },
          },
          response_body: { id: fromStep('Send marker') },
        },
      },
      'Get log missing': {
        error: { statusCode: 404, description: /Log not found/ },
      },
      'List newest logs': {
        json: [
          {
            endpoint: `/logs/${MISSING_ID}`,
            method: 'GET',
            response_status: 404,
          },
          {
            endpoint: /^\/logs\/[0-9a-f-]{36}$/,
            method: 'GET',
            response_status: 200,
          },
          { endpoint: '/logs', method: 'GET', response_status: 200 },
        ],
      },
    },
    requests: [
      {
        step: 'List logs',
        method: 'GET',
        path: '/logs',
        query: { limit: '10' },
        count: 1,
      },
      {
        step: 'Get log',
        method: 'GET',
        path: '/logs/{log_id}',
        count: 1,
      },
    ],
  },
};
