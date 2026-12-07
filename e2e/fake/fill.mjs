import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

/**
 * Builds spec-valid values for the fake's state and responses: keeps what the
 * seed provides and fills every missing required property.
 */

const MAX_DEPTH = 8;
/** Filled whenever the schema declares them, required or not. */
const ALWAYS = ['id', 'object', 'created_at', 'updated_at'];

const isObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function lookup(spec, ref) {
  return ref
    .slice(2)
    .split('/')
    .map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'))
    .reduce((node, token) => node?.[token], spec);
}

function deref(spec, schema) {
  let node = schema;
  for (let i = 0; i < 32 && isObject(node) && node.$ref; i++) {
    node = lookup(spec, node.$ref);
  }
  return node ?? {};
}

/** Merges `allOf` branches into one schema (properties and required). */
function flatten(spec, schema, depth = 0) {
  const node = deref(spec, schema);
  if (!Array.isArray(node.allOf) || depth > MAX_DEPTH) return node;
  const merged = { ...node };
  delete merged.allOf;
  for (const part of node.allOf) {
    const flat = flatten(spec, part, depth + 1);
    merged.properties = { ...flat.properties, ...merged.properties };
    merged.required = [...(merged.required ?? []), ...(flat.required ?? [])];
    for (const key of ['type', 'const', 'enum', 'format', 'oneOf', 'anyOf']) {
      if (merged[key] === undefined && flat[key] !== undefined) {
        merged[key] = flat[key];
      }
    }
  }
  return merged;
}

const validators = new WeakMap();

function matches(spec, branch, seed) {
  let cache = validators.get(spec);
  if (!cache) {
    const ajv = new Ajv2020({ strict: false, allErrors: false });
    addFormats(ajv);
    cache = { ajv, byBranch: new WeakMap() };
    validators.set(spec, cache);
  }
  let validate = cache.byBranch.get(branch);
  if (!validate) {
    // A seed is partial by nature, so only its own fields must fit.
    const { required: _required, ...rest } = flatten(spec, branch);
    validate = cache.ajv.compile({ ...rest, components: spec.components });
    cache.byBranch.set(branch, validate);
  }
  return validate(seed);
}

function pickBranch(spec, branches, seed) {
  if (seed !== undefined) {
    for (const branch of branches) {
      try {
        if (matches(spec, branch, seed)) return branch;
      } catch {
        // an uncompilable branch is never a match
      }
    }
  }
  return branches[0];
}

function fillString(schema, name, ctx) {
  if (name === 'id') return ctx.newId();
  if (name === 'created_at' || name === 'updated_at') return ctx.clock.iso();
  if (schema.format === 'email') return 'user@example.com';
  if (schema.format === 'date-time') return ctx.clock.iso();
  if (schema.format === 'uri') return 'https://example.com';
  if (schema.enum?.length) return schema.enum[0];
  return '';
}

function fillValue(schema, seed, ctx, name) {
  const depth = ctx.depth ?? 0;
  if (depth > MAX_DEPTH) return null;
  const { spec } = ctx;
  const next = { ...ctx, depth: depth + 1 };
  const node = flatten(spec, schema);

  const branches = node.oneOf ?? node.anyOf;
  if (Array.isArray(branches) && branches.length > 0) {
    return fillValue(pickBranch(spec, branches, seed), seed, next, name);
  }
  if (node.const !== undefined) return node.const;
  if (name === 'object' && node.enum?.length) return node.enum[0];
  if (name === 'object' && typeof node.example === 'string') {
    return node.example;
  }

  const type = Array.isArray(node.type)
    ? node.type.find((t) => t !== 'null')
    : node.type;
  const isShape = type === 'object' || (!type && node.properties);
  if (isShape) return fillObject(node, isObject(seed) ? seed : {}, next);
  if (seed !== undefined) return structuredClone(seed);
  switch (type) {
    case 'string':
      return fillString(node, name, ctx);
    case 'integer':
    case 'number':
      return 0;
    case 'boolean':
      return false;
    case 'array':
      return [];
    case 'null':
      return null;
    default:
      return node.enum?.length ? node.enum[0] : null;
  }
}

function fillObject(node, seed, ctx) {
  const props = node.properties ?? {};
  const required = node.required ?? [];
  const closed = node.additionalProperties === false;
  const out = {};
  for (const [key, value] of Object.entries(seed)) {
    if (closed && !(key in props)) continue;
    out[key] = key in props ? fillValue(props[key], value, ctx, key) : value;
  }
  const wanted = new Set([...ALWAYS.filter((k) => k in props), ...required]);
  for (const key of wanted) {
    if (key in out) continue;
    out[key] = fillValue(props[key] ?? {}, undefined, ctx, key);
  }
  return out;
}

/** `ctx` is `{ spec, clock, newId, depth }`; `seed` is never mutated. */
export function fill(schema, seed, ctx) {
  return fillValue(schema, seed, { depth: 0, ...ctx }, undefined);
}
