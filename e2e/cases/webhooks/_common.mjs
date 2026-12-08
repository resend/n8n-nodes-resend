/**
 * Shared parts of the webhook cases. Files starting with `_` are not cases.
 */
import { ref, rl } from '../_helpers.mjs';

/** Where the cases' webhooks point: never reached, the fake keeps to loopback. */
export const ENDPOINT = 'https://example.com/n8n-e2e/hook';

/** A Webhook step running `operation` with `params`. */
export const webhookStep = (name, operation, params = {}, step = {}) => ({
  name,
  resource: 'webhooks',
  operation,
  params,
  ...step,
});

/** The `webhookId` parameter naming the webhook step `step` created. */
export const webhookOf = (step) => rl(ref(step));
