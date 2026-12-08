import { absent, any, fromStep, MISSING_ID, ref } from '../_helpers.mjs';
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
const T0 = '2026-01-15T10:00:00.000Z';
const ONE_MINUTE_IN = '2026-01-15T10:01:00.000Z';

const AUTOMATION = fromStep('Create automation');
const automation = ref('Create automation');
/** The newest run (the second send's), and the other one. */
const RUN = fromStep('List runs');
const run = ref('List runs');
const OTHER = fromStep('List runs', 'id', { item: 1 });
const other = "={{ $('List runs').last().json.id }}";

/** An Event > Send step for the case's contact, by id, with `key`. */
const send = (name, key) =>
  sendEvent(name, {
    eventName: EVENT,
    identifyBy: 'contactId',
    contactId: ref('Create contact'),
    additionalOptions: { idempotencyKey: key },
  });

export default {
  name: 'automations: runs from events, list and filter runs, get, cancel twice, stop cancels the rest',
  steps: [
    eventStep('Create event', 'create', { eventName: EVENT }),
    {
      name: 'Create contact',
      resource: 'contacts',
      operation: 'create',
      params: { email: 'delivered+runs@resend.dev' },
    },
    automationStep('Create automation', 'create', {
      automationName: 'runs automation',
      automationSteps: json([trigger(EVENT), delay('1 day')]),
      automationConnections: json([link('start', 'hold')]),
      additionalOptions: { status: 'enabled' },
    }),
    send('Send event 1', 'run-1'),
    send('Send event 2', 'run-2'),
    // Runs settle on the fake clock: a minute in, each trigger is done and
    // each run waits in its day's delay.
    { name: 'Wait a minute', clock: { advance: '1m' } },
    onAutomation('List runs', 'listRuns', automation, { returnAll: true }),
    onAutomation('List runs limit 1', 'listRuns', automation, {
      returnAll: false,
      limit: 1,
    }),
    onAutomation('Get run', 'getRun', automation, { runId: run }),
    onAutomation('Cancel run', 'cancelRun', automation, { runId: run }),
    onAutomation('Cancel run again', 'cancelRun', automation, { runId: run }),
    onAutomation('Get cancelled run', 'getRun', automation, { runId: run }),
    onAutomation('List cancelled runs', 'listRuns', automation, {
      returnAll: false,
      limit: 20,
      automationRunStatus: ['cancelled'],
    }),
    onAutomation('List running or cancelled', 'listRuns', automation, {
      returnAll: false,
      limit: 20,
      automationRunStatus: ['running', 'cancelled'],
    }),
    onAutomation('Stop automation', 'stop', automation),
    onAutomation('Get stopped', 'get', automation),
    onAutomation('Get other run', 'getRun', automation, { runId: other }),
    onAutomation('Get unknown run', 'getRun', automation, {
      runId: MISSING_ID,
    }),
  ],
  expect: {
    steps: {
      'Create automation': { json: { id: any('string') } },
      'Send event 1': { json: { object: 'event', event: EVENT } },
      'Send event 2': { json: { object: 'event', event: EVENT } },
      'List runs': {
        json: [
          {
            id: any('string'),
            status: 'running',
            started_at: T0,
            completed_at: null,
            created_at: T0,
          },
          { id: any('string'), status: 'running', completed_at: null },
        ],
      },
      'List runs limit 1': { json: [{ id: RUN }] },
      'Get run': {
        json: {
          object: 'automation_run',
          id: RUN,
          status: 'running',
          steps: [
            {
              key: 'start',
              type: 'trigger',
              status: 'completed',
              started_at: T0,
              completed_at: '2026-01-15T10:00:01.000Z',
            },
            {
              key: 'hold',
              type: 'delay',
              status: 'running',
              started_at: '2026-01-15T10:00:01.000Z',
              completed_at: null,
            },
          ],
        },
      },
      'Cancel run': {
        json: { object: 'automation_run', id: RUN, status: 'cancelled' },
      },
      // Resend's docs (and the #219 run): cancelling a cancelled run
      // succeeds and changes nothing.
      'Cancel run again': {
        json: { object: 'automation_run', id: RUN, status: 'cancelled' },
      },
      'Get cancelled run': {
        json: {
          id: RUN,
          status: 'cancelled',
          completed_at: ONE_MINUTE_IN,
          steps: [
            { key: 'start', status: 'completed' },
            { key: 'hold', status: 'skipped' },
          ],
        },
      },
      'List cancelled runs': { json: [{ id: RUN, status: 'cancelled' }] },
      'List running or cancelled': {
        json: [
          { id: RUN, status: 'cancelled' },
          { id: OTHER, status: 'running' },
        ],
      },
      'Stop automation': {
        json: { object: 'automation', id: AUTOMATION, status: 'disabled' },
      },
      'Get stopped': { json: { id: AUTOMATION, status: 'disabled' } },
      // Stopping cancelled the run still in progress, there and then.
      'Get other run': {
        json: {
          id: OTHER,
          status: 'cancelled',
          completed_at: ONE_MINUTE_IN,
          steps: [
            { key: 'start', status: 'completed' },
            { key: 'hold', status: 'skipped' },
          ],
        },
      },
      'Get unknown run': {
        error: { statusCode: 404, description: /not found/i },
      },
    },
    requests: [
      ...['Send event 1', 'Send event 2'].map((step, i) => ({
        step,
        method: 'POST',
        path: '/events/send',
        body: {
          event: EVENT,
          contact_id: fromStep('Create contact'),
          email: absent,
          payload: absent,
        },
        headers: { 'Idempotency-Key': `run-${i + 1}` },
        count: 1,
      })),
      {
        step: 'List runs',
        method: 'GET',
        path: '/automations/{automation_id}/runs',
        query: { limit: '100', status: absent },
        count: 1,
      },
      {
        step: 'List runs limit 1',
        method: 'GET',
        path: '/automations/{automation_id}/runs',
        query: { limit: '1' },
        count: 1,
      },
      {
        step: 'List cancelled runs',
        method: 'GET',
        path: '/automations/{automation_id}/runs',
        query: { status: 'cancelled', limit: '20' },
        count: 1,
      },
      {
        step: 'List running or cancelled',
        method: 'GET',
        path: '/automations/{automation_id}/runs',
        query: { status: 'running,cancelled', limit: '20' },
        count: 1,
      },
      ...['Cancel run', 'Cancel run again'].map((step) => ({
        step,
        method: 'POST',
        path: '/automations/{automation_id}/runs/{run_id}/cancel',
        count: 1,
      })),
      {
        step: 'Stop automation',
        method: 'POST',
        path: '/automations/{automation_id}/stop',
        count: 1,
      },
    ],
  },
};
