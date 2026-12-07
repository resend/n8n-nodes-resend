import { FROM, listClickedLinks, listRecipients } from './_common.mjs';

const SEGMENT = '5e900000-0000-4000-8000-000000000001';
const SENT = 'b0000000-0000-4000-8000-000000000001';
const DRAFT = 'b0000000-0000-4000-8000-000000000002';
const ADA = 'c0000000-0000-4000-8000-00000000000a';
const BOB = 'c0000000-0000-4000-8000-00000000000b';
const SALE = 'https://example.com/sale';
const FAQ = 'https://example.com/faq';

export default {
  name: 'broadcasts: recipients by type, email and bounce type, limits, and clicked links',
  setup: {
    segments: [{ id: SEGMENT, name: 'Readers' }],
    contacts: [
      { id: ADA, email: 'ada@example.com', segments: ['Readers'] },
      { id: BOB, email: 'bob@example.com', segments: ['Readers'] },
    ],
    broadcasts: [
      {
        id: SENT,
        name: 'Spring sale',
        segment: 'Readers',
        from: FROM,
        subject: 'Spring sale',
        html: '<p>sale</p>',
        status: 'sent',
        recipients: [
          { type: 'delivered', email: 'ada@example.com' },
          { type: 'delivered', email: 'bob@example.com' },
          // No contact has this address any more.
          { type: 'delivered', email: 'carol@example.org' },
          { type: 'opened', email: 'ada@example.com', count: 4 },
          {
            type: 'clicked',
            email: 'ada@example.com',
            count: 3,
            clicked_links: [
              { url: SALE, clicks: 2 },
              { url: FAQ, clicks: 1 },
            ],
          },
          {
            type: 'bounced',
            email: 'bob@example.com',
            bounce_type: 'transient',
          },
          {
            type: 'bounced',
            email: 'dan@example.org',
            bounce_type: 'permanent',
          },
        ],
        clicked_links: [
          { url: SALE, clicks: 7, unique_clicks: 5 },
          { url: FAQ, clicks: 2, unique_clicks: 2 },
        ],
      },
      {
        id: DRAFT,
        name: 'Draft',
        segment: 'Readers',
        from: FROM,
        subject: 'Draft',
      },
    ],
  },
  steps: [
    listRecipients('List delivered', SENT, 'delivered'),
    listRecipients('List delivered at example.com', SENT, 'delivered', {
      recipientEmail: 'example.com',
    }),
    listRecipients('List opened', SENT, 'opened'),
    listRecipients('List clicked', SENT, 'clicked'),
    listRecipients('List transient bounces', SENT, 'bounced', {
      bounceType: 'transient',
    }),
    listRecipients('List two delivered', SENT, 'delivered', { limit: 2 }),
    listRecipients('List all delivered', SENT, 'delivered', {
      returnAll: true,
    }),
    listClickedLinks('List clicked links', SENT),
    // The last step, so its empty output stops nothing.
    listClickedLinks('List draft clicked links', DRAFT),
  ],
  expect: {
    steps: {
      'List delivered': {
        json: [
          { contact_id: ADA, email: 'ada@example.com' },
          { contact_id: BOB, email: 'bob@example.com' },
          { contact_id: null, email: 'carol@example.org' },
        ],
      },
      'List delivered at example.com': {
        json: [{ email: 'ada@example.com' }, { email: 'bob@example.com' }],
      },
      'List opened': {
        json: [{ contact_id: ADA, email: 'ada@example.com', count: 4 }],
      },
      'List clicked': {
        json: [
          {
            email: 'ada@example.com',
            count: 3,
            clicked_links: [
              { url: SALE, clicks: 2 },
              { url: FAQ, clicks: 1 },
            ],
          },
        ],
      },
      'List transient bounces': {
        json: [
          {
            contact_id: BOB,
            email: 'bob@example.com',
            bounce_type: 'transient',
          },
        ],
      },
      'List two delivered': { items: 2 },
      'List all delivered': { items: 3 },
      'List clicked links': {
        json: [
          { url: SALE, clicks: 7, unique_clicks: 5 },
          { url: FAQ, clicks: 2, unique_clicks: 2 },
        ],
      },
      'List draft clicked links': { items: 0 },
    },
    requests: [
      {
        step: 'List delivered at example.com',
        method: 'GET',
        path: '/broadcasts/{id}/recipients',
        query: { type: 'delivered', email: 'example.com', limit: '5' },
        count: 1,
      },
      {
        step: 'List transient bounces',
        method: 'GET',
        path: '/broadcasts/{id}/recipients',
        query: { type: 'bounced', bounce_type: 'transient' },
        count: 1,
      },
      {
        step: 'List two delivered',
        method: 'GET',
        path: '/broadcasts/{id}/recipients',
        query: { limit: '2' },
        count: 1,
      },
      {
        step: 'List clicked links',
        method: 'GET',
        path: '/broadcasts/{id}/clicked-links',
        query: { limit: '5' },
        count: 1,
      },
    ],
  },
};
