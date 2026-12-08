import { randomUUID } from 'node:crypto';
import { validationError } from '../errors.mjs';
import { segmentMembers } from './contact-imports.mjs';
import {
  checkSegments,
  checkTopics,
  findContact,
  listReply,
  propertyByKey,
  subscribedTo,
} from './contacts-store.mjs';
import {
  addToOutbox,
  emitEmailEvents,
  invalidAddress,
  isVerifiedSender,
  parseAddress,
  parseScheduledAt,
  recipients,
  senderError,
} from './outbox.mjs';
import { fillPlaceholders } from './templates.mjs';

/**
 * Broadcasts and their sends, shared by the broadcasts area's overrides and
 * seeding and by `settleContacts` (settle.mjs), which sends the queued and
 * scheduled broadcasts that are due (`settleBroadcasts`).
 *
 * A stored broadcast is `{ object, id, name, segment_id, topic_id, from,
 * subject, reply_to, preview_text, html, text, status, created_at,
 * scheduled_at, sent_at, deliverAt, sends, seededRecipients, clickedLinks }`:
 * null for what it doesn't have, `reply_to` an array; `deliverAt` (ISO) is
 * when a queued or scheduled broadcast goes out; `sends` is
 * `[{ contact_id, email, email_id }]`, one per outbox email;
 * `seededRecipients` and `clickedLinks` come from `setup.broadcasts`.
 *
 * Statuses (Resend's docs): `draft`; `scheduled` until its time; `queued`
 * from a send now until the clock moves (`QUEUE_MS`); `sent`; `canceled`
 * when a queued one was canceled, when its sender's domain stopped being
 * verified before it went out, or when seeded so.
 */

export const BROADCASTS = '/broadcasts';
/** The statuses whose content can still change (Resend's docs). */
export const EDITABLE = ['draft', 'scheduled'];
export const RECIPIENT_TYPES = [
  'sent',
  'delivered',
  'opened',
  'clicked',
  'bounced',
  'complained',
  'unsubscribed',
  'suppressed',
];
export const BOUNCE_TYPES = ['permanent', 'transient', 'undetermined'];

/**
 * How long a broadcast sent now stays `queued`: it goes out once the
 * clock has moved at all, the next time a broadcasts, contacts, domains,
 * emails or usage request settles (as domain checks end at a set time).
 */
// unverified: Resend sends a queued broadcast in the background, in a time
// it doesn't document.
export const QUEUE_MS = 1;

/** A new draft broadcast created at `now` (ISO) with nothing set. */
export function newBroadcast(now, id = randomUUID()) {
  return {
    object: 'broadcast',
    id,
    name: null,
    segment_id: null,
    topic_id: null,
    from: null,
    subject: null,
    reply_to: null,
    preview_text: null,
    html: null,
    text: null,
    status: 'draft',
    created_at: now,
    scheduled_at: null,
    sent_at: null,
    deliverAt: null,
    sends: [],
    seededRecipients: [],
    clickedLinks: [],
  };
}

// ---------- fields ----------

/** 404/422 for a create or update body's segment, topic or addresses. */
export function checkBroadcastFields(store, body) {
  const segmentId = body.segment_id ?? body.audience_id;
  // unverified: Resend's status and wording for an unknown segment or
  // topic (the contacts area answers these the same way).
  const missing =
    (segmentId === undefined
      ? undefined
      : checkSegments(store, [{ id: segmentId }])) ??
    (body.topic_id === undefined
      ? undefined
      : checkTopics(store, [{ id: body.topic_id }]));
  if (missing) return missing;
  if (body.from !== undefined && !parseAddress(body.from)) {
    return invalidAddress('from');
  }
  if (recipients(body.reply_to).some((address) => !parseAddress(address))) {
    return invalidAddress('reply_to');
  }
  return undefined;
}

const FIELDS = [
  'name',
  'topic_id',
  'from',
  'subject',
  'preview_text',
  'html',
  'text',
];

/**
 * Sets what a create or update body gives: `audience_id` is the old name
 * of `segment_id`, one `reply_to` address becomes a list, and an empty
 * `text` stays empty (Resend's docs: it opts out of the plain text
 * generated from the HTML).
 */
export function applyBroadcastFields(broadcast, body) {
  const segmentId = body.segment_id ?? body.audience_id;
  if (segmentId !== undefined) broadcast.segment_id = segmentId;
  for (const key of FIELDS) {
    if (body[key] !== undefined) broadcast[key] = body[key];
  }
  if (body.reply_to !== undefined) {
    broadcast.reply_to = recipients(body.reply_to);
  }
}

// ---------- views ----------

