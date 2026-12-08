import { randomUUID } from 'node:crypto';
import { fakeError, validationError } from '../errors.mjs';
import { canSendFrom, findDomainByName } from './domains-store.mjs';

/**
 * Sent emails, shared by every area that sends one (emails, batches,
 * broadcasts, Send and Wait). Each email lives in `account.outbox`, oldest
 * first, as stored by `addToOutbox`:
 *
 * `{ id, from, to, cc, bcc, reply_to, subject, html, text, headers, tags,
 *   attachments, scheduled_at, created_at, last_event, idempotencyKey,
 *   message_id, template_id, broadcast_id, topic_id }`
 *
 * `to`, `cc`, `bcc` and `reply_to` are arrays; `html` and `text` are null
 * when not sent; each attachment is `{ id, filename, size, content_type,
 * content_disposition, content_id?, path? }` with its bytes in a hidden
 * `content`. `emitEmailEvents` then plays what happens to the email.
 */

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
/** How many days ahead an email can be scheduled (Resend's scheduling docs). */
const MAX_SCHEDULE_DAYS = 30;

// ---------- addresses ----------

// unverified: Resend's exact address rule; this one wants local@domain.tld
// with no spaces, brackets or quotes.
const EMAIL = /^[^\s@<>()",;:]+@[^\s@<>()",;:.]+(\.[^\s@<>()",;:.]+)+$/;

/**
 * `a@example.com` or `Name <a@example.com>` (the name may be quoted) as
 * `{ name, email }`, `name` being null without one; null when malformed.
 */
export function parseAddress(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const named = /^(.*?)\s*<([^<>]*)>$/.exec(text);
  if (named) {
    const name = named[1]
      .trim()
      .replace(/^"(.*)"$/, '$1')
      .trim();
    return EMAIL.test(named[2])
      ? { name: name || null, email: named[2] }
      : null;
  }
  return EMAIL.test(text) ? { name: null, email: text } : null;
}

/** The lower-cased domain of an address, or undefined when malformed. */
export const domainOf = (address) =>
  parseAddress(address)?.email.split('@')[1].toLowerCase();

/** A recipient field (`to`, `cc`, ...) as an array; absent is empty. */
export const recipients = (value) =>
  value === undefined || value === null ? [] : [value].flat();

/**
 * Whether the account may send from `from`: only from a domain it has
 * stored whose sending records are verified as of its clock, or as of `at`
 * (ms) for a send that happened earlier (`canSendFrom` in
 * domains-store.mjs). Every account has a verified `example.com` unless
 * its setup lists `domains`.
 */
export function isVerifiedSender(account, from, at = account.clock.now()) {
  const name = domainOf(from);
  const domain = name && findDomainByName(account.store, name);
  return domain ? canSendFrom(domain, at) : false;
}

/** The 422 for a malformed address in `field` (`from`, `to`, ...). */
export const invalidAddress = (field) =>
  validationError(
    `Invalid \`${field}\` field. The email address needs to follow the \`email@example.com\` or \`Name <email@example.com>\` format.`,
  );

/**
 * The 422 for the first of `fields` (`to`, `cc`, ...) of `body` with an
 * address `parseAddress` can't read, as a send checks its recipients;
 * undefined when every address is well formed or the field is absent.
 */
export function addressesError(body, fields) {
  const field = fields.find((name) =>
    recipients(body[name]).some((address) => !parseAddress(address)),
  );
  return field === undefined ? undefined : invalidAddress(field);
}

/**
 * The 403 for sending from `from` when its domain is not verified
 * (`isVerifiedSender`); undefined when it may send.
 */
// unverified: wording as Resend words it for the onboarding domain.
export function senderError(account, from) {
  if (isVerifiedSender(account, from)) return undefined;
  return fakeError(
    403,
    'validation_error',
    `The ${domainOf(from)} domain is not verified. Please, add and verify your domain on https://resend.com/domains`,
  );
}

// ---------- durations ----------

/** The ms of each unit, by its first letter. */
const UNIT_MS = {
  s: SECOND_MS,
  m: MINUTE_MS,
  h: HOUR_MS,
  d: DAY_MS,
  w: 7 * DAY_MS,
};
/**
 * One amount: a count (a number, or `a`, `an` or `one` and a space), then
 * a unit, spelled out (`minutes`), cut short (`mins`) or as its letter
 * (`m`), and not running on into a word (`1 month` is no amount).
 */
const AMOUNT =
  '(?:(\\d+(?:\\.\\d+)?) ?|(an?|one) )' +
  '(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|wks?|w)' +
  '(?![a-z])';
/** Amounts one after the other, apart by a space, a comma, `and`, or not. */
const DURATION = new RegExp(`^${AMOUNT}(?:,? ?(?:and )?${AMOUNT})*$`);

/**
 * A length of time as ms, or undefined when the fake can't read it: one
 * amount or a sum of them, as in `30 minutes`, `1 hour`, `a day`,
 * `2 weeks`, `10m`, `48h`, `2 days 3 hours`, `1 hour and 30 minutes` or
 * `1h30m`; case and spacing don't matter. Delays, waits' timeouts, the
 * share links' `expires_in` and `scheduled_at`'s `in …` all read it.
 * unverified: the grammar. Resend's docs only give examples (`30 minutes`,
 * `1 hour`, `12 hours`, `1 day`, `3 days`, `1 week` for a delay; `10m`,
 * `2 hours`, `1 day` and `48h` for a share link); the rest is the fake's.
 */
export function readDuration(value) {
  if (typeof value !== 'string') return undefined;
  const text = value.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!DURATION.test(text)) return undefined;
  let ms = 0;
  for (const [, number, , unit] of text.matchAll(new RegExp(AMOUNT, 'g'))) {
    ms += (number === undefined ? 1 : Number(number)) * UNIT_MS[unit[0]];
  }
  return ms;
}

/**
 * Ends the 422 message for a value `readDuration` can't read: its grammar
 * is the fake's own, and the message says so plainly.
 */
export const DURATION_NOTE =
  'The fake reads amounts such as "10m", "30 minutes", "2 hours" or "1 day", and sums such as "1 hour and 30 minutes". This is the fake\'s own parsing limit, not a documented Resend rule.';

// ---------- scheduling ----------

const WEEKDAYS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];
const ZONES = {
  utc: 'UTC',
  gmt: 'UTC',
  et: 'America/New_York',
  ct: 'America/Chicago',
  mt: 'America/Denver',
  pt: 'America/Los_Angeles',
};

