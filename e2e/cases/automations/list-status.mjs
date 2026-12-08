import { absent } from '../_helpers.mjs';
import { automationStep, trigger } from './_common.mjs';

const list = (name, status) =>
  automationStep(name, 'list', {
    returnAll: false,
    limit: 20,
    ...(status === undefined ? {} : { automationStatusFilter: status }),
  });

export default {
  name: 'automations: list by enabled, disabled or draining status',
  setup: {
    // A draining automation was stopped with Stop new runs in the
    // dashboard (Resend's list docs); the API can't make one.
    automations: [
      { name: 'on', status: 'enabled', steps: [trigger('user.created')] },
      { name: 'off', steps: [trigger('user.created')] },
      {
        name: 'winding down',
        status: 'draining',
        steps: [trigger('user.created')],
      },
    ],
  },
  steps: [
    list('List draining', 'draining'),
    list('List enabled', 'enabled'),
    list('List disabled', 'disabled'),
    list('List any'),
  ],
  expect: {
    steps: {
      'List draining': {
        json: [{ name: 'winding down', status: 'draining' }],
      },
      'List enabled': { json: [{ name: 'on', status: 'enabled' }] },
      'List disabled': { json: [{ name: 'off', status: 'disabled' }] },
      'List any': {
        json: [{ name: 'winding down' }, { name: 'off' }, { name: 'on' }],
      },
    },
    requests: [
      ...['draining', 'enabled', 'disabled'].map((status) => ({
        method: 'GET',
        path: '/automations',
        query: { status, limit: '20' },
        count: 1,
      })),
      {
        step: 'List any',
        method: 'GET',
        path: '/automations',
        query: { status: absent, limit: '20' },
        count: 1,
      },
    ],
  },
};
