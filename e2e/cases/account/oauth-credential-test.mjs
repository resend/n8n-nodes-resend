import { E2E_OAUTH_CLIENT_ID as CLIENT } from '../_helpers.mjs';

/**
 * n8n tests a Resend OAuth2 credential (the editor's Test, and the setup
 * panel's background test) with the credential's own request: it lists
 * domains with the connection's access token. A token Resend no longer
 * takes (a 401) makes n8n refresh it, keep the new one and send the test
 * again, so an expired token still tests OK; the next test signs in with
 * the stored new token straight away.
 */
export default {
  name: 'account: n8n tests the OAuth2 credential, refreshing an expired token',
  kind: 'server',
  faults: [{ match: 'GET /domains', status: 401 }],
  async run(t) {
    const credential = await t.credential('resendOAuth2Api');
    const ok = { status: 'OK', message: 'Connection successful!' };
    t.check(await t.testCredential(credential), ok, 'the first test');
    t.check(await t.testCredential(credential), ok, 'the second test');
  },
  expect: {
    requests: [
      // The first test: refused, refreshed, sent again with the new token.
      {
        method: 'GET',
        path: '/domains',
        status: 401,
        count: 1,
        headers: { authorization: /^Bearer re_…/ },
      },
      {
        method: 'POST',
        path: '/oauth/token',
        status: 200,
        count: 1,
        body: {
          grant_type: 'refresh_token',
          client_id: CLIENT,
          refresh_token: /^rt_re_e2e_/,
        },
      },
      // The retry, then the second test, both with the refreshed token.
      {
        method: 'GET',
        path: '/domains',
        status: 200,
        count: 2,
        headers: {
          authorization: 'Bearer re_…rot1',
          'user-agent': 'n8n-nodes-resend',
        },
      },
    ],
  },
};
