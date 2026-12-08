/**
 * Shared parts of the automation cases. Files starting with `_` are not
 * cases.
 */
import { step } from '../_helpers.mjs';

/** A template id; Send Email steps send nothing in the fake. */
export const TEMPLATE = '7e000000-0000-4000-8000-000000000001';

/** A trigger step on `event`. */
export const trigger = (event, key = 'start') => ({
  key,
  type: 'trigger',
  config: { event_name: event },
});

/** A delay step of `duration` (natural language, as Resend takes it). */
export const delay = (duration, key = 'hold') => ({
  key,
  type: 'delay',
  config: { duration },
});

/** A Send Email step with `TEMPLATE`. */
export const sendEmail = (key) => ({
  key,
  type: 'send_email',
  config: { template: { id: TEMPLATE } },
});

/** A connection; without `type`, Resend takes it as `default`. */
export const link = (from, to, type) =>
  type ? { from, to, type } : { from, to };

/** Connections as Resend shows them: each with its type. */
export const typed = (connections) =>
  connections.map((c) => ({ type: 'default', ...c }));

/** The text the node's JSON fields take. */
export const json = (value) => JSON.stringify(value, null, 2);

/** An Automation step running `operation` with `params`. */
export const automationStep = (name, operation, params = {}, extra = {}) =>
  step(name, 'automations', operation, params, extra);

/** An Automation step on the automation `id` (a value or an expression). */
export const onAutomation = (name, operation, id, params = {}, extra = {}) =>
  automationStep(name, operation, { automationId: id, ...params }, extra);
