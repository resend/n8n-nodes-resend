import { any, fromStep, ref } from '../_helpers.mjs';
import { domainStep, onDomain } from './_common.mjs';

// The fake clock starts at 2026-01-15T10:00:00.000Z; a claim lasts 7 days.
const NAME = 'claimed.test';
const PLACEHOLDER = ref('Claim domain', 'domain_id');
const CLAIM = fromStep('Claim domain');
const PLACEHOLDER_ID = fromStep('Claim domain', 'domain_id');

export default {
  name: 'domains: a claim makes a placeholder domain and completes after its check',
  steps: [
    domainStep('Claim domain', 'claim', {
      domainName: NAME,
      additionalOptions: { region: 'eu-west-1' },
    }),
    domainStep('Claim again', 'claim', { domainName: NAME }),
    onDomain('Get placeholder', 'get', PLACEHOLDER),
    domainStep('List domains', 'list'),
    onDomain('Verify claim', 'verifyClaim', PLACEHOLDER),
    onDomain('Get claim while checking', 'getClaim', PLACEHOLDER),
    { name: 'Wait 2 minutes', clock: { advance: '2m' } },
    onDomain('Get completed claim', 'getClaim', PLACEHOLDER),
  ],
  expect: {
    steps: {
      'Claim domain': {
        json: {
          object: 'domain_claim',
          id: any('string'),
          name: NAME,
          status: 'pending',
          domain_id: any('string'),
          region: 'eu-west-1',
          record: {
            type: 'TXT',
            name: NAME,
            value: /^resend-domain-verification=[0-9a-f]{32}$/,
            ttl: 'Auto',
          },
          created_at: '2026-01-15T10:00:00.000Z',
          expires_at: '2026-01-22T10:00:00.000Z',
        },
      },
      // A pending claim for the same name comes back unchanged.
      'Claim again': {
        json: {
          id: CLAIM,
          domain_id: PLACEHOLDER_ID,
          region: 'eu-west-1',
          status: 'pending',
        },
      },
      'Get placeholder': {
        json: {
          id: PLACEHOLDER_ID,
          name: NAME,
          status: 'not_started',
          region: 'eu-west-1',
        },
      },
      'List domains': {
        json: [
          { id: PLACEHOLDER_ID, name: NAME },
          { name: 'example.com', status: 'verified' },
        ],
      },
      'Verify claim': { json: { id: CLAIM, status: 'pending' } },
      'Get claim while checking': { json: { id: CLAIM, status: 'pending' } },
      'Get completed claim': {
        json: { id: CLAIM, domain_id: PLACEHOLDER_ID, status: 'completed' },
      },
    },
    requests: [
      {
        step: 'Claim domain',
        method: 'POST',
        path: '/domains/claim',
        body: { name: NAME, region: 'eu-west-1' },
        count: 1,
      },
      {
        step: 'Verify claim',
        method: 'POST',
        path: '/domains/{domain_id}/claim/verify',
        count: 1,
      },
    ],
  },
};
