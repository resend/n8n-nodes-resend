/**
 * Shared parts of the event cases. Files starting with `_` are not cases.
 */
import { isDeepStrictEqual } from 'node:util';

/** An Event step running `operation` with `params`. */
export const eventStep = (name, operation, params = {}, step = {}) => ({
  name,
  resource: 'events',
  operation,
  params,
  ...step,
});

/** An Event > Send step; `params` names the event and the contact. */
export const sendEvent = (name, params, step = {}) =>
  eventStep(name, 'send', params, step);

/** Matches a value deeply equal to `value`, with no extra keys. */
export const exactly = (value) => (actual) => isDeepStrictEqual(actual, value);
