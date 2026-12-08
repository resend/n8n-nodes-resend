import { any, fromStep, ref, rl, step } from '../_helpers.mjs';

const contactId = (field) => ({ [field]: rl(ref('Create contact')) });
const SEGMENT_A = fromStep('Create segment A');
const SEGMENT_B = fromStep('Create segment B');
const TOPIC = fromStep('Create topic');
const CONTACT = fromStep('Create contact');

export default {
  name: 'contacts: segment membership and topic subscriptions',
  steps: [
    step('Create segment A', 'segments', 'create', {
      segmentName: 'Segment A',
    }),
    step('Create segment B', 'segments', 'create', {
      segmentName: 'Segment B',
    }),
    step('Create topic', 'topics', 'create', {
      topicName: 'Contacts topic',
      topicDefaultSubscription: 'opt_out',
    }),
    step('Create contact', 'contacts', 'create', {
      email: 'seg@example.com',
      contactCreateFields: {
        segments: { segments: [{ id: ref('Create segment A') }] },
        topics: {
          topics: [{ id: ref('Create topic'), subscription: 'opt_in' }],
        },
      },
    }),
    // Stays in segment A, so the list of A after the removal isn't empty.
    step('Create other contact', 'contacts', 'create', {
      email: 'other@example.com',
      contactCreateFields: {
        segments: { segments: [{ id: ref('Create segment A') }] },
      },
    }),
    step('List segments initially', 'contacts', 'listSegments', {
      ...contactId('contactIdListSegments'),
      returnAll: true,
    }),
    step('Add to segment B', 'contacts', 'addToSegment', {
      ...contactId('contactIdAddSegment'),
      segmentIdAdd: rl(ref('Create segment B')),
    }),
    step('List segments after add', 'contacts', 'listSegments', {
      ...contactId('contactIdListSegments'),
      returnAll: true,
    }),
    step('List 1 segment', 'contacts', 'listSegments', {
      ...contactId('contactIdListSegments'),
      returnAll: false,
      limit: 1,
    }),
    step('Remove from segment A', 'contacts', 'removeFromSegment', {
      ...contactId('contactIdRemoveSegment'),
      segmentIdRemove: rl(ref('Create segment A')),
    }),
    step('List contacts in A', 'contacts', 'list', {
      returnAll: true,
      segmentIdFilter: rl(ref('Create segment A')),
    }),
    step('List segments after remove', 'contacts', 'listSegments', {
      ...contactId('contactIdListSegments'),
      returnAll: true,
    }),
    step('List contacts in B', 'contacts', 'list', {
      returnAll: true,
      segmentIdFilter: rl(ref('Create segment B')),
    }),
    step('Get topics', 'contacts', 'getTopics', {
      ...contactId('contactIdGetTopics'),
      returnAll: true,
    }),
    step('Update topics', 'contacts', 'updateTopics', {
      ...contactId('contactIdUpdateTopics'),
      topicsToUpdate: {
        topics: [{ id: ref('Create topic'), subscription: 'opt_out' }],
      },
    }),
    step('Get topics after update', 'contacts', 'getTopics', {
      ...contactId('contactIdGetTopics'),
      returnAll: false,
      limit: 10,
    }),
    step('Add to missing segment', 'contacts', 'addToSegment', {
      ...contactId('contactIdAddSegment'),
      segmentIdAdd: rl('00000000-0000-0000-0000-000000000000'),
    }),
    step('Delete contact', 'contacts', 'delete', {
      contactIdentifier: rl(ref('Create contact')),
    }),
    step('Delete topic', 'topics', 'delete', {
      topicId: rl(ref('Create topic')),
    }),
  ],
  expect: {
    steps: {
      'List segments initially': {
        json: [{ id: SEGMENT_A, name: 'Segment A' }],
      },
      'Add to segment B': { json: { id: SEGMENT_B } },
      'List segments after add': {
        json: [
          { id: SEGMENT_B, name: 'Segment B' },
          { id: SEGMENT_A, name: 'Segment A' },
        ],
      },
      'List 1 segment': { items: 1 },
      'Remove from segment A': { json: { deleted: true } },
      'List contacts in A': {
        json: [
          { id: fromStep('Create other contact'), email: 'other@example.com' },
        ],
      },
      'List segments after remove': {
        json: [{ id: SEGMENT_B, name: 'Segment B' }],
      },
      'List contacts in B': {
        json: [{ id: CONTACT, email: 'seg@example.com' }],
      },
      'Get topics': {
        json: [{ id: TOPIC, name: 'Contacts topic', subscription: 'opt_in' }],
      },
      'Update topics': { json: { id: any('string') } },
      'Get topics after update': {
        json: [{ id: TOPIC, name: 'Contacts topic', subscription: 'opt_out' }],
      },
      'Add to missing segment': { error: { statusCode: 404 } },
      'Delete contact': { json: { deleted: true, contact: CONTACT } },
      'Delete topic': { json: { deleted: true, id: TOPIC } },
    },
    requests: [
      {
        step: 'Create contact',
        method: 'POST',
        path: '/contacts',
        body: {
          email: 'seg@example.com',
          segments: [{ id: SEGMENT_A }],
          topics: [{ id: TOPIC, subscription: 'opt_in' }],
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
        body: [{ id: TOPIC, subscription: 'opt_out' }],
      },
      {
        step: 'List contacts in B',
        method: 'GET',
        path: '/segments/{id}/contacts',
      },
    ],
  },
};
