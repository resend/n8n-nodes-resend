import { notFound, validationError } from '../errors.mjs';
import { importOverrides } from './contact-imports.mjs';
import {
  byIdOrEmail,
  CONTACTS,
  checkEmail,
  checkNewProperty,
  checkTopics,
  checkTyped,
  choicesPath,
  choose,
  contactSummary,
  contactView,
  dropProperty,
  dropSegment,
  dropTopic,
  findContact,
  insertContact,
  isObject,
  link,
  listReply,
  membershipsPath,
  membersOf,
  newId,
  PROPERTIES,
  removeContact,
  reply,
  SEGMENTS,
  SUPPRESSIONS,
  segmentIdsOf,
  TOPICS,
  topicEventData,
  UUID,
  updateContact,
} from './contacts-store.mjs';
import { settleContacts } from './settle.mjs';

/**
 * The contacts area: contacts, contact properties, segments, topics per
 * contact, imports and suppressions. Exports its overrides, its setup
 * seeding (`seed`) and the lookups other areas need.
 */

export { segmentMembers } from './contact-imports.mjs';
export { findContact } from './contacts-store.mjs';

const contactMissing = (idOrEmail) =>
  notFound(`Contact "${idOrEmail}" not found`);

/** The contact a path parameter names by id or email, or a 404. */
function contactAt(ctx, param) {
  const contact = findContact(ctx.store, ctx.params[param]);
  return contact ? { contact } : { error: contactMissing(ctx.params[param]) };
}

const CONTACT_FIELDS = [
  'email',
  'first_name',
  'last_name',
  'unsubscribed',
  'properties',
];

const pick = (body, keys) =>
  Object.fromEntries(
    keys.filter((k) => body?.[k] !== undefined).map((k) => [k, body[k]]),
  );

const segmentSummary = (s) => ({
  id: s.id,
  name: s.name,
  created_at: s.created_at,
});

const METRICS = ['all_contacts', 'subscribers', 'unsubscribers'];

/** A comma-separated query value as a list. */
const listOf = (value) =>
  [value]
    .flat()
    .filter((v) => v !== undefined)
    .flatMap((v) => String(v).split(','))
    .map((v) => v.trim())
    .filter(Boolean);

function countContacts(contacts, metrics) {
  const unsubscribers = contacts.filter((c) => c.unsubscribed).length;
  const all = {
    all_contacts: contacts.length,
    subscribers: contacts.length - unsubscribers,
    unsubscribers,
  };
  return Object.fromEntries(metrics.map((m) => [m, all[m]]));
}

const suppressionSummary = (s) => ({
  id: s.id,
  email: s.email,
  origin: s.origin,
  source_id: s.source_id,
  created_at: s.created_at,
});

/** 422 for a bad address or one that is suppressed already. */
function checkNewSuppression(store, email, seen = new Set()) {
  const bad = checkEmail(email);
  if (bad) return bad;
  const key = email.toLowerCase();
  if (seen.has(key) || byIdOrEmail(store.collection(SUPPRESSIONS), email)) {
    // unverified: Resend may return the existing suppression instead.
    return validationError(`The email "${email}" is already suppressed.`);
  }
  seen.add(key);
  return undefined;
}

function insertSuppression(store, clock, fields) {
  const item = {
    object: 'suppression',
    id: fields.id ?? newId(),
    email: fields.email,
    origin: fields.origin ?? 'manual',
    source_id: fields.source_id ?? null,
    created_at: clock.iso(),
  };
  store.collection(SUPPRESSIONS).set(item.id, item);
  return item;
}

