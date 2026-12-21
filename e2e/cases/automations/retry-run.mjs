import { MISSING_ID, ref, step } from '../_helpers.mjs';
import { eventStep, sendEvent } from '../events/_common.mjs';
import {
  automationStep,
  delay,
  json,
  link,
  onAutomation,
  trigger,
} from './_common.mjs';

const EVENT = 'user.created';
const automation = ref('Create automation');
const run = ref('List runs');

// The fake has no run limit and no internal errors, so it never has a run
// Resend would retry: this case checks the request and Resend's 422s.
export default {
  name: 'automations: retry run refuses a running run, a finished one and one in a stopped automation',
  steps: [
    eventStep('Create event', 'create', { eventName: EVENT }),
    step('Create contact', 'contacts', 'create', {
      email: 'delivered+retry@resend.dev',
    }),
    automationStep('Create automation', 'create', {
      automationName: 'retry automation',
      automationSteps: json([trigger(EVENT), delay('1 hour')]),
      automationConnections: json([link('start', 'hold')]),
      additionalOptions: { status: 'enabled' },
    }),
    sendEvent('Send event', {
      eventName: EVENT,
      identifyBy: 'contactId',
      contactId: ref('Create contact'),
    }),
    { name: 'Wait a minute', clock: { advance: '1m' } },
    onAutomation('List runs', 'listRuns', automation, { returnAll: true }),
    onAutomation('Retry running run', 'retryRun', automation, { runId: run }),
    { name: 'Wait two hours', clock: { advance: '2h' } },
    onAutomation('Retry completed run', 'retryRun', automation, {
      runId: run,
    }),
    onAutomation('Stop automation', 'stop', automation),
    onAutomation('Retry in stopped automation', 'retryRun', automation, {
      runId: run,
    }),
    onAutomation('Retry unknown run', 'retryRun', automation, {
      runId: MISSING_ID,
    }),
  ],
  expect: {
    steps: {
      'Retry running run': {
        error: { statusCode: 422, description: /already running/ },
      },
      'Retry completed run': {
        error: { statusCode: 422, description: /can't be retried/ },
      },
      'Retry in stopped automation': {
        error: { statusCode: 422, description: /Enable the automation/ },
      },
      'Retry unknown run': {
        error: { statusCode: 404, description: /not found/i },
      },
    },
    requests: [
      {
        step: 'Retry running run',
        method: 'POST',
        path: '/automations/{automation_id}/runs/{run_id}/retry',
        count: 1,
      },
    ],
  },
};
