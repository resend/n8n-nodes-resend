import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { deref } from '../spec/ref.mjs';

/**
 * Builds spec-valid values for the fake's state and responses: keeps what the
 * seed provides and fills every missing required property. A value the seed
 * leaves out is the schema's `const`, else its `example` or `default` when
 * that fits the schema, else one built from its type and constraints
 * (`format`, `enum`, `minLength`, `minItems`, `minimum`).
 */

const MAX_DEPTH = 8;
/** Filled whenever the schema declares them, required or not. */
const ALWAYS = ['id', 'object', 'created_at', 'updated_at'];
/** Keywords an `allOf` part lends the merged schema when it has none. */
const LENT = [
  'type',
  'const',
  'enum',
  'format',
  'oneOf',
  'anyOf',
  'items',
  'minItems',
  'minLength',
  'minimum',
  'exclusiveMinimum',
  'maximum',
  'example',
  'default',
];
/** Values a schema can give for a field the seed leaves out, in order. */
const GIVEN = ['example', 'default'];

const isObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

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
    for (const key of LENT) {
      if (merged[key] === undefined && flat[key] !== undefined) {
        merged[key] = flat[key];
      }
    }
  }
  return merged;
}

/**
 * A branch of `node`'s `oneOf` or `anyOf` with `node`'s own keywords, as
 * when the branches only add `required` to the properties `node` lists.
 * The merged schema gives no example or default: `node`'s were tried first.
 */
function withBranch(spec, node, branch) {
  const {
    oneOf: _oneOf,
    anyOf: _anyOf,
    example: _example,
    default: _default,
    ...base
  } = node;
  const {
    example: _branchExample,
    default: _branchDefault,
    ...flat
  } = flatten(spec, branch);
  const merged = { ...base, ...flat };
  if (base.properties || flat.properties) {
    merged.properties = { ...base.properties, ...flat.properties };
  }
  if (base.required || flat.required) {
    merged.required = [...(base.required ?? []), ...(flat.required ?? [])];
  }
  return merged;
}

const validators = new WeakMap();

function cacheFor(spec) {
  let cache = validators.get(spec);
  if (!cache) {
    const ajv = new Ajv2020({ strict: false, allErrors: false });
    addFormats(ajv);
    cache = { ajv, byBranch: new WeakMap(), bySchema: new WeakMap() };
    validators.set(spec, cache);
  }
  return cache;
}

function matches(spec, branch, seed) {
  const cache = cacheFor(spec);
  let validate = cache.byBranch.get(branch);
  if (!validate) {
    // A seed is partial by nature, so only its own fields must fit.
    const { required: _required, ...rest } = flatten(spec, branch);
    validate = cache.ajv.compile({ ...rest, components: spec.components });
    cache.byBranch.set(branch, validate);
  }
  return validate(seed);
}

/** Whether `value` is valid against the whole of `schema`. */
function fits(spec, schema, value) {
  const cache = cacheFor(spec);
  let validate = cache.bySchema.get(schema);
  if (!validate) {
    try {
      validate = cache.ajv.compile({ ...schema, components: spec.components });
    } catch {
      validate = () => false;
    }
    cache.bySchema.set(schema, validate);
  }
  return validate(value);
}

function pickBranch(spec, branches, seed) {
  if (seed !== undefined) {
    for (const branch of branches) {
      if (matches(spec, branch, seed)) return branch;
    }
  }
  return branches[0];
}

/** The schema's own example or default, when it fits; else undefined. */
function givenValue(spec, schema, node) {
  for (const key of GIVEN) {
    const value = node[key];
    if (value !== undefined && fits(spec, schema, value)) {
      return structuredClone(value);
    }
  }
  return undefined;
}

function fillString(schema, name, ctx) {
  if (name === 'id') return ctx.newId();
  if (name === 'created_at' || name === 'updated_at') return ctx.clock.iso();
  if (schema.format === 'email') return 'user@example.com';
  if (schema.format === 'date-time') return ctx.clock.iso();
  if (schema.format === 'uri') return 'https://example.com';
  if (schema.format === 'uuid') return ctx.newId();
  if (schema.enum?.length) return schema.enum[0];
  return 'x'.repeat(schema.minLength ?? 0);
}

function fillNumber(schema, type) {
  let value = 0;
  if (schema.minimum !== undefined && value < schema.minimum) {
    value = schema.minimum;
  }
  if (
    schema.exclusiveMinimum !== undefined &&
    value <= schema.exclusiveMinimum
  ) {
    value = schema.exclusiveMinimum + (type === 'integer' ? 1 : 0.5);
  }
  if (schema.maximum !== undefined && value > schema.maximum) {
    value = schema.maximum;
  }
  return type === 'integer' ? Math.ceil(value) : value;
}

function fillValue(schema, seed, ctx, name) {
  const depth = ctx.depth ?? 0;
  if (depth > MAX_DEPTH) return null;
  const { spec } = ctx;
  const next = { ...ctx, depth: depth + 1 };
  const node = flatten(spec, schema);

  if (seed === undefined && !ALWAYS.includes(name)) {
    const given = givenValue(spec, schema, node);
    if (given !== undefined) return given;
  }
  const branches = node.oneOf ?? node.anyOf;
  if (Array.isArray(branches) && branches.length > 0) {
    const branch = pickBranch(spec, branches, seed);
    return fillValue(withBranch(spec, node, branch), seed, next, name);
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
      return fillNumber(node, type);
    case 'boolean':
      return false;
    case 'array':
      return Array.from({ length: node.minItems ?? 0 }, () =>
        fillValue(node.items ?? {}, undefined, next),
      );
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
