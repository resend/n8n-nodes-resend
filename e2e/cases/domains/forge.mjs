import assert from 'node:assert/strict';
import { any } from '../_helpers.mjs';
import {
  domainEvents,
  onDomain,
  sendFrom,
  sendingRecords,
} from './_common.mjs';

const FORGE = '3a7d9c21-6b8e-4f05-b1d4-92e6c0a8f317';
const INBOUND = 'c2e8f4a6-1d3b-4a97-8f50-7b6d5e4c3a21';
const NAME = 'forge.example.com';
const FORGE_RECORD = {
  record: 'SPF',
  name: 'forge',
  type: 'CNAME',
  value: 'send.forge.rmta.net',
};

export default {
  name: 'domains: Forge is enabled once, verified with the forge scope, and sending goes on',
  setup: {
    domains: [
      { id: FORGE, name: NAME },
      {
        id: INBOUND,
        name: 'inbound.example.com',
        capabilities: { sending: 'disabled', receiving: 'enabled' },
      },
    ],
  },
  steps: [
    onDomain('Verify forge before enabling', 'verify', FORGE, {
      additionalOptions: { scope: ['forge'] },
    }),
    onDomain('Enable forge', 'enableForge', FORGE, {
      additionalOptions: { custom_return_path: 'Forge' },
    }),
    onDomain('Enable forge again', 'enableForge', FORGE, {
      additionalOptions: { custom_return_path: 'other' },
    }),
    sendFrom('Send while forge verifies', NAME),
    onDomain('Verify forge', 'verify', FORGE, {
      additionalOptions: { scope: ['forge'] },
    }),
    { name: 'Wait 2 minutes', clock: { advance: '2m' } },
    onDomain('Get domain', 'get', FORGE),
    onDomain('Enable forge on receive-only', 'enableForge', INBOUND),
  ],
  expect: {
    steps: {
      'Verify forge before enabling': {
        error: { statusCode: 422, message: /Forge Not Enabled/ },
      },
      // The return path is stored lowercased; the domain keeps sending.
      'Enable forge': {
        json: {
          id: FORGE,
          status: 'partially_verified',
          records: [
            ...sendingRecords('verified'),
            { ...FORGE_RECORD, status: 'pending' },
          ],
        },
      },
      // Forge is set once: a second call answers the current state.
      'Enable forge again': {
        json: {
          id: FORGE,
          status: 'partially_verified',
          records: [
            ...sendingRecords('verified'),
            { ...FORGE_RECORD, status: 'pending' },
          ],
        },
      },
      'Send while forge verifies': { json: { id: any('string') } },
      'Verify forge': { json: { object: 'domain', id: FORGE } },
      'Get domain': {
        json: {
          status: 'verified',
          records: [
            ...sendingRecords('verified'),
            { ...FORGE_RECORD, status: 'verified' },
          ],
        },
      },
      'Enable forge on receive-only': {
        error: { statusCode: 422, message: /Forge Unavailable/ },
      },
    },
    requests: [
      {
        step: 'Enable forge',
        method: 'POST',
        path: '/domains/{domain_id}/forge',
        body: { custom_return_path: 'Forge' },
        count: 1,
      },
      {
        step: 'Verify forge',
        method: 'POST',
        path: '/domains/{domain_id}/verify',
        body: { scope: ['forge'] },
        count: 1,
      },
    ],
    state(account) {
      assert.deepEqual(domainEvents(account, NAME), [
        ['domain.updated', 'partially_verified', '2026-01-15T10:00:00.000Z'],
        ['domain.updated', 'verified', '2026-01-15T10:01:00.000Z'],
      ]);
    },
  },
};
