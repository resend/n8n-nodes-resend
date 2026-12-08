import { validationError } from '../errors.mjs';
import { DAY_MS, HOUR_MS, listOf } from '../util.mjs';
import { reply } from './contacts-store.mjs';
import { DOMAINS } from './domains-store.mjs';
import { domainOf, readDateBound, zoneOffset } from './outbox.mjs';

/**
 * `GET /emails/metrics`: counts from the outbox (`received`, an email
 * Resend accepted) and from the account's email events (`sent`,
 * `delivered`, `bounced`, ...), over a date range, as totals and,
 * with `dimensions`, as rows (Resend's metrics docs).
 */

const MAX_IDS = 100;
const MAX_PERIODS = 10_000;

/** Every metric, in the spec's order: the default when none is asked. */
export const METRICS = [
  'received',
  'delivered',
  'complained',
  'suppressed',
  'bounced',
  'bounced_transient',
  'bounced_permanent',
  'bounced_undetermined',
  'opened',
  'clicked',
  'unsubscribed',
  'delivery_delayed',
  'failed',
  'sent',
  'unique_opened',
  'unique_clicked',
  'delivery_rate',
  'open_rate',
  'click_rate',
  'bounce_rate',
  'complaint_rate',
  'unsubscribe_rate',
];

/** The metric each email event counts toward. */
const EVENT_METRICS = {
  'email.sent': 'sent',
  'email.delivered': 'delivered',
  'email.complained': 'complained',
  'email.suppressed': 'suppressed',
  'email.bounced': 'bounced',
  'email.opened': 'opened',
  'email.clicked': 'clicked',
  'email.delivery_delayed': 'delivery_delayed',
  'email.failed': 'failed',
};

const startOfUtcDay = (ms) => Math.floor(ms / DAY_MS) * DAY_MS;

const pad = (n) => String(n).padStart(2, '0');
const padYear = (y) => String(y).padStart(4, '0');

function utcDate(year, month, day) {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date;
}

