/**
 * Resend's error responses. The body is exactly
 * `{ statusCode, name, message }`.
 */
export function fakeError(status, name, message) {
  return { status, headers: {}, body: { statusCode: status, name, message } };
}

export const notFound = (message) => fakeError(404, 'not_found', message);

export const validationError = (message) =>
  fakeError(422, 'validation_error', message);
