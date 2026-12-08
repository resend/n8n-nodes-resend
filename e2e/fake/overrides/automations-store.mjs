import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { DAY_MS, isObject } from '../util.mjs';
import { CONTACTS, subscribedTo, TOPICS } from './contacts-store.mjs';
import { DURATION_NOTE, readDuration } from './outbox.mjs';

/**
 * Automations and their runs, shared by the automations area (overrides
 * and seeding), the events area (an event starts runs and resumes waiting
 * ones) and `settleContacts` (settle.mjs), which plays the runs.
 *
 * Layout in the account store:
 * - `/automations`: automations by id, as `{ object, id, name, status,
 *   created_at, updated_at, steps, connections }`, each connection with
 *   its `type`;
 * - `/automations/<id>/runs`: the automation's runs by id, oldest first.
 *
 * A run is for one contact and follows one path through the graph it
 * started with, a step at a time: `current` is the step in progress and
 * when it ends. Runs settle lazily, as scheduled emails do:
 * `settleAutomationRuns` plays every run up to a time, and each step keeps
 * the time it happened. `settleContacts` (settle.mjs) runs it before every
 * override that reads or changes what a run reads (an automation's status,
 * a contact, its topic choices), in time order with the imports that
 * change contacts, so a step sees the state of its own time.
 *
 * A known gap: steps have no effects here. Send Email sends nothing, and
 * Update Contact, Delete Contact and Add to Segment change nothing.
 */

export const AUTOMATIONS = '/automations';
export const runsPath = (automationId) => `/automations/${automationId}/runs`;

/** An automation's statuses; `draining` comes from the dashboard only. */
export const STATUSES = ['enabled', 'disabled', 'draining'];
export const RUN_STATUSES = [
  'running',
  'completed',
  'failed',
  'cancelled',
  'quota_exceeded',
  'skipped',
];
const STEP_TYPES = [
  'trigger',
  'send_email',
  'delay',
  'wait_for_event',
  'condition',
  'contact_update',
  'contact_delete',
  'add_to_segment',
];
const CONNECTION_TYPES = [
  'default',
  'condition_met',
  'condition_not_met',
  'timeout',
  'event_received',
];

// unverified: Resend's run example shows a second per step, the trigger's
// too; a delay or a wait lasts its own time.
const STEP_MS = 1000;
/** Resend's docs: a delay or a wait lasts 30 days at most. */
const MAX_WAIT_MS = 30 * DAY_MS;
/**
 * Steps a run can't take once its contact is gone (Resend's run docs name
 * Send Email, Update Contact and Add to Segment).
 * unverified: Delete Contact too.
 */
const NEEDS_CONTACT = new Set([
  'send_email',
  'contact_update',
  'add_to_segment',
  'contact_delete',
]);
const RULE_TYPES = ['rule', 'and', 'or'];
/** Resend's docs: the operators a condition or a filter rule takes. */
const OPERATORS = [
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'starts_with',
  'ends_with',
  'exists',
  'is_empty',
];
/** Operators that take no `value`. */
const UNARY = new Set(['exists', 'is_empty']);
/** A contact's own fields; other `contact.` paths read its properties. */
const CONTACT_FIELDS = new Set([
  'id',
  'email',
  'first_name',
  'last_name',
  'unsubscribed',
  'created_at',
]);

const iso = (ms) => new Date(ms).toISOString();
const isText = (value) => typeof value === 'string' && value.trim() !== '';
const isVar = (value) => isObject(value) && typeof value.var === 'string';

// ---------- the graph ----------

/** Why a delay's or a wait's length isn't one Resend takes. */
function durationError(value, field) {
  const ms = readDuration(value);
  if (ms === undefined) {
    return `has a \`${field}\` the fake can't read as a duration: ${JSON.stringify(value)}. ${DURATION_NOTE}`;
  }
  // unverified: Resend's answer to a length of zero.
  if (ms <= 0) {
    return `has a \`${field}\` of ${JSON.stringify(value)}: it must be longer than zero.`;
  }
  if (ms > MAX_WAIT_MS) {
    return `has a \`${field}\` of ${JSON.stringify(value)}, over the 30 days it can be at most.`;
  }
  return undefined;
}

