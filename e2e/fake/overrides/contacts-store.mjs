import { randomUUID } from 'node:crypto';
import { notFound, validationError } from '../errors.mjs';
import { limitOf, page } from '../store.mjs';
import { isObject } from '../util.mjs';

/**
 * Contacts and what hangs off them, shared by the contacts area's overrides,
 * its imports and its setup seeding. Functions that can fail return a fake
 * error response (or `undefined` when all is well), so overrides can answer
 * with it and seeding can throw its message.
 *
 * Layout in the account store:
 * - `/contacts`, `/contact-properties`, `/segments`, `/topics`,
 *   `/suppressions`: items by id;
 * - `/contacts/<id>/segments`: the contact's memberships by segment id;
 * - `/contacts/<id>/topics`: the contact's topic choices by topic id.
 *
 * A contact keeps `properties` as plain `{ key: value }`; reads show them
 * as `{ key: { value, type } }`, as Resend does.
 */

export const CONTACTS = '/contacts';
export const PROPERTIES = '/contact-properties';
export const SEGMENTS = '/segments';
export const TOPICS = '/topics';
export const SUPPRESSIONS = '/suppressions';
export const membershipsPath = (contactId) => `/contacts/${contactId}/segments`;
export const choicesPath = (contactId) => `/contacts/${contactId}/topics`;

export const newId = () => randomUUID();

/** Any UUID, as the spec gives ids in paths; a seeded id must be one. */
export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The first key of `entry` not in `keys`, as a complaint for seeding. */
export function unknownKey(entry, keys) {
  const key = Object.keys(entry).find((k) => !keys.includes(k));
  return key === undefined
    ? undefined
    : `unknown key "${key}" (known: ${keys.join(', ')})`;
}

/** Why a seeded entry's `id` can't be used in `path`, or undefined. */
export function seedIdError(store, path, id) {
  if (id === undefined) return undefined;
  if (typeof id !== 'string' || !UUID.test(id)) return 'id must be a UUID';
  if (store.collection(path).has(id)) return `the id ${id} is used twice`;
  return undefined;
}

/**
 * A seeded time, in any form `Date` reads (an offset included), as ISO in
 * UTC; throws `<label> is not a time` otherwise.
 */
export function seedTime(value, label) {
  const ms = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  if (Number.isNaN(ms)) throw new Error(`${label} is not a time`);
  return new Date(ms).toISOString();
}

/** A response with a body the override built itself. */
export const reply = (status, body) => ({ status, headers: {}, body });

// unverified: Resend's exact address rule; this one wants local@domain.tld
// with no spaces, brackets or quotes, and dots only between the parts of
// the local name and of the domain (no `.a@`, `a.@` or `a..b@`).
export const EMAIL =
  /^[^\s@<>()",;:.]+(\.[^\s@<>()",;:.]+)*@[^\s@<>()",;:.]+(\.[^\s@<>()",;:.]+)+$/;

/** 422 unless `value` is an email address. */
export function checkEmail(value, field = 'email') {
  if (typeof value === 'string' && EMAIL.test(value)) return undefined;
  // unverified: wording modeled on Resend's `to` field error.
  return validationError(
    `Invalid \`${field}\` field. The email address needs to follow the \`email@example.com\` format.`,
  );
}

const sameEmail = (a, b) =>
  typeof a === 'string' &&
  typeof b === 'string' &&
  a.toLowerCase() === b.toLowerCase();

/**
 * The item in `collection` whose id is `idOrEmail`, or else whose email is
 * (ignoring case).
 */
export function byIdOrEmail(collection, idOrEmail) {
  const direct = collection.get(idOrEmail);
  if (direct) return direct;
  for (const item of collection.values()) {
    if (sameEmail(item.email, idOrEmail)) return item;
  }
  return undefined;
}

export const findContact = (store, idOrEmail) =>
  byIdOrEmail(store.collection(CONTACTS), idOrEmail);

/** Resend's list body over `items` (oldest first), as `limit`/`after`/`before` ask. */
export function listReply(query, items, shape = (item) => item) {
  const { data, has_more } = page(items, {
    limit: limitOf(query),
    after: query.after,
    before: query.before,
  });
  return reply(200, { object: 'list', has_more, data: data.map(shape) });
}

// ---------- contact properties ----------

export const propertyByKey = (store, key) =>
  [...store.collection(PROPERTIES).values()].find((p) => p.key === key);

