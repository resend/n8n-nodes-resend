import { randomUUID } from 'node:crypto';
import { notFound, validationError } from '../errors.mjs';
import { isObject } from '../util.mjs';
import { resumeWaiting, startRun, triggeredBy } from './automations-store.mjs';
import {
  CONTACTS,
  findContact,
  insertContact,
  listReply,
  reply,
  UUID,
  unknownKey,
} from './contacts-store.mjs';
import { settleContacts } from './settle.mjs';

/**
 * The events area: the events automations trigger on, and sending one for
 * a contact (`POST /events/send`), which starts a run in each enabled
 * automation it triggers and resumes the contact's runs waiting for it
 * (automations-store.mjs). Its idempotency is in hooks.mjs.
 */

export const EVENTS = '/events';
/** Resend's docs: the types an event's schema gives its payload's fields. */
const SCHEMA_TYPES = ['string', 'number', 'boolean', 'date'];
/** Resend's docs: names with this prefix are for Resend's own events. */
const RESERVED = 'resend:';

// unverified: Resend's messages, and that the prefix ignores case.
const isReserved = (name) => name.toLowerCase().startsWith(RESERVED);
const reservedName = () =>
  validationError(
    "Event names can't start with the reserved `resend:` prefix, which is for system events.",
  );
const eventMissing = (identifier) =>
  notFound(`Event "${identifier}" not found`);

// unverified: names match exactly, case included.
const byName = (store, name) =>
  [...store.collection(EVENTS).values()].find((e) => e.name === name);

/** The event with id or name `identifier` (Resend's docs: either). */
const findEvent = (store, identifier) =>
  store.collection(EVENTS).get(identifier) ?? byName(store, identifier);

/** Why `schema` isn't flat key/type pairs of Resend's types, or undefined. */
function schemaError(schema) {
  if (schema === null || schema === undefined) return undefined;
  for (const [key, type] of Object.entries(schema)) {
    if (!SCHEMA_TYPES.includes(type)) {
      return `The schema field "${key}" has the type ${JSON.stringify(type)}; use one of ${SCHEMA_TYPES.join(', ')}.`;
    }
  }
  return undefined;
}

/** Why Resend would refuse a new event named `name`, or undefined. */
function newEventError(store, name, schema) {
  // unverified: Resend's answer to an empty name.
  if (name.trim() === '') return 'The `name` field must not be empty.';
  if (isReserved(name)) return reservedName().body.message;
  // unverified: names are unique, and the message.
  if (byName(store, name)) return `An event named "${name}" already exists.`;
  return schemaError(schema);
}

function addEvent(store, { id = randomUUID(), name, schema = null }, now) {
  const event = {
    object: 'event',
    id,
    name,
    schema: structuredClone(schema),
    created_at: now,
    updated_at: now,
  };
  store.collection(EVENTS).set(event.id, event);
  return event;
}

/** An event as the list shows it. */
const eventListView = (e) => ({
  id: e.id,
  name: e.name,
  schema: structuredClone(e.schema),
  created_at: e.created_at,
  updated_at: e.updated_at,
});

/** An event as `GET /events/{identifier}` shows it. */
const eventView = (e) => ({ object: 'event', ...eventListView(e) });

/**
 * `value` as the schema `type` has it, or undefined when it can't be.
 * unverified: how Resend coerces each type (numbers from numeric text,
 * booleans from "true" and "false", text from numbers and booleans; a
 * date is text Date.parse reads, kept as sent).
 */
function coerce(type, value) {
  switch (type) {
    case 'string':
      return ['string', 'number', 'boolean'].includes(typeof value)
        ? String(value)
        : undefined;
    case 'number': {
      if (typeof value === 'number') return value;
      const number =
        typeof value === 'string' && value.trim() !== ''
          ? Number(value)
          : Number.NaN;
      return Number.isFinite(number) ? number : undefined;
    }
    case 'boolean':
      if (typeof value === 'boolean') return value;
      if (value === 'true') return true;
      return value === 'false' ? false : undefined;
    default:
      return typeof value === 'string' && !Number.isNaN(Date.parse(value))
        ? value
        : undefined;
  }
}

/**
 * The payload coerced to the event's `schema`, as `{ payload }`, or
 * `{ error }` for a field that can't be. Resend's docs: the values are
 * "validated and coerced to match the schema types", and fields that don't
 * match "are rejected with a `422` error and the event is not delivered".
 * unverified: fields the schema doesn't name, and null ones, pass as they
 * are.
 */
function coercePayload(schema, payload) {
  const out = structuredClone(payload);
  for (const [key, type] of Object.entries(schema ?? {})) {
    if (!Object.hasOwn(out, key) || out[key] === null) continue;
    const value = coerce(type, out[key]);
    if (value === undefined) {
      return { error: `The \`payload.${key}\` field must be a ${type}.` };
    }
    out[key] = value;
  }
  return { payload: out };
}

