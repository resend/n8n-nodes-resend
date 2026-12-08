import assert from 'node:assert/strict';
import { listTopics } from './_common.mjs';

/** The answer comes 3 s late, then as usual. */
const SLOW = { match: 'GET /topics', delayMs: 3000 };

export default {
  name: 'transport: a response 3 s late still succeeds',
  setup: { topics: [{ name: 'News' }] },
  faults: [SLOW],
  steps: [listTopics('List topics')],
  expect: {
    steps: {
      'List topics': { items: 1, json: [{ name: 'News' }] },
    },
    requests: [
      {
        step: 'List topics',
        method: 'GET',
        path: '/topics',
        status: 200,
        count: 1,
      },
    ],
    state(account) {
      // The one request the delay held back.
      assert.equal(account.faultCounts.get(SLOW), 1);
    },
  },
};