/**
 * Why `path` is no data a rule can read. Resend's docs: `event.`,
 * `contact.`, and in a condition `wait_events.` (a wait's filter rule
 * can't read it).
 */
function pathError(path, field, waitEvents) {
  const namespaces = waitEvents
    ? ['event.', 'contact.', 'wait_events.']
    : ['event.', 'contact.'];
  if (
    isText(path) &&
    namespaces.some((n) => path.startsWith(n) && path.length > n.length)
  ) {
    return undefined;
  }
  if (!waitEvents && String(path).startsWith('wait_events.')) {
    return `can't read \`wait_events\` in \`${field}\`.`;
  }
  return `has an invalid \`${field}\` ${JSON.stringify(path)}. Start it with ${namespaces.map((n) => `\`${n}\``).join(', ')}.`;
}

/** Why `rule` (a condition's config, or a wait's filter) isn't a rule. */
function ruleError(rule, field, waitEvents) {
  if (!isObject(rule) || !RULE_TYPES.includes(rule.type)) {
    return `needs a \`${field}.type\` of rule, and or or.`;
  }
  if (rule.type !== 'rule') {
    if (!Array.isArray(rule.rules) || rule.rules.length === 0) {
      return `needs at least one rule in \`${field}.rules\`.`;
    }
    for (const [i, inner] of rule.rules.entries()) {
      const bad = ruleError(inner, `${field}.rules[${i}]`, waitEvents);
      if (bad) return bad;
    }
    return undefined;
  }
  const badField = pathError(rule.field, `${field}.field`, waitEvents);
  if (badField) return badField;
  if (!OPERATORS.includes(rule.operator)) {
    return `has an unknown \`${field}.operator\` ${JSON.stringify(rule.operator)}. Use one of: ${OPERATORS.join(', ')}.`;
  }
  if (UNARY.has(rule.operator)) return undefined;
  if (rule.value === undefined) {
    return `needs a \`${field}.value\` for ${rule.operator}.`;
  }
  // Resend's docs: a fixed value, or a `{ "var": "<path>" }` reference.
  if (isVar(rule.value)) {
    return pathError(rule.value.var, `${field}.value.var`, waitEvents);
  }
  if (isObject(rule.value) || Array.isArray(rule.value)) {
    return `has an invalid \`${field}.value\`: use a string, a number, a boolean, null or { "var": "<path>" }.`;
  }
  return undefined;
}

/** Why a step's config is not one its type takes (Resend's docs). */
function configError({ type, config }) {
  switch (type) {
    case 'trigger':
      return isText(config.event_name)
        ? undefined
        : 'needs a `config.event_name`.';
    case 'delay':
      return durationError(config.duration, 'config.duration');
    case 'wait_for_event': {
      if (!isText(config.event_name)) return 'needs a `config.event_name`.';
      const badTimeout =
        config.timeout === undefined
          ? undefined
          : durationError(config.timeout, 'config.timeout');
      if (badTimeout || config.filter_rule === undefined) return badTimeout;
      return ruleError(config.filter_rule, 'config.filter_rule', false);
    }
    case 'send_email':
      return isObject(config.template) && isText(config.template.id)
        ? undefined
        : 'needs a `config.template.id`.';
    case 'add_to_segment':
      return isText(config.segment_id)
        ? undefined
        : 'needs a `config.segment_id`.';
    case 'condition':
      return ruleError(config, 'config', true);
    default:
      return undefined;
  }
}

function hasCycle(steps, connections) {
  const next = new Map(steps.map((step) => [step.key, []]));
  for (const { from, to } of connections) next.get(from).push(to);
  const state = new Map();
  const loops = (key) => {
    if (state.get(key) === 'done') return false;
    if (state.get(key) === 'open') return true;
    state.set(key, 'open');
    const found = next.get(key).some(loops);
    state.set(key, 'done');
    return found;
  };
  return steps.some((step) => loops(step.key));
}

