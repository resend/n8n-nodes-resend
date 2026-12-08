/**
 * Shared parts of the event cases. Files starting with `_` are not cases.
 */
import { step } from '../_helpers.mjs';

/** An Event step running `operation` with `params`. */
export const eventStep = (name, operation, params = {}, extra = {}) =>
  step(name, 'events', operation, params, extra);

/** An Event > Send step; `params` names the event and the contact. */
export const sendEvent = (name, params, extra = {}) =>
  eventStep(name, 'send', params, extra);
