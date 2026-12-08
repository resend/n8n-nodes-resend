/**
 * Shared parts of the transport cases: how the node copes with errors,
 * retries, slow or odd responses, paging and restricted keys. Files
 * starting with `_` are not cases.
 */

/** Resend's error body, exactly `{ statusCode, name, message }`. */
export const resendError = (statusCode, name, message) => ({
  statusCode,
  name,
  message,
});

/** Resend's errors page: the 422 for a body missing required fields. */
export const MISSING_FIELD = resendError(
  422,
  'missing_required_field',
  'The request body is missing one or more required fields.',
);

/**
 * The requests a step sends for one 401: n8n sends a request once more
 * after a 401, re-authenticating the credential first
 * (httpRequestWithAuthentication in n8n-core). A fault that should answer
 * both needs `times: REQUESTS_PER_401`.
 */
export const REQUESTS_PER_401 = 2;

/** A Topics → List step with Return All; `step` adds step fields. */
export const listTopics = (name, step = {}) => ({
  name,
  resource: 'topics',
  operation: 'list',
  params: { returnAll: true },
  ...step,
});

/** A Topics → Create step for `topicName`; `step` adds step fields. */
export const createTopic = (name, topicName, step = {}) => ({
  name,
  resource: 'topics',
  operation: 'create',
  params: { topicName, topicDefaultSubscription: 'opt_in' },
  ...step,
});

/**
 * Matches error text a person can read: words, and none of what a broken
 * error shows instead. That is a value from a missing field (`undefined`,
 * `null`, `NaN`), an object turned into text (`[object Object]`), or
 * markup, such as an HTML page shown as is, raw or escaped as the node
 * escapes it (`&lt;html&gt;`). Only for errors whose text has no reason to
 * hold such words.
 */
export const readable = (text) =>
  typeof text === 'string' &&
  /[a-z]{3}/i.test(text) &&
  !/\b(?:undefined|null|NaN)\b/i.test(text) &&
  !/\[object \w+\]/.test(text) &&
  !/(?:<|&lt;)[/!]?[a-z]/i.test(text);