/** One formatter per zone: making one costs far more than using it. */
const offsetFormats = new Map();

/** How far `timeZone` is ahead of UTC at instant `ms`. */
export function zoneOffset(timeZone, ms) {
  if (timeZone === 'UTC') return 0;
  let format = offsetFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      timeZoneName: 'longOffset',
    });
    offsetFormats.set(timeZone, format);
  }
  const name =
    format
      .formatToParts(new Date(ms))
      .find((part) => part.type === 'timeZoneName')?.value ?? '';
  const match = /GMT([+-])(\d{2}):(\d{2})/.exec(name);
  if (!match) return 0;
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return (match[1] === '-' ? -1 : 1) * minutes * MINUTE_MS;
}

const DAY_AT = new RegExp(
  `^(today|tomorrow|${WEEKDAYS.join('|')})` +
    '(?: at (\\d{1,2})(?::(\\d{2}))? ?(am|pm)?)?' +
    `(?: (${Object.keys(ZONES).join('|')}))?$`,
);

/** `today|tomorrow|<weekday> [at <time>] [<zone>]` as an instant. */
function readDayAt(match, now) {
  const [, day, hourText, minuteText, meridiem, zoneName] = match;
  const zone = ZONES[zoneName ?? 'utc'];
  const offset = zoneOffset(zone, now);
  // The zone's wall clock, read with the UTC getters.
  const local = new Date(now + offset);
  let delta = 0;
  if (day === 'tomorrow') delta = 1;
  else if (day !== 'today') {
    delta = (WEEKDAYS.indexOf(day) - local.getUTCDay() + 7) % 7;
  }
  let hours = local.getUTCHours();
  let minutes = local.getUTCMinutes();
  let rest = local.getUTCSeconds() * SECOND_MS + local.getUTCMilliseconds();
  if (hourText !== undefined) {
    hours = Number(hourText);
    minutes = Number(minuteText ?? 0);
    rest = 0;
    if (meridiem) {
      if (hours < 1 || hours > 12) return undefined;
      hours = (hours % 12) + (meridiem === 'pm' ? 12 : 0);
    }
    if (hours > 23 || minutes > 59) return undefined;
  }
  const wall =
    Date.UTC(
      local.getUTCFullYear(),
      local.getUTCMonth(),
      local.getUTCDate() + delta,
      hours,
      minutes,
    ) + rest;
  let at = wall - zoneOffset(zone, wall - offset);
  // A weekday whose time has passed today means next week's.
  if (WEEKDAYS.includes(day) && at <= now) at += 7 * DAY_MS;
  return at;
}

