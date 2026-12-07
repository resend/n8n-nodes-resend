/**
 * Shared parts of the email cases. Files starting with `_` are not cases.
 */

/** A sender on `example.com`, the domain a fake account has verified. */
export const FROM = 'n8n e2e <me@example.com>';

/** A UUID nothing in a fake account has. */
export const MISSING_ID = '00000000-0000-4000-8000-000000000000';

/**
 * An email Send step from `FROM` to `delivered@resend.dev`; `params` adds
 * or overrides node parameters, `step` adds step fields (such as `input`).
 */
export const send = (name, params = {}, step = {}) => ({
  name,
  resource: 'email',
  operation: 'send',
  params: { from: FROM, to: 'delivered@resend.dev', ...params },
  ...step,
});
