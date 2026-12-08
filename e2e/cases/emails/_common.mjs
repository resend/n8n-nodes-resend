/**
 * Shared parts of the email cases. Files starting with `_` are not cases.
 */
import { step } from '../_helpers.mjs';

/** A sender on `example.com`, the domain a fake account has verified. */
export const FROM = 'n8n e2e <me@example.com>';

/**
 * An email Send step from `FROM` to `delivered@resend.dev`; `params` adds
 * or overrides node parameters, `step` adds step fields (such as `input`).
 */
export const send = (name, params = {}, extra = {}) =>
  step(
    name,
    'email',
    'send',
    { from: FROM, to: 'delivered@resend.dev', ...params },
    extra,
  );
