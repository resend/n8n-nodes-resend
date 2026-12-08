import { absent } from '../_helpers.mjs';
import {
  AFTER,
  BROWSER,
  expectButtons,
  expectPage,
  expectWaiting,
  KNOWN_ISSUE,
  NO_ACTION,
  ONE_EMAIL,
  SEND_AND_WAIT,
  sentEmail,
  setUp,
  start,
} from './_common.mjs';

/** The time limit, in real time: n8n's own clock, not the fake's. */
const LIMIT_MS = 2000;

export default {
  name: 'send and wait: with a 2 s time limit and no response, the workflow resumes after 2 s with its input passed through',
  kind: 'server',
  knownIssue: KNOWN_ISSUE,
  async run(t) {
    // n8n looks for waiting executions that are due every 60 s; the e2e
    // preload shortens that, or this is a case error.
    const pollMs = t.waitPollMs();
    const { workflowId, path } = await setUp(t, {
      params: {
        options: {
          limitWaitTime: {
            values: {
              limitType: 'afterTimeInterval',
              // The node counts in minutes at the finest.
              resumeAmount: LIMIT_MS / 60000,
              resumeUnit: 'minutes',
            },
          },
        },
      },
    });
    const started = Date.now();
    await start(t, path, '?from=e2e');
    const { Approve } = expectButtons(t, await sentEmail(t), { Approve: true });
    await expectWaiting(t, workflowId);
    const execution = await t.waitForExecution(workflowId, {
      timeoutMs: LIMIT_MS + pollMs + 3000,
    });
    const waited = Date.now() - started;
    t.check(waited >= LIMIT_MS, true, `waited ${waited} ms: at least 2 s`);
    // With no response, n8n runs Send and Wait again disabled, which
    // passes its input (the Webhook's item) through: no response data,
    // and no second email.
    const passedThrough = [
      { query: { from: 'e2e' }, executionMode: 'production', data: absent },
    ];
    t.check(
      execution,
      {
        status: 'success',
        steps: {
          [SEND_AND_WAIT]: { items: passedThrough },
          [AFTER]: { items: passedThrough },
        },
      },
      'the execution after the time limit',
    );
    t.check(
      await t.executions(workflowId),
      [{ id: execution.id, status: 'success' }],
      'the executions',
    );
    // A click after the limit finds nothing to do.
    await expectPage(
      t,
      await t.open(Approve, { userAgent: BROWSER }),
      NO_ACTION,
      'the Approve link after the time limit',
    );
  },
  expect: { requests: [ONE_EMAIL] },
};