/** A `scheduled_at` value as an instant, or undefined when unreadable. */
function readScheduledAt(value, now) {
  if (typeof value !== 'string') return undefined;
  const raw = value.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) {
    // unverified: Resend reads a date and time without a zone as UTC.
    const zoned = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(
      raw,
    )
      ? `${raw}Z`
      : raw;
    const ms = Date.parse(zoned);
    return Number.isNaN(ms) ? undefined : ms;
  }
  const text = raw.toLowerCase().replace(/\s+/g, ' ');
  const ahead = text.startsWith('in ')
    ? readDuration(text.slice(3))
    : undefined;
  if (ahead !== undefined) return now + ahead;
  const dayAt = DAY_AT.exec(text);
  return dayAt ? readDayAt(dayAt, now) : undefined;
}

/**
 * Reads `scheduled_at` against the clock (`now` in ms) and answers
 * `{ at }` (ISO) or `{ error }` (a 422 message). It takes ISO 8601 and the
 * natural language Resend documents: `in 1 hour`, `in 10 min`,
 * `tomorrow at 9am`, `Friday at 3pm ET`. The time must be ahead, by at
 * most `maxDays` days: 30 for emails (Resend's scheduling docs); broadcasts
 * pass `Infinity`, as their docs give no maximum.
 */
// unverified: Resend's parser takes more phrasings than these, and `in`
// takes any duration `readDuration` reads here; times without a zone are
// UTC, and ET, CT, MT and PT are the US zones.
export function parseScheduledAt(
  value,
  now,
  { maxDays = MAX_SCHEDULE_DAYS } = {},
) {
  const at = readScheduledAt(value, now);
  if (at === undefined) {
    return {
      error:
        'Invalid `scheduled_at` field. Use an ISO 8601 date such as 2026-08-05T11:52:01.858Z or natural language such as "in 1 hour".',
    };
  }
  // unverified: Resend's answer to a time in the past.
  if (at <= now) return { error: 'The `scheduled_at` must be in the future.' };
  if (at - now > maxDays * DAY_MS) {
    return { error: `The \`scheduled_at\` must be within ${maxDays} days.` };
  }
  return { at: new Date(at).toISOString() };
}

// ---------- query values ----------

/** A comma-separated (or repeated) query value as a list. */
export const listOf = (value) =>
  [value]
    .flat()
    .filter((v) => v !== undefined)
    .flatMap((v) => String(v).split(','))
    .map((v) => v.trim())
    .filter(Boolean);

// ---------- date filters ----------

/**
 * A `start_date`/`end_date` query value as ms: a date alone covers its
 * whole day (its first moment for `start`, its last for `end`); a date and
 * time without a zone is UTC. NaN when unreadable.
 */
export function readDateBound(value, edge) {
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const day = Date.parse(`${text}T00:00:00Z`);
    return edge === 'end' ? day + DAY_MS - 1 : day;
  }
  if (!/^\d{4}-\d{2}-\d{2}T/.test(text)) return Number.NaN;
  return Date.parse(/(Z|[+-]\d{2}:?\d{2})$/i.test(text) ? text : `${text}Z`);
}

// ---------- the daily quota ----------

const utcDay = (ms) => Math.floor(ms / DAY_MS);

/**
 * The account's transactional emails created in `[from, to)` (ms):
 * broadcast emails are marketing email, which Resend limits by contacts,
 * not by a sending quota (its account quotas docs).
 */
export const createdBetween = (account, from, to) =>
  account.outbox.filter((email) => {
    const at = Date.parse(email.created_at);
    return !email.broadcast_id && at >= from && at < to;
  });

/**
 * A 429 `daily_quota_exceeded` when sending `count` more emails today (UTC,
 * on the account clock) would pass `quota.daily`; undefined otherwise.
 */
// unverified: that the quota window is the UTC day (resetting at UTC
// midnight), that the 429 carries `retry-after` with the seconds until
// then, and the message's wording.
export function quotaError(account, count) {
  const daily = account.config.quota?.daily;
  if (daily === undefined) return undefined;
  const now = account.clock.now();
  const today = utcDay(now) * DAY_MS;
  const sent = createdBetween(account, today, today + DAY_MS).length;
  if (sent + count <= daily) return undefined;
  const error = fakeError(
    429,
    'daily_quota_exceeded',
    'You have reached your daily email sending quota.',
  );
  const seconds = Math.ceil((today + DAY_MS - now) / SECOND_MS);
  return { ...error, headers: { 'retry-after': String(seconds) } };
}

// ---------- the outbox ----------

