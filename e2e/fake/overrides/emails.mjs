import { randomBytes } from 'node:crypto';
import { fakeError, notFound, validationError } from '../errors.mjs';
import { listReply, reply } from './contacts-store.mjs';
import { emailMetrics } from './email-metrics.mjs';
import {
  addToOutbox,
  attachmentView,
  DAY_MS,
  DEFAULT_SENDER_DOMAIN,
  domainOf,
  emitEmailEvents,
  findEmail,
  isVerifiedSender,
  parseAddress,
  parseScheduledAt,
  quotaError,
  recipients,
  settleEmails,
} from './outbox.mjs';
import { seedReceived } from './receiving.mjs';

/**
 * The emails area: sending (single and batch, with templates, scheduling,
 * the daily quota and the domain check), reading, rescheduling, canceling
 * and sharing sent emails, their attachments and metrics. It also seeds
 * `setup.received` (see receiving.mjs). The outbox itself is in outbox.mjs.
 */

export const TEMPLATES = '/templates';
const MAX_BATCH = 100;
/** Base64 attachment content per email, at most (Resend's docs: 40MB). */
const MAX_ATTACHMENT_CHARS = 40 * 1024 * 1024;
const MAX_SHARE_MS = 2 * DAY_MS;

// ---------- templates ----------

/** The stored template with this id or alias. */
export function findTemplate(store, idOrAlias) {
  const templates = store.collection(TEMPLATES);
  return (
    templates.get(idOrAlias) ??
    [...templates.values()].find((t) => t.alias === idOrAlias)
  );
}

/**
 * `{{{KEY}}}` in `source` filled from `variables`, then from the template
 * variables' `fallback_value`; an unknown key renders empty.
 */
// unverified: a variable with neither a value nor a fallback renders empty
// (Task 12 owns checking the required ones).
export function renderTemplate(source, variables = {}, definitions = []) {
  if (typeof source !== 'string') return source;
  return source.replace(/\{\{\{\s*([A-Za-z0-9_]+)\s*\}\}\}/g, (_, key) => {
    const value =
      variables[key] ?? definitions.find((d) => d?.key === key)?.fallback_value;
    return value === undefined || value === null ? '' : String(value);
  });
}

/**
 * A send with `template` as the plain email it becomes: `from`,
 * `subject` and `reply_to` from the template unless the send has them, and
 * the template's HTML and text rendered with the send's variables.
 */
function applyTemplate(store, email) {
  const template = findTemplate(store, email.template.id);
  // unverified: Resend's status and wording for an unknown template.
  if (!template) return { error: notFound('Template not found') };
  const definitions = Array.isArray(template.variables)
    ? template.variables
    : [];
  const variables = email.template.variables ?? {};
  const { template: _, ...out } = email;
  out.template_id = template.id;
  out.from ??= template.from;
  out.subject ??= template.subject;
  out.reply_to ??= template.reply_to;
  out.html = renderTemplate(template.html, variables, definitions);
  if (typeof template.text === 'string') {
    out.text = renderTemplate(template.text, variables, definitions);
  }
  return { email: out };
}

// ---------- sending ----------

const badAddress = (field) =>
  validationError(
    `Invalid \`${field}\` field. The email address needs to follow the \`email@example.com\` or \`Name <email@example.com>\` format.`,
  );

function checkAttachments(attachments) {
  if (attachments === undefined) return undefined;
  let chars = 0;
  for (const attachment of attachments) {
    if (attachment.content === undefined && attachment.path === undefined) {
      // unverified: Resend's wording for an attachment with neither.
      return validationError('Each attachment needs `content` or `path`.');
    }
    if (typeof attachment.content === 'string') {
      chars += attachment.content.length;
    }
  }
  if (chars > MAX_ATTACHMENT_CHARS) {
    return validationError('Attachments can be at most 40MB per email.');
  }
  return undefined;
}

/**
 * A send request checked the way Resend does, as `{ email }` ready for
 * `addToOutbox`, or `{ error }`.
 */