/**
 * Why Resend would refuse the graph, as a 422 message; undefined when it
 * can run. The spec's schemas check the shape of a request's steps and
 * connections (`shapeError` checks a seeded one's).
 */
export function graphError(steps, connections) {
  const keys = new Set();
  for (const step of steps) {
    if (keys.has(step.key)) {
      return `The step key "${step.key}" is used twice. Each step needs a key of its own.`;
    }
    keys.add(step.key);
  }
  // The spec: the steps "Must include at least one `trigger` step".
  if (!steps.some((step) => step.type === 'trigger')) {
    return 'An Automation needs a `trigger` step.';
  }
  for (const step of steps) {
    const bad = configError(step);
    if (bad) return `The ${step.type} step "${step.key}" ${bad}`;
  }
  const outgoing = new Set();
  for (const { from, to, type = 'default' } of connections) {
    const missing = [from, to].find((key) => !keys.has(key));
    if (missing !== undefined) {
      return `The connection from "${from}" to "${to}" names a step that doesn't exist: "${missing}".`;
    }
    // unverified: a step has one connection of each type, so a run
    // follows one path.
    if (outgoing.has(`${from} ${type}`)) {
      return `The step "${from}" has more than one ${type} connection.`;
    }
    outgoing.add(`${from} ${type}`);
  }
  if (hasCycle(steps, connections)) {
    return 'The connections form a cycle: a step leads back to itself.';
  }
  return undefined;
}

/**
 * Why a graph's Send Email step names a topic `store` doesn't have, as a
 * 422 message; undefined when none does. Resend's docs: the topic "must
 * exist in your team. If it doesn't, the API rejects the request with a
 * `422` error." unverified: the message.
 */
export function topicError(store, steps) {
  for (const step of steps) {
    const topicId = step.type === 'send_email' ? step.config.topic_id : null;
    if (topicId != null && !store.collection(TOPICS).has(topicId)) {
      return `The send_email step "${step.key}" names a topic that doesn't exist: "${topicId}". Create the topic first, or leave out \`config.topic_id\`.`;
    }
  }
  return undefined;
}

/**
 * Why seeded `steps` and `connections` don't have the shape the spec
 * gives a request's, or undefined.
 */
export function shapeError(steps, connections) {
  if (!Array.isArray(steps) || steps.length === 0) return 'needs steps';
  for (const [i, step] of steps.entries()) {
    if (
      !isObject(step) ||
      !isText(step.key) ||
      !STEP_TYPES.includes(step.type) ||
      !isObject(step.config)
    ) {
      return `steps[${i}] needs a key, a type (${STEP_TYPES.join(', ')}) and a config object`;
    }
  }
  if (!Array.isArray(connections)) return 'connections must be an array';
  for (const [i, c] of connections.entries()) {
    if (
      !isObject(c) ||
      !isText(c.from) ||
      !isText(c.to) ||
      (c.type !== undefined && !CONNECTION_TYPES.includes(c.type))
    ) {
      return `connections[${i}] needs from and to step keys, and a type of ${CONNECTION_TYPES.join(', ')} if it has one`;
    }
  }
  return undefined;
}

/** Copies of checked `steps` and `connections`, each connection typed. */
export const graphOf = ({ steps, connections }) => ({
  steps: structuredClone(steps),
  connections: connections.map(({ from, to, type = 'default' }) => ({
    from,
    to,
    type,
  })),
});

/** A new automation from checked fields, created `now` (ISO). */
export function newAutomation(fields, now, id = randomUUID()) {
  return {
    object: 'automation',
    id,
    name: fields.name,
    status: fields.status ?? 'disabled',
    created_at: now,
    updated_at: now,
    ...graphOf(fields),
  };
}

