import assert from 'node:assert/strict';
import { absent, any } from '../_helpers.mjs';

export default {
  name: 'contacts: a bad item fails alone, with its own item index',
  steps: [
    {
      name: 'Create contacts',
      resource: 'contacts',
      operation: 'create',
      input: [
        { email: 'first@example.com' },
        { email: 'not-an-email' },
        { email: 'third@example.com' },
      ],
      params: { email: '={{ $json.email }}' },
    },
  ],
  expect: {
    steps: {
      'Create contacts': {
        items: 3,
        json: [
          { id: any('string'), error: absent },
          { id: absent, error: any('string'), statusCode: '422' },
          { id: any('string'), error: absent },
        ],
        error: { itemIndex: 1, statusCode: 422 },
      },
    },
    requests: [
      { step: 'Create contacts', method: 'POST', path: '/contacts', count: 3 },
      {
        step: 'Create contacts',
        method: 'POST',
        path: '/contacts',
        body: { email: 'not-an-email' },
        count: 1,
      },
    ],
    state(account) {
      const emails = [...account.store.collection('/contacts').values()].map(
        (c) => c.email,
      );
      assert.deepEqual(emails, ['first@example.com', 'third@example.com']);
    },
  },
};
