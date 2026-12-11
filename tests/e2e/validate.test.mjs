import { describe, expect, it } from 'vitest';
import { createValidator } from '../../e2e/fake/validate.mjs';
import { op, operations, spec } from './helpers/fake.mjs';

const validator = createValidator(spec);

const json = 'application/json';
const email = {
  from: 'Acme <onboarding@example.com>',
  to: ['delivered@example.com'],
  subject: 'Hello',
  html: '<p>Hi</p>',
};
const sendEmail = (body) =>
  validator.validateRequest(op('POST /emails'), { body, contentType: json });

describe('validateRequest', () => {
  it('accepts a valid email', () => {
    expect(sendEmail(email)).toEqual([]);
  });

  it('reports an unknown top-level body field', () => {
    const violations = sendEmail({ ...email, replyTo: 'x' });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({
      where: 'body',
      pointer: '',
      rule: 'unknownField',
    });
    expect(violations[0].message).toContain('"replyTo"');
  });

  it('reports an unknown field in a nested array item', () => {
    const violations = sendEmail({
      ...email,
      attachments: [{ filename: 'a.txt', content: 'aGk=', bogus: 1 }],
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({
      where: 'body',
      pointer: '/attachments/0',
      rule: 'unknownField',
    });
    expect(violations[0].message).toContain('"bogus"');
  });

  it('keeps allOf members open and closes the parent (spec template)', () => {
    const template = { id: 'tpl', variables: { name: 'Ada', n: 1 } };
    expect(sendEmail({ to: 'a@example.com', template })).toEqual([]);
    const violations = sendEmail({
      to: 'a@example.com',
      template: { ...template, bogus: true },
    });
    expect(violations).toEqual([
      expect.objectContaining({
        pointer: '/template',
        rule: 'unknownField',
        message: expect.stringContaining('"bogus"'),
      }),
    ]);
  });

  it('accepts fields from every composition branch (fixture spec)', () => {
    const fixture = {
      openapi: '3.1.0',
      paths: {},
      components: {
        schemas: {
          Base: { type: 'object', properties: { a: { type: 'string' } } },
          Extra: { type: 'object', properties: { b: { type: 'number' } } },
          Pet: {
            oneOf: [
              { type: 'object', properties: { kind: { const: 'cat' } } },
              { type: 'object', properties: { kind: { const: 'dog' } } },
            ],
          },
        },
      },
    };
    const fixtureOp = {
      key: 'POST /things',
      method: 'POST',
      path: '/things',
      op: {
        requestBody: {
          required: true,
          content: {
            [json]: {
              schema: {
                allOf: [
                  { $ref: '#/components/schemas/Base' },
                  { $ref: '#/components/schemas/Extra' },
                ],
                properties: { pet: { $ref: '#/components/schemas/Pet' } },
              },
            },
          },
        },
        responses: {},
      },
    };
    const v = createValidator(fixture);
    const check = (body) =>
      v.validateRequest(fixtureOp, { body, contentType: json });
    expect(check({ a: 'x', b: 1, pet: { kind: 'dog' } })).toEqual([]);
    expect(check({ a: 'x', b: 1, c: 2 })).toEqual([
      expect.objectContaining({
        pointer: '',
        rule: 'unknownField',
        message: 'unknown field "c"',
      }),
    ]);
    expect(check({ pet: { kind: 'cat', name: 'Tom' } })).toEqual([
      expect.objectContaining({ pointer: '/pet', rule: 'unknownField' }),
    ]);
  });

  it('coerces and closes the query', () => {
    const list = op('GET /contacts');
    expect(validator.validateRequest(list, { query: { limit: '10' } })).toEqual(
      [],
    );
    const violations = validator.validateRequest(list, {
      query: { limit: '10', bogus: 'x' },
    });
    expect(violations).toEqual([
      expect.objectContaining({
        where: 'query',
        pointer: '',
        rule: 'unknownField',
        message: expect.stringContaining('"bogus"'),
      }),
    ]);
    expect(
      validator.validateRequest(list, { query: { limit: '500' } }),
    ).toEqual([
      expect.objectContaining({
        where: 'query',
        pointer: '/limit',
        rule: 'maximum',
      }),
    ]);
  });

  it('reads form arrays (explode false) from one comma-separated value', () => {
    const metrics = op('GET /emails/metrics');
    const check = (query) => validator.validateRequest(metrics, { query });
    expect(check({ metrics: 'sent,delivered', dimensions: 'period' })).toEqual(
      [],
    );
    expect(check({ metrics: 'sent' })).toEqual([]);
    expect(check({ metrics: 'sent,bogus' })).toEqual([
      expect.objectContaining({
        where: 'query',
        pointer: '/metrics/1',
        rule: 'enum',
      }),
    ]);
    // Repeating the key is the exploded style, which the spec doesn't use.
    expect(check({ metrics: ['sent', 'delivered'] })).toEqual([
      expect.objectContaining({
        where: 'query',
        pointer: '/metrics',
        rule: 'style',
      }),
    ]);
    const received = op('GET /emails/receiving');
    const to = Array.from({ length: 21 }, (_, i) => `x${i}@example.com`);
    expect(
      validator.validateRequest(received, {
        query: { to: to.slice(0, 20).join(',') },
      }),
    ).toEqual([]);
    expect(
      validator.validateRequest(received, { query: { to: to.join(',') } }),
    ).toEqual([expect.objectContaining({ pointer: '/to', rule: 'maxItems' })]);
  });

  it('validates path params', () => {
    const get = op('GET /domains/{domain_id}');
    expect(
      validator.validateRequest(get, { pathParams: { domain_id: 'd1' } }),
    ).toEqual([]);
    expect(validator.validateRequest(get, { pathParams: {} })).toEqual([
      expect.objectContaining({ where: 'path', rule: 'required' }),
    ]);
  });

  it('does not coerce body values', () => {
    const violations = sendEmail({ ...email, subject: 5 });
    expect(violations).toEqual([
      expect.objectContaining({ pointer: '/subject', rule: 'type' }),
    ]);
  });

  it('accepts a template send without from and subject (overlay)', () => {
    expect(
      sendEmail({ to: 'a@example.com', template: { id: 'tpl_1' } }),
    ).toEqual([]);
  });

  it('reports a missing required body', () => {
    const imports = op('POST /contacts/imports');
    expect(validator.validateRequest(imports, {})).toEqual([
      expect.objectContaining({ where: 'body', rule: 'required' }),
    ]);
  });

  it('validates an empty object body against the schema', () => {
    expect(sendEmail({})).toEqual([
      expect.objectContaining({
        pointer: '',
        rule: 'required',
        message: 'missing required field "to"',
      }),
    ]);
  });

  it('reports a body sent to an operation that takes none', () => {
    const get = op('GET /domains/{domain_id}');
    const pathParams = { domain_id: 'd1' };
    expect(validator.validateRequest(get, { pathParams, body: {} })).toEqual(
      [],
    );
    expect(
      validator.validateRequest(get, { pathParams, body: { a: 1 } }),
    ).toEqual([expect.objectContaining({ rule: 'unexpectedBody' })]);
  });

  it('reports an unsupported content type', () => {
    expect(
      validator.validateRequest(op('POST /emails'), {
        body: email,
        contentType: 'text/plain',
      }),
    ).toEqual([
      expect.objectContaining({ where: 'body', rule: 'contentType' }),
    ]);
  });

  it('accepts multipart files as { filename, size, type }', () => {
    const imports = op('POST /contacts/imports');
    const contentType = 'multipart/form-data; boundary=x';
    const file = { filename: 'c.csv', size: 12, type: 'text/csv' };
    expect(
      validator.validateRequest(imports, {
        body: { file, on_conflict: 'upsert' },
        contentType,
      }),
    ).toEqual([]);
    expect(
      validator.validateRequest(imports, {
        body: { file: 'not-a-file', extra: '1' },
        contentType,
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ pointer: '/file', rule: 'type' }),
        expect.objectContaining({ pointer: '', rule: 'unknownField' }),
      ]),
    );
  });
});

