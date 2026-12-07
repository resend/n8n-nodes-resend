import { any, fromStep, ref, rl } from '../_helpers.mjs';

const segmentId = rl(ref('Create segment'));
const CREATED = fromStep('Create segment');
const inSegment = {
  segments: { segments: [{ id: ref('Create segment') }] },
};

export default {
  name: 'segments: create, get, rename, list, members, metrics, delete',
  steps: [
    {
      name: 'Create segment',
      resource: 'segments',
      operation: 'create',
      params: { segmentName: 'Segment' },
    },
    {
      name: 'Get segment',
      resource: 'segments',
      operation: 'get',
      params: { segmentId },
    },
    {
      name: 'Update segment',
      resource: 'segments',
      operation: 'update',
      params: { segmentId, segmentUpdateName: 'Segment renamed' },
    },
    {
      name: 'Get after update',
      resource: 'segments',
      operation: 'get',
      params: { segmentId },
    },
    {
      name: 'List segments',
      resource: 'segments',
      operation: 'list',
      params: { returnAll: true },
    },
    {
      name: 'List 1 segment',
      resource: 'segments',
      operation: 'list',
      params: { returnAll: false, limit: 1 },
    },
    {
      name: 'Create contact 1',
      resource: 'contacts',
      operation: 'create',
      params: { email: 'seg1@example.com', contactCreateFields: inSegment },
    },
    {
      name: 'Create contact 2',
      resource: 'contacts',
      operation: 'create',
      params: {
        email: 'seg2@example.com',
        contactCreateFields: { unsubscribed: true, ...inSegment },
      },
    },
    {
      name: 'List contacts',
      resource: 'segments',
      operation: 'listContacts',
      params: { segmentId, returnAll: true },
    },
    {
      name: 'List 1 contact',
      resource: 'segments',
      operation: 'listContacts',
      params: { segmentId, returnAll: false, limit: 1 },
    },
    {
      name: 'Get metrics',
      resource: 'segments',
      operation: 'getMetrics',
      params: {
        segmentMetricsOptions: {
          dimensions: ['segment'],
          metrics: ['all_contacts', 'subscribers', 'unsubscribers'],
          segmentIds: ref('Create segment'),
        },
      },
    },
    {
      name: 'Create with invalid filter',
      resource: 'segments',
      operation: 'create',
      params: { segmentName: 'Bad filter', segmentFilter: '{not json' },
    },
    {
      name: 'Get missing segment',
      resource: 'segments',
      operation: 'get',
      params: { segmentId: rl('00000000-0000-0000-0000-000000000000') },
    },
    {
      name: 'Delete segment',
      resource: 'segments',
      operation: 'delete',
      params: { segmentId },
    },
    {
      name: 'Get deleted segment',
      resource: 'segments',
      operation: 'get',
      params: { segmentId },
    },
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
