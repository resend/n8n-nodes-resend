import { describe, expect, it } from 'vitest';
import { createFake } from '../../e2e/fake/engine.mjs';
import { loadSpec } from '../../e2e/spec/load.mjs';

const { spec } = loadSpec();

const START = Date.parse('2026-01-15T10:00:00.000Z');
const MINUTE = 60 * 1000;
const at = (ms) => new Date(START + ms).toISOString();
/** A time as Resend's grant list writes it (Postgres, not ISO). */
const listed = (ms) => at(ms).replace('T', ' ').replace('Z', '000+00');
const MISSING = '00000000-0000-4000-8000-000000000000';

const CLIENT = '0e2e0000-0000-4000-8000-000000000001';
const OLD = '650e8400-e29b-41d4-a716-446655440001';
const NEW = '650e8400-e29b-41d4-a716-446655440002';

/** Two grants, the second one newer, and the case's own connection. */
function setup(accountSetup = {}) {
  const fake = createFake({ spec });
  const account = fake.createAccount(accountSetup);
  fake.registerKey('re_full_0001', { account, step: 'Key' });
  for (const step of ['One', 'Two']) {
    fake.registerKey(`re_oauth_${step}`, {
      account,
      step,
      kind: 'oauth',
      refreshToken: `rt_re_oauth_${step}`,
      clientId: CLIENT,
    });
  }
  const call = (method, url, body, { token = 're_full_0001', form } = {}) =>
    fake.handle({
      method,
      url,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body === undefined
          ? {}
          : {
              'content-type': form
                ? 'application/x-www-form-urlencoded'
                : 'application/json',
            }),
      },
      body:
        body === undefined
          ? undefined
          : Buffer.from(
              form
                ? new URLSearchParams(
                    Object.entries(body).filter(([, v]) => v !== undefined),
                  ).toString()
                : JSON.stringify(body),
            ),
    });
  /** Disconnect as the node sends it: JSON, with the bearer token too. */
  const revoke = (body, token = 're_oauth_One') =>
    call('POST', '/oauth/revoke', body, { token });
  /** A refresh as n8n's OAuth2 client sends it: a form, no bearer token. */
  const refresh = (body) =>
    call('POST', '/oauth/token', body, { token: null, form: true });
  return { fake, account, call, revoke, refresh };
}

const grants = [
  {
    id: OLD,
    client: { name: 'Resend CLI', logo_uri: 'https://example.com/logo.png' },
    scopes: ['emails:send'],
  },
  { id: NEW, client_id: CLIENT, created_at: at(5 * MINUTE) },
];

const expectOAuthError = (res, status, error) => {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  expect(res.body).toEqual({ error, error_description: expect.any(String) });
};

