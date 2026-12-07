import { any, ref, rl } from '../_helpers.mjs';

const S = (n) => `s${n}@example.com`;
const get = (name, value) => ({
  name,
  resource: 'suppressions',
  operation: 'get',
  params: { suppressionIdentifier: rl(value) },
});

export default {
  name: 'suppressions: add, get by id or email, filter, batch, delete',
  setup: {
    suppressions: [{ email: 'bounced@example.com', origin: 'bounce' }],
  },
  steps: [
    {
      name: 'Create suppression',
      resource: 'suppressions',
      operation: 'create',
      params: { suppressionEmail: S(1) },
    },
    get('Get by id', ref('Create suppression')),
    get('Get by email', S(1)),
    {
      name: 'List manual',
      resource: 'suppressions',
      operation: 'list',
      params: { returnAll: false, limit: 100, suppressionOrigin: 'manual' },
    },
    {
      name: 'List bounces',
      resource: 'suppressions',
      operation: 'list',
      params: { returnAll: false, limit: 100, suppressionOrigin: 'bounce' },
    },
    {
      name: 'List 1',
      resource: 'suppressions',
      operation: 'list',
      params: { returnAll: false, limit: 1 },
    },
    {
      name: 'Batch add',
      resource: 'suppressions',
      operation: 'batchAdd',
      params: { suppressionEmails: `${S(2)}, ${S(3)}` },
    },
    get('Get batch added', S(2)),
    {
      name: 'Batch remove by email',
      resource: 'suppressions',
      operation: 'batchRemove',
      params: { suppressionRemoveBy: 'emails', suppressionEmails: S(2) },
    },
    get('Get after batch remove', S(2)),
    {
      name: 'Batch remove by id',
      resource: 'suppressions',
      operation: 'batchRemove',
      params: {
        suppressionRemoveBy: 'ids',
        suppressionIds:
          "={{ $('Batch add').first().json.data.find((x) => x.id !== $('Get batch added').first().json.id).id }}",
      },
    },
    get('Get after id remove', S(3)),
    {
      name: 'Batch add nothing',
      resource: 'suppressions',
      operation: 'batchAdd',
      params: { suppressionEmails: ' , ' },
    },
    {
      name: 'Create second',
      resource: 'suppressions',
      operation: 'create',
      params: { suppressionEmail: S(4) },
    },
    {
      name: 'Delete by email',
      resource: 'suppressions',
      operation: 'delete',
      params: { suppressionIdentifier: rl(S(4)) },
    },
    {
      name: 'Delete by id',
      resource: 'suppressions',
      operation: 'delete',
      params: { suppressionIdentifier: rl(ref('Create suppression')) },
    },
    get('Get deleted', ref('Create suppression')),
  ],
  expect: {
    steps: {
      'Create suppression': { json: { id: any('string') } },
      'Get by id': { json: { email: S(1), origin: 'manual' } },
      'Get by email': { json: { id: any('string'), email: S(1) } },
      'List manual': { json: [{ email: S(1), origin: 'manual' }] },
      'List bounces': {
        json: [{ email: 'bounced@example.com', origin: 'bounce' }],
      },
      'List 1': { items: 1 },
      'Batch add': {
        json: { data: [{ id: any('string') }, { id: any('string') }] },
      },
      'Get batch added': { json: { email: S(2) } },
      'Batch remove by email': {
        json: { data: [{ id: any('string'), deleted: true }] },
      },
      'Get after batch remove': { error: { statusCode: 404 } },
      'Batch remove by id': { json: { data: [{ deleted: true }] } },
      'Get after id remove': { error: { statusCode: 404 } },
      'Batch add nothing': { error: { message: /at least one email/ } },
      'Delete by email': { json: { deleted: true, id: any('string') } },
      'Delete by id': { json: { deleted: true, id: any('string') } },
      'Get deleted': { error: { statusCode: 404 } },
    },
    requests: [
      {
        step: 'List manual',
        method: 'GET',
        path: '/suppressions',
        query: { origin: 'manual' },
      },
      {
        step: 'Batch add',
        method: 'POST',
        path: '/suppressions/batch/add',
        body: { emails: [S(2), S(3)] },
      },
      {
        step: 'Batch remove by email',
        method: 'POST',
        path: '/suppressions/batch/remove',
        body: { emails: [S(2)] },
      },
      {
        step: 'Batch remove by id',
        method: 'POST',
        path: '/suppressions/batch/remove',
        body: { ids: [any('string')] },
      },
      {
        step: 'Batch add nothing',
        method: 'POST',
        path: '/suppressions/batch/add',
        count: 0,
      },
    ],
  },
};
