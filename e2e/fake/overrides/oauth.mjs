import { randomUUID } from 'node:crypto';
import { notFound, oauthError } from '../errors.mjs';
import { isObject } from '../util.mjs';
import { listReply, reply, seedTime, unknownKey } from './contacts-store.mjs';

/**
 * OAuth: the team's grants, which a case sets up (`setup.oauthGrants`),
 * and the case's own connection (`account.oauth`, engine.mjs), whose
 * tokens an `oAuth2` case's steps hold. The connection is not one of the
 * listed grants. The engine knows a request at `POST /oauth/token` or
 * `POST /oauth/revoke` by the refresh token in its body. A refresh
 * rotates the step's tokens: the new access token is the same step's.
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
/**
 * How long after its rotation a refresh token can come back without the
 * grant being revoked (the OAuth guide: "unless the rotation happened
 * within the last minute").
 */
const REUSE_GRACE_MS = 60 * 1000;

export const setupKeys = ['oauthGrants'];

/**
 * Seeds `setup.oauthGrants`, fields as `GET /oauth/grants` lists them:
 * `client_id` defaults to a new id, `client` to a made-up one, `scopes`
 * to both, `created_at` to the clock's start and `revoked_reason`, for a
 * grant with `revoked_at`, to `revoked_from_api`. Times are read as
 * `setup.threads` reads them (`seedTime`).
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
    const createdAt =
      entry.created_at === undefined
        ? account.clock.iso()
        : seedTime(entry.created_at, `${at}.created_at`);
    const revokedAt =
      entry.revoked_at === undefined || entry.revoked_at === null
        ? null
        : seedTime(entry.revoked_at, `${at}.revoked_at`);
    // `null` as the list writes an active grant's.
    if (entry.revoked_reason != null && revokedAt === null) {
      throw new Error(`${at}.revoked_reason needs revoked_at`);
    }
    grants.set(id, {
      id,
      client_id: entry.client_id ?? randomUUID(),
      scopes: [...(entry.scopes ?? ALL_SCOPES)],
      resource: entry.resource ?? null,
      created_at: createdAt,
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

/**
 * A time as the grant list writes it: Postgres's text in UTC, not ISO,
 * the fraction of a second without trailing zeros (the docs' example
 * `2026-04-09 00:11:13.110779+00`, the spec's log example
 * `2023-10-06 23:47:56.678+00`).
 */
// unverified: the trimmed zeros, as Postgres prints a timestamptz.
const listedTime = (iso) =>
  iso === null
    ? null
    : iso
        .replace('T', ' ')
        .replace(/(?:\.(\d*?)0*)?Z$/, (_, f) => (f ? `.${f}+00` : '+00'));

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

/** The access token a refresh issues after `token`: `<first>_rot<n>`. */
function rotatedToken(token) {
  const [, first, n] = /^(.*?)(?:_rot(\d+))?$/.exec(token);
  return `${first}_rot${Number(n ?? 0) + 1}`;
}

const invalidGrant = () =>
  oauthError(
    400,
    'invalid_grant',
    'The refresh token is invalid, expired or revoked.',
  );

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
   * body, whatever the token, except for the errors the docs list. A
   * refresh token that has rotated revokes nothing.
   */
  // unverified: what revoking a rotated refresh token does; the docs
  // don't say, and RFC 7009 answers an invalid token 200 and moves on.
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
    if (found && found.rotatedAt === null && !account.oauth.revokedAt) {
      account.oauth.revokedAt = ctx.clock.iso();
    }
    return { status: 200, headers: {}, body: undefined };
  },

  /**
   * The refresh grant, as n8n uses it after a 401. It rotates (the docs):
   * a new access token, the same step's (`rotatedToken`), and a new
   * refresh token. The old access token lasts until it expires, which the
   * fake doesn't model. A refresh token used again after its rotation gets
   * `invalid_grant` and, from a minute after the rotation on, revokes the
   * grant. A revoked grant's token gets `invalid_grant`, which n8n answers
   * by asking for the credential to be reconnected. (The engine answers a
   * token never issued.)
   */
  'POST /oauth/token'(ctx) {
    const { body, account } = ctx;
    const found = ctx.fake.findRefreshToken(body.refresh_token);
    const error = clientError(body, found);
    if (error) return error;
    if (body.grant_type !== 'refresh_token' || account.oauth.revokedAt) {
      return invalidGrant();
    }
    if (found.rotatedAt !== null) {
      if (ctx.clock.now() - found.rotatedAt > REUSE_GRACE_MS) {
        account.oauth.revokedAt = ctx.clock.iso();
      }
      return invalidGrant();
    }
    const accessToken = rotatedToken(found.accessToken);
    const refreshToken = `rt_${accessToken}`;
    ctx.fake.registerKey(accessToken, {
      account,
      step: found.entry.step,
      scope: found.entry.scope,
      kind: 'oauth',
      refreshToken,
      clientId: found.clientId,
    });
    found.rotatedAt = ctx.clock.now();
    return reply(200, {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: ACCESS_TOKEN_SECONDS,
      refresh_token: refreshToken,
      scope: ALL_SCOPES.join(' '),
    });
  },
};
