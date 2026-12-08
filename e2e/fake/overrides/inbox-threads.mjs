import { randomUUID } from 'node:crypto';
import { validationError } from '../errors.mjs';
import { escapeRegex } from '../routes.mjs';
import { isObject, listOf } from '../util.mjs';
import { htmlToText } from './broadcasts-store.mjs';
import { reply, seedTime, unknownKey } from './contacts-store.mjs';
import { findDomainByName } from './domains-store.mjs';
import {
  addressError,
  attachmentsError,
  byActivity,
  cursorPage,
  emailFolder,
  findInbox,
  inboxAt,
  inboxEmailView,
  insertInbox,
  insertThread,
  isRead,
  labelNotFound,
  missingLabel,
  nextSeq,
  normalizeInboxAddress,
  prefixed,
  recipientsError,
  replyCc,
  replyRecipients,
  reservedHeaderError,
  restingFolder,
  sendFromInbox,
  threadAt,
  threadEmailAt,
  threadLabels,
  threadListView,
  threadsOf,
  threadView,
} from './inboxes-store.mjs';
import {
  addressesError,
  contentTypeOf,
  domainOf,
  parseAddress,
  readDateBound,
  recipients,
} from './outbox.mjs';

/**
 * Inbox threads and their emails (inboxes-store.mjs): lists, search,
 * folders, read state, labels, and replies and forwards, which the inbox
 * sends (`sendFromInbox`). A thread sits in one folder: `sent` while all
 * its emails are outbound, else `inbox` (`restingFolder`), until it is
 * moved; deleting it moves it to `trash`. `folders` filters by the folder
 * each email is in (`emailFolder`).
 */

export const setupKeys = ['threads'];

const FOLDERS = ['inbox', 'archive', 'spam', 'sent', 'trash'];
const THREAD_KEYS = ['id', 'inbox', 'subject', 'folder', 'emails'];
const EMAIL_KEYS = [
  'id',
  'direction',
  'from',
  'to',
  'cc',
  'bcc',
  'reply_to',
  'subject',
  'html',
  'text',
  'read',
  'received_at',
  'message_id',
  'attachments',
];

// ---------- setup ----------

/** The inbox `address` names, made (forwarding) if the account has none. */
function seedInbox(account, rawAddress, at) {
  const address = normalizeInboxAddress(rawAddress);
  const found = findInbox(account.store, address);
  if (found) return found;
  if (addressError(address)) throw new Error(`${at}.inbox: not an address`);
  const domain = findDomainByName(account.store, domainOf(address) ?? '');
  if (!domain) {
    throw new Error(`${at}.inbox: the account has no domain for ${address}`);
  }
  return insertInbox(account.store, account.clock, domain, {
    email_address: address,
    forwarding: true,
  });
}

/** A seeded email as a thread keeps it; `when` is its default time (ms). */
function seedEmail(inbox, thread, entry, at, when) {
  if (!isObject(entry)) throw new Error(`${at} must be an object`);
  const unknown = unknownKey(entry, EMAIL_KEYS);
  if (unknown) throw new Error(`${at}: ${unknown}`);
  const direction = entry.direction ?? 'inbound';
  if (!['inbound', 'outbound'].includes(direction)) {
    throw new Error(`${at}.direction must be inbound or outbound`);
  }
  const inbound = direction === 'inbound';
  if (inbound && entry.bcc !== undefined) {
    throw new Error(`${at}: a received email has no bcc`);
  }
  const receivedAt =
    entry.received_at === undefined
      ? new Date(when).toISOString()
      : seedTime(entry.received_at, `${at}.received_at`);
  const id = entry.id ?? randomUUID();
  const from =
    entry.from ?? (inbound ? 'sender@example.org' : inbox.email_address);
  return {
    id,
    direction,
    from,
    to: recipients(
      entry.to ?? (inbound ? inbox.email_address : 'delivered@resend.dev'),
    ),
    cc: recipients(entry.cc),
    bcc: recipients(entry.bcc),
    reply_to: recipients(entry.reply_to),
    subject: entry.subject ?? thread.subject,
    // unverified: the Message-ID a seeded email gets.
    message_id:
      entry.message_id ??
      `<${id}@${inbound ? (domainOf(from) ?? 'example.org') : 'resend.dev'}>`,
    html: entry.html ?? null,
    text: entry.text ?? null,
    attachments: (entry.attachments ?? []).map((a) => ({
      id: a.id ?? randomUUID(),
      filename: a.filename,
      size: a.size ?? 0,
      content_type: a.content_type ?? contentTypeOf(a.filename),
    })),
    read: entry.read ?? !inbound,
    received_at: receivedAt,
  };
}

