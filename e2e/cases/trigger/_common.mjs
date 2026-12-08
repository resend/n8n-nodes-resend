/**
 * Shared parts of the Resend Trigger cases (server cases: `run(t)` drives
 * n8n through a ServerTest, e2e/runner/server.mjs). Files starting with `_`
 * are not cases.
 */
import { randomUUID } from 'node:crypto';

export const TRIGGER = 'Resend Trigger';

/** A Svix signing secret: `whsec_` and the base64 of `text`. */
export const secretOf = (text) =>
  `whsec_${Buffer.from(text, 'utf8').toString('base64')}`;

/** A sender on `example.com`, the domain a fake account has verified. */
export const FROM = 'n8n e2e <me@example.com>';

/**
 * A workflow: a Resend Trigger of `typeVersion` with `parameters` and
 * `credentials` (`{ resendApi: { id, name } }`, as `t.credential()` gives
 * them), then a NoOp. `staticData` is what the Trigger kept from an earlier
 * activation (`webhookId`, `webhookSigningSecret`), as a saved workflow
 * has it.
 */
export function triggerWorkflow({
  typeVersion = 1.1,
  parameters,
  credentials = {},
  staticData,
}) {
  return {
    nodes: [
      {
        id: randomUUID(),
        name: TRIGGER,
        type: 'n8n-nodes-resend.resendTrigger',
        typeVersion,
        position: [0, 0],
        webhookId: randomUUID(),
        parameters,
        credentials,
      },
      {
        id: randomUUID(),
        name: 'NoOp',
        type: 'n8n-nodes-base.noOp',
        typeVersion: 1,
        position: [220, 0],
        parameters: {},
      },
    ],
    connections: {
      [TRIGGER]: { main: [[{ node: 'NoOp', type: 'main', index: 0 }]] },
    },
    ...(staticData ? { staticData: { [`node:${TRIGGER}`]: staticData } } : {}),
  };
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Fails unless `workflowId` has `count` executions, still after `graceMs`
 * (1 s): calls n8n refused or only acknowledged must not start one. Polls
 * every 100 ms.
 */
export async function expectExecutions(t, workflowId, count, graceMs = 1000) {
  const deadline = Date.now() + graceMs;
  for (;;) {
    const executions = await t.executions(workflowId);
    t.check(executions.length, count, 'the number of executions');
    if (Date.now() >= deadline) return;
    await pause(100);
  }
}

/**
 * POSTs a signed event to n8n at `path` (`post` is what `t.postSigned`
 * takes) and checks its answer: `status`, the node's `error` for a 401,
 * and, when `runs` (a 200 by default), that the workflow then ran for the
 * event. Resolves with that execution.
 */
export async function expectCall(
  t,
  workflowId,
  path,
  post,
  { status, error, runs = status === 200 },
) {
  const res = await t.postSigned(path, post);
  const text = await res.text();
  const what = `n8n's answer to ${post.type}${post.tamper ? ` with the ${post.tamper} tampered` : ''}`;
  t.check(res.status, status, `${what}: the status (${text.slice(0, 200)})`);
  if (error !== undefined) t.check(JSON.parse(text), { error }, what);
  if (!runs) return undefined;
  const execution = await t.waitForExecution(workflowId);
  const event = {
    type: post.type,
    created_at: t.account.clock.iso(),
    data: post.data ?? {},
  };
  t.check(
    execution,
    {
      status: 'success',
      steps: { [TRIGGER]: { items: [event] }, NoOp: { items: [event] } },
    },
    `the execution for ${post.type}`,
  );
  return execution;
}

/** No call to Resend's webhook API: a manual setup makes none. */
export const NO_WEBHOOK_CALLS = ['GET', 'POST', 'PATCH', 'DELETE'].map(
  (method) => ({ method, path: /^\/webhooks/, count: 0 }),
);

/** The signing secret credential's type, holding `secret`. */
export const signingCredential = (t, secret) =>
  t.credential('resendWebhookSigningSecretApi', {
    webhookSigningSecret: secret,
  });
