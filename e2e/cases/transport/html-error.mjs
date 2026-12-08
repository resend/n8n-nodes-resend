import { listTopics, readable } from './_common.mjs';

/** What a proxy in front of an API may answer: HTML, not Resend's JSON. */
const PAGE =
  '<html><head><title>500 Internal Server Error</title></head><body><h1>Internal Server Error</h1><p>Something went wrong.</p></body></html>';

export default {
  name: 'transport: a 500 with an HTML body gives a readable error, not [object Object]',
  faults: [
    {
      match: 'GET /topics',
      status: 500,
      headers: { 'content-type': 'text/html; charset=utf-8' },
      body: PAGE,
    },
  ],
  steps: [listTopics('List topics')],
  expect: {
    steps: {
      'List topics': {
        items: 1,
        error: { statusCode: 500, message: readable, description: readable },
      },
    },
    requests: [
      {
        step: 'List topics',
        method: 'GET',
        path: '/topics',
        status: 500,
        count: 1,
      },
    ],
  },
};
