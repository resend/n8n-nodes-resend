import { absent, any, fromStep, ref } from '../_helpers.mjs';
import { domainStep, onDomain, sendingRecords } from './_common.mjs';

const NAME = 'lifecycle.example.com';
const id = ref('Create domain');
const CREATED = fromStep('Create domain');

/**
 * No return path was sent. The node passes `{}`, which n8n leaves off the
 * request, so there may be no body at all.
 */
const noReturnPath = (body) =>
  body === undefined ||
  (body !== null &&
    typeof body === 'object' &&
    !Object.hasOwn(body, 'custom_return_path'));

export default {
  name: 'domains: create, get, update, list, verify, forge, claim refusals, delete',
  steps: [
    domainStep('Create domain', 'create', {
      domainName: NAME,
      additionalOptions: {
        region: 'eu-west-1',
        tls: 'opportunistic',
        customReturnPath: 'bounce',
      },
    }),
    onDomain('Get domain', 'get', id),
    onDomain('Update domain', 'update', id, {
      domainUpdateOptions: {
        openTracking: true,
        clickTracking: true,
        tls: 'enforced',
        trackingSubdomain: 'links',
      },
    }),
    onDomain('Get updated domain', 'get', id),
    onDomain('Update both disabled', 'update', id, {
      domainUpdateOptions: { sending: 'disabled', receiving: 'disabled' },
    }),
    domainStep('List domains', 'list'),
    onDomain('Verify domain', 'verify', id),
    onDomain('Get verified domain', 'get', id),
    onDomain('Verify forge scope', 'verify', id, {
      additionalOptions: { scope: ['forge'] },
    }),
    // The account has this domain, so it can't claim it.
    domainStep('Claim domain', 'claim', { domainName: NAME }),
    onDomain('Get claim', 'getClaim', id),
    onDomain('Verify claim', 'verifyClaim', id),
    onDomain('Enable forge', 'enableForge', id),
    onDomain('Delete domain', 'delete', id),
    onDomain('Get deleted domain', 'get', id),
  ],
  expect: {
    steps: {
      'Create domain': {
        json: {
          id: any('string'),
          name: NAME,
          status: 'not_started',
          region: 'eu-west-1',
          // The custom return path names the SPF records.
          records: [
            {
              record: 'SPF',
              name: 'bounce',
              type: 'MX',
              value: 'feedback-smtp.eu-west-1.amazonses.com',
              status: 'not_started',
            },
            {
              record: 'SPF',
              name: 'bounce',
              type: 'TXT',
              status: 'not_started',
            },
            {
              record: 'DKIM',
              name: 'resend._domainkey',
              type: 'TXT',
              value: /^p=/,
              status: 'not_started',
            },
          ],
        },
      },
      'Get domain': {
        json: {
          object: 'domain',
          id: CREATED,
          name: NAME,
          status: 'not_started',
          tls: 'opportunistic',
        },
      },
      'Update domain': { json: { object: 'domain', id: CREATED } },
      'Get updated domain': {
        json: {
          id: CREATED,
          open_tracking: true,
          click_tracking: true,
          tls: 'enforced',
          tracking_subdomain: 'links',
          records: [
            ...sendingRecords('not_started', 'bounce'),
            {
              record: 'Tracking',
              name: 'links',
              type: 'CNAME',
              status: 'not_started',
            },
          ],
        },
      },
      'Update both disabled': {
        error: { message: /cannot both be disabled/ },
      },
      'List domains': {
        json: [
          { id: CREATED, name: NAME, status: 'not_started', records: absent },
          { name: 'example.com', status: 'verified' },
        ],
      },
      'Verify domain': { json: { object: 'domain', id: CREATED } },
      'Get verified domain': {
        json: {
          id: CREATED,
          status: 'pending',
          records: [
            ...sendingRecords('pending', 'bounce'),
            { record: 'Tracking', status: 'pending' },
          ],
        },
      },
      'Verify forge scope': {
        error: {
          statusCode: 422,
          message: /Forge Not Enabled/,
          description: /Forge is not enabled/,
        },
      },
      'Claim domain': {
        error: { statusCode: 422, description: /already/ },
      },
      'Get claim': {
        error: { statusCode: 404, description: /claim not found/ },
      },
      'Verify claim': {
        error: { statusCode: 404, description: /claim not found/ },
      },
      'Enable forge': {
        json: {
          object: 'domain',
          id: CREATED,
          records: [
            ...sendingRecords('pending', 'bounce'),
            { record: 'Tracking', status: 'pending' },
            {
              record: 'SPF',
              type: 'CNAME',
              value: 'send.forge.rmta.net',
              status: 'pending',
            },
          ],
        },
      },
      'Delete domain': {
        json: { object: 'domain', id: CREATED, deleted: true },
      },
      'Get deleted domain': {
        error: { statusCode: 404, description: /Domain not found/ },
      },
    },
    requests: [
      {
        step: 'Create domain',
        method: 'POST',
        path: '/domains',
        body: {
          name: NAME,
          region: 'eu-west-1',
          tls: 'opportunistic',
          custom_return_path: 'bounce',
        },
        count: 1,
      },
      {
        step: 'Update domain',
        method: 'PATCH',
        path: '/domains/{domain_id}',
        body: {
          open_tracking: true,
          click_tracking: true,
          tls: 'enforced',
          tracking_subdomain: 'links',
          capabilities: absent,
        },
        count: 1,
      },
      {
        step: 'Update both disabled',
        method: 'PATCH',
        path: '/domains/{domain_id}',
        count: 0,
      },
      {
        step: 'Verify domain',
        method: 'POST',
        path: '/domains/{domain_id}/verify',
        body: absent,
        count: 1,
      },
      {
        step: 'Verify forge scope',
        method: 'POST',
        path: '/domains/{domain_id}/verify',
        body: { scope: ['forge'] },
        count: 1,
      },
      {
        step: 'Claim domain',
        method: 'POST',
        path: '/domains/claim',
        body: { name: NAME },
        count: 1,
      },
      {
        step: 'Enable forge',
        method: 'POST',
        path: '/domains/{domain_id}/forge',
        body: noReturnPath,
        count: 1,
      },
      {
        step: 'Delete domain',
        method: 'DELETE',
        path: '/domains/{domain_id}',
        count: 1,
      },
    ],
  },
};
