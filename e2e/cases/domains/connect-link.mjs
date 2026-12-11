import { exactly, MISSING_ID } from '../_helpers.mjs';
import { onDomain } from './_common.mjs';

const CLOUDFLARE = '6f1c2b3a-8d4e-4c5f-9a7b-0e1d2c3b4a59';
const UNDETECTED = 'b4d3c2a1-0f9e-4d8c-8b7a-6e5f4d3c2b1a';

export default {
  name: 'domains: Get Connect Link answers unsupported, mail, then mail and tracking links',
  setup: {
    domains: [
      { id: UNDETECTED, name: 'example.com' },
      { id: CLOUDFLARE, name: 'cf.example.com', dnsProvider: 'cloudflare' },
    ],
  },
  steps: [
    onDomain('Connect link unsupported', 'getConnectLink', UNDETECTED),
    onDomain('Connect link mail', 'getConnectLink', CLOUDFLARE),
    onDomain('Add tracking subdomain', 'update', CLOUDFLARE, {
      domainUpdateOptions: { trackingSubdomain: 'links' },
    }),
    onDomain('Connect link mail and tracking', 'getConnectLink', CLOUDFLARE),
    onDomain('Connect link missing domain', 'getConnectLink', MISSING_ID),
  ],
  expect: {
    steps: {
      'Connect link unsupported': {
        json: exactly({ object: 'connect_link', supported: false }),
      },
      'Connect link mail': {
        json: {
          object: 'connect_link',
          supported: true,
          dns_provider: 'cloudflare',
          links: [{ purpose: 'mail', url: /^https:\/\/.*cf\.example\.com/ }],
        },
      },
      'Connect link mail and tracking': {
        json: {
          supported: true,
          dns_provider: 'cloudflare',
          links: [
            { purpose: 'mail', url: /^https:\/\// },
            { purpose: 'tracking', url: /^https:\/\// },
          ],
        },
      },
      'Connect link missing domain': {
        error: { statusCode: 404, description: /Domain not found/ },
      },
    },
    requests: [
      {
        step: 'Connect link mail',
        method: 'GET',
        path: '/domains/{domain_id}/connect-link',
        count: 1,
      },
    ],
  },
};
