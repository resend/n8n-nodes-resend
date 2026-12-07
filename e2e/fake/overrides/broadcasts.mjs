import { notFound, validationError } from '../errors.mjs';
import {
  applyBroadcastFields,
  BOUNCE_TYPES,
  BROADCASTS,
  broadcastListView,
  broadcastView,
  cancelQueued,
  checkBroadcastFields,
  clickedLinkView,
  cursorList,
  EDITABLE,
  newBroadcast,
  prepareSend,
  RECIPIENT_TYPES,
  recipientRows,
  recipientView,
  settleBroadcasts,
  startSend,
  unschedule,
} from './broadcasts-store.mjs';
import {
  isObject,
  listReply,
  reply,
  SEGMENTS,
  TOPICS,
} from './contacts-store.mjs';
import {
  isVerifiedSender,
  parseAddress,
  parseScheduledAt,
  recipients,
  senderError,
} from './outbox.mjs';

/**
 * The broadcasts area: drafts, sending now (queued until the clock moves)
 * or at a time (to the segment's subscribed contacts, as emails in the
 * outbox), canceling a queued send or a schedule, duplicating, and the
 * recipients and clicked links of a send. It also seeds
 * `setup.broadcasts`. The model is in broadcasts-store.mjs.
 */

const broadcastMissing = () => notFound('Broadcast not found');

/** The broadcast a path's `id` names, or a 404. */
function broadcastAt(ctx) {
  const broadcast = ctx.store.collection(BROADCASTS).get(ctx.params.id);
  return broadcast ? { broadcast } : { error: broadcastMissing() };
}

// unverified: Resend's status (422) and wording when a broadcast's status
// doesn't allow an action.
const statusError = (broadcast, action, allowed) =>
  validationError(
    `The broadcast is ${broadcast.status}, so it cannot be ${action}. Only ${allowed} broadcasts can be ${action}.`,
  );

const answer = (broadcast) =>
  reply(200, { id: broadcast.id, object: 'broadcast' });