/** A broadcast as `GET /broadcasts/{id}` shows it (Resend's example). */
export function broadcastView(b) {
  const view = { object: 'broadcast', id: b.id };
  // unverified: a broadcast without a name or preview text leaves the key
  // out (the spec has them as strings only).
  if (b.name !== null) view.name = b.name;
  Object.assign(view, {
    audience_id: b.segment_id,
    segment_id: b.segment_id,
    from: b.from,
    subject: b.subject,
    reply_to: b.reply_to && [...b.reply_to],
  });
  if (b.preview_text !== null) view.preview_text = b.preview_text;
  return Object.assign(view, {
    html: b.html,
    text: b.text,
    status: b.status,
    created_at: b.created_at,
    scheduled_at: b.scheduled_at,
    sent_at: b.sent_at,
    topic_id: b.topic_id,
  });
}

/** A broadcast in a list (Resend's example, plus the spec's topic_id). */
export function broadcastListView(b) {
  const view = { id: b.id };
  if (b.name !== null) view.name = b.name;
  if (b.segment_id !== null) {
    view.audience_id = b.segment_id;
    view.segment_id = b.segment_id;
  }
  Object.assign(view, {
    status: b.status,
    created_at: b.created_at,
    scheduled_at: b.scheduled_at,
    sent_at: b.sent_at,
  });
  if (b.topic_id !== null) view.topic_id = b.topic_id;
  return view;
}

// ---------- who gets it ----------

/**
 * The contacts a send of `broadcast` at `at` (ISO) reaches: its segment's
 * contacts then (imports ended by then included) that its topic reaches
 * (`subscribedTo`, as an automation's Send Email step asks it) — with an
 * `opt_in` topic everyone who didn't opt out, with an `opt_out` topic only
 * who opted in (Resend's topic docs); without a topic, every subscribed
 * contact in the segment ("without checking topic preferences"). A topic
 * deleted before then reaches nobody (unverified, in `subscribedTo`).
 */
// unverified: a broadcast to a segment or a topic deleted since (or
// without a segment) goes out to nobody and still counts as sent, as with
// an empty segment.
export function audienceOf(account, broadcast, at) {
  if (broadcast.segment_id === null) return [];
  const members = segmentMembers(account, broadcast.segment_id, Date.parse(at));
  return members.filter((contact) =>
    subscribedTo(account.store, contact, broadcast.topic_id),
  );
}

// ---------- what each recipient gets ----------

const CONTACT_FIELDS = ['first_name', 'last_name', 'email'];
/** The older placeholder names for the contact fields. */
const LEGACY_FIELDS = {
  FIRST_NAME: 'first_name',
  LAST_NAME: 'last_name',
  EMAIL: 'email',
};

// unverified: where Resend's unsubscribe links point; nothing fetches them.
const unsubscribeUrl = (broadcast, contact) =>
  `https://fake.resend.invalid/unsubscribe/${broadcast.id}/${contact.id}`;

/**
 * `source` with the placeholders filled for `contact`:
 * `{{{contact.first_name|fallback}}}` (or `last_name`, `email`, a contact
 * property's key; the older `{{{FIRST_NAME}}}` too) takes the contact's
 * value, else the placeholder's fallback, else the property's
 * `fallback_value`; `{{{RESEND_UNSUBSCRIBE_URL}}}` is the contact's
 * unsubscribe link.
 */
// unverified: that order of fallbacks, and that an unknown placeholder
// renders its fallback or nothing.
function personalize(store, broadcast, contact, source) {
  return fillPlaceholders(source, (key, inline) => {
    if (key === 'RESEND_UNSUBSCRIBE_URL' || key === 'UNSUBSCRIBE_URL') {
      return unsubscribeUrl(broadcast, contact);
    }
    const field =
      LEGACY_FIELDS[key] ??
      (key.startsWith('contact.') ? key.slice('contact.'.length) : undefined);
    if (field === undefined) return inline;
    const own = CONTACT_FIELDS.includes(field)
      ? contact[field]
      : contact.properties?.[field];
    if (own !== undefined && own !== null && own !== '') return own;
    return inline ?? propertyByKey(store, field)?.fallback_value;
  });
}

const ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  '#39': "'",
  apos: "'",
  nbsp: ' ',
};

/**
 * The plain text Resend generates from HTML when a broadcast has no text
 * of its own (its docs): line breaks for `<br>` and block ends, no tags,
 * entities decoded, blank lines dropped.
 */
// unverified: Resend's exact conversion (links, lists, spacing).
export function htmlToText(html) {
  if (typeof html !== 'string' || html === '') return null;
  return html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr|table|ul|ol|blockquote)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|#39|apos|nbsp);/g, (_, name) => ENTITIES[name])
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

