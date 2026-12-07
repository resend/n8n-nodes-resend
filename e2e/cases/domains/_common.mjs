/**
 * Shared parts of the domain cases. Files starting with `_` are not cases.
 */
import { rl } from '../_helpers.mjs';

/** A Domain step running `operation` with `params`. */
export const domainStep = (name, operation, params = {}) => ({
  name,
  resource: 'domains',
  operation,
  params,
});

/** A Domain step on the domain `id` (a value or an expression). */
export const onDomain = (name, operation, id, params = {}) =>
  domainStep(name, operation, { domainId: rl(id), ...params });

/** The SPF (MX, TXT) and DKIM records of a sending domain, all `status`. */
export const sendingRecords = (status, returnPath = 'send') => [
  { record: 'SPF', name: returnPath, type: 'MX', status },
  { record: 'SPF', name: returnPath, type: 'TXT', status },
  { record: 'DKIM', name: 'resend._domainkey', type: 'TXT', status },
];

/** An email Send step from `me@<domain>` to `delivered@resend.dev`. */
export const sendFrom = (name, domain) => ({
  name,
  resource: 'email',
  operation: 'send',
  params: {
    from: `n8n e2e <me@${domain}>`,
    to: 'delivered@resend.dev',
    subject: name,
    html: '<p>x</p>',
  },
});

/**
 * The account's events about domain `name`, oldest first, as
 * `[type, status, created_at]` (`account.events` isn't in time order).
 */
export function domainEvents(account, name) {
  const domain = account.store.find('/domains', (d) => d.name === name);
  return account.events
    .filter((e) => e.type.startsWith('domain.') && e.data.id === domain?.id)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
    .map((e) => [e.type, e.data.status, e.created_at]);
}