// unverified: Resend derives a missing content type from the file name.
const CONTENT_TYPES = {
  csv: 'text/csv',
  gif: 'image/gif',
  htm: 'text/html',
  html: 'text/html',
  ics: 'text/calendar',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  json: 'application/json',
  pdf: 'application/pdf',
  png: 'image/png',
  svg: 'image/svg+xml',
  txt: 'text/plain',
  zip: 'application/zip',
};

export const contentTypeOf = (filename) =>
  CONTENT_TYPES[/\.([^.]+)$/.exec(filename ?? '')?.[1].toLowerCase()] ??
  'application/octet-stream';

/**
 * An attachment as stored: `content` (base64 in the request) becomes the
 * hidden bytes, so `size` is the decoded length.
 */
export function storeAttachment(attachment) {
  const content =
    typeof attachment.content === 'string'
      ? Buffer.from(attachment.content, 'base64')
      : undefined;
  const out = {
    id: randomUUID(),
    filename: attachment.filename ?? null,
    // unverified: Resend fetches a `path` attachment and knows its size;
    // the fake never fetches anything, so the size is 0.
    size: content?.length ?? 0,
    content_type: attachment.content_type ?? contentTypeOf(attachment.filename),
    content_disposition: attachment.content_id ? 'inline' : 'attachment',
  };
  if (attachment.content_id) out.content_id = attachment.content_id;
  if (attachment.path) out.path = attachment.path;
  Object.defineProperty(out, 'content', { value: content, enumerable: false });
  return out;
}

/**
 * Stores a send in the outbox and counts it, and returns the stored email
 * with `last_event` `scheduled` or `queued`; `emitEmailEvents` moves it on.
 * `email` is shaped like a send request (a `scheduled_at` already read as
 * ISO), plus `template_id`, `broadcast_id` or `topic_id`, and `created_at`
 * for an email sent earlier than the clock (a scheduled broadcast's). `ctx`,
 * when given, is the request, whose `Idempotency-Key` the email keeps.
 */
export function addToOutbox(account, email, ctx) {
  const id = randomUUID();
  const entry = {
    id,
    from: email.from,
    to: recipients(email.to),
    cc: recipients(email.cc),
    bcc: recipients(email.bcc),
    reply_to: recipients(email.reply_to),
    subject: email.subject ?? '',
    html: email.html ?? null,
    text: email.text ?? null,
    headers: { ...(email.headers ?? {}) },
    tags: (email.tags ?? []).map(({ name, value }) => ({ name, value })),
    attachments: (email.attachments ?? []).map(storeAttachment),
    scheduled_at: email.scheduled_at ?? null,
    created_at: email.created_at ?? account.clock.iso(),
    last_event: email.scheduled_at ? 'scheduled' : 'queued',
    idempotencyKey: ctx?.headers?.['idempotency-key'] ?? null,
    // unverified: the Message-ID Resend gives an email.
    message_id: `<${id}@resend.dev>`,
    template_id: email.template_id ?? null,
    broadcast_id: email.broadcast_id ?? null,
    topic_id: email.topic_id ?? null,
  };
  account.outbox.push(entry);
  account.counters.emailsSent++;
  return entry;
}

// ---------- what happens to an email ----------

/** Outcomes by precedence when one email has several test recipients. */
// unverified: how Resend combines several test recipients in one email.
const OUTCOME_ORDER = ['bounced', 'suppressed', 'complained', 'delivered'];

/** The test addresses Resend documents; `suppressed@` takes no label. */
const TEST_ADDRESS =
  /^(?:(delivered|bounced|complained)(?:\+[^@]*)?|(suppressed))@resend\.dev$/i;

// unverified: the bounce and suppression details Resend reports for its
// test addresses (the docs name SMTP 550 5.1.1 and a previous bounce).
const BOUNCE = {
  diagnosticCode: ['smtp; 550 5.1.1 Unknown User'],
  message: "The recipient's email provider rejected the email.",
  subType: 'General',
  type: 'Permanent',
};
const SUPPRESSED = {
  diagnosticCode: [],
  message: 'The recipient is on the suppression list because it bounced.',
  reason: 'previous_bounce',
  type: 'Suppressed',
};

/** The events each outcome emits, in order, with extra event data. */
// unverified: the sequences — Resend documents which event each test
// address ends in, not that `sent` comes first, that a complaint follows
// `delivered`, or that a suppressed email emits nothing else.
const OUTCOME_EVENTS = {
  delivered: [['email.sent'], ['email.delivered']],
  bounced: [['email.sent'], ['email.bounced', { bounce: BOUNCE }]],
  complained: [['email.sent'], ['email.delivered'], ['email.complained']],
  suppressed: [['email.suppressed', { suppressed: SUPPRESSED }]],
};

