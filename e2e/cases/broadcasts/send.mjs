import assert from 'node:assert/strict';
import { absent, any, fromStep, ref } from '../_helpers.mjs';
import {
  broadcastEmails,
  createBroadcast,
  FROM,
  listRecipients,
  onBroadcast,
} from './_common.mjs';

const SEGMENT = '5e900000-0000-4000-8000-000000000001';
const NEWS = '70c10000-0000-4000-8000-000000000001';
const ADA = 'c0000000-0000-4000-8000-00000000000a';
const CY = 'c0000000-0000-4000-8000-00000000000c';
const BROADCAST = fromStep('Create broadcast');
const broadcast = ref('Create broadcast');
const STOPPED = fromStep('Create broadcast to cancel');
const stopped = ref('Create broadcast to cancel');
// The fake clock starts at 10:00; a send now is queued until the clock
// moves, then goes out 1 ms after it was sent.
const SENT_AT = '2026-01-15T10:00:00.001Z';

export default {
  name: 'broadcasts: a queued send reaches subscribed contacts, personalized, unless canceled; a sent one takes only a name',
  setup: {
    contactProperties: [
      { key: 'company', type: 'string', fallback_value: 'your company' },
    ],
    segments: [{ id: SEGMENT, name: 'Readers' }],
    topics: [{ id: NEWS, name: 'News' }],
    contacts: [
      {
        id: ADA,
        email: 'delivered+ada@resend.dev',
        first_name: 'Ada',
        properties: { company: 'Acme' },
        segments: ['Readers'],
      },
      {
        email: 'delivered+bob@resend.dev',
        first_name: 'Bob',
        unsubscribed: true,
        segments: ['Readers'],
      },
      { id: CY, email: 'bounced@resend.dev', segments: ['Readers'] },
      {
        email: 'delivered+dee@resend.dev',
        first_name: 'Dee',
        segments: ['Readers'],
        topics: [{ id: NEWS, subscription: 'opt_out' }],
      },
      { email: 'delivered+eve@resend.dev', first_name: 'Eve' },
    ],
  },
  steps: [
    createBroadcast('Create broadcast', SEGMENT, {
      broadcastSubject: 'Hi {{{contact.first_name|there}}}',
      broadcastHtml:
        '<p>Hi {{{contact.first_name|there}}} from {{{contact.company}}}</p><a href="{{{RESEND_UNSUBSCRIBE_URL}}}">Unsubscribe</a>',
      broadcastCreateOptions: { name: 'launch', topicId: NEWS },
    }),
    onBroadcast('Send broadcast', 'send', broadcast),
    onBroadcast('Get queued broadcast', 'get', broadcast),
    createBroadcast('Create broadcast to cancel', SEGMENT, {
      broadcastCreateOptions: { name: 'stopped' },
    }),
    onBroadcast('Send broadcast to cancel', 'send', stopped),
    onBroadcast('Cancel queued broadcast', 'cancel', stopped),
    onBroadcast('Get canceled broadcast', 'get', stopped),
    { name: 'Wait a second', clock: { advance: '1s' } },
    onBroadcast('Get sent broadcast', 'get', broadcast),
    onBroadcast('Get still canceled', 'get', stopped),
    listRecipients('List sent', broadcast, 'sent'),
    listRecipients('List delivered', broadcast, 'delivered'),
    listRecipients('List bounced', broadcast, 'bounced'),
    onBroadcast('Update sent broadcast', 'update', broadcast, {
      broadcastUpdateFields: { subject: 'too late' },
    }),
    onBroadcast('Rename sent broadcast', 'update', broadcast, {
      broadcastUpdateFields: { name: 'launch, sent' },
    }),
    onBroadcast('Cancel sent broadcast', 'cancel', broadcast),
    onBroadcast('Send again', 'send', broadcast),
    onBroadcast('Delete sent broadcast', 'delete', broadcast),
    onBroadcast('Duplicate broadcast', 'duplicate', broadcast),
    onBroadcast('Get duplicate', 'get', ref('Duplicate broadcast')),
  ],
  expect: {
    steps: {
      'Send broadcast': { json: { id: BROADCAST } },
      'Get queued broadcast': {
        json: { id: BROADCAST, status: 'queued', sent_at: null },
      },
      // Canceled while queued, before anything went out: it never sends.
      'Cancel queued broadcast': { json: { id: STOPPED } },
      'Get canceled broadcast': {
        json: { id: STOPPED, status: 'canceled', sent_at: null },
      },
      'Get still canceled': {
        json: { id: STOPPED, status: 'canceled', sent_at: null },
      },
      'Get sent broadcast': {
        json: {
          id: BROADCAST,
          status: 'sent',
          sent_at: SENT_AT,
          topic_id: NEWS,
        },
      },
      // Bob unsubscribed, Dee opted out of News, Eve is not in the segment.
      'List sent': {
        json: [
          { contact_id: ADA, email: 'delivered+ada@resend.dev' },
          { contact_id: CY, email: 'bounced@resend.dev' },
        ],
      },
      'List delivered': {
        json: [{ contact_id: ADA, email: 'delivered+ada@resend.dev' }],
      },
      'List bounced': {
        json: [{ email: 'bounced@resend.dev', bounce_type: 'permanent' }],
      },
      'Update sent broadcast': {
        error: { statusCode: 422, description: /only its name can be updated/ },
      },
      'Rename sent broadcast': { json: { id: BROADCAST } },
      'Cancel sent broadcast': {
        error: { statusCode: 422, description: /cannot be canceled/ },
      },
      'Send again': {
        error: { statusCode: 422, description: /cannot be sent/ },
      },
      'Delete sent broadcast': {
        error: { statusCode: 422, description: /cannot be deleted/ },
      },
      'Duplicate broadcast': { json: { id: any('string') } },
      'Get duplicate': {
        json: {
          id: fromStep('Duplicate broadcast'),
          name: 'launch, sent (copy)',
          subject: 'Hi {{{contact.first_name|there}}}',
          from: FROM,
          topic_id: NEWS,
          status: 'draft',
          sent_at: null,
        },
      },
    },
    requests: [
      {
        step: 'Create broadcast',
        method: 'POST',
        path: '/broadcasts',
        body: { segment_id: SEGMENT, topic_id: NEWS, send: absent },
        count: 1,
      },
      {
        step: 'Send broadcast',
        method: 'POST',
        path: '/broadcasts/{id}/send',
        // Sent now: no scheduled_at, so no body at all.
        body: absent,
        count: 1,
      },
      {
        step: 'Cancel queued broadcast',
        method: 'POST',
        path: '/broadcasts/{id}/cancel',
        count: 1,
      },
      {
        step: 'Rename sent broadcast',
        method: 'PATCH',
        path: '/broadcasts/{id}',
        body: { name: 'launch, sent', subject: absent, text: absent },
        count: 1,
      },
    ],
    state(account) {
      const sent = account.store.find(
        '/broadcasts',
        (b) => b.status === 'sent',
      );
      assert.equal(sent.name, 'launch, sent');
      const canceled = account.store.find(
        '/broadcasts',
        (b) => b.status === 'canceled',
      );
      assert.equal(canceled.name, 'stopped');
      assert.deepEqual(broadcastEmails(account, canceled.id), []);
      assert.deepEqual(broadcastEmails(account, sent.id), [
        ['delivered+ada@resend.dev', 'Hi Ada', 'delivered'],
        ['bounced@resend.dev', 'Hi there', 'bounced'],
      ]);
      const [ada, cy] = account.outbox;
      assert.equal(
        ada.html,
        `<p>Hi Ada from Acme</p><a href="https://fake.resend.invalid/unsubscribe/${sent.id}/${ADA}">Unsubscribe</a>`,
      );
      assert.equal(ada.text, 'Hi Ada from Acme\nUnsubscribe');
      assert.match(cy.html, /^<p>Hi there from your company<\/p>/);
      assert.equal(ada.topic_id, NEWS);
      assert.equal(ada.from, FROM);
      assert.equal(ada.created_at, SENT_AT);
      assert.deepEqual(
        account.events.map((e) => [e.type, e.data.to[0], e.data.broadcast_id]),
        [
          ['email.sent', 'delivered+ada@resend.dev', sent.id],
          ['email.delivered', 'delivered+ada@resend.dev', sent.id],
          ['email.sent', 'bounced@resend.dev', sent.id],
          ['email.bounced', 'bounced@resend.dev', sent.id],
        ],
      );
      assert.ok(account.events.every((e) => e.created_at === SENT_AT));
    },
  },
};