const handlers = {
  'POST /events'(ctx) {
    const { name, schema } = ctx.body;
    const bad = newEventError(ctx.store, name, schema);
    if (bad) return validationError(bad);
    const event = addEvent(ctx.store, { name, schema }, ctx.clock.iso());
    return reply(201, { object: 'event', id: event.id });
  },

  'GET /events'(ctx) {
    const all = [...ctx.store.collection(EVENTS).values()];
    return listReply(ctx.query, all, eventListView);
  },

  'GET /events/{identifier}'(ctx) {
    const event = findEvent(ctx.store, ctx.params.identifier);
    if (!event) return eventMissing(ctx.params.identifier);
    return reply(200, eventView(event));
  },

  'PATCH /events/{identifier}'(ctx) {
    const event = findEvent(ctx.store, ctx.params.identifier);
    if (!event) return eventMissing(ctx.params.identifier);
    const bad = schemaError(ctx.body.schema);
    if (bad) return validationError(bad);
    event.schema = structuredClone(ctx.body.schema);
    event.updated_at = ctx.clock.iso();
    return reply(200, { object: 'event', id: event.id });
  },

  'DELETE /events/{identifier}'(ctx) {
    const event = findEvent(ctx.store, ctx.params.identifier);
    if (!event) return eventMissing(ctx.params.identifier);
    ctx.store.collection(EVENTS).delete(event.id);
    return reply(200, { object: 'event', id: event.id, deleted: true });
  },

  'POST /events/send'(ctx) {
    const { event: name, contact_id, email, payload = {} } = ctx.body;
    // Resend's docs: "Either contact_id or email must be provided, but not
    // both."
    if ((contact_id === undefined) === (email === undefined)) {
      return validationError(
        'Either `contact_id` or `email` must be provided, but not both.',
      );
    }
    // unverified: that sending refuses the prefix too. Resend's docs say
    // event names can't start with it (on creating an event and on a
    // trigger), but none says so of sending one.
    if (isReserved(name)) return reservedName();
    const known = byName(ctx.store, name);
    const coerced = coercePayload(known?.schema, payload);
    if (coerced.error) return validationError(coerced.error);
    let contact;
    if (contact_id !== undefined) {
      contact = ctx.store.collection(CONTACTS).get(contact_id);
      // unverified: Resend's answer to an unknown contact_id.
      if (!contact) return notFound(`Contact "${contact_id}" not found`);
    } else {
      contact = findContact(ctx.store, email);
    }
    const starts = triggeredBy(ctx.account, name);
    if (!contact && starts.length > 0) {
      // Resend's docs: a contact for the email "will be created
      // automatically when the Automation runs".
      const created = insertContact(ctx.store, ctx.clock, { email });
      if (created.error) return created.error;
      contact = created.contact;
    }
    // The node's description, from the #219 run: sending a name Resend
    // doesn't know creates that event, without a schema.
    if (!known) addEvent(ctx.store, { name }, ctx.clock.iso());
    const event = { name, payload: coerced.payload };
    if (contact) resumeWaiting(ctx.account, contact, event);
    for (const { automation, step } of starts) {
      startRun(ctx.account, automation, step, contact, event);
    }
    return reply(202, { object: 'event', event: name });
  },
};

/**
 * Every override first plays the imports, the broadcasts and the runs up
 * to the clock, in time order (`settleContacts`): an event sent now finds
 * the contacts the imports that ended by now made, and resumes only the
 * runs waiting for it now.
 */
export const overrides = Object.fromEntries(
  Object.entries(handlers).map(([key, handler]) => [
    key,
    (ctx) => {
      settleContacts(ctx.account, ctx);
      return handler(ctx);
    },
  ]),
);

// ---------- setup ----------

/** The `setup` keys `seed` handles (see `Setup` in store.mjs). */
export const setupKeys = ['events'];

const ENTRY_KEYS = ['id', 'name', 'schema'];

/**
 * Seeds `setup.events` (see `Setup` in store.mjs) into a new account.
 * Throws, naming the entry, when one breaks a rule the API enforces.
 */
export function seed(account, setup) {
  const list = setup.events;
  if (list === undefined) return;
  if (!Array.isArray(list)) throw new Error('setup.events must be an array');
  const { store, clock } = account;
  list.forEach((entry, i) => {
    const fail = (why) => {
      throw new Error(`setup.events[${i}]: ${why}`);
    };
    if (!isObject(entry)) fail('not an object');
    const unknown = unknownKey(entry, ENTRY_KEYS);
    if (unknown) fail(unknown);
    if (entry.id !== undefined) {
      if (typeof entry.id !== 'string' || !UUID.test(entry.id)) {
        fail('id must be a UUID');
      }
      if (store.collection(EVENTS).has(entry.id)) {
        fail(`the id ${entry.id} is used twice`);
      }
    }
    if (typeof entry.name !== 'string' || entry.name === '') {
      fail('needs a name');
    }
    if (entry.schema !== undefined && entry.schema !== null) {
      if (!isObject(entry.schema)) fail('schema must be an object or null');
    }
    const bad = newEventError(store, entry.name, entry.schema);
    if (bad) fail(bad);
    addEvent(store, entry, clock.iso());
  });
}