describe('OAuth grants', () => {
  it('lists the grants a case sets up, newest first, as Resend lists them', async () => {
    const { fake, call } = setup({ oauthGrants: grants });
    const res = await call('GET', '/oauth/grants');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      object: 'list',
      has_more: false,
      data: [
        {
          id: NEW,
          client_id: CLIENT,
          scopes: ['emails:send', 'full_access'],
          resource: null,
          created_at: listed(5 * MINUTE),
          revoked_at: null,
          revoked_reason: null,
          client: { name: 'OAuth client', logo_uri: null },
        },
        {
          id: OLD,
          client_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
          scopes: ['emails:send'],
          resource: null,
          created_at: listed(0),
          revoked_at: null,
          revoked_reason: null,
          client: {
            name: 'Resend CLI',
            logo_uri: 'https://example.com/logo.png',
          },
        },
      ],
    });
    const page = await call('GET', '/oauth/grants?limit=1');
    expect(page.body.data.map((g) => g.id)).toEqual([NEW]);
    expect(page.body.has_more).toBe(true);
    const next = await call('GET', `/oauth/grants?limit=1&after=${NEW}`);
    expect(next.body.data.map((g) => g.id)).toEqual([OLD]);
    expect(fake.records.flatMap((r) => r.violations)).toEqual([]);
  });

  it('lists no grants without setup', async () => {
    const { call } = setup();
    const res = await call('GET', '/oauth/grants');
    expect(res.body).toEqual({ object: 'list', has_more: false, data: [] });
  });

  it('revokes a grant, which stays listed as revoked; again is a 404', async () => {
    const { fake, account, call } = setup({ oauthGrants: grants });
    account.clock.advance(MINUTE);
    const res = await call('DELETE', `/oauth/grants/${OLD}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      object: 'oauth_grant',
      id: OLD,
      revoked_at: at(MINUTE),
      revoked_reason: 'revoked_from_api',
    });
    const list = await call('GET', '/oauth/grants');
    expect(list.body.data.find((g) => g.id === OLD)).toMatchObject({
      revoked_at: listed(MINUTE),
      revoked_reason: 'revoked_from_api',
    });
    expect(list.body.data.find((g) => g.id === NEW).revoked_at).toBeNull();
    for (const id of [OLD, MISSING]) {
      const again = await call('DELETE', `/oauth/grants/${id}`);
      expect(again.status).toBe(404);
      expect(again.body.name).toBe('not_found');
    }
    expect(fake.records.flatMap((r) => r.violations)).toEqual([]);
  });

  it('seeds a revoked grant', async () => {
    const { call } = setup({
      oauthGrants: [{ id: OLD, revoked_at: at(0) }],
    });
    const [grant] = (await call('GET', '/oauth/grants')).body.data;
    expect(grant).toMatchObject({
      revoked_at: listed(0),
      revoked_reason: 'revoked_from_api',
    });
    expect((await call('DELETE', `/oauth/grants/${OLD}`)).status).toBe(404);
  });

  it('rejects a grant setup it cannot read', () => {
    const fake = createFake({ spec });
    expect(() =>
      fake.createAccount({ oauthGrants: [{ id: OLD, colour: 'red' }] }),
    ).toThrow(/oauthGrants\[0\].*colour/);
    expect(() =>
      fake.createAccount({ oauthGrants: [{ id: OLD }, { id: OLD }] }),
    ).toThrow(/oauthGrants\[1\].*id/);
    expect(() => fake.createAccount({ oauthGrants: {} })).toThrow(
      /oauthGrants must be an array/,
    );
  });
});

describe('OAuth revoke (Disconnect)', () => {
  it('revokes the connection: its tokens get 401, API keys keep working', async () => {
    const { fake, account, call, revoke } = setup();
    account.clock.advance(MINUTE);
    const res = await revoke({
      client_id: CLIENT,
      token: 'rt_re_oauth_One',
      token_type_hint: 'refresh_token',
    });
    expect(res.status).toBe(200);
    expect(res.body).toBeUndefined();
    expect(fake.records.at(-1)).toMatchObject({
      step: 'One',
      operationKey: 'POST /oauth/revoke',
      violations: [],
    });
    expect(account.oauth.revokedAt).toBe(at(MINUTE));
    for (const token of ['re_oauth_One', 're_oauth_Two']) {
      const after = await call('GET', '/usage', undefined, { token });
      expect(after.status).toBe(401);
      expect(after.body).toEqual({
        statusCode: 401,
        name: 'validation_error',
        message: 'API key is invalid',
      });
    }
    // Still the account's and its step's, though not in its logs.
    expect(fake.records.at(-1)).toMatchObject({
      accountId: account.id,
      step: 'Two',
      operationKey: 'GET /usage',
      authFailed: true,
    });
    expect((await call('GET', '/usage')).status).toBe(200);
    // Only the API key's request is in the logs.
    const logs = await call('GET', '/logs?limit=100');
    const usage = logs.body.data.filter((l) => l.endpoint === '/usage');
    expect(usage).toHaveLength(1);
  });

  it('answers 200 again for a revoked or unknown token, revoking nothing new', async () => {
    const { account, revoke } = setup();
    const body = { client_id: CLIENT, token: 'rt_re_oauth_One' };
    expect((await revoke(body)).status).toBe(200);
    const revokedAt = account.oauth.revokedAt;
    account.clock.advance(MINUTE);
    // By the token in the body, so the revoked bearer token doesn't matter.
    expect((await revoke(body)).status).toBe(200);
    expect(account.oauth.revokedAt).toBe(revokedAt);
    const other = setup();
    const unknown = await other.revoke({ client_id: CLIENT, token: 'nope' });
    expect(unknown.status).toBe(200);
    expect(other.account.oauth.revokedAt).toBeNull();
  });

  it('reads a form body too', async () => {
    const { account, call } = setup();
    const res = await call(
      'POST',
      '/oauth/revoke',
      { client_id: CLIENT, token: 'rt_re_oauth_Two' },
      { token: null, form: true },
    );
    expect(res.status).toBe(200);
    expect(account.oauth.revokedAt).not.toBeNull();
  });

  it('fails as Resend documents: an access token hint, no client, a wrong client', async () => {
    const { account, revoke } = setup();
    const token = 'rt_re_oauth_One';
    expectOAuthError(
      await revoke({
        client_id: CLIENT,
        token,
        token_type_hint: 'access_token',
      }),
      400,
      'invalid_request',
    );
    expectOAuthError(await revoke({ token }), 400, 'invalid_request');
    expectOAuthError(
      await revoke({ client_id: MISSING, token }),
      401,
      'invalid_client',
    );
    expect(account.oauth.revokedAt).toBeNull();
  });
});

describe('OAuth token refresh', () => {
  it('refreshes an active connection with the same tokens', async () => {
    const { fake, refresh } = setup();
    const res = await refresh({
      grant_type: 'refresh_token',
      refresh_token: 'rt_re_oauth_Two',
      client_id: CLIENT,
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      access_token: 're_oauth_Two',
      token_type: 'Bearer',
      expires_in: 900,
      refresh_token: 'rt_re_oauth_Two',
      scope: 'emails:send full_access',
    });
    expect(fake.records.at(-1)).toMatchObject({ step: 'Two', violations: [] });
  });

  it('refuses a revoked connection, a token never issued and a bad client', async () => {
    const { fake, account, revoke, refresh } = setup();
    const body = {
      grant_type: 'refresh_token',
      refresh_token: 'rt_re_oauth_Two',
      client_id: CLIENT,
    };
    expectOAuthError(
      await refresh({ ...body, refresh_token: 'rt_unknown' }),
      400,
      'invalid_grant',
    );
    // Not the account's: no account knows that token.
    expect(fake.records.at(-1).accountId).toBeNull();
    expectOAuthError(
      await refresh({ ...body, client_id: undefined }),
      400,
      'invalid_request',
    );
    expectOAuthError(
      await refresh({ ...body, client_id: MISSING }),
      401,
      'invalid_client',
    );
    await revoke({ client_id: CLIENT, token: 'rt_re_oauth_One' });
    expectOAuthError(await refresh(body), 400, 'invalid_grant');
    expect(fake.records.at(-1)).toMatchObject({
      accountId: account.id,
      step: 'Two',
    });
  });
});

describe('OAuth keys', () => {
  it('registers a refresh token only with an oauth key and its client', () => {
    const fake = createFake({ spec });
    const account = fake.createAccount({});
    expect(() =>
      fake.registerKey('re_a', { account, refreshToken: 'rt_a' }),
    ).toThrow(/Only an oauth key has a refresh token/);
    expect(() =>
      fake.registerKey('re_b', {
        account,
        kind: 'oauth',
        refreshToken: 'rt_b',
      }),
    ).toThrow(/clientId/);
    fake.registerKey('re_c', {
      account,
      kind: 'oauth',
      refreshToken: 'rt_c',
      clientId: CLIENT,
    });
    expect(() =>
      fake.registerKey('re_d', {
        account,
        kind: 'oauth',
        refreshToken: 'rt_c',
        clientId: CLIENT,
      }),
    ).toThrow(/taken/);
  });
});
