import { absent, fromStep, step } from '../_helpers.mjs';
import { listTopics } from './_common.mjs';

/**
 * Requests that follow `after` from item to item of the output of the step
 * `stepName`, each asking for `limit`: the first without a cursor, then one
 * after each of the first `pages - 1` items.
 */
const cursorRequests = (stepName, limit, pages) => [
  { step: stepName, method: 'GET', path: '/topics', count: pages },
  {
    step: stepName,
    method: 'GET',
    path: '/topics',
    query: { limit, after: absent },
    count: 1,
  },
  ...Array.from({ length: pages - 1 }, (_, item) => ({
    step: stepName,
    method: 'GET',
    path: '/topics',
    query: { limit, after: fromStep(stepName, 'id', { item }) },
    count: 1,
  })),
];

export default {
  name: 'transport: lists follow the cursor through 1-item pages until has_more is false',
  // Every page holds one item, whatever limit the node asks for.
  pageSize: 1,
  setup: {
    topics: [{ name: 'First' }, { name: 'Second' }, { name: 'Third' }],
  },
  steps: [
    listTopics('List all'),
    step('List 2', 'topics', 'list', { returnAll: false, limit: 2 }),
  ],
  expect: {
    steps: {
      'List all': {
        items: 3,
        json: [{ name: 'Third' }, { name: 'Second' }, { name: 'First' }],
      },
      'List 2': { items: 2, json: [{ name: 'Third' }, { name: 'Second' }] },
    },
    requests: [
      ...cursorRequests('List all', '100', 3),
      ...cursorRequests('List 2', '2', 2),
    ],
  },
};
