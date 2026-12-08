import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { resolvePointer } from '../spec/ref.mjs';

/**
 * Validates requests the node sends against the spec with closed schemas
 * (an unlisted field is a violation) and responses the fake sends with the
 * spec's own, open schemas.
 *
 * A violation is `{ where, pointer, rule, message }`.
 */

const COMPOSITIONS = ['allOf', 'anyOf', 'oneOf'];
const SCHEMA_MAPS = ['properties', 'patternProperties', '$defs', 'definitions'];
const SCHEMA_VALUES = [
  'additionalProperties',
  'unevaluatedProperties',
  'items',
  'contains',
  'not',
  'if',
  'then',
  'else',
  'propertyNames',
  'unevaluatedItems',
];
const SCHEMA_LISTS = ['prefixItems', ...COMPOSITIONS];

/** How a multipart file arrives from the fake's body parser. */
const FILE_SCHEMA = {
  type: 'object',
  required: ['filename', 'size'],
  properties: {
    filename: { type: 'string' },
    size: { type: 'integer', minimum: 0 },
    type: { type: 'string' },
  },
};

const isObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function lookup(spec, ref) {
  if (!ref.startsWith('#/')) throw new Error(`Unsupported $ref "${ref}"`);
  const target = resolvePointer(spec, ref);
  if (target === undefined) throw new Error(`Unresolved $ref "${ref}"`);
  return target;
}

/** Returns a deep copy of `node` with every local `$ref` inlined. */
function resolve(node, spec, seen = []) {
  if (Array.isArray(node)) return node.map((n) => resolve(n, spec, seen));
  if (!isObject(node)) return node;
  if (typeof node.$ref === 'string') {
    if (seen.includes(node.$ref)) {
      throw new Error(`Circular $ref "${node.$ref}" is not supported`);
    }
    const { $ref, ...siblings } = node;
    const target = resolve(lookup(spec, $ref), spec, [...seen, $ref]);
    return Object.keys(siblings).length === 0
      ? target
      : { ...resolve(siblings, spec, seen), ...target };
  }
  return Object.fromEntries(
    Object.entries(node).map(([k, v]) => [k, resolve(v, spec, seen)]),
  );
}

/**
 * Rebuilds a schema, calling `visit(schema, { branch })` on every subschema
 * bottom-up. `branch` is true for a direct member of allOf/anyOf/oneOf.
 * Only schema keywords are walked, so a property named "properties" or a
 * keyword value such as `example` is never mistaken for a schema.
 */
function mapSchema(schema, visit, branch = false) {
  if (!isObject(schema)) return schema;
  const out = { ...schema };
  for (const key of SCHEMA_MAPS) {
    if (isObject(out[key])) {
      out[key] = Object.fromEntries(
        Object.entries(out[key]).map(([k, v]) => [k, mapSchema(v, visit)]),
      );
    }
  }
  for (const key of SCHEMA_VALUES) {
    if (isObject(out[key])) out[key] = mapSchema(out[key], visit);
  }
  for (const key of SCHEMA_LISTS) {
    if (Array.isArray(out[key])) {
      const inBranch = COMPOSITIONS.includes(key);
      out[key] = out[key].map((s) => mapSchema(s, visit, inBranch));
    }
  }
  return visit(out, { branch });
}

const declaresProperties = (schema) =>
  isObject(schema) &&
  (isObject(schema.properties) ||
    COMPOSITIONS.some(
      (key) =>
        Array.isArray(schema[key]) && schema[key].some(declaresProperties),
    ));

/**
 * Adds `unevaluatedProperties: false` to every object schema that lists
 * properties (itself or through a composition) and says nothing about extra
 * ones. Composition members stay open so the parent sees the fields every
 * matching branch evaluated; the parent is closed instead.
 */
export function closeSchema(schema) {
  return mapSchema(schema, (s, { branch }) => {
    if (branch || !declaresProperties(s)) return s;
    if ('additionalProperties' in s || 'unevaluatedProperties' in s) return s;
    return { ...s, unevaluatedProperties: false };
  });
}

