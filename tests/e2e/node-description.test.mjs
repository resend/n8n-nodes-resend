import { describe, expect, it } from 'vitest';
import { listNodeOperations } from '../../e2e/runner/node-description.mjs';
import { Resend } from '../../nodes/Resend/Resend.node';

const description = new Resend().description;
const ops = (version, resource) =>
  listNodeOperations(description, version)
    .filter((o) => o.resource === resource)
    .map((o) => o.operation)
    .sort();

describe('listNodeOperations', () => {
  it('lists every account operation at version 2.1', () => {
    expect(ops(2.1, 'account')).toEqual([
      'disconnect',
      'getUsage',
      'listGrants',
      'revokeGrant',
    ]);
  });

  it('lists the account operations at version 1 too', () => {
    expect(ops(1, 'account')).toEqual([
      'disconnect',
      'getUsage',
      'listGrants',
      'revokeGrant',
    ]);
  });

  it('gives each operation its label and covers every resource', () => {
    const all = listNodeOperations(description, 2.1);
    expect(all).toContainEqual({
      resource: 'topics',
      operation: 'create',
      label: 'Create',
    });
    const resources = new Set(all.map((o) => o.resource));
    const declared = description.properties
      .find((p) => p.name === 'resource')
      .options.map((o) => o.value);
    expect([...resources].sort()).toEqual([...declared].sort());
  });

  it('honours @version and _cnd conditions', () => {
    const synthetic = {
      properties: [
        {
          name: 'resource',
          type: 'options',
          options: [{ name: 'Thing', value: 'thing' }],
        },
        {
          name: 'operation',
          type: 'options',
          displayOptions: { show: { resource: ['thing'], '@version': [1] } },
          options: [{ name: 'Old', value: 'old' }],
        },
        {
          name: 'operation',
          type: 'options',
          displayOptions: {
            show: { resource: ['thing'], '@version': [{ _cnd: { gt: 1 } }] },
          },
          options: [
            { name: 'New', value: 'new' },
            {
              name: 'Newest',
              value: 'newest',
              displayOptions: {
                show: { '@version': [{ _cnd: { gte: 2.1 } }] },
              },
            },
          ],
        },
        {
          name: 'operation',
          type: 'options',
          displayOptions: {
            show: { resource: ['thing'] },
            hide: { '@version': [{ _cnd: { lt: 2 } }] },
          },
          options: [{ name: 'Later', value: 'later' }],
        },
      ],
    };
    const at = (v) =>
      listNodeOperations(synthetic, v)
        .map((o) => o.operation)
        .sort();
    expect(at(1)).toEqual(['old']);
    expect(at(2)).toEqual(['later', 'new']);
    expect(at(2.1)).toEqual(['later', 'new', 'newest']);
  });
});
