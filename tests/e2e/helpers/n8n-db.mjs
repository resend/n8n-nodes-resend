/**
 * Temporary n8n user folders with a SQLite database shaped like the parts
 * of n8n's the runner reads. Register `afterEach(removeUserFolders)` in a
 * test file that makes them.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dirs = [];

/** Removes the folders made since the last call. */
export function removeUserFolders() {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A new, empty user folder: no database yet. Returns its path. */
export function emptyUserFolder(prefix = 'e2e-n8n-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/** A new user folder with an empty `.n8n/database.sqlite`: `{ dir, db }`. */
export function n8nUserFolder(prefix = 'e2e-n8n-') {
  const dir = emptyUserFolder(prefix);
  mkdirSync(join(dir, '.n8n'));
  const db = new DatabaseSync(join(dir, '.n8n', 'database.sqlite'));
  return { dir, db };
}

/**
 * A user folder whose database has n8n 2.x's publication outbox:
 * `add(workflowId, status, errorMessage?)` adds a row and returns its id,
 * `set(id, status, errorMessage?)` changes one.
 */
export function outboxFolder() {
  const { dir, db } = n8nUserFolder('e2e-outbox-');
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
