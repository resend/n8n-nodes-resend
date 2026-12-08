import { describe, expect, it } from 'vitest';
import { fill } from '../../e2e/fake/fill.mjs';
import { createValidator } from '../../e2e/fake/validate.mjs';
import { loadSpec } from '../../e2e/spec/load.mjs';

const { spec, operations } = loadSpec();
const validator = createValidator(spec);
let counter = 0;
const ctx = {
  spec,
  clock: { iso: () => '2026-01-15T10:00:00.000Z' },
  newId: () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`,
  depth: 0,
};
const op = (key) => operations.find((o) => o.key === key);
const schemaOf = (key) =>
  op(key).op.responses['200'].content['application/json'].schema;

describe('fill', () => {
  it('builds a valid domain and keeps the seed', () => {
    const seed = { name: 'a.com' };
    const value = fill(schemaOf('GET /domains/{domain_id}'), seed, ctx);
    expect(value.name).toBe('a.com');
    expect(seed).toEqual({ name: 'a.com' });
    expect(
      validator.validateResponse(op('GET /domains/{domain_id}'), 200, value),
    ).toEqual([]);
  });

  it('fills ids, timestamps and object from the schema', () => {
    const schema = {
      type: 'object',
      required: ['object', 'id', 'created_at', 'updated_at'],
      properties: {
        object: { type: 'string', enum: ['domain'] },
        id: { type: 'string' },
        created_at: { type: 'string' },
        updated_at: { type: 'string', format: 'date-time' },
      },
    };
    const value = fill(schema, {}, ctx);
    expect(value.object).toBe('domain');
    expect(value.id).toMatch(/^00000000-0000-4000-8000-/);
    expect(value.created_at).toBe('2026-01-15T10:00:00.000Z');
    expect(value.updated_at).toBe('2026-01-15T10:00:00.000Z');
  });

  it('always fills id, object and timestamps, even when optional', () => {
    const schema = spec.components.schemas.Domain;
    const value = fill(schema, { name: 'a.com' }, ctx);
    expect(value.name).toBe('a.com');
    expect(value.id).toMatch(/^00000000-0000-4000-8000-\d{12}$/);
    expect(value.created_at).toBe('2026-01-15T10:00:00.000Z');
    expect(typeof value.object).toBe('string');
  });

  it('builds a valid list response', () => {
    const value = fill(schemaOf('GET /domains'), {}, ctx);
    expect(validator.validateResponse(op('GET /domains'), 200, value)).toEqual(
      [],
    );
  });

  it('picks the oneOf branch the seed validates against', () => {
    const schema = {
      oneOf: [
        {
          type: 'object',
          required: ['a'],
          properties: { a: { type: 'string' } },
          additionalProperties: false,
        },
        {
          type: 'object',
          required: ['b', 'c'],
          properties: { b: { type: 'string' }, c: { type: 'integer' } },
          additionalProperties: false,
        },
      ],
    };
    expect(fill(schema, { b: 'x' }, ctx)).toEqual({ b: 'x', c: 0 });
    expect(fill(schema, { a: 'x' }, ctx)).toEqual({ a: 'x' });
    expect(fill(schema, {}, ctx)).toEqual({ a: '' });
  });

  it('fills scalar defaults by format and enum', () => {
    const schema = {
      type: 'object',
      required: ['e', 'u', 'd', 's', 'n', 'b', 'l'],
      properties: {
        e: { type: 'string', format: 'email' },
        u: { type: 'string', format: 'uri' },
        d: { type: 'string', format: 'date-time' },
        s: { type: 'string', enum: ['x', 'y'] },
        n: { type: 'number' },
        b: { type: 'boolean' },
        l: { type: 'array', items: { type: 'string' } },
      },
    };
    expect(fill(schema, {}, ctx)).toEqual({
      e: 'user@example.com',
      u: 'https://example.com',
      d: '2026-01-15T10:00:00.000Z',
      s: 'x',
      n: 0,
      b: false,
      l: [],
    });
  });

  it('fills a branch that only requires one of the listed properties', () => {
    const schema = {
      type: 'object',
      anyOf: [{ required: ['name'] }, { required: ['from_name'] }],
      properties: {
        name: { type: 'string', minLength: 1 },
        from_name: { type: 'string' },
      },
    };
    expect(fill(schema, {}, ctx)).toEqual({ name: 'x' });
  });

  it('uses an example or default that fits, but not for ids or times', () => {
    const schema = {
      type: 'object',
      required: ['id', 'created_at', 'name', 'tone', 'count', 'size'],
      properties: {
        id: { type: 'string', example: 'abc' },
        created_at: {
          type: 'string',
          format: 'date-time',
          example: '2020-01-01T00:00:00.000Z',
        },
        name: { type: 'string', example: 'Urgent' },
        tone: { type: 'string', enum: ['plain', 'warm'], example: 'warm' },
        count: { type: 'integer', minimum: 1, example: 0 },
        size: { type: 'integer', default: 5 },
      },
    };
    expect(fill(schema, {}, ctx)).toEqual({
      id: expect.stringMatching(/^00000000-0000-4000-8000-\d{12}$/),
      created_at: '2026-01-15T10:00:00.000Z',
      name: 'Urgent',
      tone: 'warm',
      count: 1,
      size: 5,
    });
  });

  it('meets minLength, minItems, minimum and the uuid format', () => {
    const uuid = expect.stringMatching(/^00000000-0000-4000-8000-\d{12}$/);
    const schema = {
      type: 'object',
      required: ['name', 'labels', 'count', 'ratio', 'ref'],
      properties: {
        name: { type: 'string', minLength: 2 },
        labels: {
          type: 'array',
          minItems: 2,
          items: { type: 'string', format: 'uuid' },
        },
        count: { type: 'integer', minimum: 3 },
        ratio: { type: 'number', exclusiveMinimum: 0 },
        ref: { type: 'string', format: 'uuid' },
      },
    };
    expect(fill(schema, {}, ctx)).toEqual({
      name: 'xx',
      labels: [uuid, uuid],
      count: 3,
      ratio: 0.5,
      ref: uuid,
    });
  });

  it('returns null past depth 8', () => {
    const schema = {
      type: 'object',
      required: ['next'],
      properties: { next: { $ref: '#/loop' } },
    };
    const loopSpec = { loop: schema };
    const value = fill(schema, {}, { ...ctx, spec: loopSpec });
    let node = value;
    let hops = 0;
    while (node && typeof node === 'object') {
      node = node.next;
      hops++;
    }
    expect(node).toBeNull();
    expect(hops).toBeLessThanOrEqual(10);
  });
});
