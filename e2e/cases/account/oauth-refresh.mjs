import { E2E_OAUTH_CLIENT_ID as CLIENT } from '../_helpers.mjs';

/**
 * An access token Resend no longer takes (a 401) makes n8n refresh it:
 * Resend rotates the pair, and n8n sends the request again with the new
 * access token, which the fake mints as `<old token>_rot1`.
 */
export default {
  name: 'account: a 401 makes n8n refresh its OAuth2 token and retry with the new one',
  credential: 'oAuth2',
  setup: { faults: [{ match: 'GET /usage', status: 401 }] },
  steps: [{ name: 'Usage', resource: 'account', operation: 'getUsage' }],
  expect: {
    steps: {
      Usage: { json: { object: 'usage' } },
    },
    // One refused request, one refresh, one retry.
    requests: [
      { step: 'Usage', method: 'GET', path: '/usage', status: 401, count: 1 },
      {
        step: 'Usage',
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
      {
        step: 'Usage',
        method: 'GET',
        path: '/usage',
        status: 200,
        count: 1,
        headers: { authorization: 'Bearer re_…rot1' },
      },
    ],
  },
};