const handlers = {
  'POST /broadcasts'(ctx) {
    const body = ctx.body;
    const error = checkBroadcastFields(ctx.store, body);
    if (error) return error;
    // The spec: `scheduled_at` "can only be used if `send` is true".
    if (body.scheduled_at !== undefined && body.send !== true) {
      return validationError(
        'The `scheduled_at` field can only be used when `send` is true.',
      );
    }
    let at;
    if (body.send === true) {
      // unverified: a create that can't send stores nothing.
      const prepared = prepareSend(ctx, body.from, body.scheduled_at);
      if (prepared.error) return prepared.error;
      at = prepared.at;
    }
    const broadcast = newBroadcast(ctx.clock.iso());
    applyBroadcastFields(broadcast, body);
    ctx.store.collection(BROADCASTS).set(broadcast.id, broadcast);
    if (body.send === true) startSend(ctx, broadcast, at);
    return reply(201, { id: broadcast.id, object: 'broadcast' });
  },

  'GET /broadcasts'(ctx) {
    const broadcasts = [...ctx.store.collection(BROADCASTS).values()];
    return listReply(ctx.query, broadcasts, broadcastListView);
  },

  'GET /broadcasts/{id}'(ctx) {
    const { broadcast, error } = broadcastAt(ctx);
    return error ?? reply(200, broadcastView(broadcast));
  },

  'PATCH /broadcasts/{id}'(ctx) {
    const { broadcast, error } = broadcastAt(ctx);
    if (error) return error;
    const body = ctx.body ?? {};
    // Resend's docs: a draft or scheduled broadcast can be edited; once
    // sent, only its name can be updated.
    // unverified: a canceled one is treated like a sent one.
    if (
      !EDITABLE.includes(broadcast.status) &&
      Object.keys(body).some((key) => key !== 'name')
    ) {
      return validationError(
        `The broadcast is ${broadcast.status}, so only its name can be updated.`,
      );
    }
    const bad = checkBroadcastFields(ctx.store, body);
    if (bad) return bad;
    // The sender of a scheduled broadcast is checked as a send checks it,
    // or it would go out from a domain that isn't verified (a draft's is
    // checked when it is sent).
    // unverified: that Resend refuses it here, with send's 403.
    if (broadcast.status === 'scheduled' && body.from !== undefined) {
      const sender = senderError(ctx.account, body.from);
      if (sender) return sender;
    }
    applyBroadcastFields(broadcast, body);
    return answer(broadcast);
  },

  'DELETE /broadcasts/{id}'(ctx) {
    const { broadcast, error } = broadcastAt(ctx);
    if (error) return error;
    // Resend's docs: "Only draft (including scheduled) Broadcasts can be
    // deleted."
    if (!EDITABLE.includes(broadcast.status)) {
      return statusError(broadcast, 'deleted', 'draft or scheduled');
    }
    ctx.store.collection(BROADCASTS).delete(broadcast.id);
    return reply(200, { object: 'broadcast', id: broadcast.id, deleted: true });
  },

  'POST /broadcasts/{id}/send'(ctx) {
    const { broadcast, error } = broadcastAt(ctx);
    if (error) return error;
    // unverified: a scheduled broadcast can't be sent again to move it
    // (cancel it first), and a canceled one "cannot be sent again".
    if (broadcast.status !== 'draft') {
      return statusError(broadcast, 'sent', 'draft');
    }
    const prepared = prepareSend(ctx, broadcast.from, ctx.body?.scheduled_at);
    if (prepared.error) return prepared.error;
    startSend(ctx, broadcast, prepared.at);
    return reply(200, { id: broadcast.id });
  },

  'POST /broadcasts/{id}/cancel'(ctx) {
    const { broadcast, error } = broadcastAt(ctx);
    if (error) return error;
    // The spec: it "Cancels a broadcast that is queued or scheduled.
    // Canceling a queued broadcast stops it mid-send; emails already sent
    // are not affected, but no further emails will go out." Every override
    // first sends what is due, so a queued broadcast still here has sent
    // nothing: it ends `canceled`. Resend's docs: a canceled scheduled
    // broadcast is a draft again.
    if (broadcast.status === 'queued') {
      cancelQueued(broadcast);
    } else if (broadcast.status === 'scheduled') {
      unschedule(broadcast);
    } else {
      return statusError(broadcast, 'canceled', 'queued or scheduled');
    }
    return answer(broadcast);
  },

  'POST /broadcasts/{id}/duplicate'(ctx) {
    const { broadcast, error } = broadcastAt(ctx);
    if (error) return error;
    // The spec: a new draft with the same segment, topic, sender, subject,
    // reply-to, preview text and content, named after the source with
    // " (copy)", cut to 70 characters.
    const copy = newBroadcast(ctx.clock.iso());
    for (const key of [
      'segment_id',
      'topic_id',
      'from',
      'subject',
      'preview_text',
      'html',
      'text',
    ]) {
      copy[key] = broadcast[key];
    }
    copy.reply_to = broadcast.reply_to && [...broadcast.reply_to];
    copy.name =
      broadcast.name === null ? null : `${broadcast.name} (copy)`.slice(0, 70);
    ctx.store.collection(BROADCASTS).set(copy.id, copy);
    return reply(201, { id: copy.id, object: 'broadcast' });
  },

  'GET /broadcasts/{id}/recipients'(ctx) {
    const { broadcast, error } = broadcastAt(ctx);
    if (error) return error;
    const { type, email, bounce_type } = ctx.query;
    // The spec: `bounce_type` is "Only valid when type is bounced".
    if (bounce_type !== undefined && type !== 'bounced') {
      return validationError(
        'The `bounce_type` filter is only valid when `type` is `bounced`.',
      );
    }
    const rows = recipientRows(ctx.account, broadcast, {
      type,
      email,
      bounce_type,
    });
    return cursorList(ctx.query, rows, (row) => recipientView(type, row));
  },

  'GET /broadcasts/{id}/clicked-links'(ctx) {
    const { broadcast, error } = broadcastAt(ctx);
    if (error) return error;
    // unverified: the order (as seeded).
    return cursorList(ctx.query, broadcast.clickedLinks, clickedLinkView);
  },
};

/** Every override first sends the queued and scheduled broadcasts due. */
export const overrides = Object.fromEntries(
  Object.entries(handlers).map(([key, handler]) => [
    key,
    (ctx) => {
      settleBroadcasts(ctx.account, ctx);
      return handler(ctx);
    },
  ]),
);

// ---------- setup ----------

/** The `setup` keys `seed` handles (see `Setup` in store.mjs). */
export const setupKeys = ['broadcasts'];

