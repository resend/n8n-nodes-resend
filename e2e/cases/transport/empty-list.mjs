import { absent } from '../_helpers.mjs';
import { listTopics } from './_common.mjs';

export default {
  name: 'transport: an empty list returns no items and no error',
  steps: [listTopics('List topics')],
  expect: {
    steps: { 'List topics': { items: 0 } },
    execution: { status: 'success', error: absent },
    requests: [
      {
        step: 'List topics',
        method: 'GET',
        path: '/topics',
        status: 200,
        count: 1,
      },
    ],
  },
};
