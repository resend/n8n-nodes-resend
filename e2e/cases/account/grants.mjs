import { any } from '../_helpers.mjs';

const ACTIVE = '650e8400-e29b-41d4-a716-446655440001';
const REVOKED = '650e8400-e29b-41d4-a716-446655440002';
const CLIENT = '430eed87-632a-4ea6-90db-0aace67ec228';
const revoke = (name) => ({
  name,
  resource: 'account',
  operation: 'revokeGrant',
  params: { oauthGrantId: ACTIVE },
});

export default {
  name: 'account: list OAuth grants, revoke one, which stays listed revoked',
  setup: {
    oauthGrants: [
      {
        id: REVOKED,
        client: { name: 'Old script' },
        scopes: ['emails:send'],
        created_at: '2026-01-01T00:00:00.000Z',
        revoked_at: '2026-01-02T00:00:00.000Z',
      },
      {
        id: ACTIVE,
        client_id: CLIENT,
        client: {
          name: 'Resend CLI',
          logo_uri: 'https://example.com/logo.png',
        },
      },
    ],
  },
  steps: [
    {
      name: 'List grants',
      resource: 'account',
      operation: 'listGrants',
      params: { returnAll: true },
    },
    {
      name: 'List grants limit 1',
      resource: 'account',
      operation: 'listGrants',
      params: { returnAll: false, limit: 1 },
    },
    revoke('Revoke grant'),
    {
      name: 'List after revoke',
      resource: 'account',
      operation: 'listGrants',
      params: { returnAll: true },
    },
    revoke('Revoke grant again'),
  ],
  expect: {
    steps: {
      // Newest first, revoked ones too, times as Resend's list writes them
      // (Postgres's text: no trailing zeros in the fraction of a second).
      'List grants': {
        json: [
          {
            id: ACTIVE,
            client_id: CLIENT,
            scopes: ['emails:send', 'full_access'],
            created_at: '2026-01-15 10:00:00+00',
            revoked_at: null,
            revoked_reason: null,
            client: { name: 'Resend CLI' },
          },
          {
            id: REVOKED,
            client_id: any('string'),
            scopes: ['emails:send'],
            revoked_at: '2026-01-02 00:00:00+00',
            revoked_reason: 'revoked_from_api',
          },
        ],
      },
      'List grants limit 1': { items: 1, json: { id: ACTIVE } },
      'Revoke grant': {
        json: {
          object: 'oauth_grant',
          id: ACTIVE,
          revoked_at: '2026-01-15T10:00:00.000Z',
          revoked_reason: 'revoked_from_api',
        },
      },
      'List after revoke': {
        json: [
          { id: ACTIVE, revoked_at: '2026-01-15 10:00:00+00' },
          { id: REVOKED },
        ],
      },
      // A grant revoked already is a 404 (the docs).
      'Revoke grant again': { error: { statusCode: 404 } },
    },
    requests: [
      {
        step: 'Revoke grant',
        method: 'DELETE',
        path: `/oauth/grants/${ACTIVE}`,
        count: 1,
      },
    ],
  },
};
