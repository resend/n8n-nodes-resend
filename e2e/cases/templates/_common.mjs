/**
 * Shared parts of the template cases. Files starting with `_` are not cases.
 */
import { rl } from '../_helpers.mjs';

/** A sender on `example.com`, the domain a fake account has verified. */
export const FROM = 'n8n e2e <me@example.com>';

/** A Template step running `operation` with `params`. */
export const templateStep = (name, operation, params = {}) => ({
  name,
  resource: 'templates',
  operation,
  params,
});

/** A Template Get step on the template `id` (an id, alias or expression). */
export const getTemplate = (name, id) =>
  templateStep(name, 'get', { templateId: rl(id) });

/**
 * An email Send step to `delivered@resend.dev` with the template `id` and
 * `variables` (`{ KEY: value }`), without a from or subject of its own.
 */
export const sendWithTemplate = (name, id, variables = {}) => ({
  name,
  resource: 'email',
  operation: 'send',
  params: {
    to: 'delivered@resend.dev',
    useTemplate: true,
    emailTemplateId: rl(id),
    emailTemplateVariables: {
      variables: Object.entries(variables).map(([key, value]) => ({
        key: rl(key),
        value,
      })),
    },
  },
});

/** An email Retrieve step on the email `id` (a value or an expression). */
export const retrieveEmail = (name, id) => ({
  name,
  resource: 'email',
  operation: 'retrieve',
  params: { emailId: rl(id) },
});
