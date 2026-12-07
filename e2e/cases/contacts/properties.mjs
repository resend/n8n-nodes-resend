import { any, fromStep, ref, rl } from '../_helpers.mjs';

const stringId = rl(ref('Create string property'));
const numberId = rl(ref('Create number property'));
const STRING = fromStep('Create string property');
const NUMBER = fromStep('Create number property');

export default {
  name: 'contact properties: typed fallbacks, update, list, delete',
  steps: [
    {
      name: 'Create string property',
      resource: 'contactProperties',
      operation: 'create',
      params: {
        contactPropertyKey: 'str',
        contactPropertyType: 'string',
        contactPropertyFallbackValue: 'orig',
      },
    },
    {
      name: 'Create number property',
      resource: 'contactProperties',
      operation: 'create',
      params: {
        contactPropertyKey: 'num',
        contactPropertyType: 'number',
        contactPropertyFallbackValue: '5',
      },
    },
    {
      name: 'Get string property',
      resource: 'contactProperties',
      operation: 'get',
      params: { contactPropertyId: stringId },
    },
    {
      name: 'Get number property',
      resource: 'contactProperties',
      operation: 'get',
      params: { contactPropertyId: numberId },
    },
    {
      name: 'Update string property',
      resource: 'contactProperties',
      operation: 'update',
      params: {
        contactPropertyId: stringId,
        contactPropertyUpdateFields: { fallbackValue: 'changed' },
      },
    },
    {
      name: 'Get string after update',
      resource: 'contactProperties',
      operation: 'get',
      params: { contactPropertyId: stringId },
    },
    {
      name: 'Update number property',
      resource: 'contactProperties',
      operation: 'update',
      params: {
        contactPropertyId: numberId,
        contactPropertyUpdateFields: { fallbackValue: '42' },
      },
    },
    {
      name: 'Get number after update',
      resource: 'contactProperties',
      operation: 'get',
      params: { contactPropertyId: numberId },
    },
    {
      name: 'List all properties',
      resource: 'contactProperties',
      operation: 'list',
      params: { returnAll: true },
    },
    {
      name: 'List 1 property',
      resource: 'contactProperties',
      operation: 'list',
      params: { returnAll: false, limit: 1 },
    },
    {
      name: 'Create with bad number fallback',
      resource: 'contactProperties',
      operation: 'create',
      params: {
        contactPropertyKey: 'bad',
        contactPropertyType: 'number',
        contactPropertyFallbackValue: 'abc',
      },
    },
    {
      name: 'Create with invalid key',
      resource: 'contactProperties',
      operation: 'create',
      params: {
        contactPropertyKey: 'has spaces',
        contactPropertyType: 'string',
      },
    },
    {
      name: 'Get missing property',
      resource: 'contactProperties',
      operation: 'get',
      params: { contactPropertyId: rl('00000000-0000-0000-0000-000000000000') },
    },
    {
      name: 'Delete string property',
      resource: 'contactProperties',
      operation: 'delete',
      params: { contactPropertyId: stringId },
    },
    {
      name: 'Delete number property',
      resource: 'contactProperties',
      operation: 'delete',
      params: { contactPropertyId: numberId },
    },
    {
      name: 'Get deleted property',
      resource: 'contactProperties',
      operation: 'get',
      params: { contactPropertyId: stringId },
    },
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