/**
 * Seeds `setup.threads` (see `Setup` in store.mjs). An email's
 * `received_at` defaults to one second after the email listed before it,
 * the last one listed a second before the clock's start.
 */
export function seed(account, setup) {
  const list = setup.threads ?? [];
  if (!Array.isArray(list)) throw new Error('setup.threads must be an array');
  const total = list.reduce(
    (n, t) => n + (Array.isArray(t?.emails) ? t.emails.length : 0),
    0,
  );
  const start = account.clock.now();
  const emailIds = new Set();
  let k = 0;
  list.forEach((entry, i) => {
    const at = `setup.threads[${i}]`;
    if (!isObject(entry)) throw new Error(`${at} must be an object`);
    const unknown = unknownKey(entry, THREAD_KEYS);
    if (unknown) throw new Error(`${at}: ${unknown}`);
    if (!Array.isArray(entry.emails) || entry.emails.length === 0) {
      throw new Error(`${at}.emails must list one email or more`);
    }
    if (entry.folder !== undefined && !FOLDERS.includes(entry.folder)) {
      throw new Error(`${at}.folder must be one of ${FOLDERS.join(', ')}`);
    }
    const inbox = seedInbox(account, entry.inbox, at);
    if (
      entry.id !== undefined &&
      threadsOf(account.store, inbox).has(entry.id)
    ) {
      throw new Error(`${at}: the id ${entry.id} is taken`);
    }
    const thread = insertThread(account.store, inbox, {
      id: entry.id,
      subject: entry.subject ?? entry.emails[0]?.subject,
      created_at: account.clock.iso(),
    });
    thread.emails = entry.emails.map((email, j) => {
      const seeded = seedEmail(
        inbox,
        thread,
        email,
        `${at}.emails[${j}]`,
        start - (total - k++) * 1000,
      );
      if (emailIds.has(seeded.id)) {
        throw new Error(`${at}.emails[${j}]: the id ${seeded.id} is taken`);
      }
      emailIds.add(seeded.id);
      return { ...seeded, seq: nextSeq(account) };
    });
    thread.created_at = thread.emails[0].received_at;
    // `inbox` and `sent` follow from the emails; only a move changes them.
    const resting = restingFolder(thread);
    if (entry.folder === 'sent' && resting !== 'sent') {
      throw new Error(`${at}: a thread in "sent" holds only outbound emails`);
    }
    if (entry.folder === 'inbox' && resting !== 'inbox') {
      throw new Error(`${at}: a thread in "inbox" holds a received email`);
    }
    thread.folder = entry.folder ?? resting;
  });
}

// ---------- filters ----------

/**
 * The thread filters of a list or search (`folders`, `labels`, `read`)
 * as `{ folders, test }`, or `{ error }`: a label the inbox doesn't have
 * is a 404. Without `folders`: Inbox, or with `labels` Inbox, Archive and
 * Sent. A thread is in every folder one of its emails is in (the spec).
 */
function threadFilter(ctx, inbox) {
  const labels = listOf(ctx.query.labels);
  const missing = missingLabel(ctx.store, inbox, labels);
  if (missing !== undefined) return { error: labelNotFound(missing) };
  const folders =
    ctx.query.folders !== undefined
      ? listOf(ctx.query.folders)
      : labels.length > 0
        ? ['inbox', 'archive', 'sent']
        : ['inbox'];
  const read =
    ctx.query.read === undefined ? undefined : `${ctx.query.read}` === 'true';
  return {
    folders,
    test: (thread) =>
      thread.emails.some((email) =>
        folders.includes(emailFolder(thread, email)),
      ) &&
      (labels.length === 0 ||
        thread.labels.some((id) => labels.includes(id))) &&
      (read === undefined || isRead(thread) === read),
  };
}

