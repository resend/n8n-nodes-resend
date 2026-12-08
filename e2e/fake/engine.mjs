import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { listOperations, loadSpec } from '../spec/load.mjs';
import { deref } from '../spec/ref.mjs';
import {
  CHAOS_SKIP,
  chaosDelay,
  checkChaos,
  createChaos,
  mutateWithChanges,
  takeTinyPage,
  tinyPageSize,
} from './chaos.mjs';
import { createClock } from './clock.mjs';
import { fakeError, notFound, oauthError, validationError } from './errors.mjs';
import { fill } from './fill.mjs';
import {
  checkFault,
  createRateWindow,
  defaultHooks,
  rateHeaders,
  takeRate,
} from './hooks.mjs';
import {
  overrides as defaultOverrides,
  seeds as defaultSeeds,
} from './overrides/index.mjs';
import { settleAccount } from './overrides/settle.mjs';
import { buildRoutes, isParam, matchRoute } from './routes.mjs';
import { createStore, limitOf, page } from './store.mjs';
import { createValidator } from './validate.mjs';
import {
  deliveriesPending,
  emitEvent,
  whenDelivered as whenAccountDelivered,
} from './webhooks.mjs';

/**
 * The fake Resend API: accounts behind API keys, a store per account, generic
 * handlers per route kind, and per-operation overrides.
 *
 * Request pipeline: URL → auth → route → body → request validation →
 * `fake.hooks` → override or generic handler → response validation → record.
 * Any error thrown on the way becomes a 500, and every response gets the
 * `ratelimit-*` headers.
 */

/**
 * What a `sending` key may call; everything else is `restricted_api_key`.
 * The spec's Inboxes tag lists the inbox sends a sending key may make.
 */
const SENDING_OPERATIONS = new Set([
  'POST /emails',
  'POST /emails/batch',
  'POST /inboxes/{inbox_id}/threads/{thread_id}/emails/{email_id}/reply',
  'POST /inboxes/{inbox_id}/threads/{thread_id}/emails/{email_id}/forward',
  'POST /inboxes/{inbox_id}/drafts',
  'POST /inboxes/{inbox_id}/drafts/{draft_id}/send',
]);
/**
 * Operations an OAuth client authenticates by a refresh token in its body
 * (in the field named here), not a bearer token: the refresh token names
 * the connection, and so the account (`authenticateByRefreshToken`).
 */
const REFRESH_TOKEN_FIELDS = new Map([
  ['POST /oauth/token', 'refresh_token'],
  ['POST /oauth/revoke', 'token'],
]);
/** Kinds whose last path parameter names the item itself, not a parent. */
const ITEM_KINDS = new Set(['get', 'update', 'delete', 'link', 'unlink']);
const COMPOSITION_RULES = new Set(['oneOf', 'anyOf', 'allOf']);

const isObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const maskKey = (token) => `re_…${token.slice(-4)}`;

function deepMerge(target, patch) {
  if (!isObject(target) || !isObject(patch)) return structuredClone(patch);
  const out = { ...target };
  for (const [key, value] of Object.entries(patch)) {
    out[key] = key in out ? deepMerge(out[key], value) : structuredClone(value);
  }
  return out;
}

/** Collects repeated keys into arrays. */
function entriesToObject(entries) {
  const out = {};
  for (const [key, value] of entries) {
    if (!(key in out)) out[key] = value;
    else if (Array.isArray(out[key])) out[key].push(value);
    else out[key] = [out[key], value];
  }
  return out;
}

/** A multipart file as the validator expects it; `content` is hidden. */
async function toFile(file) {
  const out = { filename: file.name, size: file.size };
  if (file.type) out.type = file.type;
  const content = Buffer.from(await file.arrayBuffer());
  Object.defineProperty(out, 'content', { value: content, enumerable: false });
  return out;
}

