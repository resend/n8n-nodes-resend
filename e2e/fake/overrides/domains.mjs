import { fakeError, notFound, validationError } from '../errors.mjs';
import { isObject } from '../util.mjs';
import { listReply, reply, unknownKey } from './contacts-store.mjs';
import {
  CAPABILITY_VALUES,
  checkClaim,
  checkName,
  checkSettings,
  claimView,
  connectLinkView,
  createdView,
  DEFAULT_SENDER_DOMAIN,
  DOMAINS,
  domainEventData,
  domainView,
  enableForge,
  findDomainByName,
  insertDomain,
  listItemView,
  newDomainError,
  REGIONS,
  settleDomains,
  startClaim,
  TLS_MODES,
  updateDomain,
  verifyDomain,
} from './domains-store.mjs';
import { settleContacts } from './settle.mjs';

/**
 * The domains area: create, list, get, update and delete; verify on the
 * fake clock; Forge; claims; and the `setup.domains` seed, which also
 * gives an account its verified `example.com` sender domain. The domain
 * model is in domains-store.mjs.
 */

// unverified: Resend's wordings for a missing domain and claim.
const domainMissing = () => notFound('Domain not found');
const claimMissing = () => notFound('Domain claim not found');

function domainAt(ctx) {
  const domain = ctx.store.collection(DOMAINS).get(ctx.params.domain_id);
  return domain ? { domain } : { error: domainMissing() };
}

/** The domain a path's `domain_id` names, with a claim, or a 404. */
function claimedAt(ctx) {
  const { domain, error } = domainAt(ctx);
  if (error) return { error };
  return domain.claim ? { domain } : { error: claimMissing() };
}

const handlers = {
  'POST /domains'(ctx) {
    const bad = newDomainError(ctx.store, ctx.body);
    if (bad) return bad;
    const domain = insertDomain(ctx.store, ctx.clock, ctx.body);
    ctx.emit('domain.created', domainEventData(domain));
    return reply(201, createdView(domain));
  },

  'GET /domains'(ctx) {
    const domains = [...ctx.store.collection(DOMAINS).values()];
    return listReply(ctx.query, domains, listItemView);
  },

  'GET /domains/{domain_id}'(ctx) {
    const { domain, error } = domainAt(ctx);
    return error ?? reply(200, domainView(domain));
  },

  'PATCH /domains/{domain_id}'(ctx) {
    const { domain, error } = domainAt(ctx);
    if (error) return error;
    const bad = updateDomain(domain, ctx.body ?? {}, ctx);
    return bad ?? reply(200, { object: 'domain', id: domain.id });
  },

  'DELETE /domains/{domain_id}'(ctx) {
    const { domain, error } = domainAt(ctx);
    if (error) return error;
    ctx.store.collection(DOMAINS).delete(domain.id);
    ctx.emit('domain.deleted', domainEventData(domain));
    return reply(200, { object: 'domain', id: domain.id, deleted: true });
  },

  'POST /domains/{domain_id}/verify'(ctx) {
    const { domain, error } = domainAt(ctx);
    if (error) return error;
    const forgeOnly = ctx.body?.scope?.includes('forge') ?? false;
    if (forgeOnly && !domain.forge) {
      // unverified: the status; Resend's verify docs name the error.
      return fakeError(
        422,
        'forge_not_enabled',
        'Forge is not enabled on this domain. Enable Forge before verifying with the forge scope.',
      );
    }
    verifyDomain(domain, ctx, { forgeOnly });
    return reply(200, { object: 'domain', id: domain.id });
  },

  'POST /domains/{domain_id}/forge'(ctx) {
    const { domain, error } = domainAt(ctx);
    if (error) return error;
    const bad = enableForge(domain, ctx.body?.custom_return_path, ctx);
    return bad ?? reply(200, domainView(domain));
  },

  /**
   * A claim of a name the account lacks makes a placeholder domain (and
   * `domain.created`); a pending claim of the same name comes back
   * unchanged with 200 (the spec); a failed or expired one is replaced.
   */
  'POST /domains/claim'(ctx) {
    const fields = ctx.body;
    const badName = checkName(fields.name);
    if (badName) return badName;
    let domain = findDomainByName(ctx.store, fields.name);
    const status = domain?.claim?.status;
    if (status === 'pending') return reply(200, claimView(domain));
    if (domain && status !== 'failed' && status !== 'expired') {
      // unverified: Resend's status and wording for a domain the account
      // has (the #219 workflow saw a 4xx).
      return validationError(
        `The domain ${domain.name} is already in this account, so it cannot be claimed.`,
      );
    }
    const bad = checkSettings(fields);
    if (bad) return bad;
    if (!domain) {
      domain = insertDomain(ctx.store, ctx.clock, fields);
      // unverified: that the placeholder announces itself like a create.
      ctx.emit('domain.created', domainEventData(domain));
    }
    startClaim(domain, ctx.clock);
    return reply(201, claimView(domain));
  },

  'GET /domains/{domain_id}/connect-link'(ctx) {
    const { domain, error } = domainAt(ctx);
    return error ?? reply(200, connectLinkView(domain));
  },

  'GET /domains/{domain_id}/claim'(ctx) {
    const { domain, error } = claimedAt(ctx);
    return error ?? reply(200, claimView(domain));
  },

  /** The claim stays `pending` while its check runs (Resend's docs). */
  'POST /domains/{domain_id}/claim/verify'(ctx) {
    const { domain, error } = claimedAt(ctx);
    if (error) return error;
    checkClaim(domain, ctx.clock.now());
    return reply(200, claimView(domain));
  },
};

