import { validationError } from '../errors.mjs';
import { isObject } from '../util.mjs';
import {
  checkEmail,
  checkSegments,
  checkTopics,
  findContact,
  insertContact,
  listReply,
  membersOf,
  newId,
  reply,
  updateContact,
} from './contacts-store.mjs';

/**
 * Contact imports: `POST /contacts/imports` takes a CSV and queues it. On
 * the account's clock the import is `queued`, then `in_progress` from
 * 10 s, then `completed` (or `failed`) from 20 s, when its contacts are
 * created, stamped then. `settleImports(account, until)` brings every
 * import up to a time; `settleContacts` (settle.mjs) runs it in time order
 * with the broadcasts and automation runs that read contacts, so neither
 * sees an import that ended after its own time, and both see every one
 * that ended before.
 */

const IMPORTS = '/contacts/imports';
// unverified: how long an import takes, and that its contacts are created,
// and stamped, when it ends.
const STEP_MS = 10_000;
const SUBSCRIPTIONS = ['opt_in', 'opt_out'];
const IMPORT_PROPERTY_TYPES = ['string', 'number', 'boolean'];

// unverified: without a column map, Resend's own column names are assumed.
const DEFAULT_COLUMNS = {
  email: 'email',
  first_name: 'first_name',
  last_name: 'last_name',
  unsubscribed: 'unsubscribed',
};

/** Per account: the work left for each unfinished import, by import id. */
const pending = new WeakMap();

/** When the import `job` started (ms) ends. */
const endOf = (job) => job.startedAt + 2 * STEP_MS;

function jobsOf(account) {
  let jobs = pending.get(account);
  if (!jobs) {
    jobs = new Map();
    pending.set(account, jobs);
  }
  return jobs;
}

/**
 * Rows of cells; `{ error }` for an unclosed quote. Quotes follow RFC 4180;
 * blank lines are skipped.
 */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const endRow = () => {
    row.push(cell);
    if (row.length > 1 || row[0].trim() !== '') rows.push(row);
    row = [];
    cell = '';
  };
  for (; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"' && cell === '') {
      quoted = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRow();
    } else {
      cell += ch;
    }
  }
  if (quoted) return { error: 'unclosed quote' };
  if (cell !== '' || row.length > 0) endRow();
  return { rows };
}

/** Data lines in a file, for counting what failed when it can't be read. */
const dataLines = (text) =>
  Math.max(0, text.split(/\r?\n/).filter((line) => line.trim()).length - 1);

/** The cell reader for `column`: exact header first, then any case. */
function columnReader(header, column) {
  if (typeof column !== 'string') return undefined;
  let at = header.indexOf(column);
  if (at === -1) {
    at = header.findIndex(
      (h) => h.trim().toLowerCase() === column.toLowerCase(),
    );
  }
  return at === -1 ? undefined : (row) => row[at]?.trim();
}

/** One CSV row as contact fields, or `undefined` when a value is bad. */
function rowFields(row, readers) {
  const fields = { email: readers.email(row) };
  for (const key of ['first_name', 'last_name']) {
    const value = readers[key]?.(row);
    if (value) fields[key] = value;
  }
  const unsubscribed = readers.unsubscribed?.(row)?.toLowerCase();
  if (unsubscribed === 'true' || unsubscribed === 'false') {
    fields.unsubscribed = unsubscribed === 'true';
  } else if (unsubscribed) {
    return undefined;
  }
  for (const [key, { read, type }] of Object.entries(readers.properties)) {
    const raw = read(row);
    if (raw === undefined || raw === '') continue;
    fields.properties ??= {};
    if (type === 'number') {
      const n = Number(raw);
      if (!Number.isFinite(n)) return undefined;
      fields.properties[key] = n;
    } else if (type === 'boolean') {
      if (!['true', 'false'].includes(raw.toLowerCase())) return undefined;
      fields.properties[key] = raw.toLowerCase() === 'true';
    } else {
      fields.properties[key] = raw;
    }
  }
  return fields;
}

/**
 * Imports the rows, creating contacts as of the import's end: the final
 * `{ status, counts }`.
 */
function runImport(account, job) {
  const { store, clock } = account;
  const createdAt = new Date(endOf(job)).toISOString();
  const parsed = parseCsv(job.text);
  const header = parsed.rows?.[0];
  const readers = header && {
    properties: {},
  };
  if (readers) {
    for (const key of Object.keys(DEFAULT_COLUMNS)) {
      readers[key] = columnReader(header, job.columns[key]);
    }
    for (const [key, spec] of Object.entries(job.columns.properties ?? {})) {
      const read = columnReader(header, spec?.column);
      if (read) readers.properties[key] = { read, type: spec.type ?? 'string' };
    }
  }
  if (!readers?.email) {
    // A file with no header or no email column: nothing can be imported.
    const lines = parsed.rows ? parsed.rows.length - 1 : dataLines(job.text);
    const failed = Math.max(0, lines);
    return {
      status: 'failed',
      counts: { total: failed, created: 0, updated: 0, skipped: 0, failed },
    };
  }
  const counts = { total: 0, created: 0, updated: 0, skipped: 0, failed: 0 };
  for (const row of parsed.rows.slice(1)) {
    counts.total++;
    const fields = rowFields(row, readers);
    if (!fields || checkEmail(fields.email)) {
      counts.failed++;
      continue;
    }
    const withLinks = { ...fields, segments: job.segments, topics: job.topics };
    const existing = findContact(store, fields.email);
    if (existing && job.onConflict !== 'upsert') {
      counts.skipped++;
    } else if (existing) {
      const { email: _email, ...rest } = withLinks;
      if (updateContact(store, existing, rest)) counts.failed++;
      else counts.updated++;
    } else if (insertContact(store, clock, withLinks, { createdAt }).error) {
      counts.failed++;
    } else {
      counts.created++;
    }
  }
  return { status: 'completed', counts };
}

