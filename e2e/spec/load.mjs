import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];

const clone = (value) => structuredClone(value);

const isPlainObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function deepEqual(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => deepEqual(item, b[i]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => key in b && deepEqual(a[key], b[key]))
    );
  }
  return false;
}

function deepMerge(target, patch) {
  if (!isPlainObject(target) || !isPlainObject(patch)) return clone(patch);
  const out = { ...target };
  for (const [key, value] of Object.entries(patch)) {
    out[key] = key in out ? deepMerge(out[key], value) : clone(value);
  }
  return out;
}

function parsePointer(pointer) {
  if (pointer === '') return [];
  if (!pointer.startsWith('/')) {
    throw new Error(`Invalid JSON Pointer "${pointer}"`);
  }
  return pointer
    .slice(1)
    .split('/')
    .map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));
}

/** Walks to the container of the last token; null when a parent is missing. */
function locate(root, tokens) {
  let node = root;
  for (const token of tokens.slice(0, -1)) {
    if (node === null || typeof node !== 'object' || !(token in node)) {
      return null;
    }
    node = node[token];
  }
  if (node === null || typeof node !== 'object') return null;
  return { parent: node, key: tokens[tokens.length - 1] };
}

const exists = (loc) =>
  loc !== null &&
  (Array.isArray(loc.parent)
    ? Number.isInteger(Number(loc.key)) && Number(loc.key) < loc.parent.length
    : Object.hasOwn(loc.parent, loc.key));

function setValue(loc, value) {
  if (Array.isArray(loc.parent) && loc.key === '-') loc.parent.push(value);
  else loc.parent[loc.key] = value;
}

function applyEntry(spec, entry) {
  const tokens = parsePointer(entry.path);
  if (tokens.length === 0) return { status: 'failed', why: 'empty path' };
  const loc = locate(spec, tokens);
  const found = exists(loc);
  const current = found ? loc.parent[loc.key] : undefined;

  switch (entry.op) {
    case 'add':
      if (found) {
        return deepEqual(current, entry.value)
          ? { status: 'redundant' }
          : {
              status: 'failed',
              why: 'upstream now defines a different value here',
            };
      }
      if (loc === null) return { status: 'failed', why: 'parent is missing' };
      setValue(loc, clone(entry.value));
      return { status: 'applied' };
    case 'replace':
      if (!found) return { status: 'failed', why: 'target is missing' };
      if (deepEqual(current, entry.value)) return { status: 'redundant' };
      loc.parent[loc.key] = clone(entry.value);
      return { status: 'applied' };
    case 'remove':
      if (!found) return { status: 'redundant' };
      if (Array.isArray(loc.parent)) loc.parent.splice(Number(loc.key), 1);
      else delete loc.parent[loc.key];
      return { status: 'applied' };
    case 'merge': {
      if (!found) return { status: 'failed', why: 'target is missing' };
      const merged = deepMerge(current, entry.value);
      if (deepEqual(current, merged)) return { status: 'redundant' };
      loc.parent[loc.key] = merged;
      return { status: 'applied' };
    }
    default:
      return { status: 'failed', why: `unknown op "${entry.op}"` };
  }
}

export function applyOverlay(spec, overlay) {
  const out = clone(spec);
  const report = { applied: [], redundant: [], failed: [] };
  for (const entry of overlay?.entries ?? []) {
    let result;
    try {
      result = applyEntry(out, entry);
    } catch (error) {
      result = { status: 'failed', why: error.message };
    }
    if (result.status === 'failed') {
      report.failed.push({ ...entry, why: result.why });
    } else {
      report[result.status].push(entry);
    }
  }
  return { spec: out, report };
}

function listOperations(spec) {
  const operations = [];
  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    for (const method of METHODS) {
      const op = item?.[method];
      if (!op) continue;
      const upper = method.toUpperCase();
      operations.push({
        key: `${upper} ${path}`,
        method: upper,
        path,
        operationId: op.operationId,
        tag: op.tags?.[0] ?? 'Other',
        op,
      });
    }
  }
  return operations;
}

export function loadSpec({ specPath, overlayPath } = {}) {
  const base = JSON.parse(
    readFileSync(specPath ?? join(here, 'resend.json'), 'utf8'),
  );
  const overlay = JSON.parse(
    readFileSync(overlayPath ?? join(here, 'overlay.json'), 'utf8'),
  );
  const { spec, report } = applyOverlay(base, overlay);
  return { spec, operations: listOperations(spec), overlayReport: report };
}

function resolveRefs(node, spec, seen = []) {
  if (Array.isArray(node)) return node.map((n) => resolveRefs(n, spec, seen));
  if (!isPlainObject(node)) return node;
  if (typeof node.$ref === 'string') {
    if (seen.includes(node.$ref)) return { $circular: node.$ref };
    const target = parsePointer(node.$ref.replace(/^#/, '')).reduce(
      (cur, token) => cur?.[token],
      spec,
    );
    return resolveRefs(target, spec, [...seen, node.$ref]);
  }
  return Object.fromEntries(
    Object.entries(node).map(([k, v]) => [k, resolveRefs(v, spec, seen)]),
  );
}

export function diffOperations(oldSpec, newSpec) {
  const index = (spec) =>
    new Map(
      listOperations(spec).map((o) => [
        o.key,
        JSON.stringify(resolveRefs(o.op, spec)),
      ]),
    );
  const before = index(oldSpec);
  const after = index(newSpec);
  const added = [...after.keys()].filter((k) => !before.has(k));
  const removed = [...before.keys()].filter((k) => !after.has(k));
  const changed = [...after.keys()].filter(
    (k) => before.has(k) && before.get(k) !== after.get(k),
  );
  return { added, removed, changed };
}
