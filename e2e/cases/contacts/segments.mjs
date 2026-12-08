import { any, fromStep, ref, rl, step } from '../_helpers.mjs';

const segmentId = rl(ref('Create segment'));
const CREATED = fromStep('Create segment');
const inSegment = {
  segments: { segments: [{ id: ref('Create segment') }] },
};

export default {
  name: 'segments: create, get, rename, list, members, metrics, delete',
  steps: [
    step('Create segment', 'segments', 'create', { segmentName: 'Segment' }),
    step('Get segment', 'segments', 'get', { segmentId }),
    step('Update segment', 'segments', 'update', {
      segmentId,
      segmentUpdateName: 'Segment renamed',
    }),
    step('Get after update', 'segments', 'get', { segmentId }),
    step('List segments', 'segments', 'list', { returnAll: true }),
    step('List 1 segment', 'segments', 'list', { returnAll: false, limit: 1 }),
    step('Create contact 1', 'contacts', 'create', {
      email: 'seg1@example.com',
      contactCreateFields: inSegment,
    }),
    step('Create contact 2', 'contacts', 'create', {
      email: 'seg2@example.com',
      contactCreateFields: { unsubscribed: true, ...inSegment },
    }),
    step('List contacts', 'segments', 'listContacts', {
      segmentId,
      returnAll: true,
    }),
    step('List 1 contact', 'segments', 'listContacts', {
      segmentId,
      returnAll: false,
      limit: 1,
    }),
    step('Get metrics', 'segments', 'getMetrics', {
      segmentMetricsOptions: {
        dimensions: ['segment'],
        metrics: ['all_contacts', 'subscribers', 'unsubscribers'],
        segmentIds: ref('Create segment'),
      },
    }),
    step('Create with invalid filter', 'segments', 'create', {
      segmentName: 'Bad filter',
      segmentFilter: '{not json',
    }),
    step('Get missing segment', 'segments', 'get', {
      segmentId: rl('00000000-0000-0000-0000-000000000000'),
    }),
    step('Delete segment', 'segments', 'delete', { segmentId }),
    step('Get deleted segment', 'segments', 'get', { segmentId }),
  ],
  expect: {
    steps: {
      'Create segment': { json: { id: any('string'), name: 'Segment' } },
      'Get segment': { json: { id: CREATED, name: 'Segment' } },
      'Update segment': { json: { id: CREATED } },
      'Get after update': { json: { id: CREATED, name: 'Segment renamed' } },
      'List segments': { json: [{ id: CREATED, name: 'Segment renamed' }] },
      'List 1 segment': { items: 1 },
      'List contacts': {
        json: [
          { id: fromStep('Create contact 2'), email: 'seg2@example.com' },
          { id: fromStep('Create contact 1'), email: 'seg1@example.com' },
        ],
      },
      'List 1 contact': { items: 1 },
      'Get metrics': {
        json: {
          totals: { all_contacts: 2 },
          data: [{ id: CREATED, subscribers: 1, unsubscribers: 1 }],
        },
      },
      'Create with invalid filter': { error: { message: any('string') } },
      'Get missing segment': { error: { statusCode: 404 } },
      'Delete segment': { json: { deleted: true, id: CREATED } },
      'Get deleted segment': { error: { statusCode: 404 } },
    },
    requests: [
      {
        step: 'Update segment',
        method: 'PATCH',
        path: '/segments/{id}',
        body: { name: 'Segment renamed' },
      },
      {
        step: 'Get metrics',
        method: 'GET',
        path: '/segments/metrics',
        query: {
          dimensions: 'segment',
          metrics: 'all_contacts,subscribers,unsubscribers',
          segment_id: CREATED,
        },
      },
      // The node rejects the filter itself; nothing reaches Resend.
      {
        step: 'Create with invalid filter',
        method: 'POST',
        path: '/segments',
        count: 0,
      },
    ],
  },
};
