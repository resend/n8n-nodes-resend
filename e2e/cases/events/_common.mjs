/**
 * Shared parts of the event cases. Files starting with `_` are not cases.
 */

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
