import { MISSING_ID, rl } from '../_helpers.mjs';
import {
  createTopic,
  listTopics,
  MISSING_FIELD,
  REQUESTS_PER_401,
  resendError,
} from './_common.mjs';

// Statuses, names and messages as Resend's errors page lists them.
const MISSING_KEY = resendError(401, 'missing_api_key', 'Missing API Key');
const SUSPENDED = resendError(
  403,
  'suspended_api_key',
  'This API key is suspended',
);

export default {
  name: "transport: a 401, 403 or 422 shows Resend's error name and status as the title, its message as the description",
  faults: [
    {
      match: 'GET /topics',
      status: 401,
      body: MISSING_KEY,
      times: REQUESTS_PER_401,
    },
    { match: 'GET /topics/{id}', status: 403, body: SUSPENDED },
    { match: 'POST /topics', status: 422, body: MISSING_FIELD },
  ],
  steps: [
    listTopics('List topics'),
    {
      name: 'Get topic',
      resource: 'topics',
      operation: 'get',
      params: { topicId: rl(MISSING_ID) },
    },
    createTopic('Create topic', 'News'),
  ],
  expect: {
    steps: {
      'List topics': {
        items: 1,
        error: {
          statusCode: 401,
          message: 'Missing Api Key (401)',
          description: MISSING_KEY.message,
        },
      },
      'Get topic': {
        items: 1,
        error: {
          statusCode: 403,
          message: 'Suspended Api Key (403)',
          description: SUSPENDED.message,
        },
      },
      'Create topic': {
        items: 1,
        error: {
          statusCode: 422,
          message: 'Missing Required Field (422)',
          description: MISSING_FIELD.message,
        },
      },
    },
    requests: [
      { step: 'List topics', path: '/topics', count: REQUESTS_PER_401 },
      {
        step: 'List topics',
        method: 'GET',
        path: '/topics',
        status: 401,
        count: REQUESTS_PER_401,
      },
      {
        step: 'Get topic',
        method: 'GET',
        path: `/topics/${MISSING_ID}`,
        status: 403,
        count: 1,
      },
      {
        step: 'Create topic',
        method: 'POST',
        path: '/topics',
        status: 422,
        body: { name: 'News', default_subscription: 'opt_in' },
        count: 1,
      },
    ],
  },
};
