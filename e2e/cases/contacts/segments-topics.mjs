import { any, ref, rl } from '../_helpers.mjs';

const contactId = (field) => ({ [field]: rl(ref('Create contact')) });

export default {
  name: 'contacts: segment membership and topic subscriptions',
  steps: [
    {
      name: 'Create segment A',
      resource: 'segments',
      operation: 'create',
      params: { segmentName: 'Segment A' },
    },
    {
      name: 'Create segment B',
      resource: 'segments',
      operation: 'create',
      params: { segmentName: 'Segment B' },
    },
    {
      name: 'Create topic',
      resource: 'topics',
      operation: 'create',
      params: {
        topicName: 'Contacts topic',
        topicDefaultSubscription: 'opt_out',
      },
    },
    {
      name: 'Create contact',
      resource: 'contacts',
      operation: 'create',
      params: {
        email: 'seg@example.com',
        contactCreateFields: {
          segments: { segments: [{ id: ref('Create segment A') }] },
          topics: {
            topics: [{ id: ref('Create topic'), subscription: 'opt_in' }],
          },
        },
      },
    },
    {
      name: 'List segments initially',
      resource: 'contacts',
      operation: 'listSegments',
      params: { ...contactId('contactIdListSegments'), returnAll: true },
    },
    {
      name: 'Add to segment B',
      resource: 'contacts',
      operation: 'addToSegment',
      params: {
        ...contactId('contactIdAddSegment'),
        segmentIdAdd: rl(ref('Create segment B')),
      },
    },
    {
      name: 'List segments after add',
      resource: 'contacts',
      operation: 'listSegments',
      params: { ...contactId('contactIdListSegments'), returnAll: true },
    },
    {
      name: 'List 1 segment',
      resource: 'contacts',
      operation: 'listSegments',
      params: {
        ...contactId('contactIdListSegments'),
        returnAll: false,
        limit: 1,
      },
    },
    {
      name: 'Remove from segment A',
      resource: 'contacts',
      operation: 'removeFromSegment',
      params: {
        ...contactId('contactIdRemoveSegment'),
        segmentIdRemove: rl(ref('Create segment A')),
      },
    },
    {
      name: 'List segments after remove',
      resource: 'contacts',
      operation: 'listSegments',
      params: { ...contactId('contactIdListSegments'), returnAll: true },
    },
    {
      name: 'List contacts in B',
      resource: 'contacts',
      operation: 'list',
      params: { returnAll: true, segmentIdFilter: rl(ref('Create segment B')) },
    },
    {
      name: 'Get topics',
      resource: 'contacts',
      operation: 'getTopics',
      params: { ...contactId('contactIdGetTopics'), returnAll: true },
    },
    {
      name: 'Update topics',
      resource: 'contacts',
      operation: 'updateTopics',
      params: {
        ...contactId('contactIdUpdateTopics'),
        topicsToUpdate: {
          topics: [{ id: ref('Create topic'), subscription: 'opt_out' }],
        },
      },
    },
    {
      name: 'Get topics after update',
      resource: 'contacts',
      operation: 'getTopics',
      params: {
        ...contactId('contactIdGetTopics'),
        returnAll: false,
        limit: 10,
      },
    },
    {
      name: 'Add to missing segment',
      resource: 'contacts',
      operation: 'addToSegment',
      params: {
        ...contactId('contactIdAddSegment'),
        segmentIdAdd: rl('00000000-0000-0000-0000-000000000000'),
      },
    },
    {
      name: 'Delete contact',
      resource: 'contacts',
      operation: 'delete',
      params: { contactIdentifier: rl(ref('Create contact')) },
    },
    {
      name: 'Delete topic',
      resource: 'topics',
      operation: 'delete',
      params: { topicId: rl(ref('Create topic')) },
    },
    // Last: an empty list outputs no items, so nothing would run after it.
    {
      name: 'List contacts in A',
      resource: 'contacts',
      operation: 'list',
      params: { returnAll: true, segmentIdFilter: rl(ref('Create segment A')) },
    },
  ],
  expect: {
    steps: {
      'List segments initially': { json: [{ name: 'Segment A' }] },
      'Add to segment B': { json: { id: any('string') } },
      'List segments after add': {
        json: [{ name: 'Segment B' }, { name: 'Segment A' }],
      },
      'List 1 segment': { items: 1 },
      'Remove from segment A': { json: { deleted: true } },
      'List segments after remove': { json: [{ name: 'Segment B' }] },
      'List contacts in B': { json: [{ email: 'seg@example.com' }] },
      'Get topics': {
        json: [{ name: 'Contacts topic', subscription: 'opt_in' }],
      },
      'Update topics': { json: { id: any('string') } },
      'Get topics after update': {
        json: [{ name: 'Contacts topic', subscription: 'opt_out' }],
      },
      'Add to missing segment': { error: { statusCode: 404 } },
      'Delete contact': { json: { deleted: true } },
      'Delete topic': { json: { deleted: true, id: any('string') } },
      'List contacts in A': { items: 0 },
    },
    requests: [
      {
        step: 'Create contact',
        method: 'POST',
        path: '/contacts',
        body: {
          email: 'seg@example.com',
          segments: [{ id: any('string') }],
          topics: [{ id: any('string'), subscription: 'opt_in' }],
        },
      },
      {
        step: 'Add to segment B',
        method: 'POST',
        path: '/contacts/{contact_id}/segments/{segment_id}',
      },
      {
        step: 'Remove from segment A',
        method: 'DELETE',
        path: '/contacts/{contact_id}/segments/{segment_id}',
      },
      {
        step: 'Update topics',
        method: 'PATCH',
        path: '/contacts/{contact_id}/topics',
        body: [{ id: any('string'), subscription: 'opt_out' }],
      },
      {
        step: 'List contacts in B',
        method: 'GET',
        path: '/segments/{id}/contacts',
      },
    ],
  },
};
