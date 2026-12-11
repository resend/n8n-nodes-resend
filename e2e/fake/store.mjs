import { escapeRegex, isParam } from './routes.mjs';

/**
 * One account's state: a map of collections, each keyed by its concrete path
 * with parent ids filled in (such as `/inboxes/<id>/labels`).
 */

/**
 * What a case's `setup` can put in its fake account before the run. Ids are
 * optional (a UUID is made up) and must be unique; `created_at` is the
 * account clock's start. A seeded `received`, `threads` or `oauthGrants`
 * time is a string `Date` reads (`seedTime`); one with an offset is stored
 * in UTC.
 *
 * @typedef {object} Setup
 * @property {{ daily: number }} [quota] Emails the account may send per UTC
 *   day of its clock; past it a send gets 429 `daily_quota_exceeded`.
 * @property {{ perSecond: number }} [rateLimit] Enforced request rate.
 * @property {object[]} [faults] Misbehavior for matching requests (hooks.mjs).
 * @property {number} [pageSize] The most items one list page holds, on
 *   every operation that takes `limit`, whatever `limit` the request sends.
 *   A page cut short says `has_more`, so a client must follow the cursor.
 * @property {Array<{ id?: string, key: string, type: 'string' | 'number',
 *   fallback_value?: string | number }>} [contactProperties] Defined first, so
 *   contacts can use them.
 * @property {Array<{ id?: string, name: string, filter?: object }>} [segments]
 * @property {Array<{ id?: string, name: string, description?: string,
 *   default_subscription?: 'opt_in' | 'opt_out',
 *   visibility?: 'public' | 'private' }>} [topics] `default_subscription`
 *   defaults to `opt_in`.
 * @property {Array<{ id?: string, email: string, first_name?: string,
 *   last_name?: string, unsubscribed?: boolean,
 *   properties?: Record<string, string | number>, segments?: string[],
 *   topics?: Array<{ id: string, subscription: 'opt_in' | 'opt_out' }> }>}
 *   [contacts] Emails are unique; `segments` are segment ids or names;
 *   properties must be defined and typed right. Listed oldest first.
 * @property {Array<{ id?: string, email: string,
 *   origin?: 'bounce' | 'complaint' | 'manual', source_id?: string }>}
 *   [suppressions] `origin` defaults to `manual`.
 * @property {Array<{ id?: string, name: string,
 *   status?: 'verified' | 'not_started' | 'pending' | 'failed',
 *   dnsOk?: boolean, dnsProvider?: string,
 *   region?: 'us-east-1' | 'eu-west-1' | 'sa-east-1' | 'ap-northeast-1',
 *   capabilities?: { sending?: 'enabled' | 'disabled',
 *   receiving?: 'enabled' | 'disabled' }, open_tracking?: boolean,
 *   click_tracking?: boolean, tls?: 'opportunistic' | 'enforced',
 *   tracking_subdomain?: string, custom_return_path?: string }>} [domains]
 *   The account's domains, exactly these; without the key, a verified
 *   `example.com`. `status` (default `verified`) is every record's;
 *   `pending` means a check is running, which ends 60 s into the clock.
 *   `dnsOk` (default true) is whether the domain's DNS has its records:
 *   it decides how a verify ends (`verified` or `failed`). `dnsProvider`
 *   is the Domain Connect provider Resend detects for the domain; without
 *   it, Get Connect Link answers `supported: false`. Names are
 *   unique, ignoring case; the other fields default as on create.
 * @property {Array<{ id?: string, from: string, to: string | string[],
 *   subject?: string, html?: string, text?: string, cc?: string[],
 *   bcc?: string[], reply_to?: string[], received_for?: string[],
 *   headers?: Record<string, string>, message_id?: string,
 *   created_at?: string, attachments?: Array<{ id?: string,
 *   filename: string, content?: string, content_type?: string,
 *   content_id?: string, content_disposition?: 'inline' | 'attachment',
 *   size?: number }> }>} [received] Inbound emails (`GET /emails/receiving`),
 *   in any order (lists sort by `created_at`). Ids are UUIDs; attachment
 *   `content` is base64; a `cid:` image in `html` with a matching
 *   `content_id` becomes a data URI unless `html_format=cid`.
 * @property {Array<{ id?: string, name?: string, segment?: string,
 *   topic?: string, from: string, subject: string, html?: string,
 *   text?: string, preview_text?: string, reply_to?: string | string[],
 *   status?: 'draft' | 'scheduled' | 'sent' | 'canceled',
 *   scheduled_at?: string, sent_at?: string,
 *   recipients?: Array<{ type: 'sent' | 'delivered' | 'opened' | 'clicked'
 *   | 'bounced' | 'complained' | 'unsubscribed' | 'suppressed',
 *   email: string, contact_id?: string | null, count?: number,
 *   bounce_type?: 'permanent' | 'transient' | 'undetermined',
 *   clicked_links?: Array<{ url: string, clicks: number }> }>,
 *   clicked_links?: Array<{ url: string, clicks: number,
 *   unique_clicks?: number }> }>} [broadcasts] Seeded after contacts:
 *   `segment` and `topic` are ids or names. `status` defaults to `draft`;
 *   `scheduled` needs `scheduled_at` (ISO or natural language, in the
 *   future, with no 30-day limit), which the clock passing sends, and a
 *   `from` on a domain the account has verified (as a send checks it);
 *   `sent_at` defaults to the clock start. Only a `sent` or `canceled`
 *   broadcast takes `recipients` (rows of
 *   `GET /broadcasts/{id}/recipients`; `count` defaults to 1,
 *   `bounce_type` to `permanent`, `contact_id` to the contact with that
 *   email, if any) and `clicked_links` (`unique_clicks` defaults to
 *   `clicks`), listed in the order given.
 * @property {Array<{ id?: string, name: string, schema?: Record<string,
 *   'string' | 'number' | 'boolean' | 'date'> | null }>} [events] Names are
 *   unique and can't start with `resend:`; `schema` defaults to null.
 * @property {Array<{ id?: string, name: string,
 *   status?: 'enabled' | 'disabled' | 'draining', steps: object[],
 *   connections?: Array<{ from: string, to: string, type?: string }> }>}
 *   [automations] Steps and connections as `POST /automations` takes them,
 *   checked as it checks them; `connections` defaults to none and `status`
 *   to `disabled`. A `draining` automation (stopped with Stop new runs in
 *   the dashboard) starts no runs. Runs start only from events the case
 *   sends.
 * @property {Array<{ id?: string, endpoint: string, events: string[],
 *   status?: 'enabled' | 'disabled', signing_secret?: string }>} [webhooks]
 *   `events` are types from the spec's webhooks; `status` defaults to
 *   `enabled` and `signing_secret` (`whsec_` and base64) to a new one.
 *   The fake delivers the events the account emits to each enabled,
 *   subscribed webhook, but only to loopback endpoints (`localhost`,
 *   127.0.0.0/8, `[::1]`); any other gets a failed attempt and no
 *   connection.
 * @property {Array<{ id?: string, inbox: string, subject?: string | null,
 *   folder?: 'inbox' | 'archive' | 'spam' | 'sent' | 'trash',
 *   emails: Array<{ id?: string, direction?: 'inbound' | 'outbound',
 *   from?: string, to?: string | string[], cc?: string | string[],
 *   bcc?: string | string[], reply_to?: string | string[],
 *   subject?: string, html?: string, text?: string, read?: boolean,
 *   received_at?: string, message_id?: string, attachments?: Array<{
 *   id?: string, filename: string, size?: number,
 *   content_type?: string }> }> }>} [threads] Inbox threads, emails
 *   oldest first. `inbox` is an address: its inbox is made (forwarding,
 *   named after its address) unless there is one, on a domain the
 *   account has. `subject` defaults to the first email's; `folder` to
 *   `sent` when every email is outbound, else `inbox`, and a `folder` of
 *   `sent` or `inbox` given must agree with the emails. An email is
 *   `inbound` by default, from `sender@example.org` to the inbox and
 *   unread; an `outbound` one is from the inbox to
 *   `delivered@resend.dev` and read. Its `subject` defaults to the
 *   thread's and `received_at` to a second after the email listed before
 *   it, any thread's, the last one listed a second before the clock's
 *   start. A received email has no `bcc`.
 * @property {Array<{ id?: string, client_id?: string,
 *   client?: { name?: string, logo_uri?: string | null },
 *   scopes?: string[], resource?: string | null, created_at?: string,
 *   revoked_at?: string | null, revoked_reason?: string | null }>}
 *   [oauthGrants] The team's OAuth grants (`GET /oauth/grants`), listed
 *   newest first. `scopes` defaults to `emails:send` and `full_access`; a
 *   grant with `revoked_at` is revoked, `revoked_reason` defaulting to
 *   `revoked_from_api`; a `revoked_reason` needs a `revoked_at`. An
 *   `oAuth2` case's own connection is not one of them.
 */