/** An automation as `GET /automations/{automation_id}` shows it. */
export const automationView = (a) => ({
  object: 'automation',
  id: a.id,
  name: a.name,
  status: a.status,
  created_at: a.created_at,
  updated_at: a.updated_at,
  steps: structuredClone(a.steps),
  connections: structuredClone(a.connections),
});

/** An automation as the list shows it. */
export const automationListView = (a) => ({
  id: a.id,
  name: a.name,
  status: a.status,
  created_at: a.created_at,
  updated_at: a.updated_at,
});

/**
 * The keys of the steps a run from `from` can reach, in graph order: each
 * after every step that leads to it, branches side by side.
 */
function graphOrder({ connections }, from) {
  const reach = new Set([from]);
  for (const key of reach) {
    for (const c of connections) if (c.from === key) reach.add(c.to);
  }
  const waiting = new Map([...reach].map((key) => [key, 0]));
  for (const c of connections) {
    if (reach.has(c.from)) waiting.set(c.to, waiting.get(c.to) + 1);
  }
  const order = [];
  const ready = [from];
  while (ready.length > 0) {
    const key = ready.shift();
    order.push(key);
    for (const c of connections) {
      if (c.from !== key) continue;
      waiting.set(c.to, waiting.get(c.to) - 1);
      if (waiting.get(c.to) === 0) ready.push(c.to);
    }
  }
  return order;
}

// ---------- rules ----------

const dig = (value, keys) =>
  keys.reduce(
    (node, key) =>
      isObject(node) && Object.hasOwn(node, key) ? node[key] : undefined,
    value,
  );

// unverified: other `contact.` paths read the contact's properties
// (`contact.company` or `contact.properties.company`).
function contactValue(contact, keys) {
  if (!contact || keys.length === 0) return undefined;
  if (keys.length === 1 && CONTACT_FIELDS.has(keys[0])) {
    return contact[keys[0]];
  }
  return dig(
    contact.properties,
    keys[0] === 'properties' ? keys.slice(1) : keys,
  );
}

/**
 * The value at `path` (`event.plan`, `contact.email`,
 * `wait_events.order.paid.id`), from `event` (a payload), `contact` and
 * `waitEvents` (payloads by event name); undefined when it isn't there.
 */
function readPath(path, { event, contact, waitEvents }) {
  const [namespace, ...keys] = path.split('.');
  if (namespace === 'event') return dig(event, keys);
  if (namespace === 'contact') return contactValue(contact, keys);
  if (namespace !== 'wait_events' || !waitEvents) return undefined;
  // Resend's docs: the event name may hold dots, as in
  // `wait_events.order.shipped.tracking_url`.
  const rest = keys.join('.');
  const name = Object.keys(waitEvents)
    .filter((n) => rest.startsWith(`${n}.`))
    .sort((a, b) => b.length - a.length)[0];
  return name === undefined
    ? undefined
    : dig(waitEvents[name], rest.slice(name.length + 1).split('.'));
}

/** Numbers as numbers, ISO dates as times; unverified: nothing else. */
function difference(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const date = /^\d{4}-\d{2}-\d{2}/;
  if (date.test(a) && date.test(b)) {
    const diff = Date.parse(a) - Date.parse(b);
    return Number.isNaN(diff) ? undefined : diff;
  }
  return undefined;
}

// unverified: values compare as they are, with no coercion.
function compare(operator, a, b) {
  switch (operator) {
    case 'eq':
      return isDeepStrictEqual(a, b);
    case 'neq':
      return !isDeepStrictEqual(a, b);
    case 'contains':
      if (Array.isArray(a)) return a.some((item) => isDeepStrictEqual(item, b));
      return typeof a === 'string' && typeof b === 'string' && a.includes(b);
    case 'starts_with':
      return typeof a === 'string' && typeof b === 'string' && a.startsWith(b);
    case 'ends_with':
      return typeof a === 'string' && typeof b === 'string' && a.endsWith(b);
    default: {
      const diff = difference(a, b);
      if (diff === undefined) return false;
      return { gt: diff > 0, gte: diff >= 0, lt: diff < 0, lte: diff <= 0 }[
        operator
      ];
    }
  }
}

