import { absent } from '../_helpers.mjs';
import { onDomain } from './_common.mjs';

// A domain that sends and receives.
const ID = '8b4e1c7a-2f90-4d3b-a6e5-0c9d8f7b6a52';
const PATCH = `/domains/${ID}`;
const BOTH = { sending: 'enabled', receiving: 'enabled' };

export default {
  name: 'domains: an update that leaves receiving alone sends no receiving field',
  setup: {
    domains: [{ id: ID, name: 'inbound.example.com', capabilities: BOTH }],
  },
  steps: [
    onDomain('Update tracking', 'update', ID, {
      domainUpdateOptions: {
        openTracking: true,
        clickTracking: false,
        tls: 'enforced',
        trackingSubdomain: 'links',
      },
    }),
    onDomain('Get after tracking update', 'get', ID),
    onDomain('Disable sending', 'update', ID, {
      domainUpdateOptions: { sending: 'disabled' },
    }),
    onDomain('Get after sending update', 'get', ID),
    // Sending is off now, so receiving can't go off too.
    onDomain('Disable receiving too', 'update', ID, {
      domainUpdateOptions: { receiving: 'disabled' },
    }),
    onDomain('Get after refused update', 'get', ID),
  ],
  expect: {
    steps: {
      'Update tracking': { json: { object: 'domain', id: ID } },
      'Get after tracking update': {
        json: {
          open_tracking: true,
          click_tracking: false,
          tls: 'enforced',
          tracking_subdomain: 'links',
          capabilities: BOTH,
        },
      },
      'Disable sending': { json: { object: 'domain', id: ID } },
      'Get after sending update': {
        json: { capabilities: { sending: 'disabled', receiving: 'enabled' } },
      },
      'Disable receiving too': {
        error: { statusCode: 422, description: /capabilit/ },
      },
      'Get after refused update': {
        json: { capabilities: { sending: 'disabled', receiving: 'enabled' } },
      },
    },
    requests: [
      {
        step: 'Update tracking',
        method: 'PATCH',
        path: PATCH,
        body: {
          open_tracking: true,
          click_tracking: false,
          tls: 'enforced',
          tracking_subdomain: 'links',
          capabilities: absent,
        },
        count: 1,
      },
      {
        step: 'Disable sending',
        method: 'PATCH',
        path: PATCH,
        body: { capabilities: { sending: 'disabled', receiving: absent } },
        count: 1,
      },
      {
        step: 'Disable receiving too',
        method: 'PATCH',
        path: PATCH,
        body: { capabilities: { receiving: 'disabled', sending: absent } },
        count: 1,
      },
    ],
  },
};