const toFileSchemas = (schema) =>
  mapSchema(schema, (s) =>
    s.type === 'string' && s.format === 'binary' ? { ...FILE_SCHEMA } : s,
  );

function toViolation(where, error) {
  const pointer = error.instancePath;
  switch (error.keyword) {
    case 'unevaluatedProperties':
    case 'additionalProperties': {
      const field =
        error.params.unevaluatedProperty ?? error.params.additionalProperty;
      return {
        where,
        pointer,
        rule: 'unknownField',
        message: `unknown field "${field}"`,
      };
    }
    case 'required':
      return {
        where,
        pointer,
        rule: 'required',
        message: `missing required field "${error.params.missingProperty}"`,
      };
    default:
      return {
        where,
        pointer,
        rule: error.keyword,
        message: error.message ?? error.keyword,
      };
  }
}

function toViolations(where, errors) {
  const seen = new Set();
  const out = [];
  for (const error of errors ?? []) {
    const violation = toViolation(where, error);
    const id = JSON.stringify(violation);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(violation);
  }
  return out;
}

/** Whether a request has no body: none, a JSON `null` or an empty string. */
export const isMissing = (body) =>
  body === undefined || body === null || body === '';

const isEmpty = (body) =>
  isMissing(body) || (isObject(body) && Object.keys(body).length === 0);

const mediaType = (contentType) =>
  contentType?.split(';')[0].trim().toLowerCase() || undefined;

function pickMedia(content, contentType) {
  const types = Object.keys(content ?? {});
  const wanted = mediaType(contentType);
  if (wanted === undefined) return types.length === 1 ? types[0] : undefined;
  return types.find((t) => t.toLowerCase() === wanted);
}

function responseFor(responses, status) {
  const code = String(status);
  return responses?.[code] ?? responses?.[`${code[0]}XX`] ?? responses?.default;
}

function newAjv(options = {}) {
  const ajv = new Ajv2020({ strict: false, allErrors: true, ...options });
  addFormats(ajv);
  return ajv;
}

