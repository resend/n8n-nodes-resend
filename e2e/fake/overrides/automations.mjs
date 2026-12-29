import { notFound, validationError } from '../errors.mjs';
import { isObject, listOf } from '../util.mjs';
import {
  automationListView,
  automationView,
  graphError,
  graphOf,
  newAutomation,
  STATUSES,
  shapeError,
  topicError,
} from './automations-graph.mjs';
import {
  AUTOMATIONS,
  cancelRun,
  disableAutomation,
  RUN_STATUSES,
  runListView,
  runsPath,
  runView,
  settleDraining,
  stopAutomation,
} from './automations-store.mjs';
import {
  listReply,
  reply,
  seedIdError,
  unknownKey,
} from './contacts-store.mjs';
import { settleContacts } from './settle.mjs';
import { findTemplate } from './templates.mjs';

/**
 * The automations area: automations and their runs. The runs themselves
 * (how they start, step and end) live in automations-store.mjs, which the
 * events area shares; this module answers the API and seeds
 * `setup.automations`.
 */

// unverified: Resend's 404 messages for automations and runs.
const automationMissing = () => notFound('Automation not found');
const runMissing = () => notFound('Automation run not found');

function automationAt(ctx) {
  const automation = ctx.store
    .collection(AUTOMATIONS)
    .get(ctx.params.automation_id);
  return automation ? { automation } : { error: automationMissing() };
}

/**
 * Why Resend won't enable an automation with this graph, as a 422 message;
 * undefined when it will. The messages are its docs' (update automation),
 * and `graphError` has already refused a graph without steps or a trigger.
 */
function enableError(store, { steps, connections }) {
  const connected = new Set(connections.map((c) => c.from));
  if (steps.some((s) => s.type === 'trigger' && !connected.has(s.key))) {
    return 'Connect the trigger to at least one step.';
  }
  for (const { key, type, config } of steps) {
    if (type !== 'send_email') continue;
    const version = findTemplate(store, config.template.id)?.published;
    // unverified: the wording after the step's key.
    if (!version) return `Step "${key}": The template is not published.`;
    const missing = version.variables.find(
      (v) =>
        v.fallback_value === undefined &&
        config.template.variables?.[v.key] === undefined,
    );
    if (missing) {
      return `Step "${key}": The template variable "${missing.key}" has no fallback value and is not set in the step.`;
    }
  }
  return undefined;
}

function runAt(ctx) {
  const { automation, error } = automationAt(ctx);
  if (error) return { error };
  const run = ctx.store
    .collection(runsPath(automation.id))
    .get(ctx.params.run_id);
  return run ? { run } : { error: runMissing() };
}

