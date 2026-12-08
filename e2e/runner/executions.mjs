import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Reads a finished execution back from n8n's SQLite database: every node's
 * output items and error. n8n stores run data with `flatted`, so the
 * decoder comes from n8n's own install.
 */

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const flattedCache = new Map();
function flattedFrom(n8nDir) {
  if (!flattedCache.has(n8nDir)) {
    const require = createRequire(join(n8nDir, 'package.json'));
    flattedCache.set(n8nDir, require('flatted'));
  }
  return flattedCache.get(n8nDir);
}

const QUERY = `
  SELECT e.id, e.status, e.finished, d.data
  FROM execution_entity e
  JOIN execution_data d ON d.executionId = e.id
  WHERE e.workflowId = ?
    AND (e.finished = 1 OR e.status IN ('error', 'crashed', 'canceled'))
  ORDER BY e.id DESC
  LIMIT 1`;

/** Runs `read(db)` on n8n's database, read-only; undefined without one. */
function withDb(userFolder, read) {
  const dbFile = join(userFolder, '.n8n', 'database.sqlite');
  if (!existsSync(dbFile)) return undefined;
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
}

const hasTable = (db, name) =>
  db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) !== undefined;

const httpCodeOf = (value) => {
  const code = Number(value);
  return Number.isInteger(code) && code > 0 ? code : undefined;
};

/**
 * n8n's error object as `{ message, description?, httpCode?, itemIndex?,
 * name?, wraps? }`. `name` is its class as n8n stored it (`NodeApiError`,
 * `NodeOperationError`, ...); `wraps` is the name of what a NodeApiError
 * was made from (`errorResponse`). The Resend node wraps every error but
 * n8n's node errors, so a TypeError, or an ExpressionError from a
 * parameter, arrives as `{ name: 'NodeApiError', wraps: 'TypeError' }`; an
 * API error's `wraps` is the API's error name. A step that continues on
 * fail outputs only the message (`fromErrorItem`): no class.
 */
function fromNodeError(error) {
  const out = { message: error.message ?? String(error) };
  if (error.description) out.description = error.description;
  const httpCode = httpCodeOf(error.httpCode);
  if (httpCode) out.httpCode = httpCode;
  const itemIndex = error.context?.itemIndex ?? error.itemIndex;
  if (itemIndex !== undefined) out.itemIndex = itemIndex;
  if (typeof error.name === 'string') out.name = error.name;
  const wraps = error.errorResponse?.name;
  if (typeof wraps === 'string') out.wraps = wraps;
  return out;
}

/**
 * An error item from a node that continued on fail: the Resend node puts
 * `{ error, statusCode?, description? }`, other nodes `{ error: { message } }`.
 */
function fromErrorItem(json, itemIndex) {
  const message =
    typeof json.error === 'string' ? json.error : json.error?.message;
  if (typeof message !== 'string') return undefined;
  const out = { message, itemIndex };
  const description = json.description ?? json.error?.description;
  if (description) out.description = description;
  const httpCode = httpCodeOf(json.statusCode ?? json.error?.httpCode);
  if (httpCode) out.httpCode = httpCode;
  return out;
}

/** `{ status, error?, steps }` from n8n's decoded run execution data. */
export function decodeRunData(id, status, runExecutionData) {
  const resultData = runExecutionData?.resultData ?? {};
  const steps = {};
  for (const [name, tasks] of Object.entries(resultData.runData ?? {})) {
    const task = tasks.at(-1);
    const items = (task?.data?.main?.[0] ?? []).map((item) => item.json);
    const step = { items };
    if (task?.error) {
      step.error = fromNodeError(task.error);
    } else {
      for (const [i, json] of items.entries()) {
        const error = json && 'error' in json && fromErrorItem(json, i);
        if (error) {
          step.error = error;
          break;
        }
      }
    }
    steps[name] = step;
  }
  const out = { id, status, steps };
  if (resultData.error) {
    out.error = fromNodeError(resultData.error);
    // The node the execution failed in, so checks can tell whose error it is.
    const last = resultData.lastNodeExecuted;
    const node =
      resultData.error.node?.name ?? (steps[last]?.error ? last : undefined);
    if (node) out.error.node = node;
  }
  return out;
}

