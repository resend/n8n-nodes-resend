import assert from 'node:assert/strict';
import {
  domainEvents,
  onDomain,
  sendFrom,
  sendingRecords,
} from './_common.mjs';

// A domain whose DNS records were never added: its check ends failed.
const ID = '5d0f2a8e-3c41-4b7a-9e62-1f8d7c9b0a43';
const NAME = 'nodns.example.com';

export default {
  name: 'domains: a setup domain with dnsOk: false ends failed after verify and clock +2m',
  setup: {
    domains: [{ id: ID, name: NAME, status: 'not_started', dnsOk: false }],
  },
  steps: [
    onDomain('Get domain', 'get', ID),
    onDomain('Verify domain', 'verify', ID),
    onDomain('Get while checking', 'get', ID),
    { name: 'Wait 2 minutes', clock: { advance: '2m' } },
    onDomain('Get after 2 minutes', 'get', ID),
    sendFrom('Send from failed domain', NAME),
  ],
  expect: {
    steps: {
      'Get domain': {
        json: {
          id: ID,
          name: NAME,
          status: 'not_started',
          records: sendingRecords('not_started'),
        },
      },
      'Verify domain': { json: { object: 'domain', id: ID } },
      'Get while checking': {
        json: { status: 'pending', records: sendingRecords('pending') },
      },
      'Get after 2 minutes': {
        json: { status: 'failed', records: sendingRecords('failed') },
      },
      'Send from failed domain': {
        error: {
          statusCode: 403,
          description: /nodns\.example\.com domain is not verified/,
        },
      },
    },
    state(account) {
      assert.deepEqual(domainEvents(account, NAME), [
        ['domain.updated', 'pending', '2026-01-15T10:00:00.000Z'],
        ['domain.updated', 'failed', '2026-01-15T10:01:00.000Z'],
      ]);
      assert.equal(account.outbox.length, 0);
    },
  },
};
