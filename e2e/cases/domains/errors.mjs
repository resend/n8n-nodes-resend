import { absent, any, fromStep, MISSING_ID, ref } from '../_helpers.mjs';
import { domainStep, onDomain, sendingRecords } from './_common.mjs';

// A name the account doesn't have, so a claim makes a placeholder for it.
const CLAIMED = 'claimed.example.com';
const PLACEHOLDER = ref('Claim domain', 'domain_id');
const CLAIM = fromStep('Claim domain');
const PLACEHOLDER_ID = fromStep('Claim domain', 'domain_id');
const MISSING_DOMAIN = { statusCode: 404, description: /Domain not found/ };

export default {
  name: 'domains: the sender domain, missing ids, local checks and a claim',
  steps: [
    domainStep('List domains', 'list'),
    onDomain(
      'Get sender domain',
      'get',
      "={{ $('List domains').all().find((i) => i.json.name === 'example.com')?.json.id ?? 'sender-domain-not-listed' }}",
    ),
    onDomain('Get missing domain', 'get', MISSING_ID),
    onDomain('Update missing domain', 'update', MISSING_ID, {
      domainUpdateOptions: { openTracking: false },
    }),
    onDomain('Update both disabled', 'update', MISSING_ID, {
      domainUpdateOptions: { sending: 'disabled', receiving: 'disabled' },
    }),
    onDomain('Verify missing domain', 'verify', MISSING_ID),
    onDomain('Enable forge missing domain', 'enableForge', MISSING_ID),
    onDomain('Delete missing domain', 'delete', MISSING_ID),
    domainStep('Create existing domain', 'create', {
      domainName: 'example.com',
    }),
    domainStep('Claim domain', 'claim', { domainName: CLAIMED }),
    onDomain('Get claim', 'getClaim', PLACEHOLDER),
    onDomain('Verify claim', 'verifyClaim', PLACEHOLDER),
    onDomain('Delete claim placeholder', 'delete', PLACEHOLDER),
    onDomain('Get claim after delete', 'getClaim', PLACEHOLDER),
  ],
  expect: {
    steps: {
      // Every account starts with a verified example.com.
      'List domains': {
        json: [{ id: any('string'), name: 'example.com', status: 'verified' }],
      },
      'Get sender domain': {
        json: {
          object: 'domain',
          id: fromStep('List domains'),
          name: 'example.com',
          status: 'verified',
          records: sendingRecords('verified'),
        },
      },
      'Get missing domain': { error: MISSING_DOMAIN },
      'Update missing domain': { error: MISSING_DOMAIN },
      'Update both disabled': {
        error: { message: /cannot both be disabled/ },
      },
      'Verify missing domain': { error: MISSING_DOMAIN },
      'Enable forge missing domain': { error: MISSING_DOMAIN },
      'Delete missing domain': { error: MISSING_DOMAIN },
      'Create existing domain': {
        error: { statusCode: 422, description: /example\.com.*already/ },
      },
      'Claim domain': {
        json: {
          object: 'domain_claim',
          id: any('string'),
          name: CLAIMED,
          status: 'pending',
          domain_id: any('string'),
          record: {
            type: 'TXT',
            name: CLAIMED,
            value: /^resend-domain-verification=/,
          },
        },
      },
      'Get claim': {
        json: { id: CLAIM, domain_id: PLACEHOLDER_ID, status: 'pending' },
      },
      'Verify claim': {
        json: { id: CLAIM, domain_id: PLACEHOLDER_ID, status: 'pending' },
      },
      'Delete claim placeholder': {
        json: { object: 'domain', id: PLACEHOLDER_ID, deleted: true },
      },
      'Get claim after delete': { error: MISSING_DOMAIN },
    },
    requests: [
      {
        step: 'Get missing domain',
        method: 'GET',
        path: `/domains/${MISSING_ID}`,
        count: 1,
      },
      {
        step: 'Update missing domain',
        method: 'PATCH',
        path: `/domains/${MISSING_ID}`,
        body: { open_tracking: false, capabilities: absent },
        count: 1,
      },
      // The node refuses both capabilities off before any request.
      {
        step: 'Update both disabled',
        method: 'PATCH',
        path: '/domains/{domain_id}',
        count: 0,
      },
      {
        step: 'Create existing domain',
        method: 'POST',
        path: '/domains',
        body: { name: 'example.com' },
        count: 1,
      },
      {
        step: 'Claim domain',
        method: 'POST',
        path: '/domains/claim',
        body: { name: CLAIMED },
        count: 1,
      },
      {
        step: 'Verify claim',
        method: 'POST',
        path: '/domains/{domain_id}/claim/verify',
        body: absent,
        count: 1,
      },
    ],
  },
};
