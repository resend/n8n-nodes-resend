import { randomBytes, randomUUID } from 'node:crypto';
import { fakeError, notFound, validationError } from '../errors.mjs';
import { limitOf, page } from '../store.mjs';
import { reply, UUID } from './contacts-store.mjs';
import {
  addToOutbox,
  emitEmailEvents,
  parseAddress,
  quotaError,
  senderError,
} from './outbox.mjs';

/**
 * Inboxes, shared by the inboxes, inbox-threads and inbox-drafts areas.
 * An inbox lives in `/inboxes`:
 *
 * `{ id, name, email_address, domain_id, forwarding, receiving_address,
 *   from_name, agent: { id, instructions, tone, actions }, created_at,
 *   updated_at }`
 *
 * Its labels, threads and drafts live under `/inboxes/<id>/labels`,
 * `/threads` and `/drafts`. A label is `{ id, name, color, created_at }`.
 * A thread is `{ id, subject, folder, labels (label ids), emails,
 * created_at }`, its emails oldest first, each `{ id, direction, from, to,
 * cc, bcc, reply_to, subject, message_id, html, text, attachments, read,
 * received_at }` with attachments `{ id, filename, size, content_type,
 * path? }` (and their bytes, if known, in a hidden `content`). A draft is
 * `{ id, type, to, cc, bcc, subject, html, text, thread_id,
 * reply_to_email_id, email_id, attachments, created_at, updated_at }`,
 * `email_id` set once it is sent. A thread email and a draft also have a
 * `seq` (`nextSeq`), set when the email joins its thread and whenever the
 * draft changes. What the inbox sends (a reply, a forward, a sent draft)
 * is in the outbox too, with the same id.
 */

export const INBOXES = '/inboxes';
export const labelsOf = (store, inbox) =>
  store.collection(`${INBOXES}/${inbox.id}/labels`);
export const threadsOf = (store, inbox) =>
  store.collection(`${INBOXES}/${inbox.id}/threads`);
export const draftsOf = (store, inbox) =>
  store.collection(`${INBOXES}/${inbox.id}/drafts`);

/** Each account's last sequence number (`nextSeq`). */
const sequences = new WeakMap();

/**
 * The account's next sequence number. The fake clock moves only when a
 * case moves it, so most of a case happens at one instant: lists in time
 * order (drafts by update, threads by activity) break ties by it, so the
 * thing that changed last comes first.
 */
export function nextSeq(account) {
  const seq = (sequences.get(account) ?? 0) + 1;
  sequences.set(account, seq);
  return seq;
}

// ---------- inboxes ----------

/** Canonical form of an inbox email address: trimmed and lower-cased. */
export const normalizeInboxAddress = (address) =>
  String(address).trim().toLowerCase();

/** The inbox an `inbox_id` names: its id, or its address (any case). */
export function findInbox(store, idOrAddress) {
  const inboxes = store.collection(INBOXES);
  const byId = inboxes.get(idOrAddress);
  if (byId) return byId;
  const wanted = String(idOrAddress).toLowerCase();
  for (const inbox of inboxes.values()) {
    if (inbox.email_address.toLowerCase() === wanted) return inbox;
  }
  return undefined;
}

/** The path's inbox as `{ inbox }`, or `{ error }`, as the docs word it. */
export function inboxAt(ctx) {
  const inbox = findInbox(ctx.store, ctx.params.inbox_id);
  return inbox ? { inbox } : { error: notFound('Inbox not found.') };
}

// unverified: the wording of the thread and email 404s.
/** The path's thread as `{ inbox, thread }`, or `{ error }`. */
export function threadAt(ctx) {
  const { inbox, error } = inboxAt(ctx);
  if (error) return { error };
  const thread = threadsOf(ctx.store, inbox).get(ctx.params.thread_id);
  return thread ? { inbox, thread } : { error: notFound('Thread not found.') };
}

