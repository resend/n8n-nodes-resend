import { notFound, validationError } from '../errors.mjs';
import { isObject } from '../util.mjs';
import {
  eventsPath,
  newSigningSecret,
  PREVIOUS_SECRET_MS,
  replay,
  WEBHOOKS,
} from '../webhooks.mjs';
import {
  listReply,
  newId,
  reply,
  UUID,
  unknownKey,
} from './contacts-store.mjs';
import { settleAccount } from './settle.mjs';

/**
 * The webhooks area: webhooks, their signing secrets, and the events and
 * attempts of their deliveries, which e2e/fake/webhooks.mjs makes. A
 * webhook is stored as `{ id, endpoint, events, status, created_at,
 * signing_secret, previous_secrets }`, `previous_secrets` being the
 * secrets rotated out, each with the time it stops signing.
 */

const webhookMissing = () => notFound('Webhook not found');
// unverified: Resend's wording for an event the webhook doesn't have.
const eventMissing = (id) => notFound(`Webhook event "${id}" not found`);

/** The event types Resend sends: the spec's webhooks. */
const eventTypes = (spec) => new Set(Object.keys(spec.webhooks ?? {}));

/**
 * Why Resend would refuse `endpoint`, or undefined. n8n's own webhook URL
 * (http on localhost) must pass: the Trigger registers it.
 */
// unverified: Resend's rules and wording; its docs ask the dashboard for a
// public HTTPS URL, but the API reference only says "The URL".
function endpointError(endpoint) {
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return 'The `endpoint` must be a valid URL.';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return 'The `endpoint` must be an HTTP or HTTPS URL.';
  }
  return undefined;
}

/** Why Resend would refuse `events`, or undefined. */
// unverified: that unknown types are refused, and the wording.
function eventsError(spec, events) {
  const known = eventTypes(spec);
  const unknown = events.filter((type) => !known.has(type));
  if (unknown.length === 0) return undefined;
  return `Unknown event type(s): ${unknown.join(', ')}. See https://resend.com/docs/webhooks/event-types for the available types.`;
}

/** A new webhook, stored. */
function addWebhook(store, fields, now) {
  const webhook = {
    id: fields.id ?? newId(),
    endpoint: fields.endpoint,
    events: [...fields.events],
    status: fields.status ?? 'enabled',
    created_at: now,
    signing_secret: fields.signing_secret ?? newSigningSecret(),
    previous_secrets: [],
  };
  store.collection(WEBHOOKS).set(webhook.id, webhook);
  return webhook;
}

/** A webhook as GET shows it. */
const webhookView = (w) => ({
  object: 'webhook',
  id: w.id,
  endpoint: w.endpoint,
  events: [...w.events],
  status: w.status,
  created_at: w.created_at,
  signing_secret: w.signing_secret,
});

/**
 * A webhook as the list shows it: without its secret, as the spec and the
 * list example in Resend's docs have it.
 */
// unverified: Resend's verify docs say the list shows the secret too.
const webhookListView = (w) => ({
  id: w.id,
  endpoint: w.endpoint,
  events: [...w.events],
  status: w.status,
  created_at: w.created_at,
});

const eventListView = (e) => ({
  id: e.id,
  type: e.type,
  created_at: e.created_at,
  status: e.status,
});

const eventView = (e) => ({
  object: 'webhook_event',
  ...eventListView(e),
  next_attempt_at: e.next_attempt_at,
  payload: structuredClone(e.payload),
});

const attemptView = (a) => ({
  id: a.id,
  http_status_code: a.http_status_code,
  response: a.response,
  sent_at: a.sent_at,
});

/** Oldest first by `field`, in recording order at the same instant. */
const byTime = (items, field) =>
  [...items].sort(
    (a, b) => Date.parse(a[field]) - Date.parse(b[field]) || a.seq - b.seq,
  );

/** `{ webhook }` named by the path's `webhook_id`, or `{ error }`. */
function webhookAt(ctx) {
  const webhook = ctx.store.collection(WEBHOOKS).get(ctx.params.webhook_id);
  return webhook ? { webhook } : { error: webhookMissing() };
}

/** `{ webhook, event }` named by the path, or `{ error }`. */
function eventAt(ctx) {
  const { webhook, error } = webhookAt(ctx);
  if (error) return { error };
  const id = ctx.params.event_id;
  const event = ctx.store.collection(eventsPath(webhook.id)).get(id);
  return event ? { webhook, event } : { error: eventMissing(id) };
}

