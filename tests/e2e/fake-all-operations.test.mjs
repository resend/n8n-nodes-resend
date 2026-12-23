import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createFake } from '../../e2e/fake/engine.mjs';
import { fill } from '../../e2e/fake/fill.mjs';
import { createValidator } from '../../e2e/fake/validate.mjs';
import { deref } from '../../e2e/spec/ref.mjs';
import { spec } from './helpers/fake.mjs';

/**
 * The fake's self-check: every operation in the pinned spec, called with a
 * body the filler builds (`fill(requestSchema, seed)`) on objects made
 * through the API, answers a 2xx with no request violation, and nothing it
 * answered on the way adds to `fake.violations`. It reaches override and
 * filler paths the node-driven cases never take.
 *
 * Each operation gets an account of its own. The object a path parameter
 * names is made through its collection's create, or by `MAKERS` where
 * there is none; `PARENTS` asks for one in a particular state. A list gets
 * one item first, made the same way, so its item view is checked too.
 * Setup keys only make what the API can't: received emails (and so a
 * thread in an Inbox folder), OAuth grants and clicked links. `INPUT`
 * gives a body what Resend needs and the spec doesn't say; the filler
 * builds the rest.
 */

const fake = createFake({ spec });
const validator = createValidator(spec);
const routeOf = new Map(fake.routes.map((route) => [route.key, route]));

/** A sender on `example.com`, the domain every account has verified. */
const SENDER = 'Acme <onboarding@example.com>';
/** Resend's test address that delivers. */
const TO = 'delivered@resend.dev';
const INBOX = 'support@example.com';
/** The event the automations here trigger on. */
const EVENT = 'user.signed_up';
const TRIGGER = {
  key: 'start',
  type: 'trigger',
  config: { event_name: EVENT },
};
/** Keeps a run going: the clock never moves here. */
const DELAY = { key: 'wait', type: 'delay', config: { duration: '1 day' } };
const ATTACHMENT = { filename: 'hello.txt', content: 'aGVsbG8=' };
const RECEIVED = {
  id: '11111111-1111-4111-8111-111111111111',
  from: 'Ada <ada@example.org>',
  to: INBOX,
  subject: 'Hello',
  text: 'Hi there',
  attachments: [{ id: '22222222-2222-4222-8222-222222222222', ...ATTACHMENT }],
};
const GRANT = { id: '33333333-3333-4333-8333-333333333333' };
/** A sent broadcast whose links were clicked. */
const CLICKED = {
  id: '44444444-4444-4444-8444-444444444444',
  from: SENDER,
  subject: 'News',
  status: 'sent',
  clicked_links: [{ url: 'https://example.com/', clicks: 2 }],
};
/** A thread in the inbox's Inbox folder: one received email. */
const INBOUND = { inbox: INBOX, emails: [{ subject: 'Hello', text: 'Hi' }] };
const OAUTH_CLIENT = 'e2e-oauth-client';
const DOCS = 'https://resend.com/docs/api-reference';

/**
 * What a request needs that its spec doesn't say: the seed of its body
 * (`fill(requestSchema, seed)`), by operation, and why. A seed may be a
 * function `(api, params)` for the ids of objects it names, made through
 * the API. The objects made for path parameters go through it too.
 */
