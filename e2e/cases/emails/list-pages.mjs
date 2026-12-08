import { absent, any, fromStep, step } from '../_helpers.mjs';
import { send } from './_common.mjs';

/** Expected list rows, newest first: `page 100` down to `page 0`. */
const pages = Array.from({ length: 101 }, (_, i) => ({
  id: any('string'),
  subject: `page ${100 - i}`,
}));

/**
 * Two pages of up to 100 rows, the second after the first's last id (the
 * 100th row of the output), so no row comes twice.
 */
const listRequests = (stepName, path) => [
  { step: stepName, method: 'GET', path, count: 2 },
  {
    step: stepName,
    method: 'GET',
    path,
    query: { limit: '100', after: absent },
    count: 1,
  },
  {
    step: stepName,
    method: 'GET',
    path,
    query: { limit: '100', after: fromStep(stepName, 'id', { item: 99 }) },
    count: 1,
  },
];

export default {
  name: 'emails and logs: a limit over 100 pages on with the cursor; Return All stops at the end',
  steps: [
    send(
      'Send 101',
      { subject: '=page {{ $json.n }}', html: '<p>x</p>' },
      { input: Array.from({ length: 101 }, (_, n) => ({ n })) },
    ),
    step('List 101 emails', 'email', 'list', { returnAll: false, limit: 101 }),
    step('List all emails', 'email', 'list', { returnAll: true }),
    step('List 101 logs', 'logs', 'list', { returnAll: false, limit: 101 }),
  ],
  expect: {
    steps: {
      'Send 101': { items: 101 },
      'List 101 emails': { items: 101, json: pages },
      'List all emails': { items: 101, json: pages },
      // Newest first: the four list requests, then the sends.
      'List 101 logs': {
        items: 101,
        json: [
          ...Array.from({ length: 4 }, () => ({
            method: 'GET',
            endpoint: '/emails',
          })),
          ...Array.from({ length: 97 }, () => ({
            method: 'POST',
            endpoint: '/emails',
            response_status: 200,
          })),
        ],
      },
    },
    requests: [
      { step: 'Send 101', method: 'POST', path: '/emails', count: 101 },
      ...listRequests('List 101 emails', '/emails'),
      ...listRequests('List all emails', '/emails'),
      ...listRequests('List 101 logs', '/logs'),
    ],
  },
};