/**
 * Polls `<userFolder>/.n8n/database.sqlite` every 100 ms for the newest
 * finished (or failed) execution of `workflowId`, then decodes it. Returns
 * `undefined` when none shows up within `timeoutMs`, or once `signal` is
 * aborted. `parse` reads n8n's stored run data (flatted, from `n8nDir`).
 */
export async function readExecution({
  userFolder,
  n8nDir,
  workflowId,
  timeoutMs = 10000,
  signal,
  parse = flattedFrom(n8nDir).parse,
}) {
  return pollExecution({
    userFolder,
    query: (db) => db.prepare(QUERY).get(workflowId),
    parse,
    everyMs: 100,
    timeoutMs,
    signal,
  });
}

const TERMINAL = ['success', 'error', 'crashed', 'canceled'];

/**
 * Runs `query(db)` on n8n's database every `everyMs` until it gives an
 * execution row (`{ id, status, finished, data }`) that has finished (or
 * failed), then decodes it with `parse`. Undefined after `timeoutMs` or
 * once `signal` aborts.
 */
async function pollExecution({
  userFolder,
  query,
  parse,
  everyMs,
  timeoutMs,
  signal,
}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let row;
    try {
      row = withDb(userFolder, query);
    } catch (error) {
      // A busy or half-written database: try again until the deadline.
      if (Date.now() >= deadline) throw error;
    }
    const done = row && (row.finished === 1 || TERMINAL.includes(row.status));
    if (done && row.data) {
      return decodeRunData(Number(row.id), row.status, parse(row.data));
    }
    if (Date.now() >= deadline || signal?.aborted) return undefined;
    await pause(everyMs);
  }
}

/**
 * Waits until n8n has published every workflow in `workflowIds`: n8n 2.x
 * activates through an outbox, so a workflow can be active before a sub-
 * workflow call finds its published version. Polls
 * `workflow_published_version` every 100 ms and returns the ids still not
 * published after `timeoutMs` (or once `signal` is aborted). Without that
 * table (an n8n that publishes as it activates) or without a database at
 * all, there is nothing to wait for.
 */
export async function waitForPublished({
  userFolder,
  workflowIds,
  timeoutMs = 20000,
  signal,
}) {
  const deadline = Date.now() + timeoutMs;
  let missing = [...workflowIds];
  for (;;) {
    if (missing.length === 0) return [];
    /** The published ids; null without the table or a database. */
    let published;
    try {
      published =
        withDb(userFolder, (db) =>
          hasTable(db, 'workflow_published_version')
            ? db
                .prepare(
                  `SELECT workflowId FROM workflow_published_version
                   WHERE publishedVersionId IS NOT NULL`,
                )
                .all()
                .map((row) => row.workflowId)
            : null,
        ) ?? null;
    } catch (error) {
      // A busy database: try again until the deadline.
      if (Date.now() >= deadline) throw error;
    }
    if (published === null) return [];
    if (published) missing = missing.filter((id) => !published.includes(id));
    if (missing.length === 0) return [];
    if (Date.now() >= deadline || signal?.aborted) return missing;
    await pause(100);
  }
}

const OUTBOX = 'workflow_publication_outbox';
const IN_FLIGHT = ['pending', 'in_progress'];

/**
 * Where n8n 2.x's `workflow_publication_outbox` stands before a request to
 * activate or deactivate `workflowId`: `{ id, pending }`, the newest row
 * id in the table (0 when it is empty) and the id of the workflow's
 * pending row (null without one). n8n's SQLite enqueue is an upsert on
 * (workflowId, status) for pending and in-progress rows, so the request
 * either adds a row after `id` or merges into the `pending` row, which
 * keeps its id. Null without the table or a database (an n8n that
 * publishes as it activates).
 */