/**
 * What happens to an email: decided by its `to` test addresses, and
 * `delivered` for any other recipient.
 */
// unverified: a real address may bounce too; the fake delivers it.
function outcomeOf(email) {
  let outcome = 'delivered';
  for (const address of email.to) {
    const match = TEST_ADDRESS.exec(parseAddress(address)?.email ?? '');
    const kind = (match?.[1] ?? match?.[2] ?? 'delivered').toLowerCase();
    if (OUTCOME_ORDER.indexOf(kind) < OUTCOME_ORDER.indexOf(outcome)) {
      outcome = kind;
    }
  }
  return outcome;
}

/** The `data` of an email event (the spec's `OutboundEmailEventData`). */
function eventData(email) {
  const data = {
    email_id: email.id,
    created_at: email.created_at,
    from: email.from,
    to: [...email.to],
    subject: email.subject,
  };
  if (email.broadcast_id) data.broadcast_id = email.broadcast_id;
  if (email.template_id) data.template_id = email.template_id;
  if (email.tags.length > 0) {
    data.tags = Object.fromEntries(
      email.tags.map((tag) => [tag.name, String(tag.value ?? '')]),
    );
  }
  const headers = Object.entries(email.headers);
  if (headers.length > 0) {
    data.headers = headers.map(([name, value]) => ({
      name,
      value: String(value),
    }));
  }
  return data;
}

/**
 * Emits an email's outcome events through `ctx.emit`, stamped now or at
 * `at`, and sets its `last_event`.
 */
function emitOutcome(ctx, email, at) {
  const outcome = outcomeOf(email);
  for (const [type, extra] of OUTCOME_EVENTS[outcome]) {
    ctx.emit(type, { ...eventData(email), ...extra }, { at });
  }
  email.last_event = outcome;
}

/**
 * Emits what happens to an email through `ctx.emit` (into
 * `account.events`) and sets its `last_event`: `email.scheduled` while its
 * time is ahead (`settleEmails` sends it later); otherwise its outcome —
 * `email.sent` then `email.delivered` (`delivered@resend.dev` and any
 * other address), `email.bounced` (`bounced@`), `email.complained`
 * (`complained@`), or only `email.suppressed` (`suppressed@`). The events
 * are stamped now, or at `at` (ISO or ms) for an email sent earlier, such
 * as a scheduled broadcast's. `ctx` needs `account` and `emit`.
 */
export function emitEmailEvents(ctx, email, { at } = {}) {
  const now = ctx.account.clock.now();
  if (email.scheduled_at !== null && Date.parse(email.scheduled_at) > now) {
    email.last_event = 'scheduled';
    ctx.emit('email.scheduled', eventData(email), { at });
    return;
  }
  emitOutcome(ctx, email, at);
}

/**
 * Sends the account's scheduled emails whose time its clock has passed,
 * oldest first, their events stamped with the scheduled time, not the
 * moment they are settled (so `account.events` is in emit order, which is
 * not always `created_at` order). Every emails override calls it first;
 * an area that reads scheduled emails' events (webhooks) calls it before
 * reading. Broadcast emails are never scheduled: `settleBroadcasts`
 * (broadcasts-store.mjs) sends them. `ctx` needs
 * `emit(type, data, { at })`, as an override's has.
 */
export function settleEmails(account, ctx) {
  const now = account.clock.now();
  const due = account.outbox
    .filter(
      (email) =>
        email.last_event === 'scheduled' &&
        Date.parse(email.scheduled_at) <= now,
    )
    .sort((a, b) => Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at));
  for (const email of due) emitOutcome(ctx, email, email.scheduled_at);
}

/** The email with `id` in the outbox. */
export const findEmail = (account, id) =>
  account.outbox.find((email) => email.id === id);

/** An attachment as the attachment endpoints answer it. */
export function attachmentView(ctx, attachment, path) {
  const view = {
    object: 'attachment',
    id: attachment.id,
    filename: attachment.filename,
    size: attachment.size,
    content_type: attachment.content_type,
    content_disposition: attachment.content_disposition,
    // unverified: Resend serves downloads from its own CDN; the fake's
    // links point nowhere and nothing fetches them.
    download_url: `https://fake.resend.invalid${path}/${attachment.id}`,
    expires_at: new Date(ctx.account.clock.now() + HOUR_MS).toISOString(),
  };
  if (attachment.content_id) view.content_id = attachment.content_id;
  return view;
}
