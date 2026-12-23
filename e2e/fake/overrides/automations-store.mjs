import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { DAY_MS, isObject } from '../util.mjs';
import { graphOf, isVar } from './automations-graph.mjs';
import { CONTACTS, choose, subscribedTo, TOPICS } from './contacts-store.mjs';
import { readDuration } from './outbox.mjs';

/**
 * Automations in the account store and their runs, shared by the automations
 * area (overrides and seeding), the events area (an event starts runs and
 * resumes waiting ones) and `settleContacts` (settle.mjs), which plays the
 * runs.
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
 * What a graph may hold, its checks and its views are in
 * automations-graph.mjs.
 *
 * A known gap: steps have no effects here. Send Email sends nothing, and
 * Update Contact, Delete Contact and Add to Segment change nothing.
 * A topic_update step does set that one topic choice. It does not change
 * a global unsubscribe: opting in leaves one in place, and opting out of
 * every topic does not set one.
 */

export const AUTOMATIONS = '/automations';
export const runsPath = (automationId) => `/automations/${automationId}/runs`;

export const RUN_STATUSES = [
  'running',
  'completed',
  'failed',
  'cancelled',
  'quota_exceeded',
  'skipped',
];

// unverified: Resend's run example shows a second per step, the trigger's
// too; a delay or a wait lasts its own time.
const STEP_MS = 1000;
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
  'topic_update',
]);
/** A contact's own fields; other `contact.` paths read its properties. */
const CONTACT_OWN_FIELDS = new Set([
  'id',
  'email',
  'first_name',
  'last_name',
  'unsubscribed',
  'created_at',
]);

/**
 * Resend's API: a `skip: always` block lasts until the contact
 * stops reaching the step for 180 days; each blocked arrival renews it.
 */
const SKIP_ALWAYS_IDLE_MS = 180 * DAY_MS;

const iso = (ms) => new Date(ms).toISOString();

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
  if (keys.length === 1 && CONTACT_OWN_FIELDS.has(keys[0])) {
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

const isSkipRepeatsBlock = (entry) => entry.output?.reason === 'skip_repeats';

/**
 * The earlier run of the same automation that let `run`'s contact through
 * the skip_repeats `step` and still blocks it at `at`; undefined when the
 * contact goes through. A `for` window starts when the contact went
 * through; an `always` block ends once the contact hasn't reached the step
 * for 180 days.
 * unverified: runs settle one after another, so a run that reaches the
 * step before an older run did only sees that older run's arrival if it
 * was played first.
 */
function blockingRun(account, run, step, at) {
  let passed;
  let lastArrival = Number.NEGATIVE_INFINITY;
  for (const other of account.store
    .collection(runsPath(run.automationId))
    .values()) {
    if (other === run || other.contactId !== run.contactId) continue;
    for (const entry of other.trace) {
      if (entry.key !== step.key || entry.type !== 'skip_repeats') continue;
      const time = Date.parse(entry.started_at);
      if (time > at) continue;
      lastArrival = Math.max(lastArrival, time);
      if (!isSkipRepeatsBlock(entry) && (!passed || time >= passed.at)) {
        passed = { run: other, at: time };
      }
    }
  }
  if (!passed) return undefined;
  const blocked =
    step.config.skip === 'for'
      ? at - passed.at < readDuration(step.config.duration)
      : at - lastArrival < SKIP_ALWAYS_IDLE_MS;
  return blocked ? passed.run : undefined;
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
    const blocking =
      next.type === 'skip_repeats'
        ? blockingRun(account, run, next, at)
        : undefined;
    if (blocking) {
      // Resend's API: the run ends skipped at the step, whose
      // output names the run that let the contact through.
      Object.assign(entry, {
        status: 'skipped',
        completed_at: iso(at),
        output: {
          skipped: true,
          reason: 'skip_repeats',
          blocking_run_id: blocking.id,
          contact_id: run.contactId,
        },
      });
      endRun(run, 'skipped', at, 'skip_repeats');
      return;
    }
    if (
      next.type === 'topic_update' &&
      !store.collection(TOPICS).has(next.config.topic_id)
    ) {
      // Same as Send Email: a step whose topic was deleted keeps the id
      // and fails every time it runs.
      const error = {
        code: 'topic_not_found',
        message: `The topic "${next.config.topic_id}" this step updates doesn't exist.`,
      };
      Object.assign(entry, { status: 'failed', completed_at: iso(at), error });
      endRun(run, 'failed', at, error.code);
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
    if (step.type === 'topic_update') {
      // The topic can disappear during the second this step runs. Fail
      // then, without writing a choice for a topic that no longer exists.
      if (!account.store.collection(TOPICS).has(step.config.topic_id)) {
        const error = {
          code: 'topic_not_found',
          message: `The topic "${step.config.topic_id}" this step updates doesn't exist.`,
        };
        Object.assign(entry, {
          status: 'failed',
          completed_at: iso(endsAt),
          error,
        });
        run.current = null;
        endRun(run, 'failed', endsAt, error.code);
        continue;
      }
      // One topic. choose() writes that choice and leaves unsubscribed alone.
      choose(account.store, run.contactId, [
        {
          id: step.config.topic_id,
          subscription: step.config.subscription,
        },
      ]);
    }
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
  settleDraining(account);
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
 * Stops `automation` now (Resend's docs): its quota_exceeded runs are
 * cancelled. Without `drain` it is disabled and its runs in progress are
 * cancelled at once. With `drain` an enabled one is `draining` while runs
 * are in progress (`settleDraining` disables it after the last one), and a
 * disabled or draining one keeps its status.
 */
export function stopAutomation(account, automation, drain = false) {
  const now = account.clock.now();
  const runs = [...account.store.collection(runsPath(automation.id)).values()];
  for (const run of runs) {
    if (!drain || run.status === 'quota_exceeded') cancelRun(run, now);
  }
  if (!drain) {
    automation.status = 'disabled';
  } else if (automation.status === 'enabled') {
    const running = runs.some((run) => run.status === 'running');
    automation.status = running ? 'draining' : 'disabled';
    automation.drained = running;
  }
  // unverified: updated_at changes when a drain leaves the status as is.
  automation.updated_at = iso(now);
}

/**
 * Resend's docs: a draining automation becomes `disabled` when its last
 * run ends. Only one stopped here: a seeded draining one has runs the fake
 * can't see. unverified: its updated_at is then when that run ended.
 */
export function settleDraining(account) {
  for (const automation of account.store.collection(AUTOMATIONS).values()) {
    if (automation.status !== 'draining' || !automation.drained) continue;
    const runs = [
      ...account.store.collection(runsPath(automation.id)).values(),
    ];
    if (runs.some((run) => run.status === 'running')) continue;
    automation.status = 'disabled';
    automation.updated_at = iso(
      Math.max(...runs.map((run) => Date.parse(run.completed_at))),
    );
  }
}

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
