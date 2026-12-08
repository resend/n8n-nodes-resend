import {
  any,
  emptyItem,
  fromStep,
  MISSING_ID,
  ref,
  rl,
  step,
} from '../_helpers.mjs';

const inboxId = rl(ref('Create inbox'));
const THREAD = fromStep('Find thread');
const SENT = fromStep('Send draft');
const EMAIL = fromStep('List emails');
const A = fromStep('Create label A');
const B = fromStep('Create label B');
const inboxStep = (name, resource, operation, params = {}, extra = {}) =>
  step(name, resource, operation, { inboxId, ...params }, extra);
const thread = (name, operation, params = {}, extra = {}) =>
  inboxStep(
    name,
    'inboxThreads',
    operation,
    { inboxThreadId: ref('Find thread'), ...params },
    extra,
  );
const email = { inboxEmailId: ref('List emails') };
const labels = (label) => `={{ [$('${label}').first().json.id] }}`;
/** Searches the Sent folder for the thread the draft started. */
const findThread = (name) =>
  inboxStep(name, 'inboxThreads', 'search', {
    inboxThreadSearchQuery: 'hello',
    returnAll: false,
    limit: 5,
    inboxThreadSearchFilters: { folders: ['sent'] },
  });

export default {
  name: 'inbox threads: search, read state, folders, labels, reply, forward, delete',
  steps: [
    {
      name: 'Create inbox',
      resource: 'inboxes',
      operation: 'create',
      params: {
        inboxEmailAddress: 'threads@example.com',
        inboxCreateFields: { forwarding: true, name: 'Threads' },
      },
    },
    inboxStep('Create label A', 'inboxes', 'createLabel', {
      inboxLabelName: 'A',
      inboxLabelCreateFields: { color: '#E93D82' },
    }),
    inboxStep('Create label B', 'inboxes', 'createLabel', {
      inboxLabelName: 'B',
    }),
    // A sent draft starts a thread, in Sent.
    inboxStep('Create draft', 'inboxDrafts', 'create', {
      inboxDraftFields: {
        to: 'delivered@resend.dev',
        subject: 'Zebra report',
        text: 'hello from the zebra report',
      },
    }),
    inboxStep('Send draft', 'inboxDrafts', 'send', {
      inboxDraftId: ref('Create draft'),
    }),
    findThread('Find thread'),
    inboxStep(
      'Search no match',
      'inboxThreads',
      'search',
      {
        inboxThreadSearchQuery: 'hello -zebra',
        returnAll: true,
        inboxThreadSearchFilters: { folders: ['sent'] },
      },
      { alwaysOutputData: true },
    ),
    inboxStep('Search by sender', 'inboxThreads', 'search', {
      inboxThreadSearchQuery: '',
      returnAll: true,
      inboxThreadSearchFilters: {
        folders: ['sent'],
        from: 'threads@example.com',
        hasAttachment: 'false',
        startDate: '2020-01-01',
      },
    }),
    inboxStep('Search bad date', 'inboxThreads', 'search', {
      inboxThreadSearchQuery: 'x',
      inboxThreadSearchFilters: { startDate: 'not-a-date' },
    }),
    inboxStep('List sent threads', 'inboxThreads', 'list', {
      returnAll: false,
      limit: 1,
      inboxThreadFilters: { folders: ['sent'] },
    }),
    thread('Get thread', 'get'),
    thread('List emails', 'listEmails', { returnAll: true }),
    thread('Get email', 'getEmail', email),
    inboxStep('Create reply draft', 'inboxDrafts', 'create', {
      inboxDraftFields: {
        threadId: ref('Find thread'),
        replyToEmailId: ref('List emails'),
        text: 'draft reply',
      },
    }),
    inboxStep('Get reply draft', 'inboxDrafts', 'get', {
      inboxDraftId: ref('Create reply draft'),
    }),
    findThread('Get thread with draft'),
    inboxStep('Reply draft missing email', 'inboxDrafts', 'create', {
      inboxDraftFields: { threadId: ref('Find thread'), text: 'x' },
    }),
    inboxStep('Delete reply draft', 'inboxDrafts', 'delete', {
      inboxDraftId: ref('Create reply draft'),
    }),
    thread('Mark unread', 'update', {
      inboxThreadUpdateFields: { read: false },
    }),
    thread('Get unread thread', 'get'),
    thread('Archive thread', 'update', {
      inboxThreadUpdateFields: { folder: 'archive', read: true },
    }),
    inboxStep(
      'List archived unread',
      'inboxThreads',
      'list',
      {
        returnAll: true,
        inboxThreadFilters: { folders: ['archive'], read: 'false' },
      },
      { alwaysOutputData: true },
    ),
    inboxStep('List archived read', 'inboxThreads', 'list', {
      returnAll: true,
      inboxThreadFilters: { folders: ['archive'], read: 'true' },
    }),
    thread('Add label A', 'addLabels', {
      inboxThreadLabelIds: labels('Create label A'),
    }),
    thread('Add label B', 'addLabels', {
      inboxThreadLabelIds: labels('Create label B'),
    }),
    // A label filter looks in Inbox, Archive and Sent.
    inboxStep('List by label B', 'inboxThreads', 'list', {
      returnAll: true,
      inboxThreadFilters: { labels: labels('Create label B') },
    }),
    thread('Set labels to B', 'setLabels', {
      inboxThreadLabelIds: labels('Create label B'),
    }),
    thread('Remove label B', 'removeLabel', {
      inboxThreadLabelId: ref('Create label B'),
    }),
    thread('Add no labels', 'addLabels', { inboxThreadLabelIds: [] }),
    thread('Set labels to A', 'setLabels', {
      inboxThreadLabelIds: labels('Create label A'),
    }),
    thread('Set no labels', 'setLabels', { inboxThreadLabelIds: [] }),
    thread('Reply', 'reply', {
      ...email,
      text: 'reply text',
      inboxReplyOptions: { idempotencyKey: 'reply-1' },
    }),
    thread('Reply without body', 'reply', email),
    thread('Forward', 'forward', {
      ...email,
      to: 'delivered@resend.dev',
      inboxForwardOptions: { text: 'fyi', subject: 'Zebra report forwarded' },
    }),
    thread('List emails after send', 'listEmails', {
      returnAll: false,
      limit: 10,
    }),
    thread('List emails limit 1', 'listEmails', {
      returnAll: false,
      limit: 1,
    }),
    thread('Get missing thread', 'get', { inboxThreadId: MISSING_ID }),
    thread('Delete thread', 'delete'),
    thread('Get deleted thread', 'get'),
    thread('Delete thread again', 'delete'),
    // The draft, the reply and the forward: three sends.
    { name: 'Get usage', resource: 'account', operation: 'getUsage' },
    inboxStep('Delete inbox', 'inboxes', 'delete'),
  ],
  expect: {
    steps: {
      'Find thread': {
        items: 1,
        json: {
          id: any('string'),
          subject: 'Zebra report',
          folder: 'sent',
          from: 'threads@example.com',
          matched_email_id: SENT,
        },
      },
      'Search no match': { json: [emptyItem] },
      'Search by sender': { json: [{ id: THREAD }] },
      'Search bad date': { error: { statusCode: 422 } },
      'List sent threads': { items: 1, json: { id: THREAD } },
      'Get thread': {
        json: { object: 'inbox_thread', id: THREAD, read: true },
      },
      'List emails': { json: [{ id: SENT, direction: 'outbound' }] },
      'Get email': {
        json: { id: EMAIL, text: /zebra/, to: ['delivered@resend.dev'] },
      },
      // A reply to what the inbox sent goes to that email's recipients.
      'Get reply draft': {
        json: {
          type: 'reply',
          thread_id: THREAD,
          reply_to_email_id: EMAIL,
          to: ['delivered@resend.dev'],
        },
      },
      'Get thread with draft': { json: { id: THREAD, has_draft: true } },
      'Reply draft missing email': {
        error: { message: /must be set together/ },
      },
      'Delete reply draft': { json: { deleted: true } },
      'Mark unread': { json: { read: false } },
      'Get unread thread': { json: { read: false } },
      'Archive thread': { json: { folder: 'archive', read: true } },
      'List archived unread': { json: [emptyItem] },
      'List archived read': { json: [{ id: THREAD }] },
      'Add label A': { json: { data: [{ id: A }] } },
      'Add label B': { json: { data: [{ id: A }, { id: B }] } },
      'List by label B': { json: [{ id: THREAD }] },
      'Set labels to B': { json: { data: [{ id: B }] } },
      'Remove label B': { json: { data: [] } },
      'Add no labels': { error: { message: /between 1 and/ } },
      'Set labels to A': { json: { data: [{ id: A }] } },
      'Set no labels': { json: { data: [] } },
      Reply: { json: { id: any('string') } },
      'Reply without body': {
        error: { message: /HTML Content or Text Content/ },
      },
      Forward: { json: { id: any('string') } },
      'List emails after send': {
        json: [
          { id: SENT },
          {
            id: fromStep('Reply'),
            to: ['delivered@resend.dev'],
            subject: 'Re: Zebra report',
          },
          {
            id: fromStep('Forward'),
            direction: 'outbound',
            to: ['delivered@resend.dev'],
            subject: 'Zebra report forwarded',
            text: /^fyi\n/,
          },
        ],
      },
      'List emails limit 1': { items: 1 },
      'Get missing thread': { error: { statusCode: 404 } },
      'Delete thread': { json: { deleted: true, id: THREAD } },
      'Get deleted thread': { json: { folder: 'trash' } },
      'Delete thread again': { json: { deleted: false } },
      'Get usage': { json: { emails: { daily: { sent: 3 } } } },
      'Delete inbox': { json: { deleted: true } },
    },
    requests: [
      {
        step: 'Find thread',
        method: 'GET',
        path: '/inboxes/{inbox_id}/threads/search',
        query: { query: 'hello', folders: 'sent' },
      },
      {
        step: 'Search by sender',
        method: 'GET',
        path: '/inboxes/{inbox_id}/threads/search',
        query: {
          from: 'threads@example.com',
          has_attachment: 'false',
          start_date: '2020-01-01',
        },
      },
      {
        step: 'Add label B',
        method: 'POST',
        path: '/inboxes/{inbox_id}/threads/{thread_id}/labels',
        body: { labels: [B] },
      },
      {
        step: 'Add no labels',
        method: 'POST',
        path: '/inboxes/{inbox_id}/threads/{thread_id}/labels',
        count: 0,
      },
      {
        step: 'Reply',
        method: 'POST',
        path: '/inboxes/{inbox_id}/threads/{thread_id}/emails/{email_id}/reply',
        headers: { 'Idempotency-Key': 'reply-1' },
        body: { text: 'reply text' },
      },
      {
        step: 'Reply without body',
        method: 'POST',
        path: '/inboxes/{inbox_id}/threads/{thread_id}/emails/{email_id}/reply',
        count: 0,
      },
      {
        step: 'Forward',
        method: 'POST',
        path: '/inboxes/{inbox_id}/threads/{thread_id}/emails/{email_id}/forward',
        body: {
          to: ['delivered@resend.dev'],
          text: 'fyi',
          subject: 'Zebra report forwarded',
        },
      },
    ],
  },
};
