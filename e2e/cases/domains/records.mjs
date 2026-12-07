import { fromStep, ref } from '../_helpers.mjs';
import { domainStep, onDomain, sendingRecords } from './_common.mjs';

const NAME = 'records.example.com';
const RECORDS = [
  ...sendingRecords('not_started'),
  {
    record: 'Receiving',
    type: 'MX',
    value: 'inbound-smtp.us-east-1.amazonaws.com',
    priority: 10,
    status: 'not_started',
  },
  {
    record: 'Tracking',
    name: 'links',
    type: 'CNAME',
    status: 'not_started',
  },
];

export default {
  name: 'domains: receiving and a tracking subdomain add their DNS records',
  steps: [
    domainStep('Create domain', 'create', {
      domainName: NAME,
      additionalOptions: {
        trackingSubdomain: 'links',
        capabilities: { capabilitiesValues: { receiving: 'enabled' } },
      },
    }),
    onDomain('Get domain', 'get', ref('Create domain')),
  ],
  expect: {
    steps: {
      'Create domain': {
        json: {
          name: NAME,
          capabilities: { sending: 'enabled', receiving: 'enabled' },
          tracking_subdomain: 'links',
          records: RECORDS,
        },
      },
      'Get domain': {
        json: {
          id: fromStep('Create domain'),
          tracking_subdomain: 'links',
          records: RECORDS,
        },
      },
    },
    requests: [
      {
        step: 'Create domain',
        method: 'POST',
        path: '/domains',
        body: {
          name: NAME,
          tracking_subdomain: 'links',
          capabilities: { sending: 'enabled', receiving: 'enabled' },
        },
        count: 1,
      },
    ],
  },
};
