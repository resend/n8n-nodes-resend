import { rl } from '../_helpers.mjs';

const SEATS = 'b6d24b8e-af0b-4c3c-be0c-359bbd97381e';

export default {
  name: 'contact properties: a numeric fallback string goes out as a number',
  setup: { contactProperties: [{ id: SEATS, key: 'seats', type: 'number' }] },
  steps: [
    {
      name: 'Update seats',
      resource: 'contactProperties',
      operation: 'update',
      params: {
        contactPropertyId: rl(SEATS),
        contactPropertyUpdateFields: { fallbackValue: '5' },
      },
    },
    {
      name: 'Get seats',
      resource: 'contactProperties',
      operation: 'get',
      params: { contactPropertyId: rl(SEATS) },
    },
  ],
  expect: {
    steps: {
      'Update seats': { json: { id: SEATS } },
      'Get seats': {
        json: { key: 'seats', type: 'number', fallback_value: 5 },
      },
    },
    requests: [
      // The node looks the type up first, because the field is a string.
      {
        step: 'Update seats',
        method: 'GET',
        path: `/contact-properties/${SEATS}`,
        count: 1,
      },
      {
        step: 'Update seats',
        method: 'PATCH',
        path: `/contact-properties/${SEATS}`,
        body: { fallback_value: 5 },
        count: 1,
      },
    ],
  },
};