async function parseBody(buffer, contentType) {
  if (buffer === undefined || buffer.length === 0) return { body: undefined };
  const media = contentType?.split(';')[0].trim().toLowerCase();
  if (media === 'application/x-www-form-urlencoded') {
    return {
      body: entriesToObject(new URLSearchParams(buffer.toString('utf8'))),
    };
  }
  if (media === 'multipart/form-data') {
    try {
      const form = await new Response(buffer, {
        headers: { 'content-type': contentType },
      }).formData();
      const entries = [];
      for (const [key, value] of form) {
        entries.push([
          key,
          typeof value === 'string' ? value : await toFile(value),
        ]);
      }
      return { body: entriesToObject(entries) };
    } catch (error) {
      return { error: `Invalid multipart body: ${error.message}` };
    }
  }
  if (
    media === undefined ||
    media === 'application/json' ||
    media.endsWith('+json')
  ) {
    try {
      return { body: JSON.parse(buffer.toString('utf8')) };
    } catch {
      return { error: 'Invalid JSON in the request body' };
    }
  }
  return { body: buffer.toString('utf8') };
}

/** `limit` 1–100 and at most one cursor, for any operation that pages. */
function paginationError(query) {
  if (query.after !== undefined && query.before !== undefined) {
    return 'You can only use one of `after` or `before`, not both.';
  }
  if (query.limit !== undefined) {
    const limit = Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      return 'The `limit` parameter must be an integer between 1 and 100.';
    }
  }
  return undefined;
}

/** The violation whose message a 422 shows: field rules before compositions. */
function pickViolation(violations) {
  const rank = (v) =>
    v.rule === 'unknownField' || v.rule === 'required'
      ? 0
      : COMPOSITION_RULES.has(v.rule)
        ? 2
        : 1;
  return violations.reduce((best, v) => (rank(v) < rank(best) ? v : best));
}

/** Fills `{name}` segments of a template from `params`. */
const concrete = (template, params) =>
  template.replace(/\{([^}]+)\}/g, (_, name) => params[name]);

/** Each path parameter as `{ collection, id }`, outermost first. */
function parentsOf(route, params) {
  const segments = route.template.split('/');
  const out = [];
  segments.forEach((segment, i) => {
    if (!isParam(segment)) return;
    const name = segment.slice(1, -1);
    const isItem = i === segments.length - 1 && ITEM_KINDS.has(route.kind);
    if (isItem) return;
    out.push({
      collection: concrete(segments.slice(0, i).join('/') || '/', params),
      id: params[name],
    });
  });
  return out;
}

/** Top-level properties the schema declares, or null when it stays open. */
function declaredKeys(spec, schema) {
  const keys = new Set();
  const walk = (node, depth) => {
    const s = deref(spec, node);
    if (!isObject(s) || depth > 8) return false;
    if (s.oneOf || s.anyOf) return false;
    if (
      s.additionalProperties !== undefined &&
      s.additionalProperties !== false
    ) {
      return false;
    }
    for (const key of Object.keys(s.properties ?? {})) keys.add(key);
    return (s.allOf ?? []).every((part) => walk(part, depth + 1));
  };
  return walk(schema, 0) && keys.size > 0 ? keys : null;
}

function dataItemsSchema(spec, schema, depth = 0) {
  const node = deref(spec, schema);
  if (!isObject(node) || depth > 8) return undefined;
  const data = deref(spec, node.properties?.data);
  if (data?.items) return data.items;
  for (const part of node.allOf ?? []) {
    const found = dataItemsSchema(spec, part, depth + 1);
    if (found) return found;
  }
  return undefined;
}

function successOf(operation) {
  const codes = Object.keys(operation.op.responses ?? {})
    .filter((code) => /^2\d\d$/.test(code))
    .sort();
  const status = Number(codes[0] ?? 200);
  const schema =
    operation.op.responses?.[String(status)]?.content?.['application/json']
      ?.schema;
  return { status, schema };
}

function checkOverrides(routes, overrides) {
  const keys = new Set(routes.map((r) => r.key));
  const unknown = Object.keys(overrides).filter((key) => !keys.has(key));
  if (unknown.length > 0) {
    throw new Error(
      `Overrides registered for operations that are not in the spec: ${unknown.join(', ')}`,
    );
  }
  for (const [key, override] of Object.entries(overrides)) {
    if (typeof override !== 'function') {
      throw new Error(`Override for ${key} is not a function`);
    }
  }
}