const ENTRY_KEYS = [
  'id',
  'name',
  'segment',
  'topic',
  'from',
  'subject',
  'reply_to',
  'preview_text',
  'html',
  'text',
  'status',
  'scheduled_at',
  'sent_at',
  'recipients',
  'clicked_links',
];
const SEED_STATUSES = ['draft', 'scheduled', 'sent', 'canceled'];
const ROW_KEYS = [
  'type',
  'email',
  'contact_id',
  'count',
  'bounce_type',
  'clicked_links',
];
const LINK_KEYS = ['url', 'clicks', 'unique_clicks'];

const isCount = (value) => Number.isInteger(value) && value >= 0;

/** The first key of `entry` not in `keys`, as a complaint. */
function unknownKey(entry, keys) {
  const key = Object.keys(entry).find((k) => !keys.includes(k));
  return key === undefined
    ? undefined
    : `unknown key "${key}" (known: ${keys.join(', ')})`;
}

/** The item at `path` with id or name `ref`. */
const byIdOrName = (store, path, ref) =>
  store.collection(path).get(ref) ??
  [...store.collection(path).values()].find((item) => item.name === ref);

/** `{ url, clicks }` checked, as `{ link }` or `{ error }`. */
function seededLink(link, where, { unique } = {}) {
  if (!isObject(link)) return { error: `${where}: not an object` };
  const bad = unknownKey(link, unique ? LINK_KEYS : ['url', 'clicks']);
  if (bad) return { error: `${where}: ${bad}` };
  if (typeof link.url !== 'string' || link.url === '') {
    return { error: `${where}: needs a url` };
  }
  if (!isCount(link.clicks)) {
    return { error: `${where}: clicks must be a whole number` };
  }
  if (unique && link.unique_clicks !== undefined) {
    if (!isCount(link.unique_clicks)) {
      return { error: `${where}: unique_clicks must be a whole number` };
    }
  }
  const out = { url: link.url, clicks: link.clicks };
  if (unique) out.unique_clicks = link.unique_clicks ?? link.clicks;
  return { link: out };
}

/** A seeded recipient row checked, as `{ row }` or `{ error }`. */
function seededRow(row, where) {
  if (!isObject(row)) return { error: `${where}: not an object` };
  const bad = unknownKey(row, ROW_KEYS);
  if (bad) return { error: `${where}: ${bad}` };
  if (!RECIPIENT_TYPES.includes(row.type)) {
    return {
      error: `${where}: type must be one of ${RECIPIENT_TYPES.join(', ')}`,
    };
  }
  if (typeof row.email !== 'string' || row.email === '') {
    return { error: `${where}: needs an email` };
  }
  if (
    row.contact_id !== undefined &&
    row.contact_id !== null &&
    typeof row.contact_id !== 'string'
  ) {
    return { error: `${where}: contact_id must be a string or null` };
  }
  if (row.count !== undefined && !(isCount(row.count) && row.count > 0)) {
    return { error: `${where}: count must be a positive whole number` };
  }
  if (
    row.bounce_type !== undefined &&
    !BOUNCE_TYPES.includes(row.bounce_type)
  ) {
    return {
      error: `${where}: bounce_type must be one of ${BOUNCE_TYPES.join(', ')}`,
    };
  }
  const links = [];
  if (row.clicked_links !== undefined) {
    if (!Array.isArray(row.clicked_links)) {
      return { error: `${where}: clicked_links must be an array` };
    }
    for (const [k, link] of row.clicked_links.entries()) {
      const checked = seededLink(link, `${where}.clicked_links[${k}]`);
      if (checked.error) return checked;
      links.push(checked.link);
    }
  }
  return {
    row: {
      type: row.type,
      email: row.email,
      contact_id: row.contact_id,
      count: row.count ?? 1,
      bounce_type: row.bounce_type ?? 'permanent',
      clicked_links: links,
    },
  };
}

/** `entry`'s lists checked, as `{ rows, links }` or `{ error }`. */
function seededActivity(entry) {
  const rows = [];
  const links = [];
  for (const [field, list, add] of [
    ['recipients', entry.recipients, (item, where) => seededRow(item, where)],
    [
      'clicked_links',
      entry.clicked_links,
      (item, where) => seededLink(item, where, { unique: true }),
    ],
  ]) {
    if (list === undefined) continue;
    if (!Array.isArray(list)) return { error: `${field} must be an array` };
    for (const [j, item] of list.entries()) {
      const checked = add(item, `${field}[${j}]`);
      if (checked.error) return checked;
      if (checked.row) rows.push(checked.row);
      else links.push(checked.link);
    }
  }
  return { rows, links };
}

