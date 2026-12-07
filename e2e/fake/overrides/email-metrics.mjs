import { validationError } from '../errors.mjs';
import { reply } from './contacts-store.mjs';
import { DOMAINS } from './domains-store.mjs';
import {
  DAY_MS,
  domainOf,
  listOf,
  readDateBound,
  zoneOffset,
} from './outbox.mjs';

/**
 * `GET /emails/metrics`: counts from the outbox (`received`, an email
 * Resend accepted) and from the account's email events (`sent`,
 * `delivered`, `bounced`, ...), over a date range, as totals and,
 * with `dimensions`, as rows (Resend's metrics docs).
 */

const HOUR_MS = 60 * 60 * 1000;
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

/** The period a moment falls in, by granularity, in the zone's time. */
// unverified: the hourly, weekly and monthly period labels.
function periodOf(ms, granularity, timeZone) {
  const local = new Date(ms + zoneOffset(timeZone, ms));
  const date = `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())}`;
  switch (granularity) {
    case 'hourly':
      return `${date}T${pad(local.getUTCHours())}:00`;
    case 'weekly': {
      const monday = new Date(
        Date.UTC(
          local.getUTCFullYear(),
          local.getUTCMonth(),
          local.getUTCDate() - ((local.getUTCDay() + 6) % 7),
        ),
      );
      return monday.toISOString().slice(0, 10);
    }
    case 'monthly':
      return date.slice(0, 7);
    default:
      return date;
  }
}

const STEP_MS = {
  hourly: HOUR_MS,
  daily: DAY_MS,
  weekly: 7 * DAY_MS,
  monthly: 28 * DAY_MS,
};

/** Every period from `start` to `end`, oldest first. */
function periodsBetween(start, end, granularity, timeZone) {
  const out = [];
  for (let at = start; at <= end; at += HOUR_MS) {
    const period = periodOf(at, granularity, timeZone);
    if (out.at(-1) !== period) out.push(period);
  }
  const last = periodOf(end, granularity, timeZone);
  if (out.at(-1) !== last) out.push(last);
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

const pick = (counts, metrics) =>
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
  if (byPeriod && (end - start) / STEP_MS[granularity] > MAX_PERIODS) {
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
    totals: pick(tally(facts), metrics),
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
      ...pick(tally(rowFacts), metrics),
    }));
  return reply(200, { ...body, data });
}