const INPUT = {
  'POST /emails': {
    why: `without a template, from, to and subject (${DOCS}/emails/send-email); the spec requires only to`,
    body: { from: SENDER, to: TO, subject: 'Hello' },
  },
  'POST /emails/batch': {
    why: 'a batch of one send, which needs what POST /emails does',
    body: [{ from: SENDER, to: TO, subject: 'Hello' }],
  },
  'PATCH /emails/{email_id}': {
    why: `the new scheduled_at, the field an update is for (${DOCS}/emails/update-email); the spec requires none`,
    body: { scheduled_at: 'in 2 hours' },
  },
  'POST /domains': {
    why: 'a domain name; the spec types it as any string',
    body: { name: 'acme.dev' },
  },
  'POST /domains/claim': {
    why: 'a domain name; the spec types it as any string',
    body: { name: 'acme.dev' },
  },
  'POST /broadcasts': {
    why: `a sender, a subject (${DOCS}/broadcasts/create-broadcast) and a segment the account has; the spec types them as any string`,
    body: async (api) => ({
      from: SENDER,
      subject: 'News',
      segment_id: (await api.make('POST /segments')).id,
    }),
  },
  'POST /contact-properties': {
    why: 'a key of letters, digits and underscores; the spec types it as any string',
    body: { key: 'company' },
  },
  'POST /automations': {
    why: 'a trigger step with the event it triggers on; the spec leaves a step config open',
    body: { steps: [TRIGGER] },
  },
  'PATCH /automations/{automation_id}': {
    why: `one of name, status, or steps and connections (${DOCS}/automations/update-automation); the spec requires none`,
    body: { name: 'Welcome' },
  },
  'POST /events': {
    why: 'a non-empty event name; the spec types it as any string',
    body: { name: EVENT },
  },
  'POST /events/send': {
    why: `an event name, and either contact_id or email (${DOCS}/events/send-event); the spec requires only event`,
    body: { event: EVENT, email: 'ada@example.org' },
  },
  'POST /suppressions/batch/remove': {
    why: 'either emails or ids, of suppressions the account has; the spec requires neither',
    body: async (api) => ({ ids: [(await api.make('POST /suppressions')).id] }),
  },
  'PATCH /contacts/{contact_id}/topics': {
    why: "a subscription to a topic the account has; the spec's body is a bare array, which the filler can't seed",
    body: async (api) => [
      { id: (await api.make('POST /topics')).id, subscription: 'opt_in' },
    ],
  },
  'POST /inboxes': {
    why: `an address on a domain the account has verified, which takes inboxes by forwarding (${DOCS}/inboxes/create-inbox)`,
    body: { email_address: INBOX, forwarding: true },
  },
  'POST /inboxes/{inbox_id}/drafts': {
    why: "some content, which the spec doesn't require; this draft can be sent",
    body: { to: TO, subject: 'Hello', text: 'Hi there' },
  },
  'POST /inboxes/{inbox_id}/threads/{thread_id}/labels': {
    why: "the ids of labels the inbox has; the spec's example is none of them",
    body: async (api, { inbox_id }) => ({
      labels: [
        (await api.make('POST /inboxes/{inbox_id}/labels', { inbox_id })).id,
      ],
    }),
  },
  'PUT /inboxes/{inbox_id}/threads/{thread_id}/labels': {
    why: "the ids of labels the inbox has; the spec's example is none of them",
    body: async (api, { inbox_id }) => ({
      labels: [
        (await api.make('POST /inboxes/{inbox_id}/labels', { inbox_id })).id,
      ],
    }),
  },
  'POST /oauth/token': {
    why: 'the refresh grant (the fake has no authorization codes), with a refresh token issued to the client',
    body: (api) => {
      const { refreshToken, clientId } = api.connect();
      return {
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: clientId,
      };
    },
  },
  'POST /oauth/revoke': {
    why: 'a refresh token issued to the client, and that client',
    body: (api) => {
      const { refreshToken, clientId } = api.connect();
      return { token: refreshToken, client_id: clientId };
    },
  },
};

/**
 * Makers of the object a path parameter names, by the path up to that
 * parameter, for those whose collection has no create: `(api, params) =>
 * id`, or `{ setup, make }` when only a setup key can make it. Every other
 * object is made through `POST <its collection>`.
 */