const handlers = {
  'POST /automations'(ctx) {
    const { steps, connections } = ctx.body;
    const bad = graphError(steps, connections) ?? topicError(ctx.store, steps);
    if (bad) return validationError(bad);
    const automation = newAutomation(ctx.body, ctx.clock.iso());
    ctx.store.collection(AUTOMATIONS).set(automation.id, automation);
    return reply(201, { object: 'automation', id: automation.id });
  },

  'GET /automations'(ctx) {
    const { status } = ctx.query;
    const all = [...ctx.store.collection(AUTOMATIONS).values()];
    const items =
      status === undefined ? all : all.filter((a) => a.status === status);
    return listReply(ctx.query, items, automationListView);
  },

  'GET /automations/{automation_id}'(ctx) {
    const { automation, error } = automationAt(ctx);
    if (error) return error;
    return reply(200, automationView(automation));
  },

  'PATCH /automations/{automation_id}'(ctx) {
    const { automation, error } = automationAt(ctx);
    if (error) return error;
    const { name, status, steps, connections } = ctx.body;
    // Resend's docs: at least one of name, status, or steps and connections;
    // steps and connections go together.
    if ([name, status, steps, connections].every((v) => v === undefined)) {
      return validationError(
        'Provide at least one of `name`, `status`, or `steps` and `connections`.',
      );
    }
    if ((steps === undefined) !== (connections === undefined)) {
      return validationError(
        '`steps` and `connections` must be provided together.',
      );
    }
    if (steps !== undefined) {
      // Resend's docs: "The graph of an `enabled` Automation can't be
      // updated". unverified: a draining one's either.
      if (automation.status !== 'disabled') {
        return validationError(
          "The graph of an enabled Automation can't be updated. Disable it first, or duplicate it and edit the copy.",
        );
      }
      const bad =
        graphError(steps, connections) ?? topicError(ctx.store, steps);
      if (bad) return validationError(bad);
    }
    const graph =
      steps === undefined ? automation : graphOf({ steps, connections });
    // Resend's docs: "If the workflow fails validation, the API returns
    // `422`". Enabling an enabled one does nothing.
    if (status === 'enabled' && automation.status !== 'enabled') {
      const bad = enableError(ctx.store, graph);
      if (bad) return validationError(bad);
    }
    // Runs in progress keep the graph they started with.
    if (steps !== undefined) Object.assign(automation, graph);
    if (name !== undefined) automation.name = name;
    if (status === 'disabled' && automation.status !== 'disabled') {
      disableAutomation(ctx.account, automation);
    } else if (status !== undefined) {
      automation.status = status;
    }
    automation.updated_at = ctx.clock.iso();
    return reply(200, { object: 'automation', id: automation.id });
  },

  'DELETE /automations/{automation_id}'(ctx) {
    const { automation, error } = automationAt(ctx);
    if (error) return error;
    ctx.store.collection(AUTOMATIONS).delete(automation.id);
    ctx.store.collection(runsPath(automation.id)).clear();
    return reply(200, {
      object: 'automation',
      id: automation.id,
      deleted: true,
    });
  },

  'POST /automations/{automation_id}/duplicate'(ctx) {
    const { automation, error } = automationAt(ctx);
    if (error) return error;
    // unverified: the copy's name; disabled as a new automation is.
    const copy = newAutomation(
      {
        ...automation,
        name: `${automation.name} (copy)`,
        status: 'disabled',
      },
      ctx.clock.iso(),
    );
    ctx.store.collection(AUTOMATIONS).set(copy.id, copy);
    return reply(201, { object: 'automation', id: copy.id });
  },

  'POST /automations/{automation_id}/stop'(ctx) {
    const { automation, error } = automationAt(ctx);
    if (error) return error;
    stopAutomation(ctx.account, automation, ctx.body?.drain === true);
    return reply(200, {
      object: 'automation',
      id: automation.id,
      status: automation.status,
    });
  },

  'GET /automations/{automation_id}/runs'(ctx) {
    const { automation, error } = automationAt(ctx);
    if (error) return error;
    // The spec: a comma-separated list of statuses.
    const statuses = listOf(ctx.query.status);
    const unknown = statuses.find((s) => !RUN_STATUSES.includes(s));
    if (unknown !== undefined) {
      // unverified: Resend's message.
      return validationError(
        `Invalid \`status\` "${unknown}". Use one or more of: ${RUN_STATUSES.join(', ')}.`,
      );
    }
    const all = [...ctx.store.collection(runsPath(automation.id)).values()];
    const items =
      statuses.length === 0
        ? all
        : all.filter((run) => statuses.includes(run.status));
    return listReply(ctx.query, items, runListView);
  },

  'GET /automations/{automation_id}/runs/{run_id}'(ctx) {
    const { run, error } = runAt(ctx);
    if (error) return error;
    return reply(200, runView(run));
  },

  'POST /automations/{automation_id}/runs/{run_id}/retry'(ctx) {
    const { automation } = automationAt(ctx);
    const { run, error } = runAt(ctx);
    if (error) return error;
    // Resend's docs: only a quota_exceeded run, or one that failed with an
    // internal_error in the last 30 days, can be retried. The fake has no
    // run limit and no internal errors, so it never has such a run and
    // answers every retry with the docs' 422 for the run it gets.
    // unverified: which message wins when several apply.
    if (run.status === 'running') {
      return validationError('This run is already running.');
    }
    if (run.status === 'failed' && run.status_reason !== undefined) {
      return validationError(
        "Only runs that failed on Resend's side can be retried.",
      );
    }
    if (automation.status !== 'enabled') {
      return validationError('Enable the automation to retry this run.');
    }
    return validationError("This run can't be retried.");
  },

  'POST /automations/{automation_id}/runs/{run_id}/cancel'(ctx) {
    const { run, error } = runAt(ctx);
    if (error) return error;
    // Resend's docs: a running or quota_exceeded run can be cancelled; a
    // cancelled one succeeds and changes nothing; any other is a 422.
    if (run.status !== 'cancelled' && !cancelRun(run, ctx.clock.now())) {
      return validationError(
        `The run is ${run.status}: only a running or quota_exceeded run can be cancelled.`,
      );
    }
    settleDraining(ctx.account);
    return reply(200, {
      object: 'automation_run',
      id: run.id,
      status: 'cancelled',
    });
  },
};

/**
 * Every override first brings the runs up to the clock, in time order with
 * the imports and broadcasts (`settleContacts`), so a change made now (a
 * status, a deletion) doesn't change what a run did earlier, and a run
 * read now saw every import that ended before its steps.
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
export const setupKeys = ['automations'];

const ENTRY_KEYS = ['id', 'name', 'status', 'steps', 'connections'];

/**
 * Adds one `setup.automations` entry to the account; answers why not, if
 * it breaks a rule.
 */
function addSeeded(account, entry) {
  const { store, clock } = account;
  if (!isObject(entry)) return 'not an object';
  const unknown = unknownKey(entry, ENTRY_KEYS);
  if (unknown) return unknown;
  // The spec: automation ids in paths are UUIDs.
  const badId = seedIdError(store, AUTOMATIONS, entry.id);
  if (badId) return badId;
  if (typeof entry.name !== 'string' || entry.name === '') {
    return 'needs a name';
  }
  if (entry.status !== undefined && !STATUSES.includes(entry.status)) {
    return `status must be one of ${STATUSES.join(', ')}`;
  }
  const fields = {
    ...entry,
    connections: entry.connections === undefined ? [] : entry.connections,
  };
  const why =
    shapeError(fields.steps, fields.connections) ??
    graphError(fields.steps, fields.connections) ??
    topicError(store, fields.steps);
  if (why) return why;
  const automation = newAutomation(fields, clock.iso(), entry.id);
  store.collection(AUTOMATIONS).set(automation.id, automation);
  return undefined;
}

/**
 * Seeds `setup.automations` (see `Setup` in store.mjs) into a new account.
 * Throws, naming the entry, when one breaks a rule the API enforces.
 */
export function seed(account, setup) {
  const list = setup.automations;
  if (list === undefined) return;
  if (!Array.isArray(list)) {
    throw new Error('setup.automations must be an array');
  }
  list.forEach((entry, i) => {
    const why = addSeeded(account, entry);
    if (why) throw new Error(`setup.automations[${i}]: ${why}`);
  });
}
