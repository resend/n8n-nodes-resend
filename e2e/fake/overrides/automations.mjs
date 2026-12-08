import { notFound, validationError } from '../errors.mjs';
import {
  AUTOMATIONS,
  automationListView,
  automationView,
  cancelRun,
  disableAutomation,
  graphError,
  graphOf,
  newAutomation,
  RUN_STATUSES,
  runListView,
  runsPath,
  runView,
  STATUSES,
  settleAutomationRuns,
  shapeError,
  stopAutomation,
} from './automations-store.mjs';
import { isObject, listReply, reply } from './contacts-store.mjs';
import { listOf } from './outbox.mjs';

/**
 * The automations area: automations and their runs. The runs themselves
 * (how they start, step and end) live in automations-store.mjs, which the
 * events area shares; this module answers the API and seeds
 * `setup.automations`.
 */

// unverified: Resend's 404 messages for automations and runs.
const automationMissing = () => notFound('Automation not found');
const runMissing = () => notFound('Automation run not found');

/** The automation the path names, or a 404. */
function automationAt(ctx) {
  const automation = ctx.store
    .collection(AUTOMATIONS)
    .get(ctx.params.automation_id);
  return automation ? { automation } : { error: automationMissing() };
}

/** The run the path names, of the automation it names, or a 404. */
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
    const bad = graphError(steps, connections);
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
      const bad = graphError(steps, connections);
      if (bad) return validationError(bad);
      // Runs in progress keep the graph they started with.
      Object.assign(automation, graphOf({ steps, connections }));
    }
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
    stopAutomation(ctx.account, automation);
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
    return reply(200, {
      object: 'automation_run',
      id: run.id,
      status: 'cancelled',
    });
  },
};

/**
 * Every override first plays the runs up to the clock
 * (`settleAutomationRuns`), so a change made now (a status, a deletion)
 * doesn't change what a run did earlier.
 */
export const overrides = Object.fromEntries(
  Object.entries(handlers).map(([key, handler]) => [
    key,
    (ctx) => {
      settleAutomationRuns(ctx.account, ctx);
      return handler(ctx);
    },
  ]),
);

// ---------- setup ----------

/** The `setup` keys `seed` handles (see `Setup` in store.mjs). */
export const setupKeys = ['automations'];

const ENTRY_KEYS = ['id', 'name', 'status', 'steps', 'connections'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The first key of `entry` not in `keys`, as a complaint. */
function unknownKey(entry, keys) {
  const key = Object.keys(entry).find((k) => !keys.includes(k));
  return key === undefined
    ? undefined
    : `unknown key "${key}" (known: ${keys.join(', ')})`;
}

/**
 * Adds one `setup.automations` entry to the account; answers why not, if
 * it breaks a rule.
 */
function addSeeded(account, entry) {
  const { store, clock } = account;
  if (!isObject(entry)) return 'not an object';
  const unknown = unknownKey(entry, ENTRY_KEYS);
  if (unknown) return unknown;
  if (entry.id !== undefined) {
    // The spec: automation ids in paths are UUIDs.
    if (typeof entry.id !== 'string' || !UUID.test(entry.id)) {
      return 'id must be a UUID';
    }
    if (store.collection(AUTOMATIONS).has(entry.id)) {
      return `the id ${entry.id} is used twice`;
    }
  }
  if (typeof entry.name !== 'string' || entry.name === '') {
    return 'needs a name';
  }
  if (entry.status !== undefined && !STATUSES.includes(entry.status)) {
    return `status must be one of ${STATUSES.join(', ')}`;
  }
  const fields = { ...entry, connections: entry.connections ?? [] };
  const why =
    shapeError(fields.steps, fields.connections) ??
    graphError(fields.steps, fields.connections);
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