// unverified: Resend's key rule; the #219 run saw it reject spaces.
const PROPERTY_KEY = /^[A-Za-z0-9_]{1,50}$/;
const PROPERTY_TYPES = ['string', 'number'];

/** 422 unless `value` fits a property of `type`. */
export function checkTyped(type, value, label) {
  if (
    type === 'number' &&
    (typeof value !== 'number' || !Number.isFinite(value))
  ) {
    return validationError(`${label} must be a number`);
  }
  if (type === 'string' && typeof value !== 'string') {
    return validationError(`${label} must be a string`);
  }
  return undefined;
}

/** 422 for a bad key, a key in use, an unknown type or a mistyped fallback. */
export function checkNewProperty(store, { key, type, fallback_value }) {
  if (typeof key !== 'string' || !PROPERTY_KEY.test(key)) {
    return validationError(
      'The `key` must be 1 to 50 letters, digits or underscores.',
    );
  }
  if (propertyByKey(store, key)) {
    // unverified: Resend's status and wording for a key that exists.
    return validationError(
      `A contact property with key "${key}" already exists.`,
    );
  }
  if (!PROPERTY_TYPES.includes(type)) {
    return validationError('The `type` must be one of: string, number.');
  }
  if (fallback_value !== undefined) {
    return checkTyped(type, fallback_value, 'The `fallback_value`');
  }
  return undefined;
}

/**
 * 422 unless every value fits its defined property; `null` clears one.
 */
function checkProperties(store, properties) {
  if (properties === undefined) return undefined;
  if (!isObject(properties)) {
    return validationError('The `properties` field must be an object.');
  }
  for (const [key, value] of Object.entries(properties)) {
    if (value === null) continue;
    const property = propertyByKey(store, key);
    if (!property) {
      // unverified: Resend may also accept properties it doesn't know.
      return validationError(`The contact property "${key}" does not exist.`);
    }
    const bad = checkTyped(property.type, value, `Property "${key}"`);
    if (bad) return bad;
  }
  return undefined;
}

/** Sets each value; `null` removes the property from the contact. */
function applyProperties(contact, properties = {}) {
  for (const [key, value] of Object.entries(properties)) {
    // unverified: a cleared property may still be listed with a null value.
    if (value === null) delete contact.properties[key];
    else contact.properties[key] = value;
  }
}

/** Removes the property `key` from every contact. */
export function dropProperty(store, key) {
  for (const contact of store.collection(CONTACTS).values()) {
    delete contact.properties?.[key];
  }
}

// ---------- segments and topics ----------

/** 404 for the first `{ id }` with no segment. */
export function checkSegments(store, segments = []) {
  for (const entry of segments) {
    if (!store.collection(SEGMENTS).has(entry?.id)) {
      // unverified: Resend's status for an unknown segment on create.
      return notFound(`Segment "${entry?.id}" not found`);
    }
  }
  return undefined;
}

/** 404 for the first `{ id }` with no topic. */
export function checkTopics(store, topics = []) {
  for (const entry of topics) {
    if (!store.collection(TOPICS).has(entry?.id)) {
      return notFound(`Topic "${entry?.id}" not found`);
    }
  }
  return undefined;
}

export function link(store, contactId, segmentId) {
  store.collection(membershipsPath(contactId)).set(segmentId, {
    id: segmentId,
    contact_id: contactId,
    segment_id: segmentId,
  });
}

export function choose(store, contactId, topics = []) {
  const choices = store.collection(choicesPath(contactId));
  for (const { id, subscription } of topics) {
    choices.set(id, { id, subscription });
  }
}

/** Ids of the contact's segments, oldest membership first. */
export const segmentIdsOf = (store, contactId) => [
  ...store.collection(membershipsPath(contactId)).keys(),
];

/** The contacts in segment `segmentId`, oldest contact first. */
export const membersOf = (store, segmentId) =>
  [...store.collection(CONTACTS).values()].filter((contact) =>
    store.collection(membershipsPath(contact.id)).has(segmentId),
  );

/** Forgets every membership in a deleted segment. */
export function dropSegment(store, segmentId) {
  for (const contact of store.collection(CONTACTS).values()) {
    store.collection(membershipsPath(contact.id)).delete(segmentId);
  }
}

/** Forgets every contact's choice for a deleted topic. */
export function dropTopic(store, topicId) {
  for (const contact of store.collection(CONTACTS).values()) {
    store.collection(choicesPath(contact.id)).delete(topicId);
  }
}

