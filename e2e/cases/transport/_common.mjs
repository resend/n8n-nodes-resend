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

/** Matches text a person can read: words, not `[object Object]`. */
export const readable = (text) =>
  typeof text === 'string' &&
  /[a-z]{3}/i.test(text) &&
  !text.includes('[object Object]');
