import assert from 'node:assert/strict';
import { any, fromStep, ref } from '../_helpers.mjs';
import {
  domainEvents,
  domainStep,
  onDomain,
  sendFrom,
  sendingRecords,
} from './_common.mjs';

// The fake clock starts at 2026-01-15T10:00:00.000Z and a check takes 60 s.
const NAME = 'verify.example.com';
const id = ref('Create domain');
const CREATED = fromStep('Create domain');
const NOT_VERIFIED = {
  statusCode: 403,
  description: /verify\.example\.com domain is not verified/,
};

export default {
  name: 'domains: create, verify, clock +2m, and the domain is verified and sends',
  steps: [
    domainStep('Create domain', 'create', { domainName: NAME }),
    sendFrom('Send before verifying', NAME),
    onDomain('Verify domain', 'verify', id),
    onDomain('Get while checking', 'get', id),
    sendFrom('Send while checking', NAME),
    { name: 'Wait 2 minutes', clock: { advance: '2m' } },
    onDomain('Get after 2 minutes', 'get', id),
    sendFrom('Send once verified', NAME),
  ],
  expect: {
    steps: {
      'Create domain': { json: { name: NAME, status: 'not_started' } },
      'Send before verifying': { error: NOT_VERIFIED },
      'Verify domain': { json: { object: 'domain', id: CREATED } },
      'Get while checking': {
        json: {
          id: CREATED,
          status: 'pending',
          records: sendingRecords('pending'),
        },
      },
      'Send while checking': { error: NOT_VERIFIED },
      'Get after 2 minutes': {
        json: {
          id: CREATED,
          status: 'verified',
          records: sendingRecords('verified'),
        },
      },
      'Send once verified': { json: { id: any('string') } },
    },
    requests: [
      {
        step: 'Verify domain',
        method: 'POST',
        path: '/domains/{domain_id}/verify',
        count: 1,
      },
    ],
    state(account) {
      assert.deepEqual(
        account.outbox.map((e) => e.subject),
        ['Send once verified'],
      );
      assert.deepEqual(domainEvents(account, NAME), [
        ['domain.created', 'not_started', '2026-01-15T10:00:00.000Z'],
        ['domain.updated', 'pending', '2026-01-15T10:00:00.000Z'],
        ['domain.updated', 'verified', '2026-01-15T10:01:00.000Z'],
      ]);
    },
  },
};