/** The path's thread email as `{ inbox, thread, email }`, or `{ error }`. */
export function threadEmailAt(ctx) {
  const found = threadAt(ctx);
  if (found.error) return found;
  const email = found.thread.emails.find((e) => e.id === ctx.params.email_id);
  return email ? { ...found, email } : { error: notFound('Email not found.') };
}

/** The part before the `@`, as the Create Inbox docs allow it. */
const LOCAL_PART = /^(?=.{1,64}$)[A-Za-z0-9_%-]+(\.[A-Za-z0-9_%-]+)*$/;
const DOMAIN_NAME = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

/** 422 unless `address` can be an inbox's; undefined otherwise. */
// unverified: the wording.
export function addressError(address) {
  const [local, domain, ...rest] = String(address).split('@');
  if (
    rest.length === 0 &&
    LOCAL_PART.test(local) &&
    DOMAIN_NAME.test(domain ?? '')
  ) {
    return undefined;
  }
  return validationError(
    'The `email_address` must be an address like `support@example.com`, with up to 64 letters, numbers, `.`, `_`, `%` or `-` before the `@`, and no `.` at either end of them or two in a row.',
  );
}

/** 422 for a `from_name` that isn't a plain name (the docs); else undefined. */
// unverified: the wording.
export function fromNameError(fromName) {
  if (typeof fromName !== 'string' || !/[:<>\p{Cc}]/u.test(fromName)) {
    return undefined;
  }
  return validationError(
    'The `from_name` must be a plain name, without `:`, `<`, `>`, line breaks or other control characters.',
  );
}

/**
 * Stores a new inbox at `domain`; `fields` as `POST /inboxes` takes them.
 * Its name defaults to its address (the docs).
 */
export function insertInbox(store, clock, domain, fields, id = randomUUID()) {
  const now = clock.iso();
  const emailAddress = normalizeInboxAddress(fields.email_address);
  const inbox = {
    id,
    name: fields.name ?? emailAddress,
    email_address: emailAddress,
    domain_id: domain.id,
    forwarding: fields.forwarding === true,
    // unverified: the form of the receiving address Resend provisions.
    receiving_address: fields.forwarding ? `${id}@forward.resend.app` : null,
    from_name: fields.from_name || null,
    agent: { id: randomUUID(), instructions: null, tone: null, actions: [] },
    created_at: now,
    updated_at: now,
  };
  store.collection(INBOXES).set(id, inbox);
  return inbox;
}

/** The inbox's unread threads and newest received email, in Inbox. */
function inboxCounts(store, inbox) {
  const threads = [...threadsOf(store, inbox).values()].filter(
    (thread) => thread.folder === 'inbox',
  );
  const received = threads
    .flatMap((thread) => thread.emails)
    .filter((email) => email.direction === 'inbound')
    .map((email) => email.received_at)
    .sort();
  return {
    unread: threads.filter((thread) => !isRead(thread)).length,
    last_received: received.at(-1) ?? null,
  };
}

export function inboxView(store, inbox) {
  const { unread, last_received } = inboxCounts(store, inbox);
  return {
    object: 'inbox',
    id: inbox.id,
    name: inbox.name,
    email_address: inbox.email_address,
    domain_id: inbox.domain_id,
    receiving_address: inbox.receiving_address,
    from_name: inbox.from_name,
    unread,
    drafts: unsentDrafts(store, inbox).length,
    last_received,
    created_at: inbox.created_at,
    updated_at: inbox.updated_at,
  };
}

export function inboxListView(store, inbox) {
  const { unread, last_received } = inboxCounts(store, inbox);
  return {
    id: inbox.id,
    name: inbox.name,
    email_address: inbox.email_address,
    from_name: inbox.from_name,
    unread,
    last_received,
    created_at: inbox.created_at,
    updated_at: inbox.updated_at,
  };
}

// ---------- lists ----------

const CURSOR_MISSING =
  'The pagination cursor references an object that does not exist. See https://resend.com/docs/api-reference/pagination for more information.';