const MAKERS = {
  '/emails/{email_id}/attachments/{attachment_id}': (api, { email_id }) =>
    api.firstId(`/emails/${email_id}/attachments`),
  '/emails/receiving/{email_id}': {
    setup: { received: [RECEIVED] },
    make: () => RECEIVED.id,
  },
  '/emails/receiving/{email_id}/attachments/{attachment_id}': () =>
    RECEIVED.attachments[0].id,
  '/security-checks/{security_check_id}': () => 'sdks.up_to_date',
  '/oauth/grants/{oauth_grant_id}': {
    setup: { oauthGrants: [GRANT] },
    make: () => GRANT.id,
  },
  /** An email sent to the webhook's subscribers. */
  '/webhooks/{webhook_id}/events/{event_id}': async (api, { webhook_id }) => {
    await api.make('POST /emails');
    await fake.whenDelivered(api.account);
    return api.firstId(`/webhooks/${webhook_id}/events`);
  },
  /** A segment the contact is not in yet. */
  '/contacts/{contact_id}/segments/{segment_id}': async (api) =>
    (await api.make('POST /segments')).id,
  /** A request before: a list never shows itself. */
  '/logs/{log_id}': async (api) => {
    await api.get('/logs');
    return api.firstId('/logs');
  },
  /** The automation must trigger on `EVENT` (`PARENTS`). */
  '/automations/{automation_id}/runs/{run_id}': async (
    api,
    { automation_id },
  ) => {
    await api.make('POST /events/send');
    return api.firstId(`/automations/${automation_id}/runs`);
  },
  /** A sent draft starts a thread in Sent. */
  '/inboxes/{inbox_id}/threads/{thread_id}': async (api, { inbox_id }) => {
    const draft = await api.make('POST /inboxes/{inbox_id}/drafts', {
      inbox_id,
    });
    await api.make('POST /inboxes/{inbox_id}/drafts/{draft_id}/send', {
      inbox_id,
      draft_id: draft.id,
    });
    return api.firstId(`/inboxes/${inbox_id}/threads?folders=sent`);
  },
  '/inboxes/{inbox_id}/threads/{thread_id}/emails/{email_id}': (
    api,
    { inbox_id, thread_id },
  ) => api.firstId(`/inboxes/${inbox_id}/threads/${thread_id}/emails`),
  /** A label of the inbox, on the thread. */
  '/inboxes/{inbox_id}/threads/{thread_id}/labels/{label_id}': async (
    api,
    { inbox_id, thread_id },
  ) => {
    const { id } = await api.make('POST /inboxes/{inbox_id}/labels', {
      inbox_id,
    });
    await api.send(
      'PUT /inboxes/{inbox_id}/threads/{thread_id}/labels',
      { inbox_id, thread_id },
      { labels: [id] },
    );
    return id;
  },
};

/** An email scheduled for later: only those can be moved or canceled. */
const scheduledEmail = async (api) =>
  (await api.make('POST /emails', {}, { scheduled_at: 'in 1 hour' })).id;
const emailWithAttachment = async (api) =>
  (await api.make('POST /emails', {}, { attachments: [ATTACHMENT] })).id;
/** A segment the contact is in. */
const memberSegment = async (api, { contact_id }) => {
  const { id } = await api.make('POST /segments');
  await api.make('POST /contacts/{contact_id}/segments/{segment_id}', {
    contact_id,
    segment_id: id,
  });
  return id;
};
/** An enabled automation on `EVENT` whose runs wait a day. */
const triggeredAutomation = async (api) =>
  (
    await api.make(
      'POST /automations',
      {},
      {
        status: 'enabled',
        steps: [TRIGGER, DELAY],
        connections: [{ from: TRIGGER.key, to: DELAY.key }],
      },
    )
  ).id;
/** A claim makes its placeholder domain. */
const claimedDomain = async (api) =>
  (await api.make('POST /domains/claim')).domain_id;
/**
 * An inbox with a thread in its Inbox folder, where a thread list looks by
 * default: only a received email puts one there, and only a setup key
 * makes one.
 */
const inboxThread = {
  inbox_id: {
    setup: { threads: [INBOUND] },
    make: (api) => api.firstId('/inboxes'),
  },
  thread_id: (api, { inbox_id }) => api.firstId(`/inboxes/${inbox_id}/threads`),
};

/**
 * Operations whose objects need a particular state, by parameter (a
 * list's item's too): makers used instead of `MAKERS` or the collection's
 * create.
 */