/**
 * Whether `rule` holds. `read(path, side)` reads a rule's `field` (side
 * `field`) or a `{ var }` value (side `value`).
 */
function holds(rule, read) {
  if (rule.type === 'and') return rule.rules.every((r) => holds(r, read));
  if (rule.type === 'or') return rule.rules.some((r) => holds(r, read));
  const actual = read(rule.field, 'field');
  if (rule.operator === 'exists') {
    return actual !== undefined && actual !== null;
  }
  if (rule.operator === 'is_empty') {
    // unverified: missing, null, '' and [] are empty.
    return (
      actual === undefined ||
      actual === null ||
      actual === '' ||
      (Array.isArray(actual) && actual.length === 0)
    );
  }
  // Resend's docs: a value that points at data that doesn't exist never
  // matches.
  const wanted = isVar(rule.value) ? read(rule.value.var, 'value') : rule.value;
  if (actual === undefined || wanted === undefined) return false;
  return compare(rule.operator, actual, wanted);
}

// ---------- runs ----------

const stepOf = (run, key) => run.graph.steps.find((step) => step.key === key);

/** When `step`, reached at `at`, ends on its own (Infinity: it waits). */
function endOf(step, at) {
  if (step.type === 'delay') return at + readDuration(step.config.duration);
  if (step.type === 'wait_for_event') {
    const { timeout } = step.config;
    return timeout === undefined
      ? Number.POSITIVE_INFINITY
      : at + readDuration(timeout);
  }
  return at + STEP_MS;
}

/**
 * The step a connection of type `outcome` from `key` leads to.
 * unverified: without one, the step's `default` connection, if any.
 */
function nextStep(run, key, outcome) {
  const out = run.graph.connections.filter((c) => c.from === key);
  const link =
    out.find((c) => c.type === outcome) ??
    out.find((c) => c.type === 'default');
  return link && stepOf(run, link.to);
}

/** Ends the run at `at`; a step still in progress shows as skipped. */
function endRun(run, status, at, reason) {
  run.status = status;
  run.completed_at = iso(at);
  if (reason !== undefined) run.status_reason = reason;
  if (run.current) {
    // Resend's docs: the remaining steps show as skipped (the #219 run saw
    // the delay a cancelled run was in as skipped).
    run.current.entry.status = 'skipped';
    run.current = null;
  }
}

/**
 * The run reaches `step` at `at`: it starts the step, or skips it and goes
 * on, or ends there.
 */
function enter(account, run, step, at) {
  const { store } = account;
  let next = step;
  while (next) {
    // Resend's docs: disabling an automation cancels its runs in progress,
    // each when it reaches its next step (`disableAutomation`).
    if (run.cancelling) {
      endRun(run, 'cancelled', at);
      return;
    }
    const entry = {
      key: next.key,
      type: next.type,
      status: 'running',
      started_at: iso(at),
      completed_at: null,
      output: null,
      error: null,
      created_at: iso(at),
    };
    run.trace.push(entry);
    const contact = store.collection(CONTACTS).get(run.contactId);
    if (NEEDS_CONTACT.has(next.type) && !contact) {
      // Resend's run docs: the run ends skipped at the first step that
      // needs the deleted contact, and that step shows the reason.
      // unverified: as its `output`.
      Object.assign(entry, {
        status: 'skipped',
        completed_at: iso(at),
        output: { reason: 'contact_deleted' },
      });
      endRun(run, 'skipped', at, 'contact_deleted');
      return;
    }
    const topicId = next.type === 'send_email' ? next.config.topic_id : null;
    if (topicId != null && !store.collection(TOPICS).has(topicId)) {
      // Resend's docs: a step whose topic was deleted "keeps the deleted
      // Topic's ID and fails every time it runs", and a failed run's
      // status_reason is the step's error code.
      // unverified: the code, and the error's shape and message.
      const error = {
        code: 'topic_not_found',
        message: `The topic "${topicId}" this step sends on doesn't exist.`,
      };
      Object.assign(entry, { status: 'failed', completed_at: iso(at), error });
      endRun(run, 'failed', at, error.code);
      return;
    }
    if (
      next.type === 'send_email' &&
      !subscribedTo(store, contact, next.config.topic_id)
    ) {
      // Resend's run docs: Send Email is skipped for a contact who
      // unsubscribed or isn't subscribed to its topic, and the run goes on.
      Object.assign(entry, { status: 'skipped', completed_at: iso(at) });
      const after = nextStep(run, next.key, 'default');
      if (!after) endRun(run, 'completed', at);
      next = after;
      continue;
    }
    run.current = { entry, step: next, endsAt: endOf(next, at) };
    return;
  }
}