/**
 * `wallClock` is the real clock that rate windows use (n8n retries in real
 * time); tests can pass their own. `seeds` fill a new account from its
 * setup: `(account, setup, { newId, spec }) => void`, throwing on a bad
 * setup. `chaos` (`{ seed, mode }`, chaos.mjs) puts every account in
 * chaos mode unless `createAccount` gives it its own.
 */
export function createFake({
  spec,
  overrides = defaultOverrides,
  seeds = defaultSeeds,
  chaos,
  wallClock = Date.now,
} = {}) {
  if (chaos !== undefined) checkChaos(chaos);
  const theSpec = spec ?? loadSpec().spec;
  const routes = buildRoutes(listOperations(theSpec), theSpec);
  checkOverrides(routes, overrides);
  const validator = createValidator(theSpec);
  /** The operations that page: those that take a `limit` query parameter. */
  const paged = new Set(
    routes
      .filter((route) =>
        validator
          .parameters(route.operation, 'query')
          .some((param) => param.name === 'limit'),
      )
      .map((route) => route.key),
  );
  /**
   * The query a handler sees. On an operation that pages, `limit` is
   * lowered to the account's `pageSize` (an absent one counts as the
   * default 20), so every list path, the generic list, `listReply` and
   * `cursorPage` (all through `page`), answers pages cut short with
   * `has_more`, whatever `limit` the request sent; `record.query` keeps
   * what it sent. Chaos mode's `tinyPages` passes a page size of 1 here
   * (`tinyPageSize`), for the route's first 2xx list answers.
   */
  const handlerQuery = (route, query, pageSize) => {
    if (pageSize === undefined || !paged.has(route.key)) return query;
    return limitOf(query) > pageSize
      ? { ...query, limit: String(pageSize) }
      : query;
  };
  const newId = () => randomUUID();
  const keys = new Map();
  /**
   * OAuth refresh tokens: `{ accessToken, entry, clientId, rotatedAt }`,
   * the key they go with, the OAuth client they were issued to and when
   * (ms, the account's clock) a refresh used them up, or null.
   */
  const refreshTokens = new Map();
  const accounts = new Map();
  /** The rate window of requests that never reach an account. */
  const anonymousWindow = createRateWindow();
  let seq = 0;

  /** The `get` route for a collection, which defines its stored item shape. */
  const itemSchemaFor = (route) => {
    const get = routes.find(
      (r) => r.kind === 'get' && r.collection === route.collection,
    );
    const source = get ? successOf(get.operation) : successOf(route.operation);
    return source.schema ?? {};
  };

  const fake = {
    spec: theSpec,
    routes,
    chaos,
    wallClock,
    accounts,
    records: [],
    violations: [],
    /** Requests the preload blocked: `{ host, url, source }`. */
    blocked: [],
    /** Processes that loaded the preload: `{ pid, argv0, script }`. */
    hellos: [],
    /**
     * What the preload changed in n8n (e2e/wait-tracker-patch.mjs):
     * `{ pid, name, applied, pollMs, reason }`, with `pollMs` when it
     * applied and `reason` when not; the other is null.
     */
    patches: [],
    /**
     * Middleware run after request validation and before dispatch:
     * `(ctx, next) => FakeResponse | Promise<FakeResponse>`. A hook may
     * answer itself or call `next()` and adjust the result. Defaults to
     * faults, rate limit, idempotency (hooks.mjs).
     */
    hooks: defaultHooks(),
    createAccount,
    registerKey,
    authenticate,
    findRefreshToken,
    handle,
    settle,
    whenDelivered,
  };

  /**
   * A new account, seeded from `setup` (see `Setup` in store.mjs). With
   * `chaos` (`{ seed, mode }`, default the fake's), its successful answers
   * are bent in that mode, drawing from a generator seeded by `seed` and
   * `name` (the case's name; chaos.mjs).
   */
  function createAccount(setup = {}, { name = '', chaos: own = chaos } = {}) {
    const perSecond = setup.rateLimit?.perSecond;
    if (
      setup.rateLimit !== undefined &&
      !(Number.isInteger(perSecond) && perSecond > 0)
    ) {
      throw new Error('rateLimit.perSecond must be a positive integer');
    }
    const daily = setup.quota?.daily;
    if (
      setup.quota !== undefined &&
      !(isObject(setup.quota) && Number.isInteger(daily) && daily >= 0)
    ) {
      throw new Error('quota.daily must be a whole number of emails');
    }
    for (const fault of setup.faults ?? []) checkFault(fault, routes);
    if (
      setup.pageSize !== undefined &&
      !(Number.isInteger(setup.pageSize) && setup.pageSize > 0)
    ) {
      throw new Error('pageSize must be a positive integer');
    }
    const account = {
      id: newId(),
      clock: createClock(),
      store: createStore(),
      config: {
        quota: setup.quota,
        rateLimit: setup.rateLimit,
        faults: [...(setup.faults ?? [])],
        pageSize: setup.pageSize,
      },
      counters: { emailsSent: 0 },
      /**
       * The case's OAuth connection: one grant, whose tokens are every
       * `kind: 'oauth'` key of the account (an `oAuth2` case has one per
       * step). Revoking it (`POST /oauth/revoke`, as Disconnect does) sets
       * `revokedAt` (ISO), and every one of its tokens then gets a 401;
       * API keys keep working.
       */
      oauth: { revokedAt: null },
      outbox: [],
      events: [],
      /**
       * Errors inside the fake outside any request, such as a throw while
       * delivering webhooks: `{ where, message }`. Bugs in the fake; the
       * runner fails the account's case with them.
       */
      fakeErrors: [],
      rateWindow: createRateWindow(),
      /** Matching requests seen per fault object (hooks.mjs). */
      faultCounts: new WeakMap(),
      /** Idempotency entries by `key method path` (hooks.mjs). */
      idempotency: new Map(),
      /**
       * Chaos mode (`createChaos`): `{ seed, mode, name, rng, pages }`, or
       * undefined for an account answered as usual.
       */
      chaos: own === undefined ? undefined : createChaos(own, name),
    };
    for (const seed of seeds) seed(account, setup, { newId, spec: theSpec });
    accounts.set(account.id, account);
    return account;
  }

  /**
   * Lets `key` into `account`, its requests recorded under `step`. A
   * `kind: 'oauth'` key is an OAuth access token of the account's
   * connection (`account.oauth`); its `refreshToken`, if given, is what
   * the OAuth client `clientId` refreshes it and revokes the connection
   * with.
   */
  function registerKey(
    key,
    { account, step, scope = 'full', kind = 'apiKey', refreshToken, clientId },
  ) {
    if (!account || accounts.get(account.id) !== account) {
      throw new Error('registerKey needs an account from this fake');
    }
    if (!['full', 'sending'].includes(scope)) {
      throw new Error(`Unknown key scope "${scope}"`);
    }
    if (!['apiKey', 'oauth'].includes(kind)) {
      throw new Error(`Unknown key kind "${kind}"`);
    }
    if (refreshToken !== undefined && kind !== 'oauth') {
      throw new Error('Only an oauth key has a refresh token');
    }
    if ((refreshToken === undefined) !== (clientId === undefined)) {
      throw new Error('A refresh token and its clientId go together');
    }
    if (keys.has(key)) {
      throw new Error(`Key ${maskKey(key)} is already registered`);
    }
    if (refreshToken !== undefined && refreshTokens.has(refreshToken)) {
      throw new Error(`Refresh token ${maskKey(refreshToken)} is taken`);
    }
    const entry = { account, step, scope, kind };
    keys.set(key, entry);
    if (refreshToken !== undefined) {
      refreshTokens.set(refreshToken, {
        accessToken: key,
        entry,
        clientId,
        rotatedAt: null,
      });
    }
  }

  /**
   * The access token, key entry and OAuth client a refresh token goes with
   * and when it rotated (`{ accessToken, entry, clientId, rotatedAt }`),
   * or undefined for a token never issued.
   */
  function findRefreshToken(token) {
    return typeof token === 'string' ? refreshTokens.get(token) : undefined;
  }

  /**
   * Resolves an authorization header to `{ token, entry }`, where `entry` is
   * `{ account, step, scope, kind }`, or to `{ token?, entry?, error }`:
   * a token of a revoked OAuth connection keeps its `entry`, so its
   * request still counts as its account's and step's.
   */
  function authenticate(header) {
    const token = /^Bearer\s+(\S+)\s*$/i.exec(header ?? '')?.[1];
    if (!token) {
      // Resend's errors page: status, name and message.
      return { error: fakeError(401, 'missing_api_key', 'Missing API Key') };
    }
    const entry = keys.get(token);
    if (!entry) {
      // Resend's errors page: a key that doesn't exist or was deleted.
      // unverified: the errors page lists 400 and 401
      return {
        token,
        error: fakeError(400, 'validation_error', 'API key is invalid'),
      };
    }
    if (entry.kind === 'oauth' && entry.account.oauth.revokedAt !== null) {
      // unverified: Resend's answer to an access token whose grant was
      // revoked. A 401, as for an expired one (n8n refreshes an OAuth2
      // token on a 401), with the name and message the errors page gives
      // a 401 for a key that isn't active.
      return {
        token,
        entry,
        error: fakeError(401, 'validation_error', 'API key is invalid'),
      };
    }
    return { token, entry };
  }

  /**
   * Authenticates a request by the refresh token in its body
   * (`REFRESH_TOKEN_FIELDS`): `{ token, entry }` of the access token it
   * goes with, as `authenticate` answers. A token never issued is the
   * token endpoint's OAuth `invalid_grant`. At the revoke endpoint it is
   * nothing to revoke, which Resend answers 200 (RFC 7009): the bearer
   * token, if any, then names the account.
   */
  function authenticateByRefreshToken(operationKey, body, header) {
    const field = REFRESH_TOKEN_FIELDS.get(operationKey);
    const found = findRefreshToken(isObject(body) ? body[field] : null);
    if (found) return { token: found.accessToken, entry: found.entry };
    if (operationKey === 'POST /oauth/revoke') {
      // unverified: Resend needs no bearer token here; the fake needs one
      // to know whose request an unknown token's is.
      return authenticate(header);
    }
    return {
      error: oauthError(
        400,
        'invalid_grant',
        'The refresh token is invalid, expired or revoked.',
      ),
    };
  }

  const fillCtx = (account) => ({ spec: theSpec, clock: account.clock, newId });

  /**
   * `emit(type, data, { at })` for `account` (`emitEvent` in webhooks.mjs).
   * A payload that breaks the spec's schema for its event type is a bug in
   * the fake: it goes to `fake.violations`.
   */
  const emitFor = (account) => (type, data, options) => {
    const event = emitEvent(account, type, data, options);
    for (const violation of validator.validateEvent(type, event)) {
      fake.violations.push({
        ...violation,
        accountId: account.id,
        operationKey: `event ${type}`,
      });
    }
  };

  /**
   * Plays everything the account's clock has passed in every area, and
   * delivers the events that emits (`settleAccount`). The clock control
   * calls it after moving the clock; the runner before it checks a case.
   */
  function settle(account) {
    settleAccount(account, {
      account,
      clock: account.clock,
      store: account.store,
      emit: emitFor(account),
    });
  }

  /**
   * Resolves once `account`'s webhook deliveries are done; without an
   * account, once every account's are.
   */
  async function whenDelivered(account) {
    if (account) return whenAccountDelivered(account);
    for (;;) {
      const busy = [...accounts.values()].filter(deliveriesPending);
      if (busy.length === 0) return;
      await Promise.all(busy.map(whenAccountDelivered));
    }
  }

  /** `fill(schema, seed)` limited to the schema's own top-level fields. */
  const shapeAndFill = (ctx, schema, seed) => {
    const allowed = isObject(seed) ? declaredKeys(theSpec, schema) : null;
    const shaped = allowed
      ? Object.fromEntries(Object.entries(seed).filter(([k]) => allowed.has(k)))
      : seed;
    return ctx.fill(schema, shaped);
  };

  /** The operation's success response, built from `seed`. */
  const respond = (ctx, seed) => {
    const { status, schema } = successOf(ctx.route.operation);
    const body =
      schema === undefined ? undefined : shapeAndFill(ctx, schema, seed);
    return { status, headers: {}, body };
  };

  const missingParent = (ctx) => {
    for (const { collection, id } of parentsOf(ctx.route, ctx.params)) {
      if (!ctx.store.collection(collection).has(id)) {
        return notFound(`No item "${id}" in ${collection}`);
      }
    }
    return undefined;
  };

  const genericHandlers = {
    list(ctx) {
      const items = [...ctx.store.collection(ctx.collectionPath).values()];
      const { data, has_more } = page(items, {
        limit: limitOf(ctx.query),
        after: ctx.query.after,
        before: ctx.query.before,
      });
      const { schema } = successOf(ctx.route.operation);
      const itemSchema = schema && dataItemsSchema(theSpec, schema);
      const shapeItem = (item) =>
        itemSchema ? shapeAndFill(ctx, itemSchema, item) : item;
      return respond(ctx, {
        object: 'list',
        has_more,
        data: data.map(shapeItem),
      });
    },

    create(ctx) {
      const item = ctx.fill(itemSchemaFor(ctx.route), ctx.body ?? {});
      if (isObject(item) && item.id === undefined) item.id = newId();
      const id = item.id;
      ctx.store.collection(ctx.collectionPath).set(id, item);
      return respond(ctx, item);
    },

    get(ctx) {
      return respond(ctx, ctx.item);
    },

    update(ctx) {
      const updated = isObject(ctx.body)
        ? deepMerge(ctx.item, ctx.body)
        : ctx.item;
      ctx.store.collection(ctx.collectionPath).set(ctx.itemId, updated);
      return respond(ctx, updated);
    },

    delete(ctx) {
      ctx.store.collection(ctx.collectionPath).delete(ctx.itemId);
      return respond(ctx, { ...ctx.item, deleted: true });
    },

    link(ctx) {
      const pair = { ...ctx.params, id: ctx.itemId };
      ctx.store.collection(ctx.collectionPath).set(ctx.itemId, pair);
      return respond(ctx, pair);
    },

    unlink(ctx) {
      ctx.store.collection(ctx.collectionPath).delete(ctx.itemId);
      return respond(ctx, { ...ctx.item, deleted: true });
    },

    action(ctx) {
      const parents = parentsOf(ctx.route, ctx.params);
      const last = parents.at(-1);
      const parent = last
        ? ctx.store.collection(last.collection).get(last.id)
        : {};
      return respond(ctx, parent);
    },
  };

  async function generic(ctx) {
    const missing = missingParent(ctx);
    if (missing) return missing;
    const { route, params } = ctx;
    const scope = {
      ...ctx,
      collectionPath: concrete(route.collection, params),
    };
    if (ITEM_KINDS.has(route.kind)) {
      scope.itemId = params[route.itemParam];
      scope.item = ctx.store.collection(scope.collectionPath).get(scope.itemId);
      const needsItem = route.kind !== 'link';
      if (needsItem && scope.item === undefined) {
        return notFound(`No item "${scope.itemId}" in ${scope.collectionPath}`);
      }
    }
    return genericHandlers[route.kind](scope);
  }

  /**
   * A handler's successful answer as chaos mode has it (chaos.mjs), on an
   * account in chaos mode: the body bent within the response schema, or
   * held back in `slow` mode. Errors go out as they are. What chaos did
   * goes on the record as `chaos`: `{ mode, changes?, pageSize?, delayMs?,
   * replayed? }`, which the runner's chaos verdict reads. `tinyPage` is
   * the page size `tinyPages` gave the request (undefined for none), and
   * `usualLimit` the `limit` its handler would have had without it.
   */
  async function bend(
    chaos,
    route,
    response,
    record,
    { tinyPage, usualLimit },
  ) {
    if (response.status < 200 || response.status >= 300) return response;
    const { mode, rng } = chaos;
    record.chaos = { mode };
    if (mode === 'slow') {
      record.chaos.delayMs = chaosDelay(rng);
      if (record.chaos.delayMs > 0) await sleep(record.chaos.delayMs);
      return response;
    }
    if (mode === 'tinyPages') {
      // The query was cut in `pipeline`; the body stays as it is. Only a
      // page that left out items the request would have got counts as
      // `pageSize` (what chaos changed).
      if (tinyPage !== undefined) {
        takeTinyPage(chaos, route.key);
        if (response.body?.has_more === true && usualLimit > tinyPage) {
          record.chaos.pageSize = tinyPage;
        }
      }
      return response;
    }
    const schema = validator.responseSchema(route.operation, response.status);
    if (schema === undefined || response.body === undefined) return response;
    const { body, changes } = mutateWithChanges(
      response.body,
      schema,
      rng,
      mode,
    );
    record.chaos.changes = changes;
    return { ...response, body };
  }

  const runHooks = (ctx, dispatch) => {
    const next = (i) =>
      i < fake.hooks.length
        ? Promise.resolve(fake.hooks[i](ctx, () => next(i + 1)))
        : Promise.resolve(dispatch());
    return next(0);
  };

  function handlerError(record, error) {
    const violation = {
      where: 'fake',
      pointer: '',
      rule: 'handlerError',
      message: `${record.operationKey ?? `${record.method} ${record.path}`} handler failed: ${error?.message ?? error}`,
    };
    record.violations.push(violation);
    fake.violations.push({
      ...violation,
      accountId: record.accountId,
      operationKey: record.operationKey,
    });
    // The errors page's 500 name; the message says what failed in the fake.
    return fakeError(500, 'application_error', violation.message);
  }

  async function pipeline(req, record) {
    const matched = matchRoute(routes, req.method, record.path);
    record.operationKey = matched?.route.key;
    const contentType = req.headers['content-type'];
    const byRefreshToken = REFRESH_TOKEN_FIELDS.has(matched?.route.key);
    const parsed = byRefreshToken
      ? await parseBody(req.body, contentType)
      : undefined;
    const auth = byRefreshToken
      ? authenticateByRefreshToken(
          matched.route.key,
          parsed.body,
          req.headers.authorization,
        )
      : authenticate(req.headers.authorization);
    if (auth.token) record.key = maskKey(auth.token);
    const { entry } = auth;
    if (entry) {
      record.accountId = entry.account.id;
      record.step = entry.step;
      /** When the account got the request: a log's `created_at`. */
      record.at = entry.account.clock.iso();
    }
    if (auth.error) {
      // Seen by the account (its case), but not in its logs.
      // unverified: that Resend leaves a request it refused for its
      // credentials out of GET /logs; the logs docs don't say.
      record.authFailed = true;
      return auth.error;
    }
    const { account } = entry;

    if (!matched) return notFound('Route not found');
    const { route, params } = matched;
    if (entry.scope === 'sending' && !SENDING_OPERATIONS.has(route.key)) {
      // Resend's errors page: status, name and message.
      return fakeError(
        401,
        'restricted_api_key',
        'This API key is restricted to only send emails.',
      );
    }

    const { body, error: bodyError } =
      parsed ?? (await parseBody(req.body, contentType));
    if (bodyError) return validationError(bodyError);
    record.body = body;

    const requestViolations = validator.validateRequest(route.operation, {
      pathParams: params,
      query: record.query,
      body,
      contentType,
    });
    record.violations.push(...requestViolations);
    if (requestViolations.length > 0) {
      return validationError(pickViolation(requestViolations).message);
    }
    const pagination = paginationError(record.query);
    if (pagination) return validationError(pagination);

    const usualQuery = handlerQuery(
      route,
      record.query,
      account.config.pageSize,
    );
    const tinyPage = paged.has(route.key)
      ? tinyPageSize(account.chaos, route.key)
      : undefined;
    const ctx = {
      fake,
      account,
      route,
      params,
      /** The request's query, `limit` capped by `pageSize` (handlerQuery). */
      query:
        tinyPage === undefined
          ? usualQuery
          : handlerQuery(route, record.query, tinyPage),
      body,
      headers: req.headers,
      record,
      clock: account.clock,
      store: account.store,
      fill: (schema, seed) => fill(schema, seed, fillCtx(account)),
      fakeError,
      /** `params` override ids for the generic handler; ctx stays as is. */
      generic: ({ params: overrideParams } = {}) =>
        generic(
          overrideParams
            ? { ...ctx, params: { ...ctx.params, ...overrideParams } }
            : ctx,
        ),
      /**
       * Adds an event to `account.events`, stamped now, or at `at` (ISO or
       * ms) for one that happened earlier, such as a scheduled email whose
       * time the clock jumped past, and delivers it to the account's
       * webhooks (webhooks.mjs).
       */
      emit: emitFor(account),
    };
    const override = overrides[route.key];
    const chaos =
      account.chaos && !CHAOS_SKIP.has(route.key) ? account.chaos : undefined;
    let response = await runHooks(ctx, async () => {
      const answer = await (override ? override(ctx) : generic(ctx));
      // Chaos bends the handler's own answer, inside the hooks: the
      // idempotency hook keeps it as it went out, so a replay sends it
      // again unchanged. A fault's own answer is the case's, not the API's.
      if (!chaos || !isObject(answer) || typeof answer.status !== 'number') {
        return answer;
      }
      return bend(chaos, route, answer, record, {
        tinyPage,
        usualLimit: limitOf(usualQuery),
      });
    });
    if (!isObject(response) || typeof response.status !== 'number') {
      throw new Error('returned no response');
    }
    response = { ...response, headers: response.headers ?? {} };
    if (chaos && record.replayed && response.status < 300) {
      // The answer chaos bent the first time, as it went out then.
      record.chaos = { mode: chaos.mode, replayed: true };
    }

    const responseViolations = validator.validateResponse(
      route.operation,
      response.status,
      response.body,
    );
    record.violations.push(...responseViolations);
    for (const violation of responseViolations) {
      fake.violations.push({
        ...violation,
        accountId: account.id,
        operationKey: route.key,
      });
    }
    return response;
  }

  async function handle(req) {
    const url = new URL(req.url, 'http://fake.invalid');
    const headers = { ...(req.headers ?? {}) };
    if (headers.authorization !== undefined) {
      const token = /^Bearer\s+(\S+)/i.exec(headers.authorization)?.[1];
      headers.authorization = token ? `Bearer ${maskKey(token)}` : '<invalid>';
    }
    const record = {
      seq: ++seq,
      /** The request's id as a log entry (`GET /logs`). */
      logId: randomUUID(),
      accountId: null,
      step: undefined,
      key: undefined,
      method: req.method.toUpperCase(),
      path: url.pathname,
      query: entriesToObject(url.searchParams),
      headers,
      body: undefined,
      status: undefined,
      response: undefined,
      operationKey: undefined,
      violations: [],
    };
    fake.records.push(record);
    let response;
    try {
      response = await pipeline({ ...req, headers: req.headers ?? {} }, record);
    } catch (error) {
      response = handlerError(record, error);
    }
    const account = accounts.get(record.accountId);
    const rate = takeRate(
      record,
      account?.rateWindow ?? anonymousWindow,
      account?.config.rateLimit,
      wallClock(),
    );
    response = {
      ...response,
      headers: { ...rateHeaders(rate), ...response.headers },
    };
    record.status = response.status;
    record.response = response.body;
    return response;
  }

  return fake;
}
