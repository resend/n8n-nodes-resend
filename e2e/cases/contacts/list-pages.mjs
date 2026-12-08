import { step } from '../_helpers.mjs';

/** 250 seeded contacts, `c0` oldest and `c249` newest. */
const contacts = Array.from({ length: 250 }, (_, i) => ({
  email: `c${i}@example.com`,
}));

export default {
  name: 'contacts: Return All pages through 250 contacts; a limit asks once',
  setup: { contacts },
  steps: [
    step('List all', 'contacts', 'list', { returnAll: true }),
    step('List 5', 'contacts', 'list', { returnAll: false, limit: 5 }),
  ],
  expect: {
    steps: {
      'List all': { items: 250, json: { email: 'c249@example.com' } },
      'List 5': {
        json: [
          { email: 'c249@example.com' },
          { email: 'c248@example.com' },
          { email: 'c247@example.com' },
          { email: 'c246@example.com' },
          { email: 'c245@example.com' },
        ],
      },
    },
    requests: [
      { step: 'List all', method: 'GET', path: '/contacts', count: 3 },
      {
        step: 'List all',
        method: 'GET',
        path: '/contacts',
        query: { limit: '100' },
        count: 3,
      },
      { step: 'List 5', method: 'GET', path: '/contacts', count: 1 },
      {
        step: 'List 5',
        method: 'GET',
        path: '/contacts',
        query: { limit: '5' },
        count: 1,
      },
    ],
  },
};
