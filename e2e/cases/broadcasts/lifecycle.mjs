import assert from 'node:assert/strict';
import {
  absent,
  any,
  emptyItem,
  fromStep,
  MISSING_ID,
  ref,
} from '../_helpers.mjs';
import {
  createBroadcast,
  FROM,
  listClickedLinks,
  listRecipients,
  onBroadcast,
} from './_common.mjs';

// The fake clock starts at 2026-01-15T10:00:00.000Z, so the times here are
// fixed; n8n's own `$now` is the real date.
const BROADCAST = fromStep('Create broadcast');
const broadcast = ref('Create broadcast');
const segment = ref('Create segment');
const IN_3_DAYS = '2026-01-18T10:00:00.000Z';

export default {
  name: 'broadcasts: create, get, update, list, duplicate, schedule, cancel, empty recipient lists, delete',
  steps: [
    {
      name: 'Create segment',
      resource: 'segments',
      operation: 'create',
      params: { segmentName: 'broadcasts' },
    },
    {
      name: 'Create contact',
      resource: 'contacts',
      operation: 'create',
      params: {
        email: 'delivered+broadcast@resend.dev',
        contactCreateFields: {
          firstName: 'Ada',
          segments: { segments: [{ id: segment }] },
        },
      },
    },
    createBroadcast('Create broadcast', segment, {
      broadcastSubject: 'broadcast subject',
      broadcastHtml:
        '<p>broadcast body</p><p><a href="https://example.com/n8n-e2e/link">link</a> {{{RESEND_UNSUBSCRIBE_URL}}}</p>',
      broadcastCreateOptions: {
        name: 'broadcast',
        previewText: 'preview',
        replyTo: 'delivered@resend.dev',
        text: 'broadcast text',
      },
    }),
    onBroadcast('Get broadcast', 'get', broadcast),
    onBroadcast('Update broadcast', 'update', broadcast, {
      broadcastUpdateFields: {
        name: 'broadcast renamed',
        subject: 'broadcast subject updated',
        html: '<p>updated body</p>{{{RESEND_UNSUBSCRIBE_URL}}}',
        text: 'updated text',
        previewText: 'preview updated',
        replyTo: 'delivered@resend.dev, bounced@resend.dev',
      },
    }),
    onBroadcast('Get updated broadcast', 'get', broadcast),
    {
      name: 'List broadcasts',
      resource: 'broadcasts',
      operation: 'list',
      params: {},
    },
    onBroadcast('Duplicate broadcast', 'duplicate', broadcast),
    onBroadcast('Get duplicate broadcast', 'get', ref('Duplicate broadcast')),
    onBroadcast('Schedule broadcast', 'send', broadcast, {
      broadcastSendOptions: { scheduledAt: IN_3_DAYS },
    }),
    onBroadcast('Get scheduled broadcast', 'get', broadcast),
    onBroadcast('Cancel broadcast', 'cancel', broadcast),
    onBroadcast('Get canceled broadcast', 'get', broadcast),
    // A broadcast that was never sent has no rows; `alwaysOutputData` (as
    // in the old live workflow) keeps the chain going past an empty list.
    listRecipients(
      'List recipients',
      broadcast,
      'sent',
      {},
      { alwaysOutputData: true },
    ),
    listRecipients(
      'List bounced recipients',
      broadcast,
      'bounced',
      { bounceType: 'permanent', recipientEmail: 'resend.dev' },
      { alwaysOutputData: true },
    ),
    listClickedLinks(
      'List clicked links',
      broadcast,
      {},
      { alwaysOutputData: true },
    ),
    createBroadcast('Create scheduled broadcast', segment, {
      broadcastSubject: 'scheduled subject',
      broadcastHtml: '<p>scheduled</p>{{{RESEND_UNSUBSCRIBE_URL}}}',
      broadcastCreateOptions: {
        name: 'scheduled broadcast',
        send: true,
        scheduledAt: 'in 3 days',
      },
    }),
    onBroadcast(
      'Get created-scheduled broadcast',
      'get',
      ref('Create scheduled broadcast'),
    ),
    createBroadcast('Create schedule without send', segment, {
      broadcastSubject: 'invalid',
      broadcastHtml: '<p>invalid</p>',
      broadcastCreateOptions: {
        name: 'invalid broadcast',
        scheduledAt: 'in 3 days',
      },
    }),
    onBroadcast('Get missing broadcast', 'get', MISSING_ID),
    onBroadcast(
      'Delete scheduled broadcast',
      'delete',
      ref('Create scheduled broadcast'),
    ),
    onBroadcast(
      'Delete duplicate broadcast',
      'delete',
      ref('Duplicate broadcast'),
    ),
    onBroadcast('Delete broadcast', 'delete', broadcast),
    onBroadcast('Get deleted broadcast', 'get', broadcast),
  ],
  expect: {
    steps: {
      'Create segment': { json: { id: any('string') } },
      'Create contact': { json: { id: any('string') } },
      'Create broadcast': { json: { id: any('string') } },
      'Get broadcast': {
        json: {
          id: BROADCAST,
          segment_id: fromStep('Create segment'),
          name: 'broadcast',
          subject: 'broadcast subject',
          from: FROM,
          preview_text: 'preview',
          text: 'broadcast text',
          html: /broadcast body/,
          reply_to: ['delivered@resend.dev'],
          status: 'draft',
          scheduled_at: null,
          sent_at: null,
        },
      },
      'Update broadcast': { json: { id: BROADCAST } },
      'Get updated broadcast': {
        json: {
          name: 'broadcast renamed',
          subject: 'broadcast subject updated',
          preview_text: 'preview updated',
          text: 'updated text',
          html: /updated body/,
          reply_to: ['delivered@resend.dev', 'bounced@resend.dev'],
        },
      },
      'List broadcasts': {
        json: [{ id: BROADCAST, name: 'broadcast renamed', status: 'draft' }],
      },
      'Duplicate broadcast': { json: { id: any('string') } },
      'Get duplicate broadcast': {
        json: {
          id: fromStep('Duplicate broadcast'),
          name: 'broadcast renamed (copy)',
          subject: 'broadcast subject updated',
          status: 'draft',
        },
      },
      'Schedule broadcast': { json: { id: BROADCAST } },
      'Get scheduled broadcast': {
        json: { status: 'scheduled', scheduled_at: IN_3_DAYS },
      },
      'Cancel broadcast': { json: { id: BROADCAST } },
      'Get canceled broadcast': {
        json: { status: 'draft', scheduled_at: null },
      },
      'List recipients': { json: [emptyItem] },
      'List bounced recipients': { json: [emptyItem] },
      'List clicked links': { json: [emptyItem] },
      'Create scheduled broadcast': { json: { id: any('string') } },
      'Get created-scheduled broadcast': {
        json: {
          id: fromStep('Create scheduled broadcast'),
          name: 'scheduled broadcast',
          status: 'scheduled',
          scheduled_at: IN_3_DAYS,
        },
      },
      'Create schedule without send': {
        error: { message: /Send Immediately/ },
      },
      'Get missing broadcast': {
        error: { statusCode: 404, description: /Broadcast not found/ },
      },
      'Delete scheduled broadcast': {
        json: { id: fromStep('Create scheduled broadcast'), deleted: true },
      },
      'Delete duplicate broadcast': {
        json: { id: fromStep('Duplicate broadcast'), deleted: true },
      },
      'Delete broadcast': { json: { id: BROADCAST, deleted: true } },
      'Get deleted broadcast': {
        error: { statusCode: 404, description: /Broadcast not found/ },
      },
    },
    requests: [
      {
        step: 'Create broadcast',
        method: 'POST',
        path: '/broadcasts',
        body: {
          segment_id: fromStep('Create segment'),
          from: FROM,
          subject: 'broadcast subject',
          name: 'broadcast',
          preview_text: 'preview',
          // One address goes as a string (Resend takes both, see overlay).
          reply_to: 'delivered@resend.dev',
          text: 'broadcast text',
          send: absent,
        },
        count: 1,
      },
      {
        step: 'Update broadcast',
        method: 'PATCH',
        path: '/broadcasts/{id}',
        body: {
          reply_to: ['delivered@resend.dev', 'bounced@resend.dev'],
          text: 'updated text',
          preview_text: 'preview updated',
        },
        count: 1,
      },
      {
        step: 'Schedule broadcast',
        method: 'POST',
        path: '/broadcasts/{id}/send',
        body: { scheduled_at: IN_3_DAYS },
        count: 1,
      },
      {
        step: 'List recipients',
        method: 'GET',
        path: '/broadcasts/{id}/recipients',
        query: { type: 'sent', limit: '5' },
        count: 1,
      },
      {
        step: 'List bounced recipients',
        method: 'GET',
        path: '/broadcasts/{id}/recipients',
        query: {
          type: 'bounced',
          bounce_type: 'permanent',
          email: 'resend.dev',
          limit: '5',
        },
        count: 1,
      },
      {
        step: 'List clicked links',
        method: 'GET',
        path: '/broadcasts/{id}/clicked-links',
        query: { limit: '5' },
        count: 1,
      },
      {
        step: 'Create scheduled broadcast',
        method: 'POST',
        path: '/broadcasts',
        body: { send: true, scheduled_at: 'in 3 days' },
        count: 1,
      },
      {
        step: 'Create schedule without send',
        method: 'POST',
        path: '/broadcasts',
        count: 0,
      },
    ],
    state(account) {
      assert.equal(account.store.collection('/broadcasts').size, 0);
      // The schedules were canceled or deleted before their time.
      assert.deepEqual(account.outbox, []);
    },
  },
};
