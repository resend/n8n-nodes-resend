import { randomUUID } from 'node:crypto';
import { notFound, oauthError } from '../errors.mjs';
import { isObject, listReply, reply, unknownKey } from './contacts-store.mjs';

/**
 * OAuth: the team's grants, which a case sets up (`setup.oauthGrants`),
 * and the case's own connection (`account.oauth`, engine.mjs), whose
 * tokens an `oAuth2` case's steps hold. The connection is not one of the
 * listed grants. The engine knows a request at `POST /oauth/token` or
 * `POST /oauth/revoke` by the refresh token in its body.
 */

const GRANTS = '/oauth/grants';
const GRANT_KEYS = [
  'id',
  'client_id',
  'client',
  'scopes',
  'resource',
  'created_at',
  'revoked_at',
  'revoked_reason',
];
/** A client that asked for no scope gets both (Resend's OAuth guide). */
const ALL_SCOPES = ['emails:send', 'full_access'];
/** How long an access token lasts, in seconds (the token endpoint docs). */
const ACCESS_TOKEN_SECONDS = 900;

export const setupKeys = ['oauthGrants'];

/**
 * Seeds `setup.oauthGrants`, fields as `GET /oauth/grants` lists them:
 * `client_id` defaults to a new id, `client` to a made-up one, `scopes`
 * to both, `created_at` to the clock's start and `revoked_reason`, for a
 * grant with `revoked_at`, to `revoked_from_api`.
 */
export function seed(account, setup) {
  const list = setup.oauthGrants ?? [];
  if (!Array.isArray(list))
    throw new Error('setup.oauthGrants must be an array');
  const grants = account.store.collection(GRANTS);
  list.forEach((entry, i) => {
    const at = `setup.oauthGrants[${i}]`;
    if (!isObject(entry)) throw new Error(`${at} must be an object`);
    const unknown = unknownKey(entry, GRANT_KEYS);
    if (unknown) throw new Error(`${at}: ${unknown}`);
    const id = entry.id ?? randomUUID();
    if (grants.has(id)) throw new Error(`${at}: the id ${id} is taken`);
    const revokedAt = entry.revoked_at ?? null;
    grants.set(id, {
      id,
      client_id: entry.client_id ?? randomUUID(),
      scopes: [...(entry.scopes ?? ALL_SCOPES)],
      resource: entry.resource ?? null,
      created_at: entry.created_at ?? account.clock.iso(),
      revoked_at: revokedAt,
      revoked_reason:
        entry.revoked_reason ?? (revokedAt ? 'revoked_from_api' : null),
      client: {
        name: entry.client?.name ?? 'OAuth client',
        logo_uri: entry.client?.logo_uri ?? null,
      },
    });
  });
}

/** A time as the grant list writes it: Postgres's text, not ISO. */
const listedTime = (iso) =>
  iso === null ? null : iso.replace('T', ' ').replace('Z', '000+00');

const grantView = (grant) => ({
  id: grant.id,
  client_id: grant.client_id,
  scopes: [...grant.scopes],
  resource: grant.resource,
  created_at: listedTime(grant.created_at),
  revoked_at: listedTime(grant.revoked_at),
  revoked_reason: grant.revoked_reason,
  client: { ...grant.client },
});

/**
 * The client authentication Resend wants of a public client at the token
 * and revoke endpoints: `client_id`, the one the token was issued to.
 * Answers an error response, or undefined.
 */
function clientError(body, found) {
  if (typeof body.client_id !== 'string' || body.client_id === '') {
    return oauthError(400, 'invalid_request', 'client_id is required.');
  }
  if (found && body.client_id !== found.clientId) {
    return oauthError(401, 'invalid_client', 'Client authentication failed.');
  }
  return undefined;
}

export const overrides = {
  /** All the team's grants, revoked ones too, newest first. */
  'GET /oauth/grants'(ctx) {
    const grants = [...ctx.store.collection(GRANTS).values()].sort(
      (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at),
    );
    return listReply(ctx.query, grants, grantView);
  },

  /**
   * Revokes a grant, which stays listed with `revoked_at` set; one that
   * doesn't exist or was revoked already is a 404 (the docs).
   */
  'DELETE /oauth/grants/{oauth_grant_id}'(ctx) {
    const grant = ctx.store.collection(GRANTS).get(ctx.params.oauth_grant_id);
    if (!grant || grant.revoked_at !== null) {
      // unverified: the message.
      return notFound('OAuth grant not found');
    }
    grant.revoked_at = ctx.clock.iso();
    grant.revoked_reason = 'revoked_from_api';
    return reply(200, {
      object: 'oauth_grant',
      id: grant.id,
      revoked_at: grant.revoked_at,
      revoked_reason: grant.revoked_reason,
    });
  },

  /**
   * RFC 7009 revocation, as Disconnect calls it: revoking the connection's
   * refresh token revokes the whole connection, so every one of its tokens
   * stops working (`account.oauth.revokedAt`). Always 200 with an empty
   * body, whatever the token, except for the errors the docs list.
   */
  'POST /oauth/revoke'(ctx) {
    const { body, account } = ctx;
    if (body.token_type_hint === 'access_token') {
      // unverified: the description; the docs give the error code.
      return oauthError(
        400,
        'invalid_request',
        'Access tokens cannot be revoked. Revoke the refresh token instead.',
      );
    }
    const found = ctx.fake.findRefreshToken(body.token);
    const error = clientError(body, found);
    if (error) return error;
    if (found && account.oauth.revokedAt === null) {
      account.oauth.revokedAt = ctx.clock.iso();
    }
    return { status: 200, headers: {}, body: undefined };
  },

  /**
   * The refresh grant, as n8n uses it after a 401: an active connection's
   * refresh token gets its tokens back; a revoked one's gets
   * `invalid_grant`, which n8n answers by asking for the credential to be
   * reconnected. (The engine answers a token never issued.)
   */
  'POST /oauth/token'(ctx) {
    const { body, account } = ctx;
    const found = ctx.fake.findRefreshToken(body.refresh_token);
    const error = clientError(body, found);
    if (error) return error;
    if (body.grant_type !== 'refresh_token' || account.oauth.revokedAt) {
      return oauthError(
        400,
        'invalid_grant',
        'The refresh token is invalid, expired or revoked.',
      );
    }
    // unverified: Resend rotates the refresh token on every use and
    // issues a new access token; the fake hands back the same pair, so a
    // step keeps the one key the fake knows it by.
    return reply(200, {
      access_token: found.accessToken,
      token_type: 'Bearer',
      expires_in: ACCESS_TOKEN_SECONDS,
      refresh_token: body.refresh_token,
      scope: ALL_SCOPES.join(' '),
    });
  },
};