describe('validateResponse', () => {
  const domain = {
    object: 'domain',
    id: 'd91cd9bd-1176-453e-8fc1-35364d380206',
    name: 'example.com',
    status: 'not_started',
    created_at: '2026-01-15T10:00:00.000Z',
    region: 'us-east-1',
    records: [],
  };

  it('keeps response schemas open', () => {
    const get = op('GET /domains/{domain_id}');
    expect(
      validator.validateResponse(get, 200, { ...domain, extra: true }),
    ).toEqual([]);
  });

  it('reports a wrong value type in a response', () => {
    const get = op('GET /domains/{domain_id}');
    expect(
      validator.validateResponse(get, 200, { ...domain, status: 'nope' }),
    ).toEqual([
      expect.objectContaining({
        where: 'response',
        pointer: '/status',
        rule: 'enum',
      }),
    ]);
  });

  it('reports a missing required response field', () => {
    // Domain declares no required fields, so use a schema that does.
    const remove = op('DELETE /inboxes/{inbox_id}');
    const body = {
      object: 'inbox',
      id: 'b3e2b2b6-3f0e-4c8e-9ad3-2f43a1e2c7f1',
      deleted: true,
    };
    expect(validator.validateResponse(remove, 200, body)).toEqual([]);
    const { deleted, ...missing } = body;
    expect(validator.validateResponse(remove, 200, missing)).toEqual([
      expect.objectContaining({
        where: 'response',
        rule: 'required',
        message: expect.stringContaining('"deleted"'),
      }),
    ]);
  });

  it('gives no violations for a status without a schema', () => {
    const get = op('GET /domains/{domain_id}');
    expect(validator.validateResponse(get, 404, undefined)).toEqual([]);
    expect(validator.validateResponse(get, 204, '')).toEqual([]);
  });
});

describe('createValidator', () => {
  it('compiles the schemas of every operation in the spec', () => {
    const fresh = createValidator(spec);
    for (const operation of operations) {
      const content = operation.op.requestBody?.content ?? {};
      for (const contentType of Object.keys(content)) {
        expect(() =>
          fresh.validateRequest(operation, { body: {}, contentType }),
        ).not.toThrow();
      }
      for (const status of Object.keys(operation.op.responses ?? {})) {
        expect(() =>
          fresh.validateResponse(operation, Number(status), {}),
        ).not.toThrow();
      }
    }
  });
});

describe('validateResponse: Domain Connect links', () => {
  const connectLink = op('GET /domains/{domain_id}/connect-link');
  const answer = (links) => ({
    object: 'connect_link',
    supported: true,
    dns_provider: 'cloudflare',
    links,
  });
  const link = (purpose) => ({
    purpose,
    url: `https://domainconnect.cloudflare.test/${purpose}`,
  });

  it('accepts a mail link, with or without a tracking link', () => {
    expect(
      validator.validateResponse(connectLink, 200, answer([link('mail')])),
    ).toEqual([]);
    expect(
      validator.validateResponse(
        connectLink,
        200,
        answer([link('mail'), link('tracking')]),
      ),
    ).toEqual([]);
  });

  it.each([
    ['no links', []],
    ['only a tracking link', [link('tracking')]],
  ])('rejects a supported answer with %s', (_, links) => {
    expect(
      validator.validateResponse(connectLink, 200, answer(links)),
    ).not.toEqual([]);
  });
});
