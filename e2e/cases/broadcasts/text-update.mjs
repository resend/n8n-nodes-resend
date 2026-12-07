import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { absent, ref } from '../_helpers.mjs';
import { createBroadcast, onBroadcast } from './_common.mjs';

const SEGMENT = '5e900000-0000-4000-8000-000000000001';
const HTML = '<p>Hello &amp; welcome</p>';

export default {
  name: 'broadcasts: an update with empty Text Content sends text "" and the email has no plain text (#218)',
  setup: {
    segments: [{ id: SEGMENT, name: 'Readers' }],
    contacts: [{ email: 'delivered@resend.dev', segments: ['Readers'] }],
  },
  steps: [
    createBroadcast('Create broadcast', SEGMENT, {
      broadcastHtml: HTML,
      broadcastCreateOptions: { name: 'with text', text: 'plain words' },
    }),
    onBroadcast('Clear text', 'update', ref('Create broadcast'), {
      broadcastUpdateFields: { text: '' },
    }),
    onBroadcast('Get cleared', 'get', ref('Create broadcast')),
    onBroadcast('Send cleared', 'send', ref('Create broadcast')),
    createBroadcast('Create without text', SEGMENT, {
      broadcastHtml: HTML,
      broadcastCreateOptions: { name: 'without text' },
    }),
    onBroadcast('Send without text', 'send', ref('Create without text')),
    // Both sends are queued until the clock moves.
    { name: 'Wait a second', clock: { advance: '1s' } },
    onBroadcast('Get sent', 'get', ref('Create without text')),
  ],
  expect: {
    steps: {
      'Get cleared': { json: { text: '', html: HTML } },
      'Get sent': { json: { status: 'sent' } },
    },
    requests: [
      {
        step: 'Clear text',
        method: 'PATCH',
        path: '/broadcasts/{id}',
        // Only the text: nothing else changes.
        body: (body) => isDeepStrictEqual(body, { text: '' }),
        count: 1,
      },
      {
        step: 'Create without text',
        method: 'POST',
        path: '/broadcasts',
        body: { text: absent },
        count: 1,
      },
    ],
    state(account) {
      const textOf = (name) => {
        const broadcast = account.store.find(
          '/broadcasts',
          (b) => b.name === name,
        );
        return account.outbox.find((e) => e.broadcast_id === broadcast.id).text;
      };
      // An empty text opts out of the plain text Resend generates.
      assert.equal(textOf('with text'), null);
      assert.equal(textOf('without text'), 'Hello & welcome');
    },
  },
};
