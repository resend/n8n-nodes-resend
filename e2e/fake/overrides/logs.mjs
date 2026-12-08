import { notFound } from '../errors.mjs';
import { isObject } from '../util.mjs';
import { listReply, reply } from './contacts-store.mjs';

/**
 * The logs area: every request the fake answered for the account, from
 * `fake.records`, newest first. A request shows once answered, so a list
 * never shows itself. Requests that failed authentication (`authFailed`,
 * such as one with a revoked OAuth token) and `/__fake/*` requests, which
 * are never recorded, are not logged.
 */

/** The account's answered requests, oldest first. */
// unverified: that a request is logged once answered, so a `GET /logs` is
// not in its own answer (Resend may log a request before answering it).
// unverified: that a request refused for its credentials (`authFailed`)
// is not logged; the logs docs don't say either way.
const logsOf = (ctx) =>
  ctx.fake.records.filter(
    (record) =>
      record.accountId === ctx.account.id &&
      record.status !== undefined &&
      !record.authFailed,
  );

const summary = (record) => ({
  id: record.logId,
  created_at: record.at,
  endpoint: record.path,
  method: record.method,
  response_status: record.status,
  user_agent: record.headers['user-agent'] ?? null,
});

// unverified: how Resend logs a body that is not a JSON object (a batch's
// array, a form) — the spec allows only an object or null.
const objectOrNull = (body) => (isObject(body) ? body : null);

export const overrides = {
  'GET /logs'(ctx) {
    return listReply(ctx.query, logsOf(ctx).map(summary));
  },

  'GET /logs/{log_id}'(ctx) {
    const record = logsOf(ctx).find((r) => r.logId === ctx.params.log_id);
    if (!record) return notFound('Log not found');
    return reply(200, {
      object: 'log',
      ...summary(record),
      request_body: objectOrNull(record.body),
      response_body: objectOrNull(record.response),
    });
  },
};
