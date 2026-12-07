import { randomUUID } from 'node:crypto';
import { notFound, validationError } from '../errors.mjs';
import { isObject, listReply, reply } from './contacts-store.mjs';
import {
  attachmentView,
  contentTypeOf,
  listOf,
  parseAddress,
  readDateBound,
  recipients,
} from './outbox.mjs';

/**
 * Received (inbound) emails: they only come from a case's
 * `setup.received` (seeded by the emails area), stored by id under
 * `/emails/receiving`.
 */

export const RECEIVED = '/emails/receiving';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A setup attachment as stored; `content` is base64 and becomes bytes. */
function receivedAttachment(attachment) {
  const content =
    typeof attachment.content === 'string'
      ? Buffer.from(attachment.content, 'base64')
      : Buffer.alloc(0);
  const out = {
    id: attachment.id ?? randomUUID(),
    filename: attachment.filename ?? null,
    size: attachment.size ?? content.length,
    content_type: attachment.content_type ?? contentTypeOf(attachment.filename),
    content_disposition:
      attachment.content_disposition ??
      (attachment.content_id ? 'inline' : 'attachment'),
  };
  if (attachment.content_id) out.content_id = attachment.content_id;
  Object.defineProperty(out, 'content', { value: content, enumerable: false });
  return out;
}

/**
 * Seeds `setup.received`, listed in any order; each needs `from` and `to`.
 * Throws, naming the entry, on a bad one.
 */
export function seedReceived(account, list) {
  if (list === undefined) return;
  if (!Array.isArray(list)) throw new Error('setup.received must be an array');
  const items = account.store.collection(RECEIVED);
  list.forEach((entry, i) => {
    const fail = (why) => {
      throw new Error(`setup.received[${i}]: ${why}`);
    };
    if (!isObject(entry)) fail('not an object');
    if (!parseAddress(entry.from)) fail('needs a from address');
    const to = recipients(entry.to);
    if (to.length === 0 || to.some((a) => !parseAddress(a))) {
      fail('needs to addresses');
    }
    const id = entry.id ?? randomUUID();
    if (!UUID.test(id)) fail(`the id ${id} is not a UUID`);
    if (items.has(id)) fail(`the id ${id} is used twice`);
    const created = entry.created_at ?? account.clock.iso();
    if (Number.isNaN(Date.parse(created))) {
      fail(`created_at ${JSON.stringify(created)} is not an ISO date`);
    }
    const attachments = entry.attachments ?? [];
    if (!Array.isArray(attachments) || !attachments.every(isObject)) {
      fail('attachments must be an array of objects');
    }
    items.set(id, {
      id,
      from: entry.from,
      to,
      cc: recipients(entry.cc),
      bcc: recipients(entry.bcc),
      reply_to: recipients(entry.reply_to),
      received_for: recipients(entry.received_for ?? to),
      subject: entry.subject ?? '',
      html: entry.html ?? null,
      text: entry.text ?? null,
      headers: entry.headers ?? null,
      // unverified: the Message-ID of a received email is the sender's.
      message_id: entry.message_id ?? `<${id}@mail.example.com>`,
      created_at: new Date(Date.parse(created)).toISOString(),
      attachments: attachments.map(receivedAttachment),
    });
  });
}

/** The received emails, oldest first. */
const receivedOf = (store) =>
  [...store.collection(RECEIVED).values()].sort(
    (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at),
  );

const attachmentSummary = (a) => {
  const out = {
    id: a.id,
    filename: a.filename,
    content_type: a.content_type,
    content_disposition: a.content_disposition,
    size: a.size,
  };
  if (a.content_id) out.content_id = a.content_id;
  return out;
};

const listView = (email) => ({
  id: email.id,
  to: email.to,
  from: email.from,
  created_at: email.created_at,
  subject: email.subject,
  bcc: email.bcc,
  cc: email.cc,
  reply_to: email.reply_to,
  message_id: email.message_id,
  attachments: email.attachments.map(attachmentSummary),
});

/** `cid:` references in the HTML as `data:` URIs of the attachments. */
function inlineImages(html, attachments) {
  if (typeof html !== 'string') return html;
  return html.replace(/cid:([^"'\s>)]+)/g, (reference, contentId) => {
    const attachment = attachments.find((a) => a.content_id === contentId);
    return attachment
      ? `data:${attachment.content_type};base64,${attachment.content.toString('base64')}`
      : reference;
  });
}

const emailMissing = () => notFound('Email not found');

const handlers = {
  'GET /emails/receiving'(ctx) {
    const to = listOf(ctx.query.to);
    const bounds = {};
    for (const [field, edge] of [
      ['start_date', 'start'],
      ['end_date', 'end'],
    ]) {
      if (ctx.query[field] === undefined) continue;
      bounds[edge] = readDateBound(ctx.query[field], edge);
      if (Number.isNaN(bounds[edge])) {
        // unverified: Resend's wording for an unreadable date.
        return validationError(
          `Invalid \`${field}\` field. Use a date such as 2026-11-01 or an ISO 8601 timestamp.`,
        );
      }
    }
    if (bounds.start > bounds.end) {
      return validationError(
        'The `start_date` must be on or before the `end_date`.',
      );
    }
    const items = receivedOf(ctx.store).filter((email) => {
      const at = Date.parse(email.created_at);
      return (
        // Exact match, case included (the node's To filter says so).
        (to.length === 0 || email.to.some((a) => to.includes(a))) &&
        (bounds.start === undefined || at >= bounds.start) &&
        (bounds.end === undefined || at <= bounds.end)
      );
    });
    return listReply(ctx.query, items, listView);
  },

  'GET /emails/receiving/{email_id}'(ctx) {
    const email = ctx.store.collection(RECEIVED).get(ctx.params.email_id);
    if (!email) return emailMissing();
    // Resend's docs: `data_uri` by default, echoed as `html_format`.
    const format = ctx.query.html_format ?? 'data_uri';
    return reply(200, {
      object: 'email',
      ...listView(email),
      received_for: email.received_for,
      html:
        format === 'cid'
          ? email.html
          : inlineImages(email.html, email.attachments),
      html_format: format,
      text: email.text,
      headers: email.headers,
    });
  },

  'GET /emails/receiving/{email_id}/attachments'(ctx) {
    const email = ctx.store.collection(RECEIVED).get(ctx.params.email_id);
    if (!email) return emailMissing();
    const path = `/emails/receiving/${email.id}/attachments`;
    // Newest-first paging over the reversed list keeps the setup's order.
    // unverified: that Resend lists an email's attachments in that order.
    return listReply(ctx.query, [...email.attachments].reverse(), (a) =>
      attachmentView(ctx, a, path),
    );
  },

  'GET /emails/receiving/{email_id}/attachments/{attachment_id}'(ctx) {
    const email = ctx.store.collection(RECEIVED).get(ctx.params.email_id);
    if (!email) return emailMissing();
    const attachment = email.attachments.find(
      (a) => a.id === ctx.params.attachment_id,
    );
    if (!attachment) return notFound('Attachment not found');
    return reply(
      200,
      attachmentView(
        ctx,
        attachment,
        `/emails/receiving/${email.id}/attachments`,
      ),
    );
  },
};

export const overrides = handlers;
