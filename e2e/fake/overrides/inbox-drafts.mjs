import { randomUUID } from 'node:crypto';
import { fakeError, notFound, validationError } from '../errors.mjs';
import { htmlToText } from './broadcasts-store.mjs';
import { reply } from './contacts-store.mjs';
import {
  attachmentsError,
  cursorPage,
  draftsOf,
  inboxAt,
  nextSeq,
  prefixed,
  recipientsError,
  replyRecipients,
  reservedHeaderError,
  sendFromInbox,
  threadsOf,
  unsentDrafts,
} from './inboxes-store.mjs';
import { addressesError, recipients, storeAttachment } from './outbox.mjs';

/**
 * Inbox drafts (inboxes-store.mjs): a standalone draft starts a thread
 * when sent; a reply draft (`thread_id` and `reply_to_email_id`) goes to
 * the end of its thread, one unsent draft per email. A sent draft stays,
 * with its `email_id`, out of the list, and can't change any more.
 */

/** How much of its text a draft shows in a list (`snippet`). */
// unverified: the length; the docs' example is a short text, whole.
const SNIPPET_LENGTH = 100;

const draftAttachmentView = (a) => ({
  id: a.id,
  filename: a.filename,
  content_type: a.content_type,
  size: a.size,
});

const draftView = (d) => ({
  object: 'inbox_draft',
  id: d.id,
  type: d.type,
  to: d.to && [...d.to],
  cc: [...d.cc],
  bcc: [...d.bcc],
  subject: d.subject,
  html: d.html,
  text: d.text,
  thread_id: d.thread_id,
  reply_to_email_id: d.reply_to_email_id,
  email_id: d.email_id,
  created_at: d.created_at,
  updated_at: d.updated_at,
  attachments: d.attachments.map(draftAttachmentView),
});

function draftListView(d) {
  const text = d.text || htmlToText(d.html);
  return {
    id: d.id,
    type: d.type,
    to: d.to && [...d.to],
    cc: [...d.cc],
    bcc: [...d.bcc],
    subject: d.subject,
    snippet: text ? text.slice(0, SNIPPET_LENGTH) : null,
    thread_id: d.thread_id,
    reply_to_email_id: d.reply_to_email_id,
    updated_at: d.updated_at,
    attachments: d.attachments.map(draftAttachmentView),
  };
}

/** The path's draft as `{ inbox, draft }`, or `{ error }`. */
function draftAt(ctx) {
  const { inbox, error } = inboxAt(ctx);
  if (error) return { error };
  const draft = draftsOf(ctx.store, inbox).get(ctx.params.draft_id);
  // unverified: the wording.
  return draft ? { inbox, draft } : { error: notFound('Draft not found.') };
}

/** The 409 for a draft that was sent (the docs). */
// unverified: the error's name and wording.
const alreadySent = () =>
  fakeError(409, 'validation_error', 'This draft has already been sent.');

/**
 * Sets the fields `body` has on `draft`; `null` clears one. Of an
 * attachment with both `content` and `path`, the content is kept (the
 * docs).
 */
function applyFields(draft, body) {
  if ('to' in body) draft.to = body.to === null ? null : recipients(body.to);
  for (const field of ['cc', 'bcc']) {
    if (field in body) draft[field] = recipients(body[field]);
  }
  for (const field of ['subject', 'html', 'text']) {
    if (field in body) draft[field] = body[field];
  }
  if ('attachments' in body) {
    draft.attachments = (body.attachments ?? []).map((a) =>
      storeAttachment(a.content === undefined ? a : { ...a, path: undefined }),
    );
  }
}

/** Whether a draft has a recipient or content (the Create Draft docs). */
const hasSomething = (d) =>
  (d.to?.length ?? 0) + d.cc.length + d.bcc.length > 0 ||
  [d.subject, d.html, d.text].some((v) => typeof v === 'string' && v !== '') ||
  d.attachments.length > 0;

/** A stored attachment as a send request has it. */
const asSent = (a) => ({
  filename: a.filename,
  content_type: a.content_type,
  ...(a.content === undefined ? {} : { content: a.content.toString('base64') }),
  ...(a.path === undefined ? {} : { path: a.path }),
});

/** Why a draft can't be sent yet (the Send Draft docs), or undefined. */
// unverified: the wording.
function unsendable(draft) {
  if (!draft.to?.length) return 'The draft needs a `to` recipient to be sent.';
  if (!draft.html && !draft.text) {
    return 'The draft needs `html` or `text` to be sent.';
  }
  if (draft.type === 'standalone' && !draft.subject) {
    return 'The draft needs a `subject` to be sent.';
  }
  return undefined;
}

const DRAFT = '/inboxes/{inbox_id}/drafts/{draft_id}';

