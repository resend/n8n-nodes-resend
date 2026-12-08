import assert from 'node:assert/strict';
import {
  any,
  emptyItem,
  exactly,
  fromStep,
  ref,
  rl,
  textFile,
} from '../_helpers.mjs';

const inboxId = rl(ref('Create inbox'));
const FIRST = fromStep('Create draft');
const SECOND = fromStep('Create second draft');
const draft = (name, operation, params = {}, extra = {}) => ({
  name,
  resource: 'inboxDrafts',
  operation,
  params: { inboxId, ...params },
  ...extra,
});
const first = { inboxDraftId: ref('Create draft') };
const second = { inboxDraftId: ref('Create second draft') };
const FIELDS = {
  to: 'delivered@resend.dev',
  cc: 'delivered@resend.dev, bounced@resend.dev',
  subject: 'Quarterly report',
  text: 'first text',
  idempotencyKey: 'draft-1',
};

export default {
  name: 'inbox drafts: create, update, attach, list, send once, delete',
  steps: [
    {
      name: 'Create inbox',
      resource: 'inboxes',
      operation: 'create',
      params: {
        inboxEmailAddress: 'drafts@example.com',
        inboxCreateFields: { forwarding: true },
      },
    },
    draft('Create draft', 'create', { inboxDraftFields: FIELDS }),
    // The same idempotency key gets the same draft back.
    draft('Create draft again', 'create', { inboxDraftFields: FIELDS }),
    draft('Get draft', 'get', first),
    draft('Update draft', 'update', {
      ...first,
      inboxDraftUpdateFields: {
        subject: 'Quarterly report, updated',
        html: '<p>updated html</p>',
        clearFields: ['cc'],
      },
    }),
    draft('Get updated draft', 'get', first),
    draft(
      'Create second draft',
      'create',
      {
        inboxDraftFields: {
          subject: 'Notes',
          attachments: {
            attachments: [
              { attachmentType: 'binaryData', binaryPropertyName: 'data' },
            ],
          },
        },
      },
      { input: [{ $binary: textFile('hello', { fileName: 'note.txt' }) }] },
    ),
    draft('List drafts limit 1', 'list', { returnAll: false, limit: 1 }),
    draft('List drafts', 'list', { returnAll: true }),
    draft('Clear attachments', 'update', {
      ...second,
      inboxDraftUpdateFields: { clearFields: ['attachments'] },
    }),
    draft('Get cleared draft', 'get', second),
    draft('Send incomplete draft', 'send', second),
    draft('Delete second draft', 'delete', second),
    draft('Create draft no fields', 'create', { inboxDraftFields: {} }),
    draft('Send draft', 'send', {
      ...first,
      inboxDraftSendOptions: {
        headers: { headers: [{ name: 'X-E2E-Run', value: 'r1' }] },
        idempotencyKey: 'send-1',
      },
    }),
    draft('Get sent draft', 'get', first),
    draft('Send draft twice', 'send', first),
    draft('Update sent draft', 'update', {
      ...first,
      inboxDraftUpdateFields: { subject: 'Too late' },
    }),
    draft(
      'List drafts after send',
      'list',
      { returnAll: true },
      { alwaysOutputData: true },
    ),
    // What an inbox sends counts as any send.
    { name: 'Get usage', resource: 'account', operation: 'getUsage' },
    {
      name: 'Delete inbox',
      resource: 'inboxes',
      operation: 'delete',
      params: { inboxId },
    },
  ],
  expect: {
    steps: {
      'Create draft': { json: { object: 'inbox_draft', id: any('string') } },
      'Create draft again': { json: { id: FIRST } },
      'Get draft': {
        json: {
          id: FIRST,
          type: 'standalone',
          to: ['delivered@resend.dev'],
          cc: ['delivered@resend.dev', 'bounced@resend.dev'],
          subject: 'Quarterly report',
          text: 'first text',
          email_id: null,
        },
      },
      'Update draft': { json: { id: FIRST } },
      // HTML alone replaces the text too, which becomes null.
      'Get updated draft': {
        json: {
          subject: 'Quarterly report, updated',
          html: '<p>updated html</p>',
          text: null,
          cc: [],
          to: ['delivered@resend.dev'],
        },
      },
      'List drafts limit 1': { items: 1, json: { id: SECOND } },
      'List drafts': {
        json: [
          {
            id: SECOND,
            attachments: [
              { filename: 'note.txt', content_type: 'text/plain', size: 5 },
            ],
          },
          { id: FIRST },
        ],
      },
      'Get cleared draft': { json: { attachments: [] } },
      'Send incomplete draft': { error: { statusCode: 422 } },
      'Delete second draft': { json: { deleted: true, id: SECOND } },
      'Create draft no fields': { error: { message: /At least one of/ } },
      'Send draft': { json: { id: any('string') } },
      'Get sent draft': { json: { email_id: fromStep('Send draft') } },
      'Send draft twice': { error: { statusCode: 409 } },
      'Update sent draft': { error: { statusCode: 409 } },
      'List drafts after send': { json: [emptyItem] },
      'Get usage': { json: { emails: { daily: { sent: 1 } } } },
      'Delete inbox': { json: { deleted: true } },
    },
    requests: [
      {
        step: 'Create draft',
        method: 'POST',
        path: '/inboxes/{inbox_id}/drafts',
        headers: { 'Idempotency-Key': 'draft-1' },
        body: exactly({
          to: ['delivered@resend.dev'],
          cc: ['delivered@resend.dev', 'bounced@resend.dev'],
          subject: 'Quarterly report',
          text: 'first text',
        }),
      },
      {
        step: 'Update draft',
        method: 'PATCH',
        path: '/inboxes/{inbox_id}/drafts/{draft_id}',
        body: exactly({
          subject: 'Quarterly report, updated',
          html: '<p>updated html</p>',
          cc: null,
        }),
      },
      {
        step: 'Create second draft',
        method: 'POST',
        path: '/inboxes/{inbox_id}/drafts',
        body: {
          attachments: [
            {
              filename: 'note.txt',
              content: Buffer.from('hello').toString('base64'),
              content_type: 'text/plain',
            },
          ],
        },
      },
      {
        step: 'Send draft',
        method: 'POST',
        path: '/inboxes/{inbox_id}/drafts/{draft_id}/send',
        headers: { 'Idempotency-Key': 'send-1' },
        body: exactly({ headers: { 'X-E2E-Run': 'r1' } }),
      },
      {
        step: 'Create draft no fields',
        method: 'POST',
        path: '/inboxes/{inbox_id}/drafts',
        count: 0,
      },
    ],
    state(account) {
      // The draft went out once, from the inbox, with its header.
      assert.deepEqual(
        account.outbox.map((e) => [e.from, e.subject, e.headers]),
        [
          [
            'drafts@example.com',
            'Quarterly report, updated',
            { 'X-E2E-Run': 'r1' },
          ],
        ],
      );
    },
  },
};
