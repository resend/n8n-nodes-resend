/**
 * Helpers for writing cases. Files starting with `_` are not cases.
 */
import { isDeepStrictEqual } from 'node:util';

// `text` escaped to match as is in a RegExp.
export { escapeRegex } from '../fake/routes.mjs';
// CASE_CALL_STEP: the step name a server case's own calls (`t.call`) have
// in `expect.requests`.
export { absent, any, CASE_CALL_STEP, fromStep } from '../runner/expect.mjs';
// The OAuth2 client an `oAuth2` case's credentials were issued to.
export { E2E_OAUTH_CLIENT_ID } from '../runner/workflow.mjs';

/** Matches a value deeply equal to `value`, with no extra keys. */
export const exactly = (value) => (actual) => isDeepStrictEqual(actual, value);

/** A UUID nothing in a fake account has. */
export const MISSING_ID = '00000000-0000-4000-8000-000000000000';

/** A 1×1 PNG, base64. */
export const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/**
 * The ids three or more cases of a fake account share: where a case's
 * `setup` creates the thing, and its steps and expectations name it.
 */
// The "Readers" segment the broadcast cases send to.
export const READERS_SEGMENT = '5e900000-0000-4000-8000-000000000001';
// The contact Ada, in the cases that set up contacts for her.
export const ADA_CONTACT = 'c0000000-0000-4000-8000-00000000000a';
// When the fake clock starts: what a case's first created items are stamped.
export const CLOCK_START = '2026-01-15T10:00:00.000Z';

/**
 * A Resend step: `resource` and `operation` as the node has them, `params`
 * its parameters, and `extra` the step's other keys (`alwaysOutputData`,
 * `continueOnFail`, `retryOnFail`, `maxTries`, `waitBetweenTries`,
 * `keyPermission`, `version` and so on; see the guide). It builds the same
 * object as writing the step out in full.
 */
export const step = (name, resource, operation, params = {}, extra = {}) => ({
  name,
  resource,
  operation,
  params,
  ...extra,
});

/** A resource locator in `id` mode, the way the node's id fields take it. */
export const rl = (value) => ({ __rl: true, mode: 'id', value });

/**
 * An expression reading `path` from the first output item of the step
 * `stepName`. The name goes in as a JSON string, with `}}` escaped as `\}}`
 * (n8n ends an expression at the first unescaped `}}`, even inside a
 * string), so any step name works: `Bob's step` too. `path` is written as
 * it is.
 */
export const ref = (stepName, path = 'id') =>
  `={{ $(${JSON.stringify(stepName).replaceAll('}}', '\\}}')}).first().json.${path} }}`;

/**
 * An input item's `$binary` value holding `text` as a file in the binary
 * field `field` (default `data`).
 */
export const textFile = (
  text,
  { fileName = 'file.txt', mimeType = 'text/plain', field = 'data' } = {},
) => ({
  [field]: {
    data: Buffer.from(text, 'utf8').toString('base64'),
    mimeType,
    fileName,
  },
});

/**
 * Matches the one empty item a step with `alwaysOutputData` outputs when its
 * operation returns nothing: `json: [emptyItem]`.
 */
export const emptyItem = (item) =>
  typeof item === 'object' &&
  item !== null &&
  !Array.isArray(item) &&
  Object.keys(item).length === 0;