// unverified: the order of the checks, and the `Missing` wordings.
function prepareEmail(ctx, body) {
  let email = { ...body };
  if (email.template !== undefined) {
    // The spec: with a template, "do not include html or text".
    // unverified: that Resend answers 422, and its wording.
    if (email.html !== undefined || email.text !== undefined) {
      return {
        error: validationError(
          'The `html` and `text` fields cannot be used with `template`.',
        ),
      };
    }
    const applied = applyTemplate(ctx.store, email);
    if (applied.error) return applied;
    email = applied.email;
  }
  if (!email.from) return { error: validationError('Missing `from` field.') };
  if (!email.subject) {
    return { error: validationError('Missing `subject` field.') };
  }
  if (recipients(email.to).length === 0) {
    return { error: validationError('Missing `to` field.') };
  }
  if (!parseAddress(email.from)) return { error: badAddress('from') };
  for (const field of ['to', 'cc', 'bcc', 'reply_to']) {
    if (recipients(email[field]).some((address) => !parseAddress(address))) {
      return { error: badAddress(field) };
    }
  }
  if (!isVerifiedSender(ctx.account, email.from)) {
    // unverified: wording as Resend words it for the onboarding domain.
    return {
      error: fakeError(
        403,
        'validation_error',
        `The ${domainOf(email.from)} domain is not verified. Please, add and verify your domain on https://resend.com/domains`,
      ),
    };
  }
  if (email.scheduled_at !== undefined) {
    const when = parseScheduledAt(email.scheduled_at, ctx.clock.now());
    if (when.error) return { error: validationError(when.error) };
    email.scheduled_at = when.at;
  }
  const attachments = checkAttachments(email.attachments);
  return attachments ? { error: attachments } : { email };
}

/** Stores a checked email, plays its events and answers its id. */
function deliver(ctx, email) {
  const stored = addToOutbox(ctx.account, email, ctx);
  emitEmailEvents(ctx, stored);
  return { id: stored.id };
}

// ---------- views ----------

/** A sent email in a list: no bodies. */
const listView = (email) => ({
  id: email.id,
  to: email.to,
  from: email.from,
  created_at: email.created_at,
  subject: email.subject,
  bcc: email.bcc,
  cc: email.cc,
  reply_to: email.reply_to,
  last_event: email.last_event,
  scheduled_at: email.scheduled_at,
});

const emailView = (email) => ({
  object: 'email',
  ...listView(email),
  message_id: email.message_id,
  html: email.html,
  text: email.text,
  tags: email.tags,
});

const emailMissing = () => notFound('Email not found');

/** The email a path's `email_id` names, or a 404. */
function emailAt(ctx) {
  const email = findEmail(ctx.account, ctx.params.email_id);
  return email ? { email } : { error: emailMissing() };
}

// unverified: Resend's wording; the live run saw "not scheduled" in it.
const notScheduled = (action) =>
  validationError(
    `The email is not scheduled, so it cannot be ${action}. Only scheduled emails can be ${action}.`,
  );

// unverified: the units Resend's share endpoint reads.
const SHARE_UNITS = {
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: DAY_MS,
};

/** `10m`, `2 hours`, `1 day` as milliseconds, or undefined. */
function readDuration(text) {
  const match =
    /^(\d+(?:\.\d+)?)\s*(s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?)$/i.exec(
      String(text).trim(),
    );
  if (!match) return undefined;
  return Number(match[1]) * SHARE_UNITS[match[2][0].toLowerCase()];
}

// ---------- overrides ----------