/** The email `broadcast` sends `contact`, as `addToOutbox` takes it. */
// unverified: a broadcast with neither `html` nor `text` is sent anyway,
// as emails without a body.
function emailFor(store, broadcast, contact) {
  const fill = (source) => personalize(store, broadcast, contact, source);
  const html = fill(broadcast.html);
  let text = null;
  if (typeof broadcast.text === 'string' && broadcast.text !== '') {
    text = fill(broadcast.text);
  } else if (broadcast.text === null) {
    text = htmlToText(html);
  }
  return {
    from: broadcast.from,
    to: [contact.email],
    reply_to: broadcast.reply_to ?? undefined,
    subject: fill(broadcast.subject),
    html,
    text,
    broadcast_id: broadcast.id,
    topic_id: broadcast.topic_id ?? undefined,
  };
}

// ---------- sending ----------

/**
 * Sends `broadcast` from `account` at `at` (ISO): an outbox email with its
 * events per recipient, stamped `at`, and the broadcast `sent`.
 */
function deliver(account, ctx, broadcast, at) {
  for (const contact of audienceOf(account, broadcast, at)) {
    const email = addToOutbox(account, {
      ...emailFor(account.store, broadcast, contact),
      created_at: at,
    });
    emitEmailEvents(ctx, email, { at });
    broadcast.sends.push({
      contact_id: contact.id,
      email: contact.email,
      email_id: email.id,
    });
  }
  broadcast.status = 'sent';
  broadcast.sent_at = at;
}

/**
 * Checks a send from `from` with an optional `scheduled_at`: `{ at }` (ISO,
 * undefined for now) or `{ error }` — a 403 when the sender's domain isn't
 * verified (as for emails), a 422 for an unreadable or past time. Unlike an
 * email, a broadcast can be scheduled more than 30 days ahead (its docs
 * give no maximum).
 */
export function prepareSend(ctx, from, scheduledAt) {
  const sender = senderError(ctx.account, from);
  if (sender) return { error: sender };
  if (scheduledAt === undefined) return {};
  const when = parseScheduledAt(scheduledAt, ctx.clock.now(), {
    maxDays: Number.POSITIVE_INFINITY,
  });
  return when.error ? { error: validationError(when.error) } : { at: when.at };
}

/**
 * Starts a checked send: `scheduled` for `at`, or `queued` to go out
 * `QUEUE_MS` from now. `settleBroadcasts` sends either when its time comes.
 */
export function startSend(ctx, broadcast, at) {
  if (at !== undefined) {
    broadcast.status = 'scheduled';
    broadcast.scheduled_at = at;
    broadcast.deliverAt = at;
    return;
  }
  broadcast.status = 'queued';
  broadcast.deliverAt = new Date(ctx.clock.now() + QUEUE_MS).toISOString();
}

/** A scheduled broadcast back to a draft that nothing will send. */
export function unschedule(broadcast) {
  broadcast.status = 'draft';
  broadcast.scheduled_at = null;
  broadcast.deliverAt = null;
}

/**
 * A queued broadcast stopped for good: `canceled`. The fake sends a queued
 * broadcast whole when it settles, so one stopped before then sent nothing.
 */
export function cancelQueued(broadcast) {
  broadcast.status = 'canceled';
  broadcast.deliverAt = null;
}

/** Whether `broadcast` waits to go out at its `deliverAt`. */
const isWaiting = (b) =>
  (b.status === 'queued' || b.status === 'scheduled') &&
  typeof b.deliverAt === 'string';

/**
 * Sends the account's queued and scheduled broadcasts due by `until` (ms,
 * the account's clock by default), oldest first, as of their own time:
 * emails created and events stamped then (so, as with `settleEmails`,
 * `account.events` is not in `created_at` order), and `sent_at` set to it.
 * A broadcast whose sender's domain was no longer verified at that time
 * sends nothing and is `canceled`. `settleContacts` (settle.mjs) calls it
 * before every override that reads or changes broadcasts, contacts,
 * domains or emails, and before `GET /usage`, in time order with the
 * imports, so the recipients and the sender are as they were at that time:
 * a later change to them comes after it. `ctx` needs `account` and
 * `emit(type, data, { at })`, as an override's has.
 */
// unverified: what Resend does with a broadcast whose domain stopped being
// verified before it went out; `canceled` is the documented status that
// fits (the spec lists none).
export function settleBroadcasts(account, ctx, until = account.clock.now()) {
  const due = [...account.store.collection(BROADCASTS).values()]
    .filter((b) => isWaiting(b) && Date.parse(b.deliverAt) <= until)
    .sort((a, b) => Date.parse(a.deliverAt) - Date.parse(b.deliverAt));
  for (const broadcast of due) {
    const at = broadcast.deliverAt;
    broadcast.deliverAt = null;
    if (!isVerifiedSender(account, broadcast.from, Date.parse(at))) {
      broadcast.status = 'canceled';
      continue;
    }
    deliver(account, ctx, broadcast, at);
  }
}