/**
 * A topic as its `topic.*` webhook events carry it (the spec's
 * `TopicEventData`); a topic never changed was last updated when created.
 */
export const topicEventData = (topic, { deleted = false } = {}) => ({
  id: topic.id,
  name: topic.name,
  description: topic.description ?? null,
  default_subscription: topic.default_subscription,
  deleted,
  created_at: topic.created_at,
  updated_at: topic.updated_at ?? topic.created_at,
});

/**
 * Whether an email on topic `topicId` (null or undefined: no topic)
 * reaches `contact`. Broadcasts and automations' Send Email steps both ask
 * this. Resend's docs: a contact who unsubscribed gets neither, even when
 * opted in to the topic ("Global unsubscribe always wins"); without a
 * topic, every other contact does; with one, the contact's own choice
 * decides, else the topic's default subscription.
 * unverified: a topic that no longer exists reaches nobody. (For a Send
 * Email step the docs say more: the step fails, which automations-store.mjs
 * checks before asking.)
 */
export function subscribedTo(store, contact, topicId) {
  if (contact.unsubscribed) return false;
  if (topicId === undefined || topicId === null) return true;
  const topic = store.collection(TOPICS).get(topicId);
  if (!topic) return false;
  const choice = store.collection(choicesPath(contact.id)).get(topicId);
  return (choice?.subscription ?? topic.default_subscription) === 'opt_in';
}

// ---------- contacts ----------

/** A contact as list endpoints show it. */
export const contactSummary = (c) => ({
  id: c.id,
  email: c.email,
  first_name: c.first_name,
  last_name: c.last_name,
  created_at: c.created_at,
  unsubscribed: c.unsubscribed,
});

/** A contact as `GET /contacts/{id}` shows it. */
export function contactView(store, contact) {
  const properties = {};
  for (const [key, value] of Object.entries(contact.properties)) {
    const type = propertyByKey(store, key)?.type ?? typeof value;
    properties[key] = { value, type };
  }
  return { object: 'contact', ...contactSummary(contact), properties };
}

/** 422/404 for anything `insertContact` or `updateContact` would refuse. */
function checkContactFields(store, fields, { except } = {}) {
  if (fields.email !== undefined) {
    const bad = checkEmail(fields.email);
    if (bad) return bad;
    const other = findContact(store, fields.email);
    if (other && other !== except) {
      // unverified: Resend's status and wording for a duplicate email.
      return validationError(
        `A contact with the email "${fields.email}" already exists.`,
      );
    }
  }
  return (
    checkProperties(store, fields.properties) ??
    checkSegments(store, fields.segments) ??
    checkTopics(store, fields.topics)
  );
}

/**
 * Creates a contact from `{ email, first_name?, last_name?, unsubscribed?,
 * properties?, segments?: [{ id }], topics?: [{ id, subscription }], id? }`:
 * `{ contact }` or `{ error }`. It is created now on `clock`, or at
 * `createdAt` (ISO) when given: an import creates its contacts when it
 * ends, however late that is settled.
 */
export function insertContact(store, clock, fields, { createdAt } = {}) {
  const error = checkContactFields(store, fields);
  if (error) return { error };
  const contact = {
    object: 'contact',
    id: fields.id ?? newId(),
    email: fields.email,
    first_name: fields.first_name ?? null,
    last_name: fields.last_name ?? null,
    unsubscribed: fields.unsubscribed ?? false,
    created_at: createdAt ?? clock.iso(),
    properties: {},
  };
  applyProperties(contact, fields.properties);
  store.collection(CONTACTS).set(contact.id, contact);
  for (const { id } of fields.segments ?? []) link(store, contact.id, id);
  choose(store, contact.id, fields.topics);
  return { contact };
}

/** Applies `fields` (as `insertContact` takes them) to `contact`. */
export function updateContact(store, contact, fields) {
  const error = checkContactFields(store, fields, { except: contact });
  if (error) return error;
  for (const key of ['email', 'first_name', 'last_name', 'unsubscribed']) {
    if (fields[key] !== undefined) contact[key] = fields[key];
  }
  applyProperties(contact, fields.properties);
  for (const { id } of fields.segments ?? []) link(store, contact.id, id);
  choose(store, contact.id, fields.topics);
  return undefined;
}

/** Deletes the contact with its memberships and topic choices. */
export function removeContact(store, contact) {
  store.collection(CONTACTS).delete(contact.id);
  store.collection(membershipsPath(contact.id)).clear();
  store.collection(choicesPath(contact.id)).clear();
}