const handlers = {
  'POST /emails'(ctx) {
    const prepared = prepareEmail(ctx, ctx.body);
    if (prepared.error) return prepared.error;
    const quota = quotaError(ctx.account, 1);
    if (quota) return quota;
    return reply(200, deliver(ctx, prepared.email));
  },

  'POST /emails/batch'(ctx) {
    const emails = ctx.body;
    // unverified: Resend's wordings for the batch size and attachments.
    if (emails.length === 0) {
      return validationError('A batch needs at least one email.');
    }
    if (emails.length > MAX_BATCH) {
      return validationError(
        `A batch can have at most ${MAX_BATCH} emails (got ${emails.length}).`,
      );
    }
    if (emails.some((email) => email.attachments !== undefined)) {
      return validationError(
        'The `attachments` field is not supported for batch emails.',
      );
    }
    const mode = String(
      ctx.headers['x-batch-validation'] ?? 'strict',
    ).toLowerCase();
    if (!['strict', 'permissive'].includes(mode)) {
      return validationError(
        'The `x-batch-validation` header must be `strict` or `permissive`.',
      );
    }
    const prepared = emails.map((email) => prepareEmail(ctx, email));
    if (mode === 'strict') {
      const failed = prepared.find((p) => p.error);
      if (failed) return failed.error;
    }
    const good = prepared.filter((p) => !p.error);
    // unverified: a permissive batch counts only the emails it sends
    // against the quota.
    const quota = quotaError(ctx.account, good.length);
    if (quota) return quota;
    const data = good.map((p) => deliver(ctx, p.email));
    if (mode === 'strict') return reply(200, { data });
    const errors = prepared.flatMap((p, index) =>
      p.error ? [{ index, message: p.error.body.message }] : [],
    );
    return reply(200, { data, errors });
  },

  'GET /emails'(ctx) {
    return listReply(ctx.query, ctx.account.outbox, listView);
  },

  'GET /emails/{email_id}'(ctx) {
    const { email, error } = emailAt(ctx);
    return error ?? reply(200, emailView(email));
  },

  'PATCH /emails/{email_id}'(ctx) {
    const { email, error } = emailAt(ctx);
    if (error) return error;
    if (email.last_event !== 'scheduled') return notScheduled('updated');
    const value = ctx.body?.scheduled_at;
    if (value === undefined) {
      return validationError('Missing `scheduled_at` field.');
    }
    const when = parseScheduledAt(value, ctx.clock.now());
    if (when.error) return validationError(when.error);
    email.scheduled_at = when.at;
    return reply(200, { object: 'email', id: email.id });
  },

  'POST /emails/{email_id}/cancel'(ctx) {
    const { email, error } = emailAt(ctx);
    if (error) return error;
    if (email.last_event !== 'scheduled') return notScheduled('canceled');
    email.last_event = 'canceled';
    return reply(200, { object: 'email', id: email.id });
  },

  'POST /emails/{email_id}/share'(ctx) {
    const { email, error } = emailAt(ctx);
    if (error) return error;
    const value = ctx.body?.expires_in ?? '48h';
    const ms = readDuration(value);
    if (ms === undefined || ms <= 0) {
      return validationError(
        'Invalid `expires_in` field. Use a duration such as 10m, 2 hours or 1 day.',
      );
    }
    if (ms > MAX_SHARE_MS) {
      return validationError('The `expires_in` must not exceed 48 hours.');
    }
    // unverified: what the share token looks like.
    const token = randomBytes(24).toString('base64url');
    return reply(200, {
      object: 'email',
      id: email.id,
      url: `https://resend.com/shared?token=${token}`,
    });
  },

  'GET /emails/{email_id}/attachments'(ctx) {
    const { email, error } = emailAt(ctx);
    if (error) return error;
    const path = `/emails/${email.id}/attachments`;
    // Newest-first paging over the reversed list keeps the send order.
    // unverified: that Resend lists an email's attachments in send order.
    return listReply(ctx.query, [...email.attachments].reverse(), (a) =>
      attachmentView(ctx, a, path),
    );
  },

  'GET /emails/{email_id}/attachments/{attachment_id}'(ctx) {
    const { email, error } = emailAt(ctx);
    if (error) return error;
    const attachment = email.attachments.find(
      (a) => a.id === ctx.params.attachment_id,
    );
    if (!attachment) return notFound('Attachment not found');
    return reply(
      200,
      attachmentView(ctx, attachment, `/emails/${email.id}/attachments`),
    );
  },

  'GET /emails/metrics'(ctx) {
    return emailMetrics(ctx);
  },
};

/** Every override first sends the scheduled emails that are due. */
export const overrides = Object.fromEntries(
  Object.entries(handlers).map(([key, handler]) => [
    key,
    (ctx) => {
      settleEmails(ctx.account, ctx);
      return handler(ctx);
    },
  ]),
);

// ---------- setup ----------

/** The `setup` keys `seed` handles (see `Setup` in store.mjs). */
export const setupKeys = ['received'];

/**
 * Seeds a new account: `setup.received` (see receiving.mjs), and the
 * sender domain it may use without a domain of its own — `example.com`,
 * unless the setup lists `domains` (Task 11), which then decide alone.
 */
export function seed(account, setup) {
  account.defaultSenderDomain =
    setup.domains === undefined ? DEFAULT_SENDER_DOMAIN : null;
  seedReceived(account, setup.received);
}
