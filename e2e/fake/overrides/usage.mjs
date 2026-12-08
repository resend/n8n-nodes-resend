import { DEFAULT_PER_SECOND } from '../hooks.mjs';
import { DAY_MS } from '../util.mjs';
import { BROADCASTS } from './broadcasts-store.mjs';
import { CONTACTS, reply, SEGMENTS } from './contacts-store.mjs';
import { DOMAINS } from './domains-store.mjs';
import { createdBetween } from './outbox.mjs';
import { RECEIVED } from './receiving.mjs';
import { settleContacts } from './settle.mjs';

/**
 * `GET /usage`: the transactional emails the account sent and received
 * today and this month (UTC, on the account clock), against
 * `quota.daily`; the broadcasts it has sent (marketing email, counted
 * apart); and the contacts, segments and domains it stores. It first plays
 * the imports, broadcasts and runs up to the clock (`settleContacts`), so
 * the counts include the broadcasts that went out and the contacts the
 * imports made. Limits without a setting are fixed made-up plan limits.
 */

// unverified: plan limits; the fake has no plans.
const MONTHLY_EMAILS = 3000;
const CONTACTS_LIMIT = 1000;
const AUTOMATION_RUNS = 1000;

export const overrides = {
  'GET /usage'(ctx) {
    const { account, store } = ctx;
    settleContacts(account, ctx);
    const now = account.clock.now();
    const today = Math.floor(now / DAY_MS) * DAY_MS;
    const day = new Date(today);
    const month = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), 1);
    const nextMonth = Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 1);
    const received = [...store.collection(RECEIVED).values()].map((email) =>
      Date.parse(email.created_at),
    );
    const receivedBetween = (from, to) =>
      received.filter((at) => at >= from && at < to).length;
    /** Usage of a window; `used` counts what was sent. */
    // unverified: whether received emails count toward `used`.
    const usage = (from, to) => {
      const sent = createdBetween(account, from, to).length;
      return { used: sent, sent, received: receivedBetween(from, to) };
    };
    const iso = (ms) => new Date(ms).toISOString();
    const count = (path) => store.collection(path).size;
    // unverified: only broadcasts that went out count as used.
    const sentBroadcasts = [...store.collection(BROADCASTS).values()].filter(
      (broadcast) => broadcast.status === 'sent',
    ).length;
    return reply(200, {
      object: 'usage',
      emails: {
        daily: {
          ...usage(today, today + DAY_MS),
          limit: account.config.quota?.daily ?? null,
          resets_at: iso(today + DAY_MS),
        },
        monthly: {
          ...usage(month, nextMonth),
          limit: MONTHLY_EMAILS,
          resets_at: iso(nextMonth),
        },
      },
      contacts: { used: count(CONTACTS), limit: CONTACTS_LIMIT },
      segments: { used: count(SEGMENTS), limit: null },
      broadcasts: { used: sentBroadcasts, limit: null },
      ai_credits: { used: 0, limit: null, next_increase_at: null },
      automation_runs: {
        // unverified: automation runs aren't tallied into usage yet.
        used: 0,
        limit: AUTOMATION_RUNS,
        resets_at: iso(nextMonth),
      },
      domains: { used: count(DOMAINS), limit: null },
      rate_limit: {
        limit: account.config.rateLimit?.perSecond ?? DEFAULT_PER_SECOND,
        duration: '1s',
      },
    });
  },
};