const formatDate = (date) =>
  `${padYear(date.getUTCFullYear())}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;

const utcDayNumber = (year, month, day) =>
  utcDate(year, month, day).getTime() / DAY_MS;

function zonedParts(ms, timeZone) {
  const local = new Date(ms + zoneOffset(timeZone, ms));
  return {
    year: local.getUTCFullYear(),
    month: local.getUTCMonth() + 1,
    day: local.getUTCDate(),
    hour: local.getUTCHours(),
    weekday: local.getUTCDay(),
  };
}

const mondayDayNumber = (parts) =>
  utcDayNumber(parts.year, parts.month, parts.day - ((parts.weekday + 6) % 7));

/** The period a moment falls in, by granularity, in the zone's time. */
// unverified: the hourly, weekly and monthly period labels.
function periodOf(ms, granularity, timeZone) {
  const parts = zonedParts(ms, timeZone);
  const date = `${padYear(parts.year)}-${pad(parts.month)}-${pad(parts.day)}`;
  switch (granularity) {
    case 'hourly':
      return `${date}T${pad(parts.hour)}:00`;
    case 'weekly':
      return formatDate(new Date(mondayDayNumber(parts) * DAY_MS));
    case 'monthly':
      return `${padYear(parts.year)}-${pad(parts.month)}`;
    default:
      return date;
  }
}

/** Exact inclusive period count from `start` to `end` in `timeZone` (capped at `MAX_PERIODS + 1` for hourly). */
function periodCount(start, end, granularity, timeZone) {
  if (granularity === 'hourly') {
    if ((end - start) / HOUR_MS > MAX_PERIODS + 24) return MAX_PERIODS + 1;
    const seen = new Set();
    for (let at = start; at <= end; at += HOUR_MS) {
      seen.add(periodOf(at, 'hourly', timeZone));
      if (seen.size > MAX_PERIODS) return seen.size;
    }
    seen.add(periodOf(end, 'hourly', timeZone));
    return seen.size;
  }
  const s = zonedParts(start, timeZone);
  const e = zonedParts(end, timeZone);
  if (granularity === 'monthly') {
    return (e.year - s.year) * 12 + (e.month - s.month) + 1;
  }
  if (granularity === 'weekly') {
    return (mondayDayNumber(e) - mondayDayNumber(s)) / 7 + 1;
  }
  return (
    utcDayNumber(e.year, e.month, e.day) -
    utcDayNumber(s.year, s.month, s.day) +
    1
  );
}

/** Every period from `start` to `end`, oldest first. */
function periodsBetween(start, end, granularity, timeZone) {
  if (granularity === 'monthly') {
    const s = zonedParts(start, timeZone);
    const e = zonedParts(end, timeZone);
    const out = [];
    // Months counted from year 0 (`readDateBound` reads years 0000-9999).
    const last = e.year * 12 + e.month - 1;
    for (let i = s.year * 12 + s.month - 1; i <= last; i++) {
      out.push(`${padYear(Math.floor(i / 12))}-${pad((i % 12) + 1)}`);
    }
    return out;
  }
  if (granularity === 'weekly') {
    const s = zonedParts(start, timeZone);
    const e = zonedParts(end, timeZone);
    const out = [];
    const first = mondayDayNumber(s);
    const last = mondayDayNumber(e);
    for (let day = first; day <= last; day += 7) {
      out.push(formatDate(new Date(day * DAY_MS)));
    }
    return out;
  }
  if (granularity === 'daily') {
    const s = zonedParts(start, timeZone);
    const e = zonedParts(end, timeZone);
    const out = [];
    const first = utcDayNumber(s.year, s.month, s.day);
    const last = utcDayNumber(e.year, e.month, e.day);
    for (let day = first; day <= last; day++) {
      out.push(formatDate(new Date(day * DAY_MS)));
    }
    return out;
  }
  const out = [];
  const seen = new Set();
  for (let at = start; at <= end; at += HOUR_MS) {
    const period = periodOf(at, granularity, timeZone);
    if (!seen.has(period)) {
      seen.add(period);
      out.push(period);
    }
  }
  const last = periodOf(end, granularity, timeZone);
  if (!seen.has(last)) out.push(last);
  return out;
}

const rate = (part, whole) =>
  whole === 0 ? 0 : Math.round((part / whole) * 1000) / 10;

/** Every metric over `facts` (`{ email, metric }`). */
// unverified: which counts each rate divides (delivered or sent).
function tally(facts) {
  const counts = Object.fromEntries(METRICS.map((m) => [m, 0]));
  const opened = new Set();
  const clicked = new Set();
  for (const { email, metric } of facts) {
    counts[metric]++;
    if (metric === 'opened') opened.add(email.id);
    if (metric === 'clicked') clicked.add(email.id);
  }
  counts.unique_opened = opened.size;
  counts.unique_clicked = clicked.size;
  counts.delivery_rate = rate(counts.delivered, counts.sent);
  counts.open_rate = rate(counts.unique_opened, counts.delivered);
  counts.click_rate = rate(counts.unique_clicked, counts.delivered);
  counts.bounce_rate = rate(counts.bounced, counts.sent);
  counts.complaint_rate = rate(counts.complained, counts.delivered);
  counts.unsubscribe_rate = rate(counts.unsubscribed, counts.delivered);
  return counts;
}

/** What counts in the range: email creations and email events. */
function factsOf(account, emails, start, end) {
  const facts = [];
  const inRange = (ms) => ms >= start && ms <= end;
  for (const email of emails.values()) {
    const at = Date.parse(email.created_at);
    if (inRange(at)) facts.push({ at, email, metric: 'received' });
  }
  for (const event of account.events) {
    const email = emails.get(event.data?.email_id);
    const metric = EVENT_METRICS[event.type];
    const at = Date.parse(event.created_at);
    if (!email || !metric || !inRange(at)) continue;
    facts.push({ at, email, metric });
    if (metric === 'bounced') {
      const type = String(event.data.bounce?.type ?? 'Undetermined');
      facts.push({ at, email, metric: `bounced_${type.toLowerCase()}` });
    }
  }
  return facts;
}

const countsFor = (counts, metrics) =>
  Object.fromEntries(metrics.map((m) => [m, counts[m]]));

function checkCombinations(dimensions, emailIds, broadcastIds) {
  const has = (d) => dimensions.includes(d);
  // unverified: Resend's wordings for the combinations its docs forbid.
  if (has('email') && has('broadcast')) {
    return 'The `email` and `broadcast` dimensions cannot be combined.';
  }
  if (emailIds.length && broadcastIds.length) {
    return 'The `email_id` and `broadcast_id` filters cannot be combined.';
  }
  if (emailIds.length && has('broadcast')) {
    return 'The `email_id` filter cannot be combined with the `broadcast` dimension.';
  }
  if (broadcastIds.length && has('email')) {
    return 'The `broadcast_id` filter cannot be combined with the `email` dimension.';
  }
  return undefined;
}

export function emailMetrics(ctx) {
  const { account, query, store } = ctx;
  const now = account.clock.now();
  const asked = listOf(query.metrics);
  const metrics = asked.length ? asked : METRICS;
  const dimensions = listOf(query.dimensions);
  const ids = {
    domain: listOf(query.domain_id),
    email: listOf(query.email_id),
    broadcast: listOf(query.broadcast_id),
  };
  const combination = checkCombinations(dimensions, ids.email, ids.broadcast);
  if (combination) return validationError(combination);
  for (const [name, list] of Object.entries(ids)) {
    if (list.length > MAX_IDS) {
      return validationError(
        `The \`${name}_id\` filter takes at most ${MAX_IDS} ids.`,
      );
    }
  }
  const timeZone = query.timezone ?? 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
  } catch {
    return validationError(
      `Invalid \`timezone\` field: "${timeZone}" is not an IANA time zone.`,
    );
  }
  const granularity = query.granularity ?? 'daily';

  const end = Math.min(
    query.end_date === undefined ? now : readDateBound(query.end_date, 'end'),
    now,
  );
  const start =
    query.start_date === undefined
      ? startOfUtcDay(end) - 6 * DAY_MS
      : readDateBound(query.start_date, 'start');
  for (const [field, value] of [
    ['start_date', start],
    ['end_date', end],
  ]) {
    if (Number.isNaN(value)) {
      return validationError(
        `Invalid \`${field}\` field. Use a date such as 2026-07-01 or a date and time such as 2026-07-01T00:00:00Z.`,
      );
    }
  }
  if (start > end) {
    return validationError(
      'The `start_date` must be on or before the `end_date`.',
    );
  }
  const byPeriod = dimensions.includes('period');
  if (
    byPeriod &&
    periodCount(start, end, granularity, timeZone) > MAX_PERIODS
  ) {
    return validationError(
      `The date range can't produce more than 10,000 periods at the ${granularity} granularity.`,
    );
  }

  const domains = [...store.collection(DOMAINS).values()];
  const domainIdOf = (email) =>
    domains.find((d) => d.name?.toLowerCase() === domainOf(email.from))?.id;
  const emails = new Map(
    account.outbox
      .filter(
        (email) =>
          (!ids.email.length || ids.email.includes(email.id)) &&
          (!ids.broadcast.length ||
            ids.broadcast.includes(email.broadcast_id)) &&
          (!ids.domain.length || ids.domain.includes(domainIdOf(email))),
      )
      .map((email) => [email.id, email]),
  );
  const facts = factsOf(account, emails, start, end);
  const body = {
    object: 'metrics',
    start_date: new Date(start).toISOString(),
    end_date: new Date(end).toISOString(),
    metrics,
    dimensions,
    granularity,
    totals: countsFor(tally(facts), metrics),
  };
  if (dimensions.length === 0) return reply(200, body);

  /** A fact's row keys, or null when a dimension doesn't apply to it. */
  const keysOf = (fact) => {
    const keys = {};
    for (const dimension of dimensions) {
      const { email } = fact;
      if (dimension === 'period') {
        keys.period = periodOf(fact.at, granularity, timeZone);
      } else if (dimension === 'domain') {
        const id = domainIdOf(email);
        if (id) keys.domain_id = id;
        keys.domain_name = domainOf(email.from);
      } else if (dimension === 'email') {
        keys.email_id = email.id;
      } else if (dimension === 'broadcast') {
        if (!email.broadcast_id) return null;
        keys.broadcast_id = email.broadcast_id;
        const name = store
          .collection('/broadcasts')
          .get(email.broadcast_id)?.name;
        if (name) keys.broadcast_name = name;
      }
    }
    return keys;
  };
  const rows = new Map();
  // unverified: with only the period dimension, empty periods get a row.
  if (byPeriod && dimensions.length === 1) {
    for (const period of periodsBetween(start, end, granularity, timeZone)) {
      rows.set(JSON.stringify({ period }), { keys: { period }, facts: [] });
    }
  }
  for (const fact of facts) {
    const keys = keysOf(fact);
    if (!keys) continue;
    const id = JSON.stringify(keys);
    if (!rows.has(id)) rows.set(id, { keys, facts: [] });
    rows.get(id).facts.push(fact);
  }
  const data = [...rows.values()]
    .sort((a, b) => (byPeriod ? a.keys.period.localeCompare(b.keys.period) : 0))
    .map(({ keys, facts: rowFacts }) => ({
      ...keys,
      ...countsFor(tally(rowFacts), metrics),
    }));
  return reply(200, { ...body, data });
}
