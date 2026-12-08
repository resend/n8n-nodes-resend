import { absent } from '../_helpers.mjs';
import { listTopics, resendError } from './_common.mjs';

// The status, name and message from Resend's errors page (its "contact
// support" link left as text).
const RATE_LIMITED = resendError(
  429,
  'rate_limit_exceeded',
  'Too many requests. Please limit the number of requests per second. Or contact support to increase rate limit.',
);

export default {
  name: "transport: a 429 with retry-after 1 succeeds on n8n's retry a second later",
  setup: { topics: [{ name: 'News' }] },
  faults: [
    {
      match: 'GET /topics',
      status: 429,
      headers: { 'retry-after': '1' },
      body: RATE_LIMITED,
    },
  ],
  steps: [
    // n8n's Retry On Fail, with On Error left at Stop Workflow.
    listTopics('List topics', {
      retryOnFail: true,
      waitBetweenTries: 1000,
      continueOnFail: false,
    }),
  ],
  expect: {
    steps: {
      'List topics': { items: 1, json: [{ name: 'News' }] },
    },
    execution: { status: 'success', error: absent },
    requests: [
      { step: 'List topics', method: 'GET', path: '/topics', count: 2 },
      {
        step: 'List topics',
        method: 'GET',
        path: '/topics',
        status: 429,
        count: 1,
      },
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
