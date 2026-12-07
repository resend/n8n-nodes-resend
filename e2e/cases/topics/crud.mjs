import { absent, any, ref, rl } from '../_helpers.mjs';

const topicId = rl(ref('Create topic'));

export default {
  name: 'topics: create, get, update, list, delete',
  steps: [
    {
      name: 'Create topic',
      resource: 'topics',
      operation: 'create',
      params: {
        topicName: 'Product updates',
        topicDefaultSubscription: 'opt_in',
        topicCreateOptions: { description: 'Monthly product news' },
      },
    },
    {
      name: 'Get topic',
      resource: 'topics',
      operation: 'get',
      params: { topicId },
    },
    {
      name: 'Update topic',
      resource: 'topics',
      operation: 'update',
      params: { topicId, topicUpdateFields: { name: 'Product news' } },
    },
    {
      name: 'List topics',
      resource: 'topics',
      operation: 'list',
      params: { returnAll: true },
    },
    {
      name: 'Delete topic',
      resource: 'topics',
      operation: 'delete',
      params: { topicId },
    },
    {
      name: 'Get deleted topic',
      resource: 'topics',
      operation: 'get',
      params: { topicId },
    },
  ],
  expect: {
    steps: {
      'Create topic': { items: 1, json: { id: any('string') } },
      'Get topic': {
        json: {
          id: any('string'),
          name: 'Product updates',
          description: 'Monthly product news',
          default_subscription: 'opt_in',
        },
      },
      'Update topic': { json: { id: any('string') } },
      'List topics': {
        json: [{ id: any('string'), name: 'Product news' }],
      },
      'Delete topic': { json: { deleted: true } },
      'Get deleted topic': {
        items: 1,
        json: { id: absent },
        error: { statusCode: 404 },
      },
    },
    requests: [
      {
        step: 'Create topic',
        method: 'POST',
        path: '/topics',
        body: {
          name: 'Product updates',
          default_subscription: 'opt_in',
          description: 'Monthly product news',
        },
      },
      {
        step: 'Update topic',
        method: 'PATCH',
        path: '/topics/{id}',
        body: { name: 'Product news' },
      },
      { step: 'Delete topic', method: 'DELETE', path: '/topics/{id}' },
      {
        step: 'Get deleted topic',
        method: 'GET',
        path: '/topics/{id}',
        count: 1,
      },
    ],
  },
};