const MAX_WORDS = 32;

/** `query` as terms: words and quoted phrases, each maybe `-` excluded. */
function parseQuery(text) {
  const terms = [];
  for (const m of String(text ?? '').matchAll(/(-?)"([^"]*)"|(-?)(\S+)/g)) {
    const words = (m[2] ?? m[4]).toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length > 0) terms.push({ exclude: Boolean(m[1] || m[3]), words });
  }
  return terms;
}

/** Whether `words` appear in `text` in a row, as whole words. */
const hasWords = (text, words) =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])${words.map(escapeRegex).join('\\s+')}(?![\\p{L}\\p{N}])`,
    'u',
  ).test(text);

/** What `query` searches in an email (the docs). */
const searchText = (email) =>
  [
    email.subject,
    email.text ?? htmlToText(email.html),
    email.from,
    ...email.to,
    ...email.cc,
    ...email.bcc,
    ...email.attachments.map((a) => a.filename),
  ]
    .filter(Boolean)
    .join('\n')
    .toLowerCase();

/**
 * Whether `part` (lower case) is in the address or the name of `value`
 * (`a@b` or `Name <a@b>`), as a search's `from`, `to`, `cc` and `bcc`
 * match (the spec).
 */
function hasPerson(value, part) {
  const parsed = parseAddress(value);
  return [parsed?.email ?? String(value), parsed?.name ?? ''].some((text) =>
    text.toLowerCase().includes(part),
  );
}

/**
 * The email filters of a search (`query`, `from`, `to`, `cc`, `bcc`,
 * `has_attachment`, `start_date`, `end_date`), which one email must meet
 * together, as `{ filtered, test }` (`filtered`: whether any is set), or
 * `{ error }`: the 422s the docs list. Every word must appear, a quoted
 * phrase as it is, and a `-` one not at all.
 */
// unverified: Resend's word matching (the fake's is whole words, any
// case) and its ranking (the fake's match is the newest email).
function emailFilter(query) {
  const count = String(query.query ?? '')
    .split(/\s+/)
    .filter(Boolean).length;
  if (count > MAX_WORDS) {
    return {
      error: validationError(
        `The \`query\` parameter must contain at most ${MAX_WORDS} words, but received ${count}.`,
      ),
    };
  }
  const bounds = {};
  for (const [key, edge] of [
    ['start_date', 'start'],
    ['end_date', 'end'],
  ]) {
    if (query[key] === undefined) continue;
    bounds[edge] = readDateBound(query[key], edge);
    if (Number.isNaN(bounds[edge])) {
      return {
        error: validationError(`The \`${key}\` must be a valid ISO 8601 date.`),
      };
    }
  }
  if (bounds.start > bounds.end) {
    return {
      error: validationError(
        'The `start_date` must be on or before the `end_date`.',
      ),
    };
  }
  const terms = parseQuery(query.query);
  const people = ['from', 'to', 'cc', 'bcc']
    .map((field) => [field, listOf(query[field]).map((v) => v.toLowerCase())])
    .filter(([, values]) => values.length > 0);
  const attachment =
    query.has_attachment === undefined
      ? undefined
      : `${query.has_attachment}` === 'true';
  return {
    filtered:
      terms.length > 0 ||
      people.length > 0 ||
      attachment !== undefined ||
      Object.keys(bounds).length > 0,
    test(email) {
      const at = Date.parse(email.received_at);
      const text = terms.length > 0 ? searchText(email) : '';
      return (
        terms.every((t) => hasWords(text, t.words) !== t.exclude) &&
        people.every(([field, values]) =>
          [email[field]]
            .flat()
            .some((a) => values.some((part) => hasPerson(a, part))),
        ) &&
        (attachment === undefined ||
          email.attachments.length > 0 === attachment) &&
        !(at < bounds.start) &&
        !(at > bounds.end)
      );
    },
  };
}