/**
 * Adds one `setup.broadcasts` entry to the account; answers why not, if it
 * breaks a rule.
 */
function addSeeded(account, entry) {
  const { store, clock } = account;
  if (!isObject(entry)) return 'not an object';
  const unknown = unknownKey(entry, ENTRY_KEYS);
  if (unknown) return unknown;
  if (entry.id !== undefined && store.collection(BROADCASTS).has(entry.id)) {
    return `the id ${entry.id} is used twice`;
  }
  if (entry.name !== undefined && typeof entry.name !== 'string') {
    return 'name must be a string';
  }
  if (!parseAddress(entry.from)) return 'needs a from address';
  if (typeof entry.subject !== 'string' || entry.subject === '') {
    return 'needs a subject';
  }
  if (recipients(entry.reply_to).some((address) => !parseAddress(address))) {
    return 'reply_to must be email addresses';
  }
  const segment =
    entry.segment === undefined
      ? undefined
      : byIdOrName(store, SEGMENTS, entry.segment);
  if (entry.segment !== undefined && !segment) {
    return `no segment with the id or name "${entry.segment}"`;
  }
  const topic =
    entry.topic === undefined
      ? undefined
      : byIdOrName(store, TOPICS, entry.topic);
  if (entry.topic !== undefined && !topic) {
    return `no topic with the id or name "${entry.topic}"`;
  }
  const status = entry.status ?? 'draft';
  if (!SEED_STATUSES.includes(status)) {
    return `status must be one of ${SEED_STATUSES.join(', ')}`;
  }
  let scheduledAt = null;
  if (status === 'scheduled') {
    if (entry.scheduled_at === undefined) {
      return 'a scheduled broadcast needs scheduled_at';
    }
    const when = parseScheduledAt(entry.scheduled_at, clock.now(), {
      maxDays: Number.POSITIVE_INFINITY,
    });
    if (when.error) return `scheduled_at: ${when.error}`;
    scheduledAt = when.at;
    // As a send checks it (the domains area seeded first).
    if (!isVerifiedSender(account, entry.from)) {
      return `can't be scheduled from "${entry.from}": its domain is not verified`;
    }
  } else if (entry.scheduled_at !== undefined) {
    return 'scheduled_at is only for a scheduled broadcast';
  }
  let sentAt = null;
  if (status === 'sent') {
    sentAt = clock.iso();
    if (entry.sent_at !== undefined) {
      const ms = Date.parse(entry.sent_at);
      if (Number.isNaN(ms)) return 'sent_at must be a date';
      sentAt = new Date(ms).toISOString();
    }
  } else if (entry.sent_at !== undefined) {
    return 'sent_at is only for a sent broadcast';
  }
  const settled = status === 'sent' || status === 'canceled';
  for (const field of ['recipients', 'clicked_links']) {
    if (!settled && entry[field] !== undefined) {
      return `${field} are only for a sent or canceled broadcast`;
    }
  }
  const activity = seededActivity(entry);
  if (activity.error) return activity.error;

  const broadcast = newBroadcast(clock.iso(), entry.id);
  applyBroadcastFields(broadcast, {
    name: entry.name,
    segment_id: segment?.id,
    topic_id: topic?.id,
    from: entry.from,
    subject: entry.subject,
    reply_to: entry.reply_to,
    preview_text: entry.preview_text,
    html: entry.html,
    text: entry.text,
  });
  Object.assign(broadcast, {
    status,
    scheduled_at: scheduledAt,
    sent_at: sentAt,
    deliverAt: scheduledAt,
    seededRecipients: activity.rows,
    clickedLinks: activity.links,
  });
  store.collection(BROADCASTS).set(broadcast.id, broadcast);
  return undefined;
}

/**
 * Seeds `setup.broadcasts` (see `Setup` in store.mjs) into a new account,
 * after the contacts area seeded the segments and topics they name. Throws,
 * naming the entry, when one breaks a rule.
 */
export function seed(account, setup) {
  const list = setup.broadcasts;
  if (list === undefined) return;
  if (!Array.isArray(list))
    throw new Error('setup.broadcasts must be an array');
  list.forEach((entry, i) => {
    const why = addSeeded(account, entry);
    if (why) throw new Error(`setup.broadcasts[${i}]: ${why}`);
  });
}
