import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  listExecutions,
  nextExecution,
  outboxMark,
  waitForOutbox,
  waitForPublished,
} from '../../e2e/runner/executions.mjs';

const dirs = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});

/**
 * A user folder whose n8n database has the published-version table, or
 * only another table with `table: false` (an n8n without the outbox).
 */
function userFolder({ table = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-published-'));
  dirs.push(dir);
  mkdirSync(join(dir, '.n8n'));
  const db = new DatabaseSync(join(dir, '.n8n', 'database.sqlite'));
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
    const dir = mkdtempSync(join(tmpdir(), 'e2e-published-'));
    dirs.push(dir);
    const missing = await waitForPublished({
      userFolder: dir,
      workflowIds: ['a'],
      timeoutMs: 5000,
    });
    expect(missing).toEqual([]);
  });
});

/** A user folder whose n8n database has the publication outbox. */
function outboxFolder() {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-outbox-'));
  dirs.push(dir);
  mkdirSync(join(dir, '.n8n'));
  const db = new DatabaseSync(join(dir, '.n8n', 'database.sqlite'));
  db.exec(`CREATE TABLE workflow_publication_outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT, workflowId TEXT,
    publishedVersionId TEXT, status TEXT, reason TEXT, errorMessage TEXT)`);
  const add = (workflowId, status, errorMessage = null) =>
    Number(
      db
        .prepare(
          'INSERT INTO workflow_publication_outbox (workflowId, publishedVersionId, status, errorMessage) VALUES (?, ?, ?, ?)',
        )
        .run(workflowId, 'v1', status, errorMessage).lastInsertRowid,
    );
  const set = (id, status, errorMessage = null) =>
    db
      .prepare(
        'UPDATE workflow_publication_outbox SET status = ?, errorMessage = ? WHERE id = ?',
      )
      .run(status, errorMessage, id);
  return { dir, add, set, close: () => db.close() };
}

describe('waitForOutbox', () => {
  it("waits for the workflow's next publication to finish", async () => {
    const folder = outboxFolder();
    folder.add('a', 'completed');
    const mark = outboxMark({ userFolder: folder.dir });
    expect(mark).toBe(1);
    const other = folder.add('b', 'in_progress');
    const mine = folder.add('a', 'pending');
    setTimeout(() => folder.set(mine, 'in_progress'), 50);
    setTimeout(() => folder.set(mine, 'completed'), 150);
    const row = await waitForOutbox({
      userFolder: folder.dir,
      workflowId: 'a',
      after: mark,
      timeoutMs: 3000,
    });
    expect(row).toEqual({ id: mine, status: 'completed', errorMessage: null });
    folder.set(other, 'failed', 'no');
    folder.close();
  });

  it('gives the failure with its message, or undefined at the deadline', async () => {
    const folder = outboxFolder();
    const failed = folder.add(
      'a',
      'failed',
      'The webhook could not be created',
    );
    expect(
      await waitForOutbox({
        userFolder: folder.dir,
        workflowId: 'a',
        after: 0,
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
        after: 0,
        timeoutMs: 200,
      }),
    ).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(1000);
    folder.close();
  });

  it('has nothing to wait for without the outbox table', async () => {
    const folder = userFolder({ table: false });
    expect(outboxMark({ userFolder: folder.dir })).toBeNull();
    expect(
      await waitForOutbox({
        userFolder: folder.dir,
        workflowId: 'a',
        after: null,
        timeoutMs: 5000,
      }),
    ).toBeNull();
    folder.close();
  });
});

/** A user folder whose n8n database has executions. */
function executionsFolder() {
  const dir = mkdtempSync(join(tmpdir(), 'e2e-executions-'));
  dirs.push(dir);
  mkdirSync(join(dir, '.n8n'));
  const db = new DatabaseSync(join(dir, '.n8n', 'database.sqlite'));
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
    const dir = mkdtempSync(join(tmpdir(), 'e2e-executions-'));
    dirs.push(dir);
    expect(listExecutions({ userFolder: dir, workflowId: 'wf' })).toEqual([]);
  });
});