const handlers = {
  ...importOverrides,

  'GET /contacts/imports/{id}': (ctx) => ctx.generic(),

  // ---------- contacts ----------

  'GET /contacts': (ctx) => ctx.generic(),

  'POST /contacts'(ctx) {
    const fields = pick(ctx.body, [...CONTACT_FIELDS, 'segments', 'topics']);
    const { contact, error } = insertContact(ctx.store, ctx.clock, fields);
    return error ?? reply(201, { object: 'contact', id: contact.id });
  },

  'GET /contacts/{id}'(ctx) {
    const { contact, error } = contactAt(ctx, 'id');
    return error ?? reply(200, contactView(ctx.store, contact));
  },

  'PATCH /contacts/{id}'(ctx) {
    const { contact, error } = contactAt(ctx, 'id');
    if (error) return error;
    const bad = updateContact(
      ctx.store,
      contact,
      pick(ctx.body, CONTACT_FIELDS),
    );
    return bad ?? reply(200, { object: 'contact', id: contact.id });
  },

  'DELETE /contacts/{id}'(ctx) {
    const { contact, error } = contactAt(ctx, 'id');
    if (error) return error;
    removeContact(ctx.store, contact);
    // As Resend's docs show it: the id is under `contact`.
    return reply(200, {
      object: 'contact',
      contact: contact.id,
      deleted: true,
    });
  },

  // ---------- segments ----------

  async 'POST /segments'(ctx) {
    const response = await ctx.generic();
    // The #219 run saw the name in the create response.
    if (response.status === 201) {
      response.body = { ...response.body, name: ctx.body.name };
    }
    return response;
  },

  async 'DELETE /segments/{id}'(ctx) {
    const response = await ctx.generic();
    if (response.status === 200) dropSegment(ctx.store, ctx.params.id);
    return response;
  },

  'GET /segments/{id}/contacts'(ctx) {
    if (!ctx.store.collection(SEGMENTS).has(ctx.params.id)) {
      return notFound(`Segment "${ctx.params.id}" not found`);
    }
    return listReply(
      ctx.query,
      membersOf(ctx.store, ctx.params.id),
      contactSummary,
    );
  },

  'GET /contacts/{contact_id}/segments'(ctx) {
    const { contact, error } = contactAt(ctx, 'contact_id');
    if (error) return error;
    const segments = ctx.store.collection(SEGMENTS);
    const mine = segmentIdsOf(ctx.store, contact.id)
      .map((id) => segments.get(id))
      .filter(Boolean);
    return listReply(ctx.query, mine, segmentSummary);
  },

  'POST /contacts/{contact_id}/segments/{segment_id}'(ctx) {
    const { contact, error } = contactAt(ctx, 'contact_id');
    if (error) return error;
    const segmentId = ctx.params.segment_id;
    if (!ctx.store.collection(SEGMENTS).has(segmentId)) {
      return notFound(`Segment "${segmentId}" not found`);
    }
    link(ctx.store, contact.id, segmentId);
    return reply(200, { id: segmentId });
  },

  'DELETE /contacts/{contact_id}/segments/{segment_id}'(ctx) {
    const { contact, error } = contactAt(ctx, 'contact_id');
    if (error) return error;
    const segmentId = ctx.params.segment_id;
    const memberships = ctx.store.collection(membershipsPath(contact.id));
    if (!memberships.delete(segmentId)) {
      // unverified: Resend's answer for a contact not in the segment.
      return notFound(`Contact is not in segment "${segmentId}"`);
    }
    return reply(200, {
      object: 'contact_segment',
      id: contact.id,
      audienceId: segmentId,
      deleted: true,
    });
  },

  'GET /segments/metrics'(ctx) {
    const metrics = listOf(ctx.query.metrics);
    const dimensions = listOf(ctx.query.dimensions);
    const ids = listOf(ctx.query.segment_id);
    const segments = ctx.store.collection(SEGMENTS);
    const missing = ids.find((id) => !segments.has(id));
    // unverified: Resend's answer for an unknown segment id here.
    if (missing) return notFound(`Segment "${missing}" not found`);
    const chosen = metrics.length ? metrics : METRICS;
    const picked = ids.length
      ? ids.map((id) => segments.get(id))
      : [...segments.values()];
    // unverified: without segment ids, totals count every contact.
    const counted = ids.length
      ? [...ctx.store.collection(CONTACTS).values()].filter((c) =>
          segmentIdsOf(ctx.store, c.id).some((id) => ids.includes(id)),
        )
      : [...ctx.store.collection(CONTACTS).values()];
    return reply(200, {
      object: 'metrics',
      metrics: chosen,
      dimensions,
      totals: countContacts(counted, chosen),
      data: dimensions.includes('segment')
        ? picked.map((s) => ({
            id: s.id,
            name: s.name,
            ...countContacts(membersOf(ctx.store, s.id), chosen),
          }))
        : [],
    });
  },

  // ---------- topics ----------

  async 'POST /topics'(ctx) {
    const response = await ctx.generic();
    if (response.status < 300) {
      const topic = ctx.store.collection(TOPICS).get(response.body.id);
      topic.updated_at = topic.created_at;
      ctx.emit('topic.created', topicEventData(topic));
    }
    return response;
  },

  async 'PATCH /topics/{id}'(ctx) {
    const response = await ctx.generic();
    if (response.status === 200) {
      const topic = ctx.store.collection(TOPICS).get(ctx.params.id);
      topic.updated_at = ctx.clock.iso();
      ctx.emit('topic.updated', topicEventData(topic));
    }
    return response;
  },

  async 'DELETE /topics/{id}'(ctx) {
    const topic = ctx.store.collection(TOPICS).get(ctx.params.id);
    const response = await ctx.generic();
    if (response.status === 200) {
      dropTopic(ctx.store, ctx.params.id);
      // unverified: a deleted topic was last updated when it was deleted
      // (the docs' example has every time equal).
      ctx.emit(
        'topic.deleted',
        topicEventData(
          { ...topic, updated_at: ctx.clock.iso() },
          { deleted: true },
        ),
      );
    }
    return response;
  },

  'GET /contacts/{contact_id}/topics'(ctx) {
    const { contact, error } = contactAt(ctx, 'contact_id');
    if (error) return error;
    const choices = ctx.store.collection(choicesPath(contact.id));
    // unverified: every topic is listed, with its default until the
    // contact chooses.
    const topics = [...ctx.store.collection(TOPICS).values()].map((t) => ({
      id: t.id,
      name: t.name,
      subscription: choices.get(t.id)?.subscription ?? t.default_subscription,
    }));
    return listReply(ctx.query, topics);
  },

  'PATCH /contacts/{contact_id}/topics'(ctx) {
    const { contact, error } = contactAt(ctx, 'contact_id');
    if (error) return error;
    // `{ topics: [...] }` or, as Resend's docs send it, the bare array.
    const topics = Array.isArray(ctx.body) ? ctx.body : ctx.body.topics;
    const bad = checkTopics(ctx.store, topics);
    if (bad) return bad;
    choose(ctx.store, contact.id, topics);
    // As Resend's docs show it.
    return reply(200, { object: 'contact_topics', id: contact.id });
  },

  // ---------- contact properties ----------

  'POST /contact-properties'(ctx) {
    const bad = checkNewProperty(ctx.store, ctx.body);
    if (bad) return bad;
    const property = {
      object: 'contact_property',
      id: newId(),
      ...pick(ctx.body, ['key', 'type', 'fallback_value']),
      created_at: ctx.clock.iso(),
    };
    ctx.store.collection(PROPERTIES).set(property.id, property);
    return reply(201, { object: 'contact_property', id: property.id });
  },

  'PATCH /contact-properties/{id}'(ctx) {
    const property = ctx.store.collection(PROPERTIES).get(ctx.params.id);
    if (!property) {
      return notFound(`Contact property "${ctx.params.id}" not found`);
    }
    // The spec's closed body already turns away `type` and `key`: a
    // property's type can't change.
    const { fallback_value } = ctx.body ?? {};
    if (fallback_value !== undefined) {
      const bad = checkTyped(
        property.type,
        fallback_value,
        'The `fallback_value`',
      );
      if (bad) return bad;
      property.fallback_value = fallback_value;
    }
    return reply(200, { object: 'contact_property', id: property.id });
  },

  async 'DELETE /contact-properties/{id}'(ctx) {
    const property = ctx.store.collection(PROPERTIES).get(ctx.params.id);
    const response = await ctx.generic();
    if (response.status === 200) dropProperty(ctx.store, property.key);
    return response;
  },

  // ---------- suppressions ----------

  'POST /suppressions'(ctx) {
    const bad = checkNewSuppression(ctx.store, ctx.body.email);
    if (bad) return bad;
    const item = insertSuppression(ctx.store, ctx.clock, {
      email: ctx.body.email,
    });
    return reply(201, { object: 'suppression', id: item.id });
  },

  'GET /suppressions'(ctx) {
    const { origin } = ctx.query;
    const items = [...ctx.store.collection(SUPPRESSIONS).values()].filter(
      (s) => origin === undefined || s.origin === origin,
    );
    return listReply(ctx.query, items, suppressionSummary);
  },

  'GET /suppressions/{suppression}'(ctx) {
    const found = byIdOrEmail(
      ctx.store.collection(SUPPRESSIONS),
      ctx.params.suppression,
    );
    return found
      ? ctx.generic({ params: { suppression: found.id } })
      : notFound(`Suppression "${ctx.params.suppression}" not found`);
  },

  'DELETE /suppressions/{suppression}'(ctx) {
    const found = byIdOrEmail(
      ctx.store.collection(SUPPRESSIONS),
      ctx.params.suppression,
    );
    return found
      ? ctx.generic({ params: { suppression: found.id } })
      : notFound(`Suppression "${ctx.params.suppression}" not found`);
  },

  'POST /suppressions/batch/add'(ctx) {
    const seen = new Set();
    for (const email of ctx.body.emails) {
      const bad = checkNewSuppression(ctx.store, email, seen);
      if (bad) return bad;
    }
    const data = ctx.body.emails.map((email) => {
      const item = insertSuppression(ctx.store, ctx.clock, { email });
      return { object: 'suppression', id: item.id };
    });
    return reply(201, { data });
  },

  'POST /suppressions/batch/remove'(ctx) {
    const { emails, ids } = ctx.body ?? {};
    if ((emails === undefined) === (ids === undefined)) {
      // unverified: Resend's rule when both or neither are sent.
      return validationError('Send either `emails` or `ids`, not both.');
    }
    const collection = ctx.store.collection(SUPPRESSIONS);
    const found = [];
    for (const value of emails ?? ids) {
      const item = emails
        ? [...collection.values()].find(
            (s) => s.email.toLowerCase() === String(value).toLowerCase(),
          )
        : collection.get(value);
      // unverified: Resend may skip entries it doesn't have.
      if (!item) return notFound(`Suppression "${value}" not found`);
      found.push(item);
    }
    for (const item of found) collection.delete(item.id);
    return reply(200, {
      data: found.map((item) => ({
        object: 'suppression',
        id: item.id,
        deleted: true,
      })),
    });
  },
};

