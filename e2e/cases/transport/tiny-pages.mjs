import { absent, fromStep } from '../_helpers.mjs';
import { listTopics } from './_common.mjs';

/**
 * Requests that follow `after` from item to item of `step`'s output, each
 * asking for `limit`: the first without a cursor, then one after each of
 * the first `pages - 1` items.
 */
const cursorRequests = (step, limit, pages) => [
  { step, method: 'GET', path: '/topics', count: pages },
  {
    step,
    method: 'GET',
    path: '/topics',
    query: { limit, after: absent },
    count: 1,
  },
  ...Array.from({ length: pages - 1 }, (_, item) => ({
    step,
    method: 'GET',
    path: '/topics',
    query: { limit, after: fromStep(step, 'id', { item }) },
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
    {
      name: 'List 2',
      resource: 'topics',
      operation: 'list',
      params: { returnAll: false, limit: 2 },
    },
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