/** What a rule in `run` reads: its event, its contact, its waits' events. */
const scopeOf = (account, run) => ({
  event: run.event.payload,
  contact: account.store.collection(CONTACTS).get(run.contactId),
  waitEvents: run.waitEvents,
});

/** The connection type `step` follows when it ends on its own. */
function outcomeOf(account, run, step) {
  if (step.type === 'condition') {
    const scope = scopeOf(account, run);
    return holds(step.config, (path) => readPath(path, scope))
      ? 'condition_met'
      : 'condition_not_met';
  }
  return step.type === 'wait_for_event' ? 'timeout' : 'default';
}

/** Plays `run` up to `now`: each step that ended by then, at its time. */
function playRun(account, run, now) {
  while (run.status === 'running' && run.current?.endsAt <= now) {
    const { entry, step, endsAt, outcome } = run.current;
    const how = outcome ?? outcomeOf(account, run, step);
    entry.status = 'completed';
    entry.completed_at = iso(endsAt);
    run.current = null;
    const next = nextStep(run, step.key, how);
    if (next) enter(account, run, next, endsAt);
    else endRun(run, 'completed', endsAt);
  }
}

function* allRuns(account) {
  for (const automation of account.store.collection(AUTOMATIONS).values()) {
    yield* account.store.collection(runsPath(automation.id)).values();
  }
}

/**
 * Plays every run up to `until` (ms, the account's clock by default), each
 * step stamped at the time it happened. `settleContacts` (settle.mjs)
 * calls it, in time order with what changes contacts. `ctx` goes unused:
 * runs emit no webhook events (the spec has none for them).
 */
export function settleAutomationRuns(
  account,
  _ctx,
  until = account.clock.now(),
) {
  for (const run of allRuns(account)) playRun(account, run, until);
}

/** When the next step of a running run ends (ms); Infinity if none will. */
export function nextRunAt(account) {
  let next = Number.POSITIVE_INFINITY;
  for (const run of allRuns(account)) {
    if (run.status === 'running' && run.current) {
      next = Math.min(next, run.current.endsAt);
    }
  }
  return next;
}

/**
 * The enabled automations an event named `name` starts a run in, with the
 * trigger step it starts from. Resend's docs: every enabled automation with
 * a matching trigger; a draining one starts no new runs.
 */
export function triggeredBy(account, name) {
  const out = [];
  for (const automation of account.store.collection(AUTOMATIONS).values()) {
    if (automation.status !== 'enabled') continue;
    // unverified: of two matching triggers, the first starts the run.
    const step = automation.steps.find(
      (s) => s.type === 'trigger' && s.config.event_name === name,
    );
    if (step) out.push({ automation, step });
  }
  return out;
}

/**
 * Starts a run of `automation` now, from its trigger `step`, for `contact`,
 * on the event `{ name, payload }`.
 */