const PARENTS = {
  'PATCH /emails/{email_id}': { email_id: scheduledEmail },
  'POST /emails/{email_id}/cancel': { email_id: scheduledEmail },
  'GET /emails/{email_id}/attachments': { email_id: emailWithAttachment },
  'GET /emails/{email_id}/attachments/{attachment_id}': {
    email_id: emailWithAttachment,
  },
  /** Only a queued or scheduled broadcast can be canceled. */
  'POST /broadcasts/{id}/cancel': {
    id: async (api) =>
      (
        await api.make(
          'POST /broadcasts',
          {},
          { send: true, scheduled_at: 'in 1 hour' },
        )
      ).id,
  },
  /**
   * A broadcast sent to a segment with a contact in it. A send is queued,
   * and goes out once the clock has moved on.
   */
  'GET /broadcasts/{id}/recipients': {
    id: async (api) => {
      const contact = await api.make('POST /contacts');
      const segment = await memberSegment(api, { contact_id: contact.id });
      const { id } = await api.make(
        'POST /broadcasts',
        {},
        { segment_id: segment, send: true },
      );
      api.account.clock.advance(60_000);
      return id;
    },
  },
  /** Clicks happen in a mail client: only a setup key makes them. */
  'GET /broadcasts/{id}/clicked-links': {
    id: { setup: { broadcasts: [CLICKED] }, make: () => CLICKED.id },
  },
  'GET /inboxes/{inbox_id}/threads': inboxThread,
  'GET /inboxes/{inbox_id}/threads/search': inboxThread,
  'GET /domains/{domain_id}/claim': { domain_id: claimedDomain },
  'POST /domains/{domain_id}/claim/verify': { domain_id: claimedDomain },
  'GET /contacts/{contact_id}/segments': { segment_id: memberSegment },
  'DELETE /contacts/{contact_id}/segments/{segment_id}': {
    segment_id: memberSegment,
  },
  /** A segment with a contact in it. */
  'GET /segments/{id}/contacts': {
    id: async (api) => {
      const contact = await api.make('POST /contacts');
      return memberSegment(api, { contact_id: contact.id });
    },
  },
  /** A contact, in an account with a topic. */
  'GET /contacts/{contact_id}/topics': {
    contact_id: async (api) => {
      await api.make('POST /topics');
      return (await api.make('POST /contacts')).id;
    },
  },
  'GET /automations/{automation_id}/runs': {
    automation_id: triggeredAutomation,
  },
  'GET /automations/{automation_id}/runs/{run_id}': {
    automation_id: triggeredAutomation,
  },
  'POST /automations/{automation_id}/runs/{run_id}/cancel': {
    automation_id: triggeredAutomation,
  },
  'POST /automations/{automation_id}/runs/{run_id}/retry': {
    automation_id: triggeredAutomation,
  },
};

/**
 * Operations that need state the check can't make through the API or a
 * setup key, and why: they must still answer without a 5xx.
 */
const NEEDS_STATE = {
  'POST /automations/{automation_id}/runs/{run_id}/retry':
    'only a quota_exceeded run or one that failed with an internal_error can be retried, and the fake has no run limit and no internal errors',
};

// ---------- requests ----------

/** `template` with its `{name}` parameters filled from `params`. */
const pathOf = (template, params) =>
  template.replace(/\{([^}]+)\}/g, (_, name) => {
    if (params[name] === undefined) {
      throw new Error(`no ${name} for ${template}`);
    }
    return encodeURIComponent(params[name]);
  });

/** The media type an operation's body is sent as (its first) and its schema. */
function requestOf(route) {
  const requestBody = deref(spec, route.operation.op.requestBody);
  const [media] = Object.keys(requestBody?.content ?? {});
  return media === undefined
    ? {}
    : { media, schema: requestBody.content[media].schema };
}

/** A body as `fake.handle` takes it: `{ contentType, buffer }`. */
async function encode(media, body, schema) {
  if (body === undefined) return {};
  if (media === 'multipart/form-data') {
    const props = deref(spec, schema).properties ?? {};
    const form = new FormData();
    for (const [key, value] of Object.entries(body)) {
      if (deref(spec, props[key]).format === 'binary') {
        form.append(key, new Blob([value]), `${key}.csv`);
      } else {
        form.append(
          key,
          typeof value === 'string' ? value : JSON.stringify(value),
        );
      }
    }
    const request = new Request('http://fake.invalid/', {
      method: 'POST',
      body: form,
    });
    return {
      contentType: request.headers.get('content-type'),
      buffer: Buffer.from(await request.arrayBuffer()),
    };
  }
  const text =
    media === 'application/x-www-form-urlencoded'
      ? new URLSearchParams(body).toString()
      : JSON.stringify(body);
  return { contentType: media, buffer: Buffer.from(text) };
}

let keys = 0;