export function createValidator(spec) {
  const ajv = newAjv();
  const coercing = newAjv({ coerceTypes: true });
  const cache = new Map();

  const cached = (id, build) => {
    if (!cache.has(id)) cache.set(id, build());
    return cache.get(id);
  };

  const parameters = (operation, location) => {
    const pathItem = spec.paths?.[operation.path] ?? {};
    const byName = new Map();
    for (const raw of [
      ...(pathItem.parameters ?? []),
      ...(operation.op.parameters ?? []),
    ]) {
      const param = resolve(raw, spec);
      if (param.in === location) byName.set(param.name, param);
    }
    return [...byName.values()];
  };

  const paramValidator = (operation, location) =>
    cached(`${operation.key} ${location}`, () => {
      const params = parameters(operation, location);
      const schema = closeSchema({
        type: 'object',
        properties: Object.fromEntries(
          params.map((p) => [p.name, p.schema ?? {}]),
        ),
        required: params.filter((p) => p.required).map((p) => p.name),
      });
      return coercing.compile(schema);
    });

  const bodyValidator = (operation, media) =>
    cached(`${operation.key} body ${media}`, () => {
      const raw = operation.op.requestBody.content[media]?.schema;
      if (raw === undefined) return null;
      let schema = resolve(raw, spec);
      if (media === 'multipart/form-data') schema = toFileSchemas(schema);
      return ajv.compile(closeSchema(schema));
    });

  /**
   * Query values as the schema sees them: an array parameter of style
   * `form` is one comma-separated value with `explode: false` (a repeated
   * key is then a `style` violation) and a repeated key otherwise.
   */
  const deserializeQuery = (operation, values) => {
    const out = { ...(values ?? {}) };
    const violations = [];
    for (const param of parameters(operation, 'query')) {
      const value = out[param.name];
      const style = param.style ?? 'form';
      if (value === undefined || style !== 'form') continue;
      if (resolve(param.schema ?? {}, spec).type !== 'array') continue;
      if (param.explode ?? true) {
        out[param.name] = [value].flat();
      } else if (Array.isArray(value)) {
        violations.push({
          where: 'query',
          pointer: `/${param.name}`,
          rule: 'style',
          message: `"${param.name}" must be one comma-separated value, not a repeated key`,
        });
        out[param.name] = value.flatMap((v) => String(v).split(','));
      } else {
        out[param.name] = String(value).split(',');
      }
    }
    return { values: out, violations };
  };

  const checkParams = (operation, location, where, values) => {
    const validate = paramValidator(operation, location);
    // Coercion rewrites values in place, so work on a copy.
    const { values: read, violations } =
      location === 'query'
        ? deserializeQuery(operation, values)
        : { values: { ...(values ?? {}) }, violations: [] };
    if (validate(read)) return violations;
    return [...violations, ...toViolations(where, validate.errors)];
  };

  const checkBody = (operation, body, contentType) => {
    const requestBody = operation.op.requestBody
      ? resolve(operation.op.requestBody, spec)
      : undefined;
    if (!requestBody) {
      return isEmpty(body)
        ? []
        : [
            {
              where: 'body',
              pointer: '',
              rule: 'unexpectedBody',
              message: `${operation.key} takes no request body`,
            },
          ];
    }
    if (isMissing(body)) {
      return requestBody.required
        ? [
            {
              where: 'body',
              pointer: '',
              rule: 'required',
              message: 'request body is required',
            },
          ]
        : [];
    }
    const media = pickMedia(requestBody.content, contentType);
    if (media === undefined) {
      const allowed = Object.keys(requestBody.content ?? {}).join(', ');
      return [
        {
          where: 'body',
          pointer: '',
          rule: 'contentType',
          message: `content type "${contentType}" is not one of: ${allowed}`,
        },
      ];
    }
    const validate = bodyValidator(operation, media);
    if (validate === null || validate(body)) return [];
    return toViolations('body', validate.errors);
  };

  /** The JSON schema of a response, its `$ref`s inlined; undefined if none. */
  const responseSchema = (operation, status) =>
    cached(`${operation.key} response schema ${status}`, () => {
      const response = responseFor(operation.op.responses, status);
      if (response === undefined) return undefined;
      return resolve(response, spec).content?.['application/json']?.schema;
    });

  const responseValidator = (operation, status) => {
    const schema = responseSchema(operation, status);
    return schema === undefined ? null : ajv.compile(schema);
  };

  return {
    /**
     * The operation's parameters in `location` (`path`, `query`), resolved,
     * its own overriding its path's by name.
     */
    parameters,

    /**
     * The JSON schema the spec gives the operation's `status` response,
     * with every `$ref` inlined (the one `validateResponse` checks), or
     * undefined when it has none. The same object each time.
     */
    responseSchema,

    validateRequest(operation, { pathParams, query, body, contentType } = {}) {
      return [
        ...checkParams(operation, 'path', 'path', pathParams),
        ...checkParams(operation, 'query', 'query', query),
        ...checkBody(operation, body, contentType),
      ];
    },

    validateResponse(operation, status, body) {
      const validate = cached(`${operation.key} response ${status}`, () =>
        responseValidator(operation, status),
      );
      if (validate === null || validate(body)) return [];
      return toViolations('response', validate.errors);
    },

    /**
     * Checks a webhook payload (`{ type, created_at, data }`) against the
     * spec's own (open) schema for its event type in `spec.webhooks`.
     */
    validateEvent(type, payload) {
      const validate = cached(`event ${type}`, () => {
        const schema =
          spec.webhooks?.[type]?.post?.requestBody?.content?.[
            'application/json'
          ]?.schema;
        return schema === undefined ? null : ajv.compile(resolve(schema, spec));
      });
      if (validate === null) {
        return [
          {
            where: 'event',
            pointer: '',
            rule: 'unknownEvent',
            message: `the spec has no webhook event ${JSON.stringify(type)}`,
          },
        ];
      }
      if (validate(payload)) return [];
      return toViolations('event', validate.errors);
    },
  };
}
