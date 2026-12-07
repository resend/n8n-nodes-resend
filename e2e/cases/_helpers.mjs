/**
 * Helpers for writing cases. Files starting with `_` are not cases.
 */
export { absent, any } from '../runner/expect.mjs';

/** A resource locator in `id` mode, the way the node's id fields take it. */
export const rl = (value) => ({ __rl: true, mode: 'id', value });

/** An expression reading `path` from the first output item of `step`. */
export const ref = (step, path = 'id') =>
  `={{ $('${step}').first().json.${path} }}`;