/**
 * Resend's list body over `items`, already in the list's order: `limit`
 * of them after or before the item whose id `after` or `before` is, paged
 * by `page`. A cursor that isn't a UUID is a 422 naming `noun` (`a
 * thread`), one not among `items` a 404 (the List Inboxes and Search
 * Threads docs).
 */
// unverified: that the inbox lists whose docs don't say so do the same.
export function cursorPage(query, items, view, noun) {
  for (const key of ['after', 'before']) {
    const id = query[key];
    if (id === undefined) continue;
    if (!UUID.test(id)) {
      return validationError(`The \`${key}\` parameter must be ${noun} ID.`);
    }
    if (!items.some((item) => item.id === id)) {
      return notFound(CURSOR_MISSING);
    }
  }
  const { data, has_more } = page(items, {
    limit: limitOf(query),
    after: query.after,
    before: query.before,
    inOrder: true,
  });
  return reply(200, { object: 'list', has_more, data: data.map(view) });
}

// ---------- labels ----------

export const labelView = (label) => ({
  id: label.id,
  name: label.name,
  color: label.color,
});

/** A 404 for a label id the inbox doesn't have, as the docs word it. */
export const labelNotFound = (id) => notFound(`Label "${id}" not found.`);

/** The first of `ids` the inbox has no label for, if any. */
export const missingLabel = (store, inbox, ids) =>
  ids.find((id) => !labelsOf(store, inbox).has(id));

/** A thread's labels, in the inbox's order (oldest first). */
export const threadLabels = (store, inbox, thread) =>
  [...labelsOf(store, inbox).values()]
    .filter((label) => thread.labels.includes(label.id))
    .map(labelView);

/** A random color, as a label without one gets (the docs). */
export const randomColor = () =>
  `#${randomBytes(3).toString('hex').toUpperCase()}`;

// ---------- threads ----------

export const isRead = (thread) => thread.emails.every((email) => email.read);
const lastEmail = (thread) => thread.emails.at(-1);

/** The folders a thread is moved to, out of Inbox or Sent. */
const MOVED = new Set(['archive', 'spam', 'trash']);

/**
 * Where a thread rests unless it is moved: Inbox while it holds a received
 * email, else Sent. `sent` is assigned automatically (the Update Thread
 * docs).
 */
export const restingFolder = (thread) =>
  thread.emails.some((email) => email.direction === 'inbound')
    ? 'inbox'
    : 'sent';

/**
 * The folder an email of `thread` is in, which `folders` filters on (the
 * spec's List Threads and Search Threads): the thread's, if it was moved
 * to Archive, Spam or Trash; otherwise Sent for an email the inbox sent
 * and Inbox for one it received. So a thread in Inbox with an email the
 * inbox sent is in Sent too.
 */
// unverified: that an email the inbox sent moves with its thread to
// Archive, Spam or Trash; the spec tells only how a thread in Inbox counts.
export function emailFolder(thread, email) {
  if (MOVED.has(thread.folder)) return thread.folder;
  return email.direction === 'outbound' ? 'sent' : 'inbox';
}

export const unsentDrafts = (store, inbox) =>
  [...draftsOf(store, inbox).values()].filter((d) => d.email_id === null);

/**
 * Threads most recently active first: by their newest email's time, and at
 * one instant by the email that joined its thread last.
 */
export function byActivity(threads) {
  const at = (thread) => Date.parse(lastEmail(thread).received_at);
  const seq = (thread) => lastEmail(thread).seq;
  return [...threads].sort((a, b) => at(b) - at(a) || seq(b) - seq(a));
}

/** Stores a new thread of `inbox`, its emails still to add. */
export function insertThread(store, inbox, fields) {
  const thread = {
    id: fields.id ?? randomUUID(),
    subject: fields.subject ?? null,
    folder: fields.folder,
    labels: [],
    emails: [],
    created_at: fields.created_at,
  };
  threadsOf(store, inbox).set(thread.id, thread);
  return thread;
}

/**
 * A thread in a list or search. `from`, `to`, `cc`, `bcc` and
 * `has_attachment` are of its most recent email (the docs say so of all
 * but `from`).
 */
