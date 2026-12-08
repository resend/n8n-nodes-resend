import assert from 'node:assert/strict';
import { any, fromStep, rl } from '../_helpers.mjs';

const INBOX = 'support@example.com';
const INVOICE = 'a1000000-0000-4000-8000-000000000001';
const SPAM = 'a1000000-0000-4000-8000-000000000002';
const ASK_AGAIN = 'e1000000-0000-4000-8000-000000000002';
const inboxId = rl(INBOX);
const search = (name, query, filters = {}) => ({
  name,
  resource: 'inboxThreads',
  operation: 'search',
  params: {
    inboxId,
    inboxThreadSearchQuery: query,
    returnAll: true,
    inboxThreadSearchFilters: filters,
  },
});

export default {
  name: 'inbox threads: search received mail, reply to its Reply-To',
  setup: {
    threads: [
      {
        id: INVOICE,
        inbox: INBOX,
        subject: 'Invoice 1041',
        emails: [
          {
            from: 'Ada Lovelace <ada@example.org>',
            text: 'Where is my invoice for the zebra order?',
          },
          {
            id: ASK_AGAIN,
            from: 'Ada Lovelace <ada@example.org>',
            reply_to: ['billing@example.org'],
            html: '<p>Still no <b>late fee</b> notice?</p>',
            attachments: [{ filename: 'order.pdf', size: 2048 }],
          },
        ],
      },
      {
        id: SPAM,
        inbox: INBOX,
        subject: 'You won',
        folder: 'spam',
        emails: [{ from: 'prize@example.net', text: 'Claim your zebra.' }],
      },
    ],
  },
  steps: [
    // The words must appear in one email: subject, body, people, files.
    search('Search phrase', '"late fee" order.pdf'),
    search('Search spam', 'zebra', { folders: ['spam'] }),
    {
      name: 'Reply',
      resource: 'inboxThreads',
      operation: 'reply',
      params: {
        inboxId,
        inboxThreadId: INVOICE,
        inboxEmailId: ASK_AGAIN,
        text: 'Here it is again.',
      },
    },
    {
      name: 'Get reply',
      resource: 'inboxThreads',
      operation: 'getEmail',
      params: {
        inboxId,
        inboxThreadId: INVOICE,
        inboxEmailId: '={{ $json.id }}',
      },
    },
    { name: 'Get usage', resource: 'account', operation: 'getUsage' },
  ],
  expect: {
    steps: {
      'Search phrase': {
        json: [
          {
            id: INVOICE,
            from: 'Ada Lovelace <ada@example.org>',
            email_count: 2,
            has_attachment: true,
            read: false,
            folder: 'inbox',
            matched_email_id: ASK_AGAIN,
          },
        ],
      },
      'Search spam': { json: [{ id: SPAM, folder: 'spam' }] },
      Reply: { json: { id: any('string') } },
      // To the Reply-To, not the sender; the subject is the thread's.
      'Get reply': {
        json: {
          id: fromStep('Reply'),
          direction: 'outbound',
          from: INBOX,
          to: ['billing@example.org'],
          subject: 'Re: Invoice 1041',
          text: 'Here it is again.',
        },
      },
      'Get usage': { json: { emails: { daily: { sent: 1 } } } },
    },
    requests: [
      {
        step: 'Search phrase',
        method: 'GET',
        path: '/inboxes/support%40example.com/threads/search',
        query: { query: '"late fee" order.pdf' },
      },
    ],
    state(account) {
      // Sent as any email is: its events went out.
      assert.deepEqual(
        account.events.map((event) => [event.type, event.data.to]),
        [
          ['email.sent', ['billing@example.org']],
          ['email.delivered', ['billing@example.org']],
        ],
      );
    },
  },
};
