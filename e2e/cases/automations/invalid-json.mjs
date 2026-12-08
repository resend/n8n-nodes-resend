import { MISSING_ID } from '../_helpers.mjs';
import { automationStep, json, onAutomation, trigger } from './_common.mjs';

export default {
  name: 'automations: invalid JSON in Steps or Connections is a node error naming the field; nothing is sent',
  steps: [
    automationStep('Create with bad steps', 'create', {
      automationName: 'bad steps',
      automationSteps: '[{ "key": "start", ',
      automationConnections: '[]',
    }),
    automationStep('Create with bad connections', 'create', {
      automationName: 'bad connections',
      automationSteps: json([trigger('user.created')]),
      automationConnections: "[{ from: 'start' }]",
    }),
    onAutomation('Update with bad steps', 'update', MISSING_ID, {
      automationUpdateFields: { steps: '{ nope', connections: '[]' },
    }),
  ],
  expect: {
    steps: {
      'Create with bad steps': {
        error: { message: 'Steps must be valid JSON' },
      },
      'Create with bad connections': {
        error: { message: 'Connections must be valid JSON' },
      },
      'Update with bad steps': {
        error: { message: 'Steps must be valid JSON' },
      },
    },
    requests: [
      { method: 'POST', path: '/automations', count: 0 },
      { method: 'PATCH', path: '/automations/{automation_id}', count: 0 },
    ],
  },
};