// ---------- sending ----------

/** The send fields a reply or forward shares with its request body. */
const sendFields = (body) => ({
  attachments: body.attachments ?? [],
  headers: body.headers ?? {},
});

/** 422s a reply or forward can get before anything is sent. */
const bodyError = (body) =>
  reservedHeaderError(body.headers) ?? attachmentsError(body.attachments);

/** The forwarded message under a forward's note. */
// unverified: how Resend lays out a forward.
const FORWARDED = '---------- Forwarded message ---------';
const quoted = (note, original) =>
  original === null || original === undefined
    ? (note ?? null)
    : [note, FORWARDED, original].filter((part) => part != null).join('\n');

const sent = (result) => result.error ?? reply(200, { id: result.email.id });

// ---------- overrides ----------

/** Applies `change(labels, ids)` to the path's thread's label ids. */
function changeLabels(ctx, ids, change) {
  const { inbox, thread, error } = threadAt(ctx);
  if (error) return error;
  const missing = missingLabel(ctx.store, inbox, ids);
  if (missing !== undefined) return labelNotFound(missing);
  thread.labels = [...new Set(change(thread.labels, ids))];
  return reply(200, {
    object: 'list',
    data: threadLabels(ctx.store, inbox, thread),
  });
}

const THREAD = '/inboxes/{inbox_id}/threads/{thread_id}';
const EMAIL = `${THREAD}/emails/{email_id}`;

