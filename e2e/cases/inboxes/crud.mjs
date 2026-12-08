import { any, exactly, fromStep, MISSING_ID, ref, rl } from '../_helpers.mjs';

const ADDRESS = 'support@example.com';
const inboxId = rl(ref('Create inbox'));
const INBOX = fromStep('Create inbox');
const inbox = (name, extra = {}) => ({
  name,
  resource: 'inboxes',
  params: { inboxId },
  ...extra,
});
const EMPTY_AGENT = exactly({
  object: 'inbox_agent',
  instructions: null,
  tone: null,
  actions: [],
});

export default {
  name: 'inboxes: create, get, update, list, agent, labels, delete',
  steps: [
    {
      name: 'Create inbox',
      resource: 'inboxes',
      operation: 'create',
      params: {
        inboxEmailAddress: ADDRESS,
        inboxCreateFields: {
          forwarding: true,
          name: 'Support',
          fromName: 'Ada from Support',
        },
      },
    },
    inbox('Get inbox', { operation: 'get' }),
    {
      name: 'Get inbox by address',
      resource: 'inboxes',
      operation: 'get',
      params: { inboxId: rl(ADDRESS) },
    },
    inbox('Update inbox', {
      operation: 'update',
      params: {
        inboxId,
        inboxUpdateFields: { name: 'Help desk', fromName: 'Help desk team' },
      },
    }),
    inbox('Get updated inbox', { operation: 'get' }),
    inbox('Clear from name', {
      operation: 'update',
      params: {
        inboxId,
        inboxUpdateFields: {
          clearFromName: true,
          fromName: 'ignored because clear wins',
        },
      },
    }),
    inbox('Get cleared inbox', { operation: 'get' }),
    {
      name: 'Create second inbox',
      resource: 'inboxes',
      operation: 'create',
      params: {
        inboxEmailAddress: 'sales@example.com',
        inboxCreateFields: { forwarding: true },
      },
    },
    {
      name: 'List inboxes limit 1',
      resource: 'inboxes',
      operation: 'list',
      params: { returnAll: false, limit: 1 },
    },
    {
      name: 'List inboxes',
      resource: 'inboxes',
      operation: 'list',
      params: { returnAll: true },
    },
    inbox('Get agent', { operation: 'getAgent' }),
    inbox('Update agent', {
      operation: 'updateAgent',
      params: {
        inboxId,
        inboxAgentUpdateFields: {
          instructions: '  Answer refunds. Never reply to spam.  ',
          tone: 'expanded_casual',
          actions: ['add_labels', 'draft_reply'],
        },
      },
    }),
    inbox('Get updated agent', { operation: 'getAgent' }),
    inbox('Clear agent', {
      operation: 'updateAgent',
      params: {
        inboxId,
        inboxAgentUpdateFields: {
          clearInstructions: true,
          clearTone: true,
          actions: [],
        },
      },
    }),
    inbox('Get cleared agent', { operation: 'getAgent' }),
    inbox('Create label', {
      operation: 'createLabel',
      params: {
        inboxId,
        inboxLabelName: 'Urgent',
        inboxLabelCreateFields: { color: '#e5484d' },
      },
    }),
    inbox('Create second label', {
      operation: 'createLabel',
      params: { inboxId, inboxLabelName: 'Later' },
    }),
    inbox('Create label bad color', {
      operation: 'createLabel',
      params: {
        inboxId,
        inboxLabelName: 'Bad',
        inboxLabelCreateFields: { color: 'red' },
      },
    }),
    inbox('Create duplicate label', {
      operation: 'createLabel',
      params: { inboxId, inboxLabelName: 'URGENT' },
    }),
    inbox('List labels', { operation: 'listLabels' }),
    inbox('Update label', {
      operation: 'updateLabel',
      params: {
        inboxId,
        inboxLabelId: rl(ref('Create label')),
        inboxLabelUpdateFields: { name: 'Critical', color: '#46a758' },
      },
    }),
    inbox('List updated labels', { operation: 'listLabels' }),
    inbox('Delete label', {
      operation: 'deleteLabel',
      params: { inboxId, inboxLabelId: rl(ref('Create second label')) },
    }),
    inbox('List labels after delete', { operation: 'listLabels' }),
    {
      name: 'Get missing inbox',
      resource: 'inboxes',
      operation: 'get',
      params: { inboxId: rl(MISSING_ID) },
    },
    inbox('Delete inbox', { operation: 'delete' }),
    inbox('Get deleted inbox', { operation: 'get' }),
  ],
  expect: {
    steps: {
      'Create inbox': { json: { object: 'inbox', id: any('string') } },
      'Get inbox': {
        json: {
          object: 'inbox',
          id: INBOX,
          name: 'Support',
          email_address: ADDRESS,
          from_name: 'Ada from Support',
          // Forwarding gets the inbox an address to forward mail to.
          receiving_address: any('string'),
          unread: 0,
          drafts: 0,
          last_received: null,
        },
      },
      'Get inbox by address': { json: { id: INBOX } },
      'Update inbox': { json: { object: 'inbox', id: INBOX } },
      'Get updated inbox': {
        json: { name: 'Help desk', from_name: 'Help desk team' },
      },
      'Get cleared inbox': { json: { name: 'Help desk', from_name: null } },
      'List inboxes limit 1': {
        items: 1,
        json: { id: fromStep('Create second inbox') },
      },
      'List inboxes': {
        json: [
          { id: fromStep('Create second inbox'), name: 'sales@example.com' },
          { id: INBOX, name: 'Help desk', from_name: null },
        ],
      },
      'Get agent': { json: EMPTY_AGENT },
      'Update agent': { json: { object: 'inbox_agent', id: any('string') } },
      'Get updated agent': {
        json: {
          instructions: 'Answer refunds. Never reply to spam.',
          tone: 'expanded_casual',
          actions: ['add_labels', 'draft_reply'],
        },
      },
      'Get cleared agent': { json: EMPTY_AGENT },
      'Create label': { json: { object: 'inbox_label', id: any('string') } },
      'Create label bad color': { error: { message: /#RRGGBB/ } },
      'Create duplicate label': { error: { statusCode: 422 } },
      'List labels': {
        json: [
          { id: fromStep('Create label'), name: 'Urgent', color: '#E5484D' },
          {
            id: fromStep('Create second label'),
            name: 'Later',
            color: /^#[0-9A-F]{6}$/,
          },
        ],
      },
      'Update label': { json: { id: fromStep('Create label') } },
      'List updated labels': {
        json: [{ name: 'Critical', color: '#46A758' }, { name: 'Later' }],
      },
      'Delete label': {
        json: { deleted: true, id: fromStep('Create second label') },
      },
      'List labels after delete': { json: [{ id: fromStep('Create label') }] },
      'Get missing inbox': { error: { statusCode: 404 } },
      'Delete inbox': { json: { deleted: true, id: INBOX } },
      'Get deleted inbox': { error: { statusCode: 404 } },
    },
    requests: [
      {
        step: 'Create inbox',
        method: 'POST',
        path: '/inboxes',
        body: exactly({
          email_address: ADDRESS,
          forwarding: true,
          name: 'Support',
          from_name: 'Ada from Support',
        }),
      },
      // The address goes in the path, encoded.
      {
        step: 'Get inbox by address',
        method: 'GET',
        path: '/inboxes/support%40example.com',
        count: 1,
      },
      {
        step: 'Clear from name',
        method: 'PATCH',
        path: '/inboxes/{inbox_id}',
        body: exactly({ from_name: '' }),
      },
      {
        step: 'Update agent',
        method: 'PATCH',
        path: '/inboxes/{inbox_id}/agent',
        body: {
          instructions: 'Answer refunds. Never reply to spam.',
          actions: ['add_labels', 'draft_reply'],
        },
      },
      {
        step: 'Clear agent',
        method: 'PATCH',
        path: '/inboxes/{inbox_id}/agent',
        body: exactly({ instructions: null, tone: null, actions: [] }),
      },
      {
        step: 'Create label bad color',
        method: 'POST',
        path: '/inboxes/{inbox_id}/labels',
        count: 0,
      },
    ],
  },
};