export function threadListView(store, inbox, thread) {
  const last = lastEmail(thread);
  return {
    id: thread.id,
    subject: thread.subject,
    from: last.from,
    to: [...last.to],
    cc: [...last.cc],
    bcc: [...last.bcc],
    labels: threadLabels(store, inbox, thread),
    email_count: thread.emails.length,
    has_attachment: last.attachments.length > 0,
    has_draft: unsentDrafts(store, inbox).some(
      (draft) => draft.thread_id === thread.id,
    ),
    read: isRead(thread),
    received_at: last.received_at,
    folder: thread.folder,
  };
}

export const threadView = (store, inbox, thread) => ({
  object: 'inbox_thread',
  id: thread.id,
  subject: thread.subject,
  folder: thread.folder,
  labels: threadLabels(store, inbox, thread),
  read: isRead(thread),
});

export const emailView = (email) => ({
  id: email.id,
  direction: email.direction,
  from: email.from,
  to: [...email.to],
  cc: [...email.cc],
  bcc: [...email.bcc],
  reply_to: [...email.reply_to],
  subject: email.subject,
  message_id: email.message_id,
  html: email.html,
  text: email.text,
  attachments: email.attachments.map(({ id, filename, size }) => ({
    id,
    filename,
    size,
  })),
  read: email.read,
  received_at: email.received_at,
});

// ---------- sending ----------

/** The lower-cased address of `a@b` or `Name <a@b>`, to compare. */
export const addressOf = (value) =>
  (parseAddress(value)?.email ?? String(value)).toLowerCase();

/** `list` without the addresses in `seen` (lower-cased), each once. */
function distinct(list, seen) {
  const out = [];
  for (const address of list) {
    const key = addressOf(address);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(address);
  }
  return out;
}

/** The inbox's own address, as `distinct` takes it. */
const own = (inbox) => new Set([inbox.email_address.toLowerCase()]);

/**
 * Who a reply to `email` goes to (the spec's Reply, its `reply_all` and
 * Create Draft): for an email the inbox received, its Reply-To addresses,
 * else its sender; for one the inbox sent, its `to`, or with `replyAll`
 * its Reply-To addresses that aren't the inbox, else its `to`. A reply
 * draft's default `to` is a reply's without `replyAll`. Never the inbox,
 * each address once: it may be no one.
 */
// unverified: that a reply without `reply_all` leaves out the inbox and
// duplicates too; the spec says so under `reply_all` ("always excluded").
export function replyRecipients(inbox, email, replyAll = false) {
  if (email.direction === 'outbound') {
    const replyTo = replyAll ? distinct(email.reply_to, own(inbox)) : [];
    return replyTo.length > 0 ? replyTo : distinct(email.to, own(inbox));
  }
  const to = email.reply_to.length > 0 ? email.reply_to : [email.from];
  return distinct(to, own(inbox));
}

/**
 * A reply's `cc` (the spec's Reply `cc` and `reply_all`): the `cc` sent;
 * with `reply_all`, merged with the others on `email` (for an email the
 * inbox received, the rest of its `to` and its `cc`; for one it sent, its
 * `cc`), without duplicates, the inbox or the reply's `to`.
 */
export function replyCc(inbox, email, to, cc, replyAll) {
  if (!replyAll) return cc;
  const copied =
    email.direction === 'outbound' ? email.cc : [...email.to, ...email.cc];
  const seen = own(inbox);
  for (const address of to) seen.add(addressOf(address));
  return distinct([...cc, ...copied], seen);
}

/** `subject` with `prefix` (`Re:`), as a reply's default subject. */
// unverified: that Resend doesn't add a prefix the subject has already.
export function prefixed(prefix, subject) {
  if (!subject) return prefix;
  return subject.toLowerCase().startsWith(prefix.toLowerCase())
    ? subject
    : `${prefix} ${subject}`;
}

const MAX_RECIPIENTS = 50;