export function startRun(account, automation, step, contact, event) {
  const now = account.clock.now();
  const graph = graphOf(automation);
  const run = {
    id: randomUUID(),
    automationId: automation.id,
    contactId: contact.id,
    status: 'running',
    status_reason: undefined,
    created_at: iso(now),
    started_at: iso(now),
    completed_at: null,
    event: { name: event.name, payload: structuredClone(event.payload) },
    /** Payloads the run's waits received, by event name. */
    waitEvents: {},
    graph,
    order: graphOrder(graph, step.key),
    /** The steps reached, in order. */
    trace: [],
    current: null,
    /** Set when the automation is disabled: the run ends at its next step. */
    cancelling: false,
  };
  account.store.collection(runsPath(automation.id)).set(run.id, run);
  enter(account, run, stepOf(run, step.key), now);
  return run;
}

/**
 * Hands the event `{ name, payload }`, sent now for `contact`, to that
 * contact's runs waiting for it: each whose filter rule holds goes on.
 * Resend's docs: `field` reads the incoming event (or the contact), a
 * `{ var }` value the event that triggered the run (or the contact).
 * unverified: an event resumes only the runs of the contact it is for.
 */
export function resumeWaiting(account, contact, event) {
  const now = account.clock.now();
  for (const run of allRuns(account)) {
    const { current } = run;
    if (
      run.status !== 'running' ||
      run.contactId !== contact.id ||
      current?.step.type !== 'wait_for_event' ||
      current.step.config.event_name !== event.name
    ) {
      continue;
    }
    const filter = current.step.config.filter_rule;
    const read = (path, side) =>
      readPath(path, {
        event: side === 'field' ? event.payload : run.event.payload,
        contact,
      });
    if (filter && !holds(filter, read)) continue;
    run.waitEvents[event.name] = structuredClone(event.payload);
    current.outcome = 'event_received';
    current.endsAt = now;
    playRun(account, run, now);
  }
}

/**
 * Cancels `run` at `now` if it is running or waiting on quota; false when
 * it has ended already.
 */
export function cancelRun(run, now) {
  if (run.status !== 'running' && run.status !== 'quota_exceeded') {
    return false;
  }
  endRun(run, 'cancelled', now);
  return true;
}

/**
 * Disables `automation`. Resend's docs: its runs in progress are cancelled,
 * each when it reaches its next step, so one waiting in a delay shows as
 * running until the delay ends.
 * unverified: such a run is cancelled even if the automation is enabled
 * again by then.
 */
export function disableAutomation(account, automation) {
  automation.status = 'disabled';
  for (const run of account.store
    .collection(runsPath(automation.id))
    .values()) {
    if (run.status === 'running') run.cancelling = true;
  }
}

/**
 * Stops `automation` now (Resend's docs): it is disabled, and its runs in
 * progress and its quota_exceeded runs are cancelled at once.
 */
export function stopAutomation(account, automation) {
  const now = account.clock.now();
  automation.status = 'disabled';
  automation.updated_at = iso(now);
  for (const run of account.store
    .collection(runsPath(automation.id))
    .values()) {
    cancelRun(run, now);
  }
}

/** A run as the runs list shows it. */
export function runListView(run) {
  const view = { id: run.id, status: run.status };
  // Resend's docs: only failed and skipped runs have a status_reason.
  if (run.status_reason !== undefined) view.status_reason = run.status_reason;
  return {
    ...view,
    started_at: run.started_at,
    completed_at: run.completed_at,
    created_at: run.created_at,
  };
}

/**
 * A run as `GET /automations/{automation_id}/runs/{run_id}` shows it, its
 * steps in graph order (the spec). Once the run has ended, the steps it
 * never reached show as skipped (Resend's docs), stamped with its end.
 */
export function runView(run) {
  const reached = new Map(run.trace.map((entry) => [entry.key, entry]));
  const steps = [];
  for (const key of run.order) {
    const entry = reached.get(key);
    if (entry) {
      steps.push(structuredClone(entry));
    } else if (run.status !== 'running') {
      steps.push({
        key,
        type: stepOf(run, key).type,
        status: 'skipped',
        started_at: null,
        completed_at: null,
        output: null,
        error: null,
        created_at: run.completed_at,
      });
    }
  }
  return { object: 'automation_run', ...runListView(run), steps };
}
