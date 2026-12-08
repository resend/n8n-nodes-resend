import { afterEach, describe, expect, it } from 'vitest';
import {
  decodeRunData,
  listExecutions,
  nextExecution,
  outboxMark,
  readExecution,
  waitForOutbox,
  waitForPublished,
} from '../../e2e/runner/executions.mjs';
import {
  emptyUserFolder,
  n8nUserFolder,
  outboxFolder,
  removeUserFolders,
} from './helpers/n8n-db.mjs';

afterEach(removeUserFolders);

/**
 * A user folder whose n8n database has the published-version table, or
 * only another table with `table: false` (an n8n without the outbox).
 */
function userFolder({ table = true } = {}) {
  const { dir, db } = n8nUserFolder('e2e-published-');
  if (!table) {
    db.exec('CREATE TABLE workflow_entity (id TEXT PRIMARY KEY)');
    return { dir, close: () => db.close() };
  }
  db.exec(
    'CREATE TABLE workflow_published_version (workflowId TEXT PRIMARY KEY, publishedVersionId TEXT)',
  );
  const publish = (id) =>
    db
      .prepare('INSERT INTO workflow_published_version VALUES (?, ?)')
      .run(id, `v-${id}`);
  return { dir, publish, close: () => db.close() };
}

describe('waitForPublished', () => {
  it('waits for workflows n8n publishes late', async () => {
    const folder = userFolder();
    folder.publish('a');
    setTimeout(() => folder.publish('b'), 250);
    const missing = await waitForPublished({
      userFolder: folder.dir,
      workflowIds: ['a', 'b'],
      timeoutMs: 3000,
    });
    folder.close();
    expect(missing).toEqual([]);
  });

  it('returns the ids still unpublished at the deadline', async () => {
    const folder = userFolder();
    folder.publish('a');
    const missing = await waitForPublished({
      userFolder: folder.dir,
      workflowIds: ['a', 'b'],
      timeoutMs: 300,
    });
    folder.close();
    expect(missing).toEqual(['b']);
  });

  it('has nothing to wait for without the published-version table', async () => {
    const folder = userFolder({ table: false });
    const started = Date.now();
    const missing = await waitForPublished({
      userFolder: folder.dir,
      workflowIds: ['a'],
      timeoutMs: 5000,
    });
    folder.close();
    expect(missing).toEqual([]);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('has nothing to wait for without a database', async () => {
    const dir = emptyUserFolder('e2e-published-');
    const missing = await waitForPublished({
      userFolder: dir,
      workflowIds: ['a'],
      timeoutMs: 5000,
    });
    expect(missing).toEqual([]);
  });
});

describe('waitForOutbox', () => {
  it("waits for the workflow's next publication to finish", async () => {
    const folder = outboxFolder();
    folder.add('a', 'completed');
    const mark = outboxMark({ userFolder: folder.dir, workflowId: 'a' });
    expect(mark).toEqual({ id: 1, pending: null });
    const other = folder.add('b', 'in_progress');
    const mine = folder.add('a', 'pending');
    setTimeout(() => folder.set(mine, 'in_progress'), 50);
    setTimeout(() => folder.set(mine, 'completed'), 150);
    const row = await waitForOutbox({
      userFolder: folder.dir,
      workflowId: 'a',
      mark,
      timeoutMs: 3000,
    });
    expect(row).toEqual({ id: mine, status: 'completed', errorMessage: null });
    folder.set(other, 'failed', 'no');
    folder.close();
  });

  it('waits for a request n8n merged into a row still pending from before', async () => {
    // n8n 2.50.8's SQLite enqueue is an upsert on (workflowId, status) for
    // pending and in-progress rows: a request made while the workflow has a
    // pending row (a background re-publication) updates that row, which
    // keeps its id.
    const folder = outboxFolder();
    const pending = folder.add('a', 'pending');
    folder.add('b', 'completed');
    const mark = outboxMark({ userFolder: folder.dir, workflowId: 'a' });
    expect(mark).toEqual({ id: pending + 1, pending });
    setTimeout(() => folder.set(pending, 'in_progress'), 50);
    setTimeout(() => folder.set(pending, 'completed'), 150);
    expect(
      await waitForOutbox({
        userFolder: folder.dir,
        workflowId: 'a',
        mark,
        timeoutMs: 3000,
      }),
    ).toEqual({ id: pending, status: 'completed', errorMessage: null });
    folder.close();
  });

  it('waits until n8n has nothing left in flight for the workflow', async () => {
    const folder = outboxFolder();
    const older = folder.add('a', 'in_progress');
    const mark = outboxMark({ userFolder: folder.dir, workflowId: 'a' });
    expect(mark).toEqual({ id: older, pending: null });
    // The request gets a row of its own beside the in-progress one; though
    // that one is done, n8n still has the older row in flight.
    const mine = folder.add('a', 'completed');
    setTimeout(() => folder.set(older, 'completed'), 200);
    const started = Date.now();
    expect(
      await waitForOutbox({
        userFolder: folder.dir,
        workflowId: 'a',
        mark,
        timeoutMs: 3000,
      }),
    ).toEqual({ id: mine, status: 'completed', errorMessage: null });
    expect(Date.now() - started).toBeGreaterThanOrEqual(150);
    folder.close();
  });

  it('gives the failure with its message, or undefined at the deadline', async () => {
    const folder = outboxFolder();
    const failed = folder.add(
      'a',
      'failed',
      'The webhook could not be created',
    );
    const empty = { id: 0, pending: null };
    expect(
      await waitForOutbox({
        userFolder: folder.dir,
        workflowId: 'a',
        mark: empty,
        timeoutMs: 1000,
      }),
    ).toEqual({
      id: failed,
      status: 'failed',
      errorMessage: 'The webhook could not be created',
    });
    folder.add('b', 'pending');
    const started = Date.now();
    expect(
      await waitForOutbox({
        userFolder: folder.dir,
        workflowId: 'b',
        mark: empty,
        timeoutMs: 200,
      }),
    ).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(1000);
    folder.close();
  });

  it('has nothing to wait for without the outbox table', async () => {
    const folder = userFolder({ table: false });
    expect(outboxMark({ userFolder: folder.dir, workflowId: 'a' })).toBeNull();
    expect(
      await waitForOutbox({
        userFolder: folder.dir,
        workflowId: 'a',
        mark: null,
        timeoutMs: 5000,
      }),
    ).toBeNull();
    folder.close();
  });
});

/** A user folder whose n8n database has executions. */
function executionsFolder() {
  const { dir, db } = n8nUserFolder('e2e-executions-');
  db.exec(`CREATE TABLE execution_entity (
    id INTEGER PRIMARY KEY AUTOINCREMENT, workflowId TEXT, status TEXT,
    finished INTEGER)`);
  db.exec('CREATE TABLE execution_data (executionId INTEGER, data TEXT)');
  /** An execution whose trigger output `json`; running until `finish`. */
  const add = (workflowId, json, { status = 'success' } = {}) => {
    const done = status !== 'running';
    const id = Number(
      db
        .prepare(
          'INSERT INTO execution_entity (workflowId, status, finished) VALUES (?, ?, ?)',
        )
        .run(workflowId, status, done && status === 'success' ? 1 : 0)
        .lastInsertRowid,
    );
    // n8n stores it with flatted; `parse: JSON.parse` reads this back.
    const data = JSON.stringify({
      resultData: {
        runData: {
          'Resend Trigger': [{ data: { main: [[{ json }]] } }],
        },
      },
    });
    db.prepare('INSERT INTO execution_data VALUES (?, ?)').run(id, data);
    return id;
  };
  const finish = (id) =>
    db
      .prepare(
        "UPDATE execution_entity SET status = 'success', finished = 1 WHERE id = ?",
      )
      .run(id);
  return { dir, add, finish, close: () => db.close() };
}

describe('decodeRunData', () => {
  /** A node's last run, as n8n stores it: its error and output items. */
  const task = (error, items = []) => [
    {
      ...(error ? { error } : {}),
      data: { main: [items.map((json) => ({ json }))] },
    },
  ];
  const TYPE_ERROR = "Cannot read properties of null (reading 'value')";

  it("keeps a step error's class, and the class of the error it wraps", () => {
    // As n8n 2.50.8 stores them, for steps that stop on error: the Resend
    // node wraps any error but n8n's node errors in a NodeApiError, which
    // keeps the original's name in `errorResponse`.
    const run = decodeRunData(1, 'error', {
      resultData: {
        runData: {
          Expression: task({
            name: 'NodeApiError',
            message: 'ExpressionError (undefined)',
            description: "Referenced node doesn't exist",
            httpCode: 'undefined',
            errorResponse: {
              name: 'ExpressionError',
              message: "Referenced node doesn't exist",
            },
            context: { itemIndex: 0 },
          }),
          Type: task({
            name: 'NodeApiError',
            message: 'TypeError (undefined)',
            description: TYPE_ERROR,
            httpCode: 'undefined',
            errorResponse: { name: 'TypeError', message: TYPE_ERROR },
            context: { itemIndex: 0 },
          }),
          Operation: task({
            name: 'NodeOperationError',
            message: 'Binary property "nope" not found in item 0',
            context: { itemIndex: 0 },
          }),
          Api: task({
            name: 'NodeApiError',
            message: 'Validation Error (422)',
            description: 'Invalid `to` field.',
            httpCode: '422',
            errorResponse: {
              name: 'validation_error',
              message: 'Invalid `to` field.',
              statusCode: 422,
            },
          }),
          // A step that continues on fail outputs only the message.
          Continued: task(undefined, [{ error: TYPE_ERROR }]),
        },
      },
    });
    expect(run.steps.Expression.error).toEqual({
      message: 'ExpressionError (undefined)',
      description: "Referenced node doesn't exist",
      itemIndex: 0,
      name: 'NodeApiError',
      wraps: 'ExpressionError',
    });
    expect(run.steps.Type.error).toEqual({
      message: 'TypeError (undefined)',
      description: TYPE_ERROR,
      itemIndex: 0,
      name: 'NodeApiError',
      wraps: 'TypeError',
    });
    expect(run.steps.Operation.error).toEqual({
      message: 'Binary property "nope" not found in item 0',
      itemIndex: 0,
      name: 'NodeOperationError',
    });
    expect(run.steps.Api.error).toEqual({
      message: 'Validation Error (422)',
      description: 'Invalid `to` field.',
      httpCode: 422,
      name: 'NodeApiError',
      wraps: 'validation_error',
    });
    expect(run.steps.Continued.error).toEqual({
      message: TYPE_ERROR,
      itemIndex: 0,
    });
  });
});

describe('readExecution', () => {
  it("waits for the workflow's newest finished or failed execution", async () => {
    const folder = executionsFolder();
    const running = folder.add(
      'wf',
      { type: 'email.sent' },
      { status: 'running' },
    );
    folder.add('other', { type: 'email.bounced' });
    setTimeout(() => folder.finish(running), 150);
    const read = (workflowId, timeoutMs) =>
      readExecution({
        userFolder: folder.dir,
        parse: JSON.parse,
        workflowId,
        timeoutMs,
      });
    const started = Date.now();
    const done = await read('wf', 3000);
    expect(Date.now() - started).toBeGreaterThanOrEqual(100);
    expect(done).toMatchObject({ id: running, status: 'success' });
    expect(done.steps['Resend Trigger'].items).toEqual([
      { type: 'email.sent' },
    ]);
    const failed = folder.add(
      'wf',
      { type: 'email.failed' },
      { status: 'error' },
    );
    expect(await read('wf', 1000)).toMatchObject({
      id: failed,
      status: 'error',
    });
    expect(await read('none', 200)).toBeUndefined();
    folder.close();
  });
});

describe('nextExecution', () => {
  it('returns the executions after a given one in id order, each once finished', async () => {
    const folder = executionsFolder();
    const first = folder.add(
      'wf',
      { type: 'email.sent' },
      { status: 'running' },
    );
    const second = folder.add('wf', { type: 'email.delivered' });
    folder.add('other', { type: 'email.bounced' });
    setTimeout(() => folder.finish(first), 150);
    const read = (afterId) =>
      nextExecution({
        userFolder: folder.dir,
        parse: JSON.parse,
        workflowId: 'wf',
        afterId,
        timeoutMs: 3000,
      });
    const a = await read(0);
    expect(a.id).toBe(first);
    expect(a.status).toBe('success');
    expect(a.steps['Resend Trigger'].items).toEqual([{ type: 'email.sent' }]);
    const b = await read(a.id);
    expect(b.id).toBe(second);
    expect(b.steps['Resend Trigger'].items).toEqual([
      { type: 'email.delivered' },
    ]);
    const started = Date.now();
    expect(
      await nextExecution({
        userFolder: folder.dir,
        parse: JSON.parse,
        workflowId: 'wf',
        afterId: b.id,
        timeoutMs: 200,
      }),
    ).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(
      listExecutions({ userFolder: folder.dir, workflowId: 'wf' }),
    ).toEqual([
      { id: first, status: 'success', finished: 1 },
      { id: second, status: 'success', finished: 1 },
    ]);
    folder.close();
  });

  it('lists no executions without a database', () => {
    const dir = emptyUserFolder('e2e-executions-');
    expect(listExecutions({ userFolder: dir, workflowId: 'wf' })).toEqual([]);
  });
});
