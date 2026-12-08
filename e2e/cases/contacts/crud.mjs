import { absent, any, fromStep, ref, rl, step } from '../_helpers.mjs';

const contactId = rl(ref('Create contact'));
const CREATED = fromStep('Create contact');
const ONE = 'one@example.com';
const TWO = 'two@example.com';

/** `{ properties: [...] }` as the node's Properties field takes it. */
const props = (...entries) => ({
  properties: entries.map(([key, type, value]) => ({ key, type, value })),
});

/** The contact path for an email, `@` encoded or not. */
const byEmail = (email) =>
  new RegExp(
    `^/contacts/${email.replace('@', '(@|%40)').replace('.', '\\.')}$`,
  );

/** A cleared property: gone, or there with a null value. */
const cleared = (p) => p === undefined || p === null || p.value == null;

export default {
  name: 'contacts: create, get and update by id or email, list, delete',
  steps: [
    step('Create company property', 'contactProperties', 'create', {
      contactPropertyKey: 'company',
      contactPropertyType: 'string',
    }),
    step('Create seats property', 'contactProperties', 'create', {
      contactPropertyKey: 'seats',
      contactPropertyType: 'number',
    }),
    step('Create contact', 'contacts', 'create', {
      email: ONE,
      contactCreateFields: {
        firstName: 'E2E',
        lastName: 'One',
        unsubscribed: false,
        properties: props(
          ['company', 'string', 'Acme'],
          ['seats', 'number', '3'],
        ),
      },
    }),
    step('Get by id', 'contacts', 'get', { contactIdentifier: contactId }),
    step('Get by email', 'contacts', 'get', { contactIdentifier: rl(ONE) }),
    step('Update by id', 'contacts', 'update', {
      updateBy: 'id',
      contactId,
      contactUpdateFields: {
        firstName: 'Renamed',
        properties: props(
          ['company', 'string', 'Globex'],
          ['seats', 'number', '7'],
        ),
      },
    }),
    step('Get after id update', 'contacts', 'get', {
      contactIdentifier: contactId,
    }),
    step('Update by email', 'contacts', 'update', {
      updateBy: 'email',
      contactEmail: ONE,
      contactUpdateFields: { lastName: 'ByEmail', unsubscribed: true },
    }),
    step('Get after email update', 'contacts', 'get', {
      contactIdentifier: contactId,
    }),
    step('Clear property', 'contacts', 'update', {
      updateBy: 'id',
      contactId,
      contactUpdateFields: { properties: props(['company', 'null', '']) },
    }),
    step('Get after clear', 'contacts', 'get', {
      contactIdentifier: contactId,
    }),
    step('Create second contact', 'contacts', 'create', { email: TWO }),
    step('List 1 contact', 'contacts', 'list', { returnAll: false, limit: 1 }),
    step('List 2 contacts', 'contacts', 'list', { returnAll: false, limit: 2 }),
    step('List contacts', 'contacts', 'list', { returnAll: false, limit: 100 }),
    step('Update with bad number', 'contacts', 'update', {
      updateBy: 'id',
      contactId,
      contactUpdateFields: {
        properties: props(['seats', 'number', 'many']),
      },
    }),
    step('Get missing contact', 'contacts', 'get', {
      contactIdentifier: rl('missing@example.com'),
    }),
    step('Delete second by email', 'contacts', 'delete', {
      contactIdentifier: rl(TWO),
    }),
    step('Delete contact by id', 'contacts', 'delete', {
      contactIdentifier: contactId,
    }),
    step('Get deleted contact', 'contacts', 'get', {
      contactIdentifier: contactId,
    }),
  ],
  expect: {
    steps: {
      'Create contact': { json: { id: any('string') } },
      'Get by id': {
        json: {
          id: CREATED,
          email: ONE,
          first_name: 'E2E',
          last_name: 'One',
          unsubscribed: false,
          properties: {
            company: { value: 'Acme' },
            seats: { value: 3 },
          },
        },
      },
      'Get by email': { json: { id: CREATED, email: ONE } },
      'Update by id': { json: { id: CREATED } },
      'Get after id update': {
        json: {
          first_name: 'Renamed',
          last_name: 'One',
          properties: {
            company: { value: 'Globex' },
            seats: { value: 7 },
          },
        },
      },
      'Update by email': { json: { id: CREATED } },
      'Get after email update': {
        json: {
          first_name: 'Renamed',
          last_name: 'ByEmail',
          unsubscribed: true,
        },
      },
      'Get after clear': {
        json: { properties: { company: cleared, seats: { value: 7 } } },
      },
      'Create second contact': { json: { id: any('string') } },
      'List 1 contact': { items: 1 },
      'List 2 contacts': { items: 2 },
      'List contacts': {
        json: [
          { id: fromStep('Create second contact'), email: TWO },
          { id: CREATED, email: ONE },
        ],
      },
      'Update with bad number': {
        error: { message: /must be a number/ },
      },
      'Get missing contact': {
        json: { id: absent },
        error: { statusCode: 404 },
      },
      'Delete second by email': {
        json: { deleted: true, contact: fromStep('Create second contact') },
      },
      'Delete contact by id': { json: { deleted: true, contact: CREATED } },
      'Get deleted contact': { error: { statusCode: 404 } },
    },
    requests: [
      {
        step: 'Create contact',
        method: 'POST',
        path: '/contacts',
        body: {
          email: ONE,
          first_name: 'E2E',
          last_name: 'One',
          unsubscribed: false,
          properties: { company: 'Acme', seats: 3 },
        },
      },
      { step: 'Get by email', method: 'GET', path: byEmail(ONE) },
      {
        step: 'Update by id',
        method: 'PATCH',
        path: '/contacts/{id}',
        body: {
          first_name: 'Renamed',
          properties: { company: 'Globex', seats: 7 },
        },
      },
      {
        step: 'Update by email',
        method: 'PATCH',
        path: byEmail(ONE),
        body: { last_name: 'ByEmail', unsubscribed: true },
      },
      {
        step: 'Clear property',
        method: 'PATCH',
        path: '/contacts/{id}',
        body: { properties: { company: null } },
      },
      // The node rejects "many" itself; nothing reaches Resend.
      {
        step: 'Update with bad number',
        method: 'PATCH',
        path: '/contacts/{id}',
        count: 0,
      },
      { step: 'Delete second by email', method: 'DELETE', path: byEmail(TWO) },
    ],
  },
};
