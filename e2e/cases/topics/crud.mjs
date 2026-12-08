import { absent, any, fromStep, ref, rl, step } from '../_helpers.mjs';

const topicId = rl(ref('Create topic'));
const CREATED = fromStep('Create topic');

export default {
  name: 'topics: create, get, update, list, delete',
  steps: [
    step('Create topic', 'topics', 'create', {
      topicName: 'Product updates',
      topicDefaultSubscription: 'opt_in',
      topicCreateOptions: { description: 'Monthly product news' },
    }),
    step('Get topic', 'topics', 'get', { topicId }),
    step('Update topic', 'topics', 'update', {
      topicId,
      topicUpdateFields: { name: 'Product news' },
    }),
    step('List topics', 'topics', 'list', { returnAll: true }),
    step('Delete topic', 'topics', 'delete', { topicId }),
    step('Get deleted topic', 'topics', 'get', { topicId }),
  ],
  expect: {
    steps: {
      'Create topic': { items: 1, json: { id: any('string') } },
      'Get topic': {
        json: {
          id: CREATED,
          name: 'Product updates',
          description: 'Monthly product news',
          default_subscription: 'opt_in',
        },
      },
      'Update topic': { json: { id: CREATED } },
      'List topics': { json: [{ id: CREATED, name: 'Product news' }] },
      'Delete topic': { json: { deleted: true, id: CREATED } },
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
