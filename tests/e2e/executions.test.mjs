import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { waitForPublished } from '../../e2e/runner/executions.mjs';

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