/** When the next queued or scheduled broadcast goes out (ms); else Infinity. */
export function nextBroadcastAt(account) {
  let next = Number.POSITIVE_INFINITY;
  for (const broadcast of account.store.collection(BROADCASTS).values()) {
    if (isWaiting(broadcast)) {
      next = Math.min(next, Date.parse(broadcast.deliverAt));
    }
  }
  return next;
}

// ---------- recipients and clicked links ----------

/** The recipient type each email event counts toward. */
const EVENT_TYPES = {
  'email.sent': 'sent',
  'email.delivered': 'delivered',
  'email.opened': 'opened',
  'email.clicked': 'clicked',
  'email.bounced': 'bounced',
  'email.complained': 'complained',
  'email.suppressed': 'suppressed',
};
// unverified: how Resend maps a bounce's type to these.
const BOUNCE_TYPE_OF = { Permanent: 'permanent', Transient: 'transient' };

/**
 * The rows of `type` that `broadcast`'s own sends made, from their events:
 * one per email, newest first (ties in send order), `count` its events,
 * `clicked_links` the links its clicks name.
 */
function sentRows(account, broadcast, type) {
  const rows = new Map();
  for (const event of account.events) {
    if (
      event.data?.broadcast_id !== broadcast.id ||
      EVENT_TYPES[event.type] !== type
    ) {
      continue;
    }
    const order = broadcast.sends.findIndex(
      (s) => s.email_id === event.data.email_id,
    );
    if (order === -1) continue;
    let row = rows.get(order);
    if (!row) {
      const { email } = broadcast.sends[order];
      row = { email, at: event.created_at, order, count: 0, links: new Map() };
      rows.set(order, row);
    }
    row.count += 1;
    if (type === 'bounced') {
      row.bounce_type =
        BOUNCE_TYPE_OF[event.data.bounce?.type] ?? 'undetermined';
    }
    const link = event.data.click?.link;
    if (link) row.links.set(link, (row.links.get(link) ?? 0) + 1);
  }
  return [...rows.values()]
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.order - b.order)
    .map((row) => ({
      email: row.email,
      count: row.count,
      bounce_type: row.bounce_type,
      clicked_links: [...row.links].map(([url, clicks]) => ({ url, clicks })),
    }));
}

/**
 * The broadcast's recipient rows of `type` (seeded ones first, as listed,
 * then its sends'), filtered by `email` (contained, ignoring case) and
 * `bounce_type`. `contact_id` is the contact with the row's address, if
 * one exists, unless the seed set it.
 */
export function recipientRows(
  account,
  broadcast,
  { type, email, bounce_type },
) {
  const needle = email === undefined ? undefined : String(email).toLowerCase();
  return [
    ...broadcast.seededRecipients.filter((row) => row.type === type),
    ...sentRows(account, broadcast, type),
  ]
    .filter(
      (row) =>
        (needle === undefined || row.email.toLowerCase().includes(needle)) &&
        (bounce_type === undefined || row.bounce_type === bounce_type),
    )
    .map((row) => ({
      ...row,
      contact_id:
        row.contact_id !== undefined
          ? row.contact_id
          : (findContact(account.store, row.email)?.id ?? null),
    }));
}

/** A recipient row as the list shows it for `type` (the spec's fields). */
export function recipientView(type, row) {
  const view = { id: row.id, contact_id: row.contact_id, email: row.email };
  if (type === 'opened' || type === 'clicked') view.count = row.count;
  if (type === 'bounced') view.bounce_type = row.bounce_type;
  if (type === 'clicked') {
    view.clicked_links = row.clicked_links.map(({ url, clicks }) => ({
      url,
      clicks,
    }));
  }
  return view;
}

/** A clicked link as the list shows it. */
export const clickedLinkView = (link) => ({
  id: link.id,
  url: link.url,
  clicks: link.clicks,
  unique_clicks: link.unique_clicks,
});

/**
 * A list body over `rows`, in the order the list shows them, each with an
 * opaque cursor id: its position, as `offset:<n>` in base64url (the spec's
 * example `b2Zmc2V0OjA` is `offset:0`).
 */
// unverified: what Resend's cursors encode; only their use is documented.
export function cursorList(query, rows, view) {
  const withIds = rows.map((row, i) => ({
    ...row,
    id: Buffer.from(`offset:${i}`).toString('base64url'),
  }));
  // listReply pages newest first, so it gets them reversed.
  return listReply(query, withIds.reverse(), view);
}