/** 422 when `to`, `cc` and `bcc` add up to more than 50 (the docs). */
// unverified: the wording.
export function recipientsError(to, cc, bcc) {
  const count = to.length + cc.length + bcc.length;
  if (count <= MAX_RECIPIENTS) return undefined;
  return validationError(
    `\`to\`, \`cc\`, and \`bcc\` combined can't exceed ${MAX_RECIPIENTS} recipients, but received ${count}.`,
  );
}

/** Headers an inbox email can't set (the docs); Resend sets them. */
const RESERVED_HEADERS = ['In-Reply-To', 'References', 'Reply-To'];

/** 422 for a custom header Resend sets itself; undefined otherwise. */
// unverified: the wording.
export function reservedHeaderError(headers) {
  const names = Object.keys(headers ?? {}).map((n) => n.toLowerCase());
  const reserved = RESERVED_HEADERS.find((r) =>
    names.includes(r.toLowerCase()),
  );
  return reserved
    ? validationError(`You cannot set the \`${reserved}\` header.`)
    : undefined;
}

/**
 * 422 for an attachment Resend refuses: one without `content` or `path`
 * (the error the docs give), or, on a draft, `content` without
 * `content_type` (the Create Draft docs require it).
 */
export function attachmentsError(attachments, { draft = false } = {}) {
  for (const attachment of attachments ?? []) {
    if (attachment.content === undefined && attachment.path === undefined) {
      return fakeError(
        422,
        'invalid_attachment',
        'Attachment must have either a `content` or `path`.',
      );
    }
    if (draft && attachment.content !== undefined && !attachment.content_type) {
      // unverified: the wording.
      return validationError(
        'An attachment with `content` needs a `content_type`.',
      );
    }
  }
  return undefined;
}

/** The `from` of what the inbox sends: its address, with its from name. */
const inboxFrom = (inbox) =>
  inbox.from_name
    ? `${inbox.from_name} <${inbox.email_address}>`
    : inbox.email_address;

/** An attachment of the original, carried over to a forward. */
function carried(attachment) {
  const out = {
    id: randomUUID(),
    filename: attachment.filename,
    size: attachment.size,
    content_type: attachment.content_type,
    content_disposition: 'attachment',
  };
  Object.defineProperty(out, 'content', {
    value: attachment.content,
    enumerable: false,
  });
  return out;
}

/**
 * Sends an email from the inbox (a reply, a forward or a draft). It goes
 * to the outbox, with its events, as any send does, and to the end of
 * `thread`, or of a new thread in Sent when `thread` is null. `fields` are
 * a send as `addToOutbox` takes it (no `from`), plus `forwarded`: the
 * original's attachments, sent along. The inbox's domain must still send
 * (`senderError`) and the daily quota allow one more email. Answers
 * `{ email, thread }` or `{ error }`.
 */
export function sendFromInbox(ctx, inbox, thread, fields) {
  const { account, store } = ctx;
  const error =
    senderError(account, inbox.email_address) ?? quotaError(account, 1);
  if (error) return { error };
  const { forwarded = [], ...send } = fields;
  const sent = addToOutbox(account, { ...send, from: inboxFrom(inbox) }, ctx);
  sent.attachments.push(...forwarded.map(carried));
  emitEmailEvents(ctx, sent);
  const email = {
    id: sent.id,
    direction: 'outbound',
    from: sent.from,
    to: [...sent.to],
    cc: [...sent.cc],
    bcc: [...sent.bcc],
    reply_to: [],
    subject: sent.subject,
    message_id: sent.message_id,
    html: sent.html,
    text: sent.text,
    attachments: sent.attachments,
    // unverified: that what the inbox sends counts as read.
    read: true,
    received_at: sent.created_at,
    seq: nextSeq(account),
  };
  const target =
    thread ??
    insertThread(store, inbox, {
      subject: sent.subject,
      folder: 'sent',
      created_at: sent.created_at,
    });
  target.emails.push(email);
  return { email, thread: target };
}