const handlers = {
  'POST /webhooks'(ctx) {
    const { endpoint, events } = ctx.body;
    const bad = endpointError(endpoint) ?? eventsError(ctx.fake.spec, events);
    if (bad) return validationError(bad);
    const webhook = addWebhook(
      ctx.store,
      { endpoint, events },
      ctx.clock.iso(),
    );
    return reply(201, {
      object: 'webhook',
      id: webhook.id,
      signing_secret: webhook.signing_secret,
    });
  },

  'GET /webhooks'(ctx) {
    const webhooks = [...ctx.store.collection(WEBHOOKS).values()];
    return listReply(ctx.query, webhooks, webhookListView);
  },

  'GET /webhooks/{webhook_id}'(ctx) {
    const { webhook, error } = webhookAt(ctx);
    return error ?? reply(200, webhookView(webhook));
  },

  'PATCH /webhooks/{webhook_id}'(ctx) {
    const { webhook, error } = webhookAt(ctx);
    if (error) return error;
    const { endpoint, events, status } = ctx.body ?? {};
    const bad =
      (endpoint !== undefined ? endpointError(endpoint) : undefined) ??
      (events !== undefined ? eventsError(ctx.fake.spec, events) : undefined);
    if (bad) return validationError(bad);
    if (endpoint !== undefined) webhook.endpoint = endpoint;
    if (events !== undefined) webhook.events = [...events];
    // Disabling stops deliveries and retries (webhooks.mjs).
    if (status !== undefined) webhook.status = status;
    return reply(200, { object: 'webhook', id: webhook.id });
  },

  'DELETE /webhooks/{webhook_id}'(ctx) {
    const { webhook, error } = webhookAt(ctx);
    if (error) return error;
    ctx.store.collection(WEBHOOKS).delete(webhook.id);
    // Its events go with it (Resend's retries docs: a removed endpoint gets
    // no more attempts).
    ctx.store.collection(eventsPath(webhook.id)).clear();
    return reply(200, { object: 'webhook', id: webhook.id, deleted: true });
  },

  'POST /webhooks/{webhook_id}/signing-secret/rotate'(ctx) {
    const { webhook, error } = webhookAt(ctx);
    if (error) return error;
    // Resend's rotate docs and the spec: for 24 hours both the new and the
    // previous secret sign deliveries.
    webhook.previous_secrets.push({
      secret: webhook.signing_secret,
      until: new Date(ctx.clock.now() + PREVIOUS_SECRET_MS).toISOString(),
    });
    webhook.signing_secret = newSigningSecret();
    return reply(200, {
      object: 'webhook',
      id: webhook.id,
      signing_secret: webhook.signing_secret,
    });
  },

  'GET /webhooks/{webhook_id}/events'(ctx) {
    const { webhook, error } = webhookAt(ctx);
    if (error) return error;
    // Resend's docs: most recent first.
    const events = byTime(
      ctx.store.collection(eventsPath(webhook.id)).values(),
      'created_at',
    );
    return listReply(ctx.query, events, eventListView);
  },

  'GET /webhooks/{webhook_id}/events/{event_id}'(ctx) {
    const { event, error } = eventAt(ctx);
    return error ?? reply(200, eventView(event));
  },

  'POST /webhooks/{webhook_id}/events/{event_id}/replay'(ctx) {
    const { webhook, event, error } = eventAt(ctx);
    if (error) return error;
    // The spec: a disabled webhook answers 422 validation_error.
    // unverified: the wording.
    if (webhook.status !== 'enabled') {
      return validationError(
        'The webhook is disabled. Enable it to replay events.',
      );
    }
    replay(ctx.account, webhook.id, event);
    return reply(200, { object: 'webhook_event', id: event.id });
  },

  'GET /webhooks/{webhook_id}/events/{event_id}/attempts'(ctx) {
    const { event, error } = eventAt(ctx);
    if (error) return error;
    // unverified: most recent first, as for events.
    return listReply(ctx.query, byTime(event.attempts, 'sent_at'), attemptView);
  },
};

/**
 * Every override first settles the account in every area (`settleAccount`),
 * so the events and retries its clock has passed are there to read.
 */
export const overrides = Object.fromEntries(
  Object.entries(handlers).map(([key, handler]) => [
    key,
    (ctx) => {
      settleAccount(ctx.account, ctx);
      return handler(ctx);
    },
  ]),
);

// ---------- setup ----------

/** The `setup` keys `seed` handles (see `Setup` in store.mjs). */
export const setupKeys = ['webhooks'];

const ENTRY_KEYS = ['id', 'endpoint', 'events', 'status', 'signing_secret'];
const STATUSES = ['enabled', 'disabled'];

/**
 * Seeds `setup.webhooks` (see `Setup` in store.mjs) into a new account,
 * created at the clock's start. Throws, naming the entry, when one breaks a
 * rule the API enforces.
 */
export function seed(account, setup, { spec }) {
  const list = setup.webhooks;
  if (list === undefined) return;
  if (!Array.isArray(list)) throw new Error('setup.webhooks must be an array');
  const { store, clock } = account;
  list.forEach((entry, i) => {
    const fail = (why) => {
      throw new Error(`setup.webhooks[${i}]: ${why}`);
    };
    if (!isObject(entry)) fail('not an object');
    const unknown = unknownKey(entry, ENTRY_KEYS);
    if (unknown) fail(unknown);
    if (entry.id !== undefined) {
      if (typeof entry.id !== 'string' || !UUID.test(entry.id)) {
        fail('id must be a UUID');
      }
      if (store.collection(WEBHOOKS).has(entry.id)) {
        fail(`the id ${entry.id} is used twice`);
      }
    }
    if (typeof entry.endpoint !== 'string') fail('needs an endpoint');
    const badEndpoint = endpointError(entry.endpoint);
    if (badEndpoint) fail(badEndpoint);
    if (
      !Array.isArray(entry.events) ||
      entry.events.length === 0 ||
      !entry.events.every((e) => typeof e === 'string')
    ) {
      fail('events must list at least one event type');
    }
    const badEvents = eventsError(spec, entry.events);
    if (badEvents) fail(badEvents);
    if (entry.status !== undefined && !STATUSES.includes(entry.status)) {
      fail(`status must be one of ${STATUSES.join(', ')}`);
    }
    if (
      entry.signing_secret !== undefined &&
      !/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(entry.signing_secret)
    ) {
      fail('signing_secret must be whsec_ and base64');
    }
    addWebhook(store, entry, clock.iso());
  });
}