/**
 * Every override first plays the imports, the broadcasts and the
 * automation runs up to the clock, in time order (`settleContacts`), so a
 * change made now to a contact, a segment's members, a topic or a topic
 * choice, a property or an import doesn't change who got a broadcast that
 * went out earlier, or what it said, nor what a run's step saw earlier.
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
export const setupKeys = [
  'contactProperties',
  'segments',
  'topics',
  'contacts',
  'suppressions',
];

/**
 * Seeds `setup.contactProperties`, `segments`, `topics`, `contacts` and
 * `suppressions` (see `Setup` in store.mjs) into a new account. Throws,
 * naming the entry, when one breaks the rules the API enforces.
 */
export function seed(account, setup) {
  const { store, clock } = account;
  const each = (field, add) => {
    const list = setup[field];
    if (list === undefined) return;
    if (!Array.isArray(list))
      throw new Error(`setup.${field} must be an array`);
    list.forEach((entry, i) => {
      const fail = (why) => {
        throw new Error(`setup.${field}[${i}]: ${why}`);
      };
      if (!isObject(entry)) fail('not an object');
      if (entry.id !== undefined) {
        if (typeof entry.id !== 'string' || !UUID.test(entry.id)) {
          fail('id must be a UUID');
        }
        if (store.collection(add.path).has(entry.id)) {
          fail(`the id ${entry.id} is used twice`);
        }
      }
      const error = add(entry);
      if (error) fail(typeof error === 'string' ? error : error.body.message);
    });
  };
  const created = (entry) => ({
    id: entry.id ?? newId(),
    created_at: clock.iso(),
  });

  const addProperty = (p) => {
    const bad = checkNewProperty(store, p);
    if (bad) return bad;
    const item = {
      object: 'contact_property',
      ...created(p),
      key: p.key,
      type: p.type,
    };
    if (p.fallback_value !== undefined) item.fallback_value = p.fallback_value;
    store.collection(PROPERTIES).set(item.id, item);
    return undefined;
  };
  addProperty.path = PROPERTIES;
  each('contactProperties', addProperty);

  const addSegment = (s) => {
    if (typeof s.name !== 'string' || s.name === '') return 'needs a name';
    const item = { object: 'segment', ...created(s), name: s.name };
    if (s.filter !== undefined) item.filter = s.filter;
    store.collection(SEGMENTS).set(item.id, item);
    return undefined;
  };
  addSegment.path = SEGMENTS;
  each('segments', addSegment);

  const addTopic = (t) => {
    if (typeof t.name !== 'string' || t.name === '') return 'needs a name';
    const subscription = t.default_subscription ?? 'opt_in';
    if (!['opt_in', 'opt_out'].includes(subscription)) {
      return 'default_subscription must be opt_in or opt_out';
    }
    const item = {
      object: 'topic',
      ...created(t),
      name: t.name,
      default_subscription: subscription,
      visibility: t.visibility ?? 'private',
    };
    if (t.description !== undefined) item.description = t.description;
    store.collection(TOPICS).set(item.id, item);
    return undefined;
  };
  addTopic.path = TOPICS;
  each('topics', addTopic);

  const segmentRef = (ref) =>
    store.collection(SEGMENTS).get(ref) ??
    [...store.collection(SEGMENTS).values()].find((s) => s.name === ref);
  const addContact = (c) => {
    const segments = [];
    for (const ref of c.segments ?? []) {
      const segment = segmentRef(ref);
      if (!segment) return `no segment with the id or name "${ref}"`;
      segments.push({ id: segment.id });
    }
    const fields = pick(c, [...CONTACT_FIELDS, 'id', 'topics']);
    return insertContact(store, clock, { ...fields, segments }).error;
  };
  addContact.path = CONTACTS;
  each('contacts', addContact);

  const addSuppression = (s) => {
    const bad = checkNewSuppression(store, s.email);
    if (bad) return bad;
    if (
      s.origin !== undefined &&
      !['bounce', 'complaint', 'manual'].includes(s.origin)
    ) {
      return 'origin must be bounce, complaint or manual';
    }
    insertSuppression(store, clock, s);
    return undefined;
  };
  addSuppression.path = SUPPRESSIONS;
  each('suppressions', addSuppression);
}
