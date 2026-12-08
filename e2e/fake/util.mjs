/**
 * Generic helpers the fake's modules share. The runner's case loader
 * (`e2e/runner/cases.mjs`) uses them too.
 */

export const SECOND_MS = 1000;
export const MINUTE_MS = 60 * SECOND_MS;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/** A plain object: not `null`, not an array. */
export const isObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A comma-separated (or repeated) query value as a list. */
export const listOf = (value) =>
  [value]
    .flat()
    .filter((v) => v !== undefined)
    .flatMap((v) => String(v).split(','))
    .map((v) => v.trim())
    .filter(Boolean);