/** The `Setup` keys `createAccount` handles itself; areas seed the rest. */
export const ENGINE_SETUP_KEYS = ['quota', 'rateLimit', 'faults', 'pageSize'];

/** A list page's size when the request sends no `limit`. */
const DEFAULT_LIMIT = 20;

/**
 * The page size a list request asks for: its `limit` as a number, or
 * `DEFAULT_LIMIT` without one. Validating `limit` is the engine's job.
 */
export const limitOf = (query) =>
  query.limit === undefined ? DEFAULT_LIMIT : Number(query.limit);

const normalize = (path) => (path.length > 1 ? path.replace(/\/+$/, '') : path);

/** `/inboxes/{inbox_id}/labels` matches `/inboxes/<any id>/labels`. */
function templateRegex(template) {
  const source = normalize(template)
    .split('/')
    .map((s) => (isParam(s) ? '[^/]+' : escapeRegex(s)))
    .join('/');
  return new RegExp(`^${source}$`);
}

export function createStore() {
  const collections = new Map();
  return {
    /** The items under `path`, in insertion order (created on first use). */
    collection(path) {
      const key = normalize(path);
      let items = collections.get(key);
      if (!items) {
        items = new Map();
        collections.set(key, items);
      }
      return items;
    },

    /** The first item, under any parent, that satisfies `predicate`. */
    find(collectionTemplate, predicate) {
      const regex = templateRegex(collectionTemplate);
      for (const [path, items] of collections) {
        if (!regex.test(path)) continue;
        for (const item of items.values()) {
          if (predicate(item)) return item;
        }
      }
      return undefined;
    },
  };
}

/**
 * Pages items newest first, from `items` stored oldest first; with
 * `inOrder`, `items` are already in the list's order. `after` and `before`
 * are ids; an unknown cursor gives an empty page. Validating `limit` and the
 * cursors is the caller's job. The list handlers pass `ctx.query.limit`,
 * which the engine has already lowered to the account's `pageSize`.
 */
export function page(
  items,
  { limit = DEFAULT_LIMIT, after, before, inOrder = false } = {},
) {
  const listed = inOrder ? items : [...items].reverse();
  if (after !== undefined) {
    const at = listed.findIndex((item) => item.id === after);
    if (at === -1) return { data: [], has_more: false };
    const rest = listed.slice(at + 1);
    return { data: rest.slice(0, limit), has_more: rest.length > limit };
  }
  if (before !== undefined) {
    const at = listed.findIndex((item) => item.id === before);
    if (at === -1) return { data: [], has_more: false };
    const start = Math.max(0, at - limit);
    return { data: listed.slice(start, at), has_more: start > 0 };
  }
  return { data: listed.slice(0, limit), has_more: listed.length > limit };
}