export function outboxMark({ userFolder, workflowId }) {
  return (
    withDb(userFolder, (db) => {
      if (!hasTable(db, OUTBOX)) return null;
      const newest = db
        .prepare(`SELECT COALESCE(MAX(id), 0) AS id FROM ${OUTBOX}`)
        .get();
      const pending = db
        .prepare(
          `SELECT id FROM ${OUTBOX} WHERE workflowId = ? AND status = 'pending'`,
        )
        .get(workflowId);
      return {
        id: Number(newest.id),
        pending: pending ? Number(pending.id) : null,
      };
    }) ?? null
  );
}

/**
 * Waits until n8n has finished publishing (activating or deactivating)
 * `workflowId` for a request made after `mark` (an `outboxMark`): n8n 2.x
 * answers the REST call first and registers or removes the triggers'
 * webhooks from an outbox. The request's row is the newest of the
 * workflow's rows after `mark.id` and its `mark.pending` row. n8n works
 * through a workflow's rows one at a time, so the wait also lasts until
 * none of them is pending or in progress. Polls every 25 ms; resolves
 * with that row `{ id, status, errorMessage }` once its status is final
 * (`completed`, `partial_success` or `failed`), undefined after
 * `timeoutMs` (or once `signal` aborts), and null when there is no outbox
 * to wait for.
 */
export async function waitForOutbox({
  userFolder,
  workflowId,
  mark,
  timeoutMs = 10000,
  signal,
}) {
  const after = mark ?? { id: 0, pending: null };
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    /** The workflow's rows, newest first; null without the table. */
    let rows;
    try {
      rows =
        withDb(userFolder, (db) =>
          hasTable(db, OUTBOX)
            ? db
                .prepare(
                  `SELECT id, status, errorMessage FROM ${OUTBOX}
                   WHERE workflowId = ? ORDER BY id DESC`,
                )
                .all(workflowId)
            : null,
        ) ?? null;
    } catch (error) {
      // A busy database: try again until the deadline.
      if (Date.now() >= deadline) throw error;
    }
    if (rows === null) return null;
    const mine = rows?.find(
      (row) => Number(row.id) > after.id || Number(row.id) === after.pending,
    );
    if (mine && !rows.some((row) => IN_FLIGHT.includes(row.status))) {
      return {
        id: Number(mine.id),
        status: mine.status,
        errorMessage: mine.errorMessage ?? null,
      };
    }
    if (Date.now() >= deadline || signal?.aborted) return undefined;
    await pause(25);
  }
}

const NEXT_QUERY = `
  SELECT e.id, e.status, e.finished, d.data
  FROM execution_entity e
  LEFT JOIN execution_data d ON d.executionId = e.id
  WHERE e.workflowId = ? AND e.id > ?
  ORDER BY e.id ASC
  LIMIT 1`;

/**
 * The first execution of `workflowId` after execution `afterId`, in id
 * order, once it has finished (or failed), decoded as `readExecution`
 * does. Polls every 50 ms; undefined after `timeoutMs` or once `signal`
 * aborts. `parse` reads n8n's stored run data (flatted, from `n8nDir`).
 */
export async function nextExecution({
  userFolder,
  n8nDir,
  workflowId,
  afterId = 0,
  timeoutMs = 10000,
  signal,
  parse = flattedFrom(n8nDir).parse,
}) {
  return pollExecution({
    userFolder,
    query: (db) => db.prepare(NEXT_QUERY).get(workflowId, Number(afterId)),
    parse,
    everyMs: 50,
    timeoutMs,
    signal,
  });
}

/**
 * Every execution of `workflowId` so far, oldest first, as
 * `{ id, status, finished }`; [] without a database.
 */
export function listExecutions({ userFolder, workflowId }) {
  const rows = withDb(userFolder, (db) =>
    hasTable(db, 'execution_entity')
      ? db
          .prepare(
            'SELECT id, status, finished FROM execution_entity WHERE workflowId = ? ORDER BY id ASC',
          )
          .all(workflowId)
      : [],
  );
  return (rows ?? []).map((row) => ({
    id: Number(row.id),
    status: row.status,
    finished: Number(row.finished),
  }));
}