/**
 * A new account, set up with `setup`, and how to call the fake as it.
 * A call's body is the filler's for its operation, from a seed.
 */
function open(setup = {}) {
  const account = fake.createAccount(setup);
  const token = `re_all_ops_${++keys}`;
  fake.registerKey(token, { account });
  const fillCtx = { spec, clock: account.clock, newId: randomUUID };

  /** `key`'s body for `seed`; none for an operation that takes none. */
  const bodyFor = (key, seed) => {
    const { schema } = requestOf(routeOf.get(key));
    return schema === undefined ? undefined : fill(schema, seed, fillCtx);
  };

  /** `GET path` (with its query), as the account. */
  const get = (path) =>
    fake.handle({
      method: 'GET',
      url: path,
      headers: { authorization: `Bearer ${token}` },
    });

  const api = {
    account,

    /** `key`'s seed: its `INPUT`, with `extra` over it. */
    async seed(key, params = {}, extra = {}) {
      const given = INPUT[key]?.body;
      const seed =
        typeof given === 'function'
          ? await given(api, params)
          : structuredClone(given ?? {});
      return Array.isArray(seed) ? seed : { ...seed, ...extra };
    },

    /** The body `key` is sent with: the filler's, from its seed. */
    async fill(key, params = {}, extra = {}) {
      return bodyFor(key, await api.seed(key, params, extra));
    },

    /**
     * Calls `key` on `params` with `body` as it is, its required query
     * parameters filled: `{ res, record }`.
     */
    async call(key, params, body) {
      const route = routeOf.get(key);
      const { media, schema } = requestOf(route);
      const query = new URLSearchParams();
      for (const param of validator.parameters(route.operation, 'query')) {
        if (param.required) {
          query.set(param.name, fill(param.schema ?? {}, undefined, fillCtx));
        }
      }
      const { contentType, buffer } = await encode(media, body, schema);
      const res = await fake.handle({
        method: route.method,
        url: `${pathOf(route.template, params)}${query.size ? `?${query}` : ''}`,
        headers: {
          authorization: `Bearer ${token}`,
          ...(contentType ? { 'content-type': contentType } : {}),
        },
        body: buffer,
      });
      return { res, record: fake.records.at(-1) };
    },

    /** Calls `key` with the body filled from `seed`: its 2xx body, or throws. */
    async send(key, params, seed) {
      const { res } = await api.call(key, params, bodyFor(key, seed));
      if (res.status >= 300) {
        throw new Error(
          `${key} failed: ${res.status} ${JSON.stringify(res.body)}`,
        );
      }
      return res.body;
    },

    /** `send` with `key`'s seed (`INPUT`), `extra` over it. */
    async make(key, params = {}, extra = {}) {
      return api.send(key, params, await api.seed(key, params, extra));
    },

    /** `GET path`'s 2xx body, or throws. */
    async get(path) {
      const res = await get(path);
      if (res.status >= 300) {
        throw new Error(
          `GET ${path} failed: ${res.status} ${JSON.stringify(res.body)}`,
        );
      }
      return res.body;
    },

    /** The id of the first item `GET path` lists, or throws. */
    async firstId(path) {
      const { data } = await api.get(path);
      if (!data?.[0]?.id) throw new Error(`GET ${path} listed nothing`);
      return data[0].id;
    },

    /**
     * An OAuth connection of the account, as the runner makes one for an
     * `oAuth2` case: its refresh token and the client it was issued to.
     */
    connect() {
      const n = ++keys;
      const refreshToken = `rt_all_ops_${n}`;
      fake.registerKey(`re_all_ops_oauth_${n}`, {
        account,
        kind: 'oauth',
        refreshToken,
        clientId: OAUTH_CLIENT,
      });
      return { refreshToken, clientId: OAUTH_CLIENT };
    },
  };
  return api;
}

// ---------- the objects an operation acts on ----------

/** Each path parameter of `route` with the path up to it, outermost first. */
function slotsOf(route) {
  const segments = route.template.split('/');
  return segments.flatMap((segment, i) =>
    /^\{.+\}$/.test(segment)
      ? [
          {
            name: segment.slice(1, -1),
            slot: segments.slice(0, i + 1).join('/'),
          },
        ]
      : [],
  );
}

const SLOTS = fake.routes.flatMap(slotsOf);