/**
 * Every override first ends the checks and claims that are due, after
 * sending the broadcasts that are due (`settleContacts`), so a domain
 * changed or deleted now doesn't decide whether one sent earlier went out
 * (`settleBroadcasts` checks its sender as of its time).
 */
export const overrides = Object.fromEntries(
  Object.entries(handlers).map(([key, handler]) => [
    key,
    (ctx) => {
      settleContacts(ctx.account, ctx);
      settleDomains(ctx.account, ctx);
      return handler(ctx);
    },
  ]),
);

// ---------- setup ----------

/** The `setup` keys `seed` handles (see `Setup` in store.mjs). */
export const setupKeys = ['domains'];

const SEED_STATUSES = ['verified', 'not_started', 'pending', 'failed'];
const SEED_KEYS = [
  'id',
  'name',
  'status',
  'dnsOk',
  'dnsProvider',
  'region',
  'capabilities',
  'open_tracking',
  'click_tracking',
  'tls',
  'tracking_subdomain',
  'custom_return_path',
];

const oneOf = (field, values) => `${field} must be one of ${values.join(', ')}`;

function seedProblem(store, entry) {
  if (!isObject(entry)) return 'not an object';
  const unknown = unknownKey(entry, SEED_KEYS);
  if (unknown) return unknown;
  if (entry.id !== undefined) {
    if (typeof entry.id !== 'string' || entry.id === '') {
      return 'the id must be a non-empty string';
    }
    if (store.collection(DOMAINS).has(entry.id)) {
      return `the id ${entry.id} is used twice`;
    }
  }
  const bad = newDomainError(store, entry);
  if (bad) return bad.body.message;
  if (entry.status !== undefined && !SEED_STATUSES.includes(entry.status)) {
    return oneOf('status', SEED_STATUSES);
  }
  if (entry.dnsOk !== undefined && typeof entry.dnsOk !== 'boolean') {
    return 'dnsOk must be true or false';
  }
  if (
    entry.dnsProvider !== undefined &&
    (typeof entry.dnsProvider !== 'string' || entry.dnsProvider === '')
  ) {
    return 'dnsProvider must be a non-empty string';
  }
  if (entry.region !== undefined && !REGIONS.includes(entry.region)) {
    return oneOf('region', REGIONS);
  }
  if (entry.tls !== undefined && !TLS_MODES.includes(entry.tls)) {
    return oneOf('tls', TLS_MODES);
  }
  for (const field of ['open_tracking', 'click_tracking']) {
    if (entry[field] !== undefined && typeof entry[field] !== 'boolean') {
      return `${field} must be true or false`;
    }
  }
  const { capabilities } = entry;
  if (
    capabilities !== undefined &&
    (!isObject(capabilities) ||
      Object.entries(capabilities).some(
        ([key, value]) =>
          !['sending', 'receiving'].includes(key) ||
          !CAPABILITY_VALUES.includes(value),
      ))
  ) {
    return 'capabilities takes sending and receiving, each enabled or disabled';
  }
  return undefined;
}

/**
 * Seeds `setup.domains` (see `Setup` in store.mjs), or else the verified
 * `example.com` every account sends from by default. Throws, naming the
 * entry, when one breaks the rules the API enforces.
 */
export function seed(account, setup) {
  const list = setup.domains ?? [{ name: DEFAULT_SENDER_DOMAIN }];
  if (!Array.isArray(list)) throw new Error('setup.domains must be an array');
  list.forEach((entry, i) => {
    const problem = seedProblem(account.store, entry);
    if (problem) throw new Error(`setup.domains[${i}]: ${problem}`);
    insertDomain(account.store, account.clock, entry, {
      status: entry.status ?? 'verified',
      dnsOk: entry.dnsOk ?? true,
    });
  });
}
