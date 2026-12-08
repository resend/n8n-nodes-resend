/**
 * Shared parts of the broadcast cases. Files starting with `_` are not cases.
 */
import { rl, step } from '../_helpers.mjs';

/** A sender on `example.com`, the domain a fake account has verified. */
export const FROM = 'n8n e2e <me@example.com>';

/**
 * A Broadcast step running `operation` with `params`;
 * `extra` adds step keys.
 */
export const broadcastStep = (name, operation, params = {}, extra = {}) =>
  step(name, 'broadcasts', operation, params, extra);

/** A Broadcast step on the broadcast `id` (a value or an expression). */
export const onBroadcast = (name, operation, id, params = {}, extra = {}) =>
  broadcastStep(name, operation, { broadcastId: rl(id), ...params }, extra);

/**
 * A Broadcast Create step from `FROM` to the segment `segment` (a value or
 * an expression); `params` adds or overrides node parameters.
 */
export const createBroadcast = (name, segment, params = {}, extra = {}) =>
  broadcastStep(
    name,
    'create',
    {
      segmentId: rl(segment),
      broadcastFrom: FROM,
      broadcastSubject: name,
      broadcastHtml: `<p>${name}</p>`,
      ...params,
    },
    extra,
  );

/** A List Recipients step of `type` (5 at most) on the broadcast `id`. */
export const listRecipients = (name, id, type, params = {}, extra = {}) =>
  broadcastStep(
    name,
    'listRecipients',
    {
      broadcastIdRecipients: rl(id),
      recipientType: type,
      returnAll: false,
      limit: 5,
      ...params,
    },
    extra,
  );

/** A List Clicked Links step (5 at most) on the broadcast `id`. */
export const listClickedLinks = (name, id, params = {}, extra = {}) =>
  broadcastStep(
    name,
    'listClickedLinks',
    {
      broadcastIdClickedLinks: rl(id),
      returnAll: false,
      limit: 5,
      ...params,
    },
    extra,
  );

/**
 * The account's emails from broadcast `broadcastId`, in send order, as
 * `[to, subject, last_event]`.
 */
export const broadcastEmails = (account, broadcastId) =>
  account.outbox
    .filter((email) => email.broadcast_id === broadcastId)
    .map((email) => [email.to[0], email.subject, email.last_event]);