export const overrides = {
  'GET /inboxes/{inbox_id}/threads'(ctx) {
    const { inbox, error } = inboxAt(ctx);
    if (error) return error;
    const filter = threadFilter(ctx, inbox);
    if (filter.error) return filter.error;
    const threads = byActivity(threadsOf(ctx.store, inbox).values());
    return cursorPage(
      ctx.query,
      threads.filter(filter.test),
      (thread) => threadListView(ctx.store, inbox, thread),
      'a thread',
    );
  },

  /**
   * `matched_email_id` is the newest email that meets the filters. With an
   * email filter set, that email must itself be in a folder searched (the
   * spec): for `sent`, one the inbox sent.
   */
  'GET /inboxes/{inbox_id}/threads/search'(ctx) {
    const { inbox, error } = inboxAt(ctx);
    if (error) return error;
    const emails = emailFilter(ctx.query);
    if (emails.error) return emails.error;
    const threads = threadFilter(ctx, inbox);
    if (threads.error) return threads.error;
    const rows = [];
    for (const thread of byActivity(threadsOf(ctx.store, inbox).values())) {
      if (!threads.test(thread)) continue;
      const matched = thread.emails.findLast(
        (email) =>
          emails.test(email) &&
          (!emails.filtered ||
            threads.folders.includes(emailFolder(thread, email))),
      );
      if (matched) rows.push({ id: thread.id, thread, matched });
    }
    return cursorPage(
      ctx.query,
      rows,
      ({ thread, matched }) => ({
        ...threadListView(ctx.store, inbox, thread),
        matched_email_id: matched.id,
      }),
      'a thread',
    );
  },

  [`GET ${THREAD}`](ctx) {
    const { inbox, thread, error } = threadAt(ctx);
    return error ?? reply(200, threadView(ctx.store, inbox, thread));
  },

  /**
   * `read` marks every email; `folder` moves the thread. Moved to Inbox, a
   * thread that holds no received email goes to Sent, which is assigned,
   * not set (the docs).
   */
  // unverified: Resend's folder for such a thread moved to Inbox.
  [`PATCH ${THREAD}`](ctx) {
    const { inbox, thread, error } = threadAt(ctx);
    if (error) return error;
    const { read, folder } = ctx.body;
    if (read !== undefined) {
      for (const email of thread.emails) email.read = read;
    }
    if (folder !== undefined) {
      thread.folder = folder === 'inbox' ? restingFolder(thread) : folder;
    }
    return reply(200, threadView(ctx.store, inbox, thread));
  },

  /** Moves the thread to Trash; `deleted` is false if it was there. */
  [`DELETE ${THREAD}`](ctx) {
    const { thread, error } = threadAt(ctx);
    if (error) return error;
    const deleted = thread.folder !== 'trash';
    thread.folder = 'trash';
    return reply(200, { object: 'inbox_thread', id: thread.id, deleted });
  },

  /** All or nothing: an unknown label is a 404 and changes nothing. */
  [`POST ${THREAD}/labels`]: (ctx) =>
    changeLabels(ctx, ctx.body.labels, (had, ids) => [...had, ...ids]),
  [`PUT ${THREAD}/labels`]: (ctx) =>
    changeLabels(ctx, ctx.body.labels, (_, ids) => ids),
  [`DELETE ${THREAD}/labels/{label_id}`]: (ctx) =>
    changeLabels(ctx, [ctx.params.label_id], (had, [id]) =>
      had.filter((label) => label !== id),
    ),

  /** Oldest first. */
  [`GET ${THREAD}/emails`](ctx) {
    const { thread, error } = threadAt(ctx);
    if (error) return error;
    return cursorPage(ctx.query, thread.emails, inboxEmailView, 'an email');
  },

  [`GET ${EMAIL}`](ctx) {
    const { email, error } = threadEmailAt(ctx);
    return error ?? reply(200, inboxEmailView(email));
  },

  /**
   * To the email's Reply-To or sender, or for one the inbox sent its `to`
   * (`replyRecipients`; `reply_all` changes that for a sent email), a 422
   * when that leaves no one (the spec); with `reply_all`, the others on
   * it are copied (`replyCc`). The subject defaults to the thread's with
   * `Re:`.
   */
  [`POST ${EMAIL}/reply`](ctx) {
    const { inbox, thread, email, error } = threadEmailAt(ctx);
    if (error) return error;
    const { body } = ctx;
    const problem = addressesError(body, ['cc', 'bcc']) ?? bodyError(body);
    if (problem) return problem;
    if (
      ![body.html, body.text].some(
        (v) => typeof v === 'string' && v.trim() !== '',
      )
    ) {
      // unverified: the wording.
      return validationError(
        'At least one of `html` or `text` must contain more than whitespace.',
      );
    }
    const replyAll = body.reply_all === true;
    const to = replyRecipients(inbox, email, replyAll);
    if (to.length === 0) {
      // unverified: the wording.
      return validationError('No recipient could be found for the reply.');
    }
    const cc = replyCc(inbox, email, to, recipients(body.cc), replyAll);
    const bcc = recipients(body.bcc);
    const tooMany = recipientsError(to, cc, bcc);
    if (tooMany) return tooMany;
    return sent(
      sendFromInbox(ctx, inbox, thread, {
        to,
        cc,
        bcc,
        subject: body.subject ?? prefixed('Re:', thread.subject),
        html: body.html,
        text: body.text,
        ...sendFields(body),
      }),
    );
  },

  /**
   * The email with its attachments, and the note above it; the subject
   * defaults to the thread's with `Fwd:`. An attachment the original
   * took from a URL can't be forwarded (the docs).
   */
  [`POST ${EMAIL}/forward`](ctx) {
    const { inbox, thread, email, error } = threadEmailAt(ctx);
    if (error) return error;
    const { body } = ctx;
    const problem =
      addressesError(body, ['to', 'cc', 'bcc']) ?? bodyError(body);
    if (problem) return problem;
    if (email.attachments.some((a) => a.path !== undefined)) {
      // unverified: the wording.
      return validationError(
        'An attachment sent from a URL (`path`) can’t be forwarded.',
      );
    }
    const to = recipients(body.to);
    const cc = recipients(body.cc);
    const bcc = recipients(body.bcc);
    const tooMany = recipientsError(to, cc, bcc);
    if (tooMany) return tooMany;
    return sent(
      sendFromInbox(ctx, inbox, thread, {
        to,
        cc,
        bcc,
        subject: body.subject ?? prefixed('Fwd:', thread.subject),
        html: quoted(body.html, email.html),
        text: quoted(body.text, email.text ?? htmlToText(email.html)),
        ...sendFields(body),
        forwarded: email.attachments,
      }),
    );
  },
};