/** The slot of an item a list route lists, if the spec has one. */
const itemSlotOf = (route) =>
  SLOTS.find(
    ({ slot }) =>
      slot.startsWith(`${route.template}/{`) &&
      !slot.slice(route.template.length + 1).includes('/'),
  );

/** `{ setup, make }` for a parameter of `route` (or of its item). */
function makerFor(route, { name, slot }) {
  const own = PARENTS[route.key]?.[name] ?? MAKERS[slot];
  if (typeof own === 'function') return { setup: {}, make: own };
  if (own) return own;
  const create = `POST ${slot.slice(0, slot.lastIndexOf('/'))}`;
  if (!routeOf.has(create)) {
    throw new Error(`nothing makes the ${name} of ${route.key} (no ${create})`);
  }
  return {
    setup: {},
    make: async (api, params) => (await api.make(create, params)).id,
  };
}

/**
 * Calls `route` on objects made for it, with the filler's body: `{ res,
 * record, violations, account }`, `violations` being what every answer of
 * the check added to `fake.violations`.
 */
async function check(route) {
  const before = fake.violations.length;
  const item = route.kind === 'list' ? itemSlotOf(route) : undefined;
  const makers = [...slotsOf(route), ...(item ? [item] : [])].map((slot) => ({
    ...slot,
    ...makerFor(route, slot),
  }));
  const api = open(Object.assign({}, ...makers.map((m) => m.setup)));
  const params = {};
  for (const { name, make } of makers) params[name] = await make(api, params);
  const body = await api.fill(route.key, params);
  const { res, record } = await api.call(route.key, params, body);
  await fake.whenDelivered(api.account);
  return {
    res,
    record,
    violations: fake.violations.slice(before),
    account: api.account,
  };
}

/** Creates first, then the rest, outer paths before deeper ones. */
const rank = (route) => (route.kind === 'create' ? 0 : 1);
const ordered = [...fake.routes].sort(
  (a, b) => rank(a) - rank(b) || a.params.length - b.params.length,
);

describe('every spec operation through the fake', () => {
  it('names only spec operations and paths in its tables', () => {
    const slots = new Set(SLOTS.map((s) => s.slot));
    for (const key of [
      ...Object.keys(INPUT),
      ...Object.keys(PARENTS),
      ...Object.keys(NEEDS_STATE),
    ]) {
      expect(routeOf.has(key), key).toBe(true);
    }
    for (const slot of Object.keys(MAKERS)) {
      expect(slots.has(slot), slot).toBe(true);
    }
    expect(Object.keys(NEEDS_STATE).length).toBeLessThan(10);
  });

  it.each(ordered.map((route) => route.key))('%s', async (key) => {
    const { res, record, violations, account } = await check(routeOf.get(key));
    const answer = `${res.status} ${JSON.stringify(res.body)}`;
    if (key in NEEDS_STATE) {
      expect(res.status, answer).toBeLessThan(500);
    } else {
      expect(res.status >= 200 && res.status < 300, answer).toBe(true);
      expect(record.violations).toEqual([]);
    }
    expect(violations).toEqual([]);
    expect(account.fakeErrors).toEqual([]);
  });
});

describe('the filler', () => {
  const withBody = fake.routes.filter((route) => requestOf(route).schema);

  /**
   * With no seed (`{}`, or none for an array), the body the filler builds
   * passes the engine's closed request schemas on every operation that
   * takes one, and the fake answers it without a 5xx.
   */
  it.each(withBody.map((route) => route.key))(
    'builds a spec-valid body for %s',
    async (key) => {
      const route = routeOf.get(key);
      const { schema } = requestOf(route);
      const api = open();
      const blank = deref(spec, schema).type === 'array' ? undefined : {};
      const body = fill(schema, blank, {
        spec,
        clock: api.account.clock,
        newId: randomUUID,
      });
      const params = Object.fromEntries(
        route.params.map((name) => [name, randomUUID()]),
      );
      const before = fake.violations.length;
      const { res, record } = await api.call(key, params, body);
      await fake.whenDelivered(api.account);
      expect(record.violations).toEqual([]);
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(500);
      expect(fake.violations.slice(before)).toEqual([]);
    },
  );
});
