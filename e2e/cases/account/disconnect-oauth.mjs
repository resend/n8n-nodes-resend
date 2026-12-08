import { E2E_OAUTH_CLIENT_ID as CLIENT } from '../_helpers.mjs';

/**
 * Disconnect revokes the OAuth2 connection, so every token of it stops
 * working: the next step's request gets a 401, n8n tries to refresh its
 * token, the refresh is refused, and n8n asks for the credential to be
 * reconnected.
 */
export default {
  name: 'account: Disconnect revokes the OAuth2 connection; the next step must reconnect',
  credential: 'oAuth2',
  steps: [
    { name: 'Usage', resource: 'account', operation: 'getUsage' },
    { name: 'Disconnect', resource: 'account', operation: 'disconnect' },
    { name: 'Usage after', resource: 'account', operation: 'getUsage' },
  ],
  expect: {
    steps: {
      Usage: { json: { object: 'usage' } },
      Disconnect: { json: { disconnected: true } },
      'Usage after': { error: { message: /needs to be reconnected/ } },
    },
    requests: [
      // The credential signs the node in with its access token.
      {
        step: 'Usage',
        method: 'GET',
        path: '/usage',
        status: 200,
        headers: { authorization: /^Bearer re_…/ },
      },
      {
        step: 'Disconnect',
        method: 'POST',
        path: '/oauth/revoke',
        status: 200,
        // Its refresh token, as Resend's revoke endpoint wants it.
        body: {
          client_id: CLIENT,
          token: /^rt_re_e2e_/,
          token_type_hint: 'refresh_token',
        },
      },
      { step: 'Usage after', method: 'GET', path: '/usage', status: 401 },
      {
        step: 'Usage after',
        method: 'POST',
        path: '/oauth/token',
        status: 400,
        body: {
          grant_type: 'refresh_token',
          client_id: CLIENT,
          refresh_token: /^rt_re_e2e_/,
        },
      },
    ],
  },
};
