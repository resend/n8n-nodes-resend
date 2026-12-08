import { E2E_OAUTH_CLIENT_ID as CLIENT } from '../_helpers.mjs';

/**
 * Once the OAuth connection is revoked (Disconnect, or the grant revoked
 * in Resend's dashboard), the credential test fails: Resend refuses the
 * token, refuses n8n's refresh with `invalid_grant`, and n8n says the
 * credential must be reconnected.
 */
export default {
  name: 'account: the OAuth2 credential test fails once the connection is revoked',
  kind: 'server',
  async run(t) {
    const credential = await t.credential('resendOAuth2Api');
    t.check(
      await t.testCredential(credential),
      { status: 'OK', message: 'Connection successful!' },
      'the test while connected',
    );
    // What POST /oauth/revoke with the connection's refresh token does.
    t.account.oauth.revokedAt = t.account.clock.iso();
    t.check(
      await t.testCredential(credential),
      { status: 'Error', message: /needs to be reconnected/ },
      'the test once revoked',
    );
  },
  expect: {
    requests: [
      { method: 'GET', path: '/domains', status: 200, count: 1 },
      { method: 'GET', path: '/domains', status: 401, count: 1 },
      {
        method: 'POST',
        path: '/oauth/token',
        status: 400,
        count: 1,
        body: { grant_type: 'refresh_token', client_id: CLIENT },
      },
    ],
  },
};
