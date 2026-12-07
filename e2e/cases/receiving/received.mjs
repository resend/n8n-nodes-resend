import { MISSING_ID, PIXEL, rl } from '../_helpers.mjs';

const R1 = '33333333-3333-4333-8333-333333333333';
const R2 = '44444444-4444-4444-8444-444444444444';
const R3 = '55555555-5555-4555-8555-555555555555';
const LOGO = '66666666-6666-4666-8666-666666666666';

const list = (name, params) => ({
  name,
  resource: 'receivingEmails',
  operation: 'list',
  params: { returnAll: false, limit: 5, ...params },
});

const filtered = (name, receivingEmailListFilters) =>
  list(name, { receivingEmailListFilters });

export default {
  name: 'receiving: list with filters, get with inline images, attachments, errors',
  setup: {
    received: [
      {
        id: R1,
        from: 'Ada <ada@sender.test>',
        to: ['support@example.com'],
        subject: 'Logo',
        html: '<p><img src="cid:logo"></p>',
        created_at: '2026-01-10T08:00:00.000Z',
        attachments: [
          {
            id: LOGO,
            filename: 'logo.png',
            content_type: 'image/png',
            content_id: 'logo',
            content: PIXEL,
          },
        ],
      },
      {
        id: R2,
        from: 'bob@sender.test',
        to: 'billing@example.com',
        subject: 'Invoice',
        text: 'Pay',
        created_at: '2026-01-12T09:30:00.000Z',
      },
      {
        id: R3,
        from: 'eve@sender.test',
        to: 'support@example.com',
        subject: 'Later',
        created_at: '2026-01-14T09:00:00.000Z',
      },
    ],
  },
  steps: [
    list('List received', { limit: 2 }),
    filtered('List to support', {
      to: 'support@example.com',
      startDate: '2026-01-01',
      endDate: '2026-01-13',
    }),
    filtered('List one day', {
      startDate: '2026-01-12',
      endDate: '2026-01-12',
    }),
    filtered('List bad range', {
      startDate: '2026-12-02',
      endDate: '2026-12-01',
    }),
    filtered('List too many to', {
      to: Array.from({ length: 21 }, (_, i) => `x${i}@example.com`).join(', '),
    }),
    {
      name: 'Get received cid',
      resource: 'receivingEmails',
      operation: 'get',
      params: {
        receivedEmailId: rl(R1),
        receivedEmailOptions: { htmlFormat: 'cid' },
      },
    },
    {
      name: 'Get received',
      resource: 'receivingEmails',
      operation: 'get',
      params: { receivedEmailId: rl(R1) },
    },
    {
      name: 'List attachments',
      resource: 'receivingEmails',
      operation: 'listAttachments',
      params: { receivedEmailId: rl(R1), returnAll: false, limit: 5 },
    },
    {
      name: 'Get attachment',
      resource: 'receivingEmails',
      operation: 'getAttachment',
      params: { receivedEmailId: rl(R1), receivedAttachmentId: LOGO },
    },
    {
      name: 'Get attachment missing',
      resource: 'receivingEmails',
      operation: 'getAttachment',
      params: { receivedEmailId: rl(R2), receivedAttachmentId: LOGO },
    },
    {
      name: 'Get missing',
      resource: 'receivingEmails',
      operation: 'get',
      params: { receivedEmailId: rl(MISSING_ID) },
    },
    // The old workflow's checks for an account with no received email.
    {
      name: 'List attachments of missing',
      resource: 'receivingEmails',
      operation: 'listAttachments',
      params: { receivedEmailId: rl(MISSING_ID), returnAll: false, limit: 5 },
    },
    {
      name: 'Get attachment of missing',
      resource: 'receivingEmails',
      operation: 'getAttachment',
      params: { receivedEmailId: rl(MISSING_ID), receivedAttachmentId: LOGO },
    },
    // Last: a list with no rows outputs no items, so nothing runs after it.
    filtered('List to nobody', {
      to: 'nobody@example.com',
      startDate: '2026-01-01',
      endDate: '2026-01-15',
    }),
  ],
  expect: {
    steps: {
      'List received': {
        json: [
          { id: R3, subject: 'Later' },
          { id: R2, subject: 'Invoice' },
        ],
      },
      'List to support': { json: [{ id: R1, to: ['support@example.com'] }] },
      'List one day': { json: [{ id: R2 }] },
      'List bad range': { error: { statusCode: 422 } },
      'List too many to': { error: { message: /at most 20/ } },
      'Get received cid': {
        json: {
          id: R1,
          html_format: 'cid',
          html: '<p><img src="cid:logo"></p>',
        },
      },
      'Get received': {
        json: {
          id: R1,
          html_format: 'data_uri',
          html: `<p><img src="data:image/png;base64,${PIXEL}"></p>`,
          attachments: [{ id: LOGO, filename: 'logo.png' }],
        },
      },
      'List attachments': {
        json: [
          {
            id: LOGO,
            filename: 'logo.png',
            content_id: 'logo',
            content_disposition: 'inline',
            size: Buffer.from(PIXEL, 'base64').length,
          },
        ],
      },
      'Get attachment': {
        json: { id: LOGO, filename: 'logo.png', download_url: /^https:\/\// },
      },
      'Get attachment missing': {
        error: { statusCode: 404, description: /Attachment not found/ },
      },
      'Get missing': {
        error: { statusCode: 404, description: /Email not found/ },
      },
      // One error item, not an empty list.
      'List attachments of missing': {
        items: 1,
        error: { statusCode: 404, description: /Email not found/ },
      },
      'Get attachment of missing': {
        error: { statusCode: 404, description: /Email not found/ },
      },
      'List to nobody': { items: 0 },
    },
    requests: [
      {
        step: 'List to support',
        method: 'GET',
        path: '/emails/receiving',
        query: {
          to: 'support@example.com',
          start_date: '2026-01-01',
          end_date: '2026-01-13',
        },
        count: 1,
      },
      {
        step: 'List too many to',
        method: 'GET',
        path: '/emails/receiving',
        count: 0,
      },
      {
        step: 'Get received cid',
        method: 'GET',
        path: '/emails/receiving/{email_id}',
        query: { html_format: 'cid' },
        count: 1,
      },
      {
        step: 'List attachments of missing',
        method: 'GET',
        path: '/emails/receiving/{email_id}/attachments',
        count: 1,
      },
    ],
  },
};