/**
 * Moves every import of `account` along to where its clock says, or only
 * as far as `until` (ms) when given: what reads contacts as of an earlier
 * time (a broadcast going out, a run's step) sees only the imports that
 * had ended by then.
 */
export function settleImports(account, until = account.clock.now()) {
  const jobs = jobsOf(account);
  const imports = account.store.collection(IMPORTS);
  for (const [id, job] of jobs) {
    const item = imports.get(id);
    if (!item) {
      jobs.delete(id);
    } else if (endOf(job) <= until) {
      jobs.delete(id);
      Object.assign(item, runImport(account, job), {
        completed_at: new Date(endOf(job)).toISOString(),
      });
    } else if (until - job.startedAt >= STEP_MS) {
      item.status = 'in_progress';
    }
  }
}

/** When the next unfinished import of `account` ends (ms); else Infinity. */
export function nextImportAt(account) {
  let next = Number.POSITIVE_INFINITY;
  for (const job of jobsOf(account).values()) {
    next = Math.min(next, endOf(job));
  }
  return next;
}

/**
 * The contacts in segment `segmentId` of `account`, oldest first, with the
 * imports that had ended by `at` (ms, the clock by default) applied:
 * broadcasts read their audience as of the time they go out.
 */
export function segmentMembers(account, segmentId, at = account.clock.now()) {
  settleImports(account, at);
  return membersOf(account.store, segmentId);
}

/** `value` parsed from a JSON text field, or `{ error }`. */
function jsonField(value, name, check) {
  if (value === undefined) return { value: undefined };
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    return {
      error: validationError(`The \`${name}\` field must be valid JSON.`),
    };
  }
  const why = check(parsed);
  return why
    ? { error: validationError(`The \`${name}\` field ${why}.`) }
    : { value: parsed };
}

const isIdList = (list, extra = () => true) =>
  Array.isArray(list) &&
  list.every((e) => isObject(e) && typeof e.id === 'string' && extra(e));

function checkColumnMap(v) {
  if (!isObject(v)) return 'must be a JSON object';
  if (v.properties === undefined) return undefined;
  if (!isObject(v.properties)) return 'must have a `properties` object';
  for (const [key, spec] of Object.entries(v.properties)) {
    if (
      !isObject(spec) ||
      typeof spec.column !== 'string' ||
      spec.column === ''
    ) {
      return `property "${key}" must have a non-empty \`column\` string`;
    }
    if (spec.type !== undefined && !IMPORT_PROPERTY_TYPES.includes(spec.type)) {
      return `property "${key}" \`type\` must be one of: ${IMPORT_PROPERTY_TYPES.join(', ')}`;
    }
  }
  return undefined;
}

export const importOverrides = {
  'POST /contacts/imports'(ctx) {
    const { file, column_map, on_conflict, segments, topics } = ctx.body;
    const columns = jsonField(column_map, 'column_map', checkColumnMap);
    const segmentList = jsonField(segments, 'segments', (v) =>
      isIdList(v) ? undefined : 'must be a JSON array of { id }',
    );
    const topicList = jsonField(topics, 'topics', (v) =>
      isIdList(v, (e) => SUBSCRIPTIONS.includes(e.subscription))
        ? undefined
        : 'must be a JSON array of { id, subscription }',
    );
    const error =
      columns.error ??
      segmentList.error ??
      topicList.error ??
      checkSegments(ctx.store, segmentList.value) ??
      checkTopics(ctx.store, topicList.value);
    if (error) return error;
    const item = {
      object: 'contact_import',
      id: newId(),
      status: 'queued',
      created_at: ctx.clock.iso(),
      completed_at: null,
      counts: { total: 0, created: 0, updated: 0, skipped: 0, failed: 0 },
    };
    ctx.store.collection(IMPORTS).set(item.id, item);
    jobsOf(ctx.account).set(item.id, {
      startedAt: ctx.clock.now(),
      text: file.content?.toString('utf8') ?? '',
      columns: columns.value ?? DEFAULT_COLUMNS,
      onConflict: on_conflict ?? 'skip',
      segments: segmentList.value?.map(({ id }) => ({ id })),
      topics: topicList.value,
    });
    return reply(201, { object: 'contact_import', id: item.id });
  },

  'GET /contacts/imports'(ctx) {
    const { status } = ctx.query;
    const items = [...ctx.store.collection(IMPORTS).values()].filter(
      (item) => status === undefined || item.status === status,
    );
    return listReply(ctx.query, items, (item) => structuredClone(item));
  },
};
