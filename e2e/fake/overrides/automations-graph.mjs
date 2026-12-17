import { randomUUID } from 'node:crypto';
import { DAY_MS, HOUR_MS, isObject } from '../util.mjs';
import { TOPICS } from './contacts-store.mjs';
import { DURATION_NOTE, readDuration } from './outbox.mjs';

/**
 * What an automation is, and which graphs Resend accepts: the statuses,
 * the step and rule vocabulary, the checks on a request's or a seeded
 * automation's steps and connections, and the views. The runs that play a
 * graph are in automations-store.mjs.
 */

/** An automation's statuses; `draining` comes from the dashboard only. */
export const STATUSES = ['enabled', 'disabled', 'draining'];
const STEP_TYPES = [
  'trigger',
  'send_email',
  'delay',
  'wait_for_event',
  'condition',
  'contact_update',
  'contact_delete',
  'add_to_segment',
  'skip_repeats',
  'topic_update',
];
const CONNECTION_TYPES = [
  'default',
  'condition_met',
  'condition_not_met',
  'timeout',
  'event_received',
];
/**
 * The connection types a run can leave a step by; any other step type
 * goes on by `default` only.
 */
const BRANCHES = {
  condition: ['condition_met', 'condition_not_met', 'default'],
  wait_for_event: ['event_received', 'timeout', 'default'],
};
/** Resend's docs: a delay or a wait lasts 30 days at most. */
const MAX_WAIT_MS = 30 * DAY_MS;
/** Resend's API: a skip_repeats window is 1 hour to 90 days. */
const MIN_SKIP_MS = HOUR_MS;
const MAX_SKIP_MS = 90 * DAY_MS;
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
const UNARY = new Set(['exists', 'is_empty']);

const isText = (value) => typeof value === 'string' && value.trim() !== '';
export const isVar = (value) =>
  isObject(value) && typeof value.var === 'string';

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
 * Why a topic_update config isn't `{ topic_id, subscription }` with
 * `subscription` of `opt_in` or `opt_out` and no other fields.
 * unverified: the messages.
 */
function topicUpdateError(config) {
  if (!isText(config.topic_id)) return 'needs a `config.topic_id`.';
  if (config.subscription !== 'opt_in' && config.subscription !== 'opt_out') {
    return 'needs a `config.subscription` of opt_in or opt_out.';
  }
  const extra = Object.keys(config).find(
    (key) => key !== 'topic_id' && key !== 'subscription',
  );
  if (extra !== undefined) {
    return `has an unknown field \`config.${extra}\`.`;
  }
  return undefined;
}

/**
 * Why a skip_repeats config isn't `{ skip: 'always' }` or
 * `{ skip: 'for', duration }` with a window of 1 hour to 90 days.
 * unverified: the messages.
 */
function skipRepeatsError(config) {
  if (config.skip !== 'always' && config.skip !== 'for') {
    return 'needs a `config.skip` of always or for.';
  }
  const fields = config.skip === 'for' ? ['skip', 'duration'] : ['skip'];
  const extra = Object.keys(config).find((key) => !fields.includes(key));
  if (extra !== undefined) {
    return `has an unknown field \`config.${extra}\` for skip ${config.skip}.`;
  }
  if (config.skip === 'always') return undefined;
  const ms = readDuration(config.duration);
  if (ms === undefined) {
    return `has a \`config.duration\` the fake can't read as a duration: ${JSON.stringify(config.duration)}. ${DURATION_NOTE}`;
  }
  if (ms < MIN_SKIP_MS || ms > MAX_SKIP_MS) {
    return `has a \`config.duration\` of ${JSON.stringify(config.duration)}: it must be between 1 hour and 90 days.`;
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
    case 'topic_update':
      return topicUpdateError(config);
    case 'skip_repeats':
      return skipRepeatsError(config);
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
  const typeOf = new Map(steps.map((step) => [step.key, step.type]));
  const outgoing = new Set();
  for (const { from, to, type = 'default' } of connections) {
    const missing = [from, to].find((key) => !keys.has(key));
    if (missing !== undefined) {
      return `The connection from "${from}" to "${to}" names a step that doesn't exist: "${missing}".`;
    }
    // unverified: Resend's answer to a branch type the step can't take.
    // A run never follows one, so the fake refuses it.
    const branches = BRANCHES[typeOf.get(from)] ?? ['default'];
    if (!branches.includes(type)) {
      return `The ${typeOf.get(from)} step "${from}" can't have a ${type} connection. Use ${branches.join(' or ')}.`;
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
    if (step.type === 'send_email') {
      const topicId = step.config.topic_id;
      if (topicId != null && !store.collection(TOPICS).has(topicId)) {
        return `The send_email step "${step.key}" names a topic that doesn't exist: "${topicId}". Create the topic first, or leave out \`config.topic_id\`.`;
      }
    }
    if (
      step.type === 'topic_update' &&
      !store.collection(TOPICS).has(step.config.topic_id)
    ) {
      return `The topic_update step "${step.key}" names a topic that doesn't exist: "${step.config.topic_id}". Create the topic first.`;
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

export const automationListView = (a) => ({
  id: a.id,
  name: a.name,
  status: a.status,
  created_at: a.created_at,
  updated_at: a.updated_at,
});
