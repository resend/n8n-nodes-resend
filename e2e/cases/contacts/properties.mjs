import { any, fromStep, ref, rl, step } from '../_helpers.mjs';

const stringId = rl(ref('Create string property'));
const numberId = rl(ref('Create number property'));
const STRING = fromStep('Create string property');
const NUMBER = fromStep('Create number property');

export default {
  name: 'contact properties: typed fallbacks, update, list, delete',
  steps: [
    step('Create string property', 'contactProperties', 'create', {
      contactPropertyKey: 'str',
      contactPropertyType: 'string',
      contactPropertyFallbackValue: 'orig',
    }),
    step('Create number property', 'contactProperties', 'create', {
      contactPropertyKey: 'num',
      contactPropertyType: 'number',
      contactPropertyFallbackValue: '5',
    }),
    step('Get string property', 'contactProperties', 'get', {
      contactPropertyId: stringId,
    }),
    step('Get number property', 'contactProperties', 'get', {
      contactPropertyId: numberId,
    }),
    step('Update string property', 'contactProperties', 'update', {
      contactPropertyId: stringId,
      contactPropertyUpdateFields: { fallbackValue: 'changed' },
    }),
    step('Get string after update', 'contactProperties', 'get', {
      contactPropertyId: stringId,
    }),
    step('Update number property', 'contactProperties', 'update', {
      contactPropertyId: numberId,
      contactPropertyUpdateFields: { fallbackValue: '42' },
    }),
    step('Get number after update', 'contactProperties', 'get', {
      contactPropertyId: numberId,
    }),
    step('List all properties', 'contactProperties', 'list', {
      returnAll: true,
    }),
    step('List 1 property', 'contactProperties', 'list', {
      returnAll: false,
      limit: 1,
    }),
    step('Create with bad number fallback', 'contactProperties', 'create', {
      contactPropertyKey: 'bad',
      contactPropertyType: 'number',
      contactPropertyFallbackValue: 'abc',
    }),
    step('Create with invalid key', 'contactProperties', 'create', {
      contactPropertyKey: 'has spaces',
      contactPropertyType: 'string',
    }),
    step('Get missing property', 'contactProperties', 'get', {
      contactPropertyId: rl('00000000-0000-0000-0000-000000000000'),
    }),
    step('Delete string property', 'contactProperties', 'delete', {
      contactPropertyId: stringId,
    }),
    step('Delete number property', 'contactProperties', 'delete', {
      contactPropertyId: numberId,
    }),
    step('Get deleted property', 'contactProperties', 'get', {
      contactPropertyId: stringId,
    }),
  ],
  expect: {
    steps: {
      'Create string property': {
        json: { id: any('string'), object: 'contact_property' },
      },
      'Create number property': { json: { id: any('string') } },
      'Get string property': {
        json: {
          id: STRING,
          key: 'str',
          type: 'string',
          fallback_value: 'orig',
        },
      },
      'Get number property': {
        json: { id: NUMBER, key: 'num', type: 'number', fallback_value: 5 },
      },
      'Update string property': { json: { id: STRING } },
      'Get string after update': { json: { fallback_value: 'changed' } },
      'Update number property': { json: { id: NUMBER } },
      'Get number after update': { json: { fallback_value: 42 } },
      'List all properties': {
        json: [
          { id: NUMBER, key: 'num' },
          { id: STRING, key: 'str' },
        ],
      },
      'List 1 property': { items: 1 },
      'Create with bad number fallback': {
        error: { message: /must be a number/i },
      },
      'Create with invalid key': { error: { statusCode: 422 } },
      'Get missing property': { error: { statusCode: 404 } },
      'Delete string property': { json: { deleted: true, id: STRING } },
      'Delete number property': { json: { deleted: true, id: NUMBER } },
      'Get deleted property': { error: { statusCode: 404 } },
    },
    requests: [
      {
        step: 'Create number property',
        method: 'POST',
        path: '/contact-properties',
        body: { key: 'num', type: 'number', fallback_value: 5 },
      },
      {
        step: 'Update number property',
        method: 'PATCH',
        path: '/contact-properties/{id}',
        body: { fallback_value: 42 },
      },
      {
        step: 'Create with bad number fallback',
        method: 'POST',
        path: '/contact-properties',
        count: 0,
      },
    ],
  },
};