export const overrides = {
  /**
   * Unsent drafts, most recently updated first; at one instant, the one
   * that changed last first (`seq`).
   */
  'GET /inboxes/{inbox_id}/drafts'(ctx) {
    const { inbox, error } = inboxAt(ctx);
    if (error) return error;
    const drafts = unsentDrafts(ctx.store, inbox).sort(
      (a, b) =>
        Date.parse(b.updated_at) - Date.parse(a.updated_at) || b.seq - a.seq,
    );
    return cursorPage(ctx.query, drafts, draftListView, 'a draft');
  },

  /**
   * A reply draft's `to` defaults to the reply's recipients. An email
   * that has an unsent reply draft gets that draft's id back with a 200,
   * and only its attachments change (the docs).
   */
  'POST /inboxes/{inbox_id}/drafts'(ctx) {
    const { inbox, error } = inboxAt(ctx);
    if (error) return error;
    const body = ctx.body ?? {};
    const problem =
      addressesError(body, ['to', 'cc', 'bcc']) ??
      attachmentsError(body.attachments, { draft: true });
    if (problem) return problem;
    const { thread_id: threadId, reply_to_email_id: emailId } = body;
    if ((threadId === undefined) !== (emailId === undefined)) {
      // unverified: the wording.
      return validationError(
        'The `thread_id` and `reply_to_email_id` fields must be sent together.',
      );
    }
    const drafts = draftsOf(ctx.store, inbox);
    const now = ctx.clock.iso();
    let original;
    if (threadId !== undefined) {
      const thread = threadsOf(ctx.store, inbox).get(threadId);
      // unverified: the wording of these 404s.
      if (!thread) return notFound('Thread not found.');
      original = thread.emails.find((email) => email.id === emailId);
      if (!original) return notFound('Email not found.');
      const existing = unsentDrafts(ctx.store, inbox).find(
        (draft) => draft.reply_to_email_id === emailId,
      );
      if (existing) {
        if ('attachments' in body) {
          applyFields(existing, { attachments: body.attachments });
          existing.updated_at = now;
          existing.seq = nextSeq(ctx.account);
        }
        return reply(200, { object: 'inbox_draft', id: existing.id });
      }
    }
    const draft = {
      id: randomUUID(),
      type: original ? 'reply' : 'standalone',
      to: null,
      cc: [],
      bcc: [],
      subject: null,
      html: null,
      text: null,
      thread_id: threadId ?? null,
      reply_to_email_id: emailId ?? null,
      email_id: null,
      attachments: [],
      created_at: now,
      updated_at: now,
      seq: nextSeq(ctx.account),
    };
    applyFields(draft, body);
    if (original) {
      if (body.to === undefined || body.to === null) {
        draft.to = replyRecipients(inbox, original);
      }
      if (draft.subject === null) draft.subject = '';
      if (draft.html === null && draft.text === null) draft.text = '';
    }
    if (!hasSomething(draft)) {
      // unverified: the wording.
      return validationError(
        'At least one of `to`, `cc`, `bcc`, `subject`, `text`, `html` or `attachments` must be non-empty.',
      );
    }
    const tooMany = recipientsError(draft.to ?? [], draft.cc, draft.bcc);
    if (tooMany) return tooMany;
    drafts.set(draft.id, draft);
    return reply(201, { object: 'inbox_draft', id: draft.id });
  },

  [`GET ${DRAFT}`](ctx) {
    const { draft, error } = draftAt(ctx);
    return error ?? reply(200, draftView(draft));
  },

  /**
   * Sets the fields sent (the docs): `html` or `text` replaces both, and
   * the draft must keep something.
   */
  [`PATCH ${DRAFT}`](ctx) {
    const { draft, error } = draftAt(ctx);
    if (error) return error;
    if (draft.email_id !== null) return alreadySent();
    const problem =
      addressesError(ctx.body, ['to', 'cc', 'bcc']) ??
      attachmentsError(ctx.body.attachments, { draft: true });
    if (problem) return problem;
    // `html` or `text` replaces both: the one left out becomes null.
    const { body } = ctx;
    const both = 'html' in body || 'text' in body;
    const next = { ...draft };
    applyFields(next, both ? { html: null, text: null, ...body } : body);
    if (!hasSomething(next)) {
      // unverified: the wording.
      return validationError(
        'After the update, the draft must still have at least one non-empty field.',
      );
    }
    const tooMany = recipientsError(next.to ?? [], next.cc, next.bcc);
    if (tooMany) return tooMany;
    Object.assign(draft, next, {
      updated_at: ctx.clock.iso(),
      seq: nextSeq(ctx.account),
    });
    return reply(200, { object: 'inbox_draft', id: draft.id });
  },

  [`DELETE ${DRAFT}`](ctx) {
    const { inbox, draft, error } = draftAt(ctx);
    if (error) return error;
    if (draft.email_id !== null) return alreadySent();
    draftsOf(ctx.store, inbox).delete(draft.id);
    return reply(200, { object: 'inbox_draft', id: draft.id, deleted: true });
  },

  /**
   * Sends the draft from the inbox: a reply draft to the end of its
   * thread, its subject defaulting to the thread's with `Re:`; any other
   * draft into a new thread in Sent.
   */
  [`POST ${DRAFT}/send`](ctx) {
    const { inbox, draft, error } = draftAt(ctx);
    if (error) return error;
    if (draft.email_id !== null) return alreadySent();
    const headers = ctx.body?.headers ?? {};
    const problem = reservedHeaderError(headers);
    if (problem) return problem;
    const why = unsendable(draft);
    if (why) return validationError(why);
    const thread =
      draft.thread_id === null
        ? null
        : (threadsOf(ctx.store, inbox).get(draft.thread_id) ?? null);
    const result = sendFromInbox(ctx, inbox, thread, {
      to: draft.to,
      cc: draft.cc,
      bcc: draft.bcc,
      subject: draft.subject || prefixed('Re:', thread?.subject),
      html: draft.html,
      text: draft.text,
      attachments: draft.attachments.map(asSent),
      headers,
    });
    if (result.error) return result.error;
    draft.email_id = result.email.id;
    return reply(200, { id: result.email.id });
  },
};
