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

/**
 * An error of Resend's OAuth endpoints (`/oauth/token`, `/oauth/revoke`),
 * shaped as OAuth 2.0 errors are (RFC 6749): `{ error, error_description }`.
 */
export function oauthError(status, error, description) {
  return {
    status,
    headers: {},
    body: { error, error_description: description },
  };
}
