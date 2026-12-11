import { createHash, randomBytes } from 'node:crypto';
import { fakeError, validationError } from '../errors.mjs';
import { DAY_MS, MINUTE_MS } from '../util.mjs';
import { newId } from './contacts-store.mjs';

/**
 * Domains, shared by the domains area (domains.mjs) and every area that
 * sends email (`isVerifiedSender` in outbox.mjs reads them).
 *
 * `/domains` holds the account's domains by id, each stored with its API
 * fields (`object`, `id`, `name`, `status`, `created_at`, `region`,
 * `open_tracking`, `click_tracking`, `tls`, `tracking_subdomain` when set,
 * `capabilities`, `records`) and what only the fake knows:
 * - `custom_return_path`: the name of the SPF records;
 * - `dnsOk`: whether the domain's DNS has the records Resend asks for,
 *   which decides how every check of the domain (and its claim) ends;
 * - `dnsProvider`: the Domain Connect provider detected for the domain,
 *   else null;
 * - `forge`: `{ label }` once Forge is enabled, else null;
 * - `claim`: the claim that made the domain a placeholder, else null;
 * - on each record, its `kind` (`spf-mx`, `spf-txt`, `dkim`, `receiving`,
 *   `tracking` or `forge`) and, while a check of it runs, `verifyAt` (ms).
 *
 * A domain's `status` follows its records (`statusOf`). Verify starts a
 * check that ends `CHECK_MS` later; `settleDomains` ends the checks and
 * claims the account clock has passed.
 */

export const DOMAINS = '/domains';
/** The domain every account has, verified, unless its setup lists domains. */
export const DEFAULT_SENDER_DOMAIN = 'example.com';
export const REGIONS = [
  'us-east-1',
  'eu-west-1',
  'sa-east-1',
  'ap-northeast-1',
];
export const TLS_MODES = ['opportunistic', 'enforced'];
export const CAPABILITY_VALUES = ['enabled', 'disabled'];

/** How long a check of a domain's records (or of a claim) takes. */
// unverified: Resend checks asynchronously; a minute is the fake's choice.
const CHECK_MS = MINUTE_MS;
/** How long a claim stays open (Resend's example expires 7 days on). */
// unverified: the window; the docs show it, they don't state it.
const CLAIM_MS = 7 * DAY_MS;

// ---------- records ----------

const TTL = 'Auto';
const SPF_VALUE = '"v=spf1 include:amazonses.com ~all"';
// unverified: the tracking target for any subdomain (Resend's docs show
// this one for `links`).
const TRACKING_TARGET = 'links1.resend-dns.com';
const FORGE_TARGET = 'send.forge.rmta.net';
/** The SPF and DKIM records: the ones sending needs. */
const SENDING_KINDS = new Set(['spf-mx', 'spf-txt', 'dkim']);

/** A fake DKIM public key, the same for the same domain name. */
function dkimKey(name) {
  const digest = createHash('sha256')
    .update(name.toLowerCase())
    .digest('base64');
  return `p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQ${digest}`;
}

/** The records a domain's settings call for, without statuses. */
function wantedRecords(domain) {
  const { region, capabilities, custom_return_path: returnPath } = domain;
  const out = [];
  if (capabilities.sending === 'enabled') {
    out.push(
      {
        kind: 'spf-mx',
        record: 'SPF',
        name: returnPath,
        type: 'MX',
        value: `feedback-smtp.${region}.amazonses.com`,
        priority: 10,
      },
      {
        kind: 'spf-txt',
        record: 'SPF',
        name: returnPath,
        type: 'TXT',
        value: SPF_VALUE,
      },
      {
        kind: 'dkim',
        record: 'DKIM',
        name: 'resend._domainkey',
        type: 'TXT',
        value: dkimKey(domain.name),
      },
    );
  }
  if (capabilities.receiving === 'enabled') {
    // unverified: the MX's name (`@`, the domain itself) and priority;
    // Resend's receiving docs list this value among its forms.
    out.push({
      kind: 'receiving',
      record: 'Receiving',
      name: '@',
      type: 'MX',
      value: `inbound-smtp.${region}.amazonaws.com`,
      priority: 10,
    });
  }
  if (domain.tracking_subdomain) {
    out.push({
      kind: 'tracking',
      record: 'Tracking',
      name: domain.tracking_subdomain,
      type: 'CNAME',
      value: TRACKING_TARGET,
    });
  }
  if (domain.forge) {
    out.push({
      kind: 'forge',
      record: 'SPF',
      name: domain.forge.label,
      type: 'CNAME',
      value: FORGE_TARGET,
    });
  }
  return out;
}

/**
 * Adds, as `status`, the records the domain's settings call for that it
 * lacks. Records are never removed: Resend keeps a replaced tracking
 * subdomain's record listed.
 */
// unverified: that a capability turned off keeps its records too.
function addRecords(domain, status) {
  for (const wanted of wantedRecords(domain)) {
    const has = domain.records.some(
      (r) => r.kind === wanted.kind && r.name === wanted.name,
    );
    if (!has) domain.records.push({ ...wanted, ttl: TTL, status });
  }
}

// ---------- statuses and checks ----------

/**
 * A domain's status from its records': a status they all share is the
 * domain's; otherwise any failed one makes it `partially_failed`, any
 * verified one `partially_verified`, and else it is `pending`.
 */
// unverified: how Resend sums up the records (its Forge docs show a
// verified domain with a pending Forge record as `partially_verified`).
export function statusOf(records) {
  const seen = new Set(records.map((r) => r.status));
  if (seen.size === 0) return 'not_started';
  if (seen.size === 1) return [...seen][0];
  if (seen.has('failed')) return 'partially_failed';
  if (seen.has('verified')) return 'partially_verified';
  return 'pending';
}

/** The `data` of a `domain.*` event (the spec's `DomainEventData`). */
export function domainEventData(domain) {
  return {
    id: domain.id,
    name: domain.name,
    status: domain.status,
    created_at: domain.created_at,
    region: domain.region,
    records: domain.records.map((r) => ({
      ...recordView(r),
      // The webhook payload calls the receiving record `Receiving MX`.
      record: r.kind === 'receiving' ? 'Receiving MX' : r.record,
    })),
  };
}

/**
 * Brings `status` in line with the records; a change emits
 * `domain.updated` through `ctx.emit`, stamped `at` (ms) or now.
 */
// unverified: that `domain.updated` fires on every status change (Resend's
// verify docs say so) and on nothing else.
function refresh(domain, ctx, at) {
  const status = statusOf(domain.records);
  if (status === domain.status) return;
  domain.status = status;
  ctx.emit(
    'domain.updated',
    domainEventData(domain),
    at === undefined ? undefined : { at },
  );
}

const checkResult = (domain) => (domain.dnsOk ? 'verified' : 'failed');

/** A record's status at `now`, counting a check that has ended by then. */
const statusAt = (domain, record, now) =>
  record.verifyAt !== undefined && record.verifyAt <= now
    ? checkResult(domain)
    : record.status;

/**
 * Starts a check of the domain's records (only its Forge record with
 * `forgeOnly`), ending `CHECK_MS` after `now`. A checked record not yet
 * verified turns `pending`; a verified one stays verified meanwhile and
 * fails at the end if its DNS is gone (Resend's verify docs).
 */
function beginCheck(domain, now, forgeOnly) {
  for (const record of domain.records) {
    if (forgeOnly && record.kind !== 'forge') continue;
    record.verifyAt = now + CHECK_MS;
    if (record.status !== 'verified') record.status = 'pending';
  }
}

/** Verify: `beginCheck` now, emitting a status change. */
export function verifyDomain(domain, ctx, { forgeOnly = false } = {}) {
  beginCheck(domain, ctx.clock.now(), forgeOnly);
  refresh(domain, ctx);
}

/** Ends the domain's checks that are due, oldest first, each at its time. */
function settleChecks(domain, now, ctx) {
  const due = [...new Set(domain.records.map((r) => r.verifyAt))]
    .filter((at) => at !== undefined && at <= now)
    .sort((a, b) => a - b);
  for (const at of due) {
    for (const record of domain.records) {
      if (record.verifyAt !== at) continue;
      record.status = checkResult(domain);
      delete record.verifyAt;
    }
    refresh(domain, ctx, at);
  }
}

/** Ends a due claim check, or expires a claim before its check finishes. */
function settleClaim(domain, now) {
  const { claim } = domain;
  if (claim?.status !== 'pending') return;
  const expiresAt = Date.parse(claim.expires_at);
  if (claim.verifyAt === undefined || expiresAt <= claim.verifyAt) {
    if (expiresAt <= now) {
      delete claim.verifyAt;
      claim.status = 'expired';
    }
    return;
  }
  if (claim.verifyAt > now) return;
  delete claim.verifyAt;
  // unverified: Resend's ownership checks always pass here, and its
  // failure wording.
  if (domain.dnsOk) {
    claim.status = 'completed';
  } else {
    claim.status = 'failed';
    claim.failure_reason = `The TXT record for ${domain.name} was not found.`;
  }
}

/**
 * Ends the account's domain checks and claims that its clock has passed;
 * each status change emits `domain.updated` through `ctx.emit`, stamped
 * when its check ended, not now. Every domains override runs it first; an
 * area that reads `account.events` (webhooks) runs it before reading.
 * `isVerifiedSender` needn't: `canSendFrom` reads the records as of now.
 */
export function settleDomains(account, ctx) {
  const now = account.clock.now();
  for (const domain of account.store.collection(DOMAINS).values()) {
    settleChecks(domain, now, ctx);
    settleClaim(domain, now);
  }
}

/**
 * Whether email can go out from the domain at `now`: its sending is on
 * and its SPF and DKIM records are verified, counting checks ended by
 * then. A Forge, tracking or receiving record still to verify doesn't
 * stop it (Resend's Forge docs: sending goes on meanwhile).
 */
// unverified: that a domain with sending disabled can't send.
export function canSendFrom(domain, now) {
  if (domain.capabilities.sending !== 'enabled') return false;
  const records = domain.records.filter((r) => SENDING_KINDS.has(r.kind));
  return (
    records.length > 0 &&
    records.every((r) => statusAt(domain, r, now) === 'verified')
  );
}

/**
 * Whether `domain` can take an inbox as of `now` (Resend's Create Inbox
 * docs): its DKIM and SPF records verified, as sending needs them, and
 * unless the inbox forwards, receiving enabled with its MX record
 * verified or pending.
 */
export function canHostInbox(domain, now, { forwarding }) {
  if (!canSendFrom(domain, now)) return false;
  if (forwarding) return true;
  if (domain.capabilities.receiving !== 'enabled') return false;
  const mx = domain.records.find((r) => r.kind === 'receiving');
  return (
    mx !== undefined &&
    ['verified', 'pending'].includes(statusAt(domain, mx, now))
  );
}

// ---------- lookups and checks ----------

/** The account's domain called `name`, ignoring case. */
export function findDomainByName(store, name) {
  const wanted = String(name).toLowerCase();
  for (const domain of store.collection(DOMAINS).values()) {
    if (domain.name.toLowerCase() === wanted) return domain;
  }
  return undefined;
}

// unverified: Resend's rules for names and labels; these want letters,
// digits and inner hyphens.
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i;
const isLabels = (value) =>
  typeof value === 'string' && value.split('.').every((l) => LABEL.test(l));

/** 422 unless `name` is a domain name of two labels or more. */
export function checkName(name) {
  if (isLabels(name) && name.includes('.') && name.length <= 253) {
    return undefined;
  }
  return validationError(
    'Invalid `name` field. Use a domain name such as example.com.',
  );
}

// unverified: Resend's status (the plan's 422) and wording for a name the
// account has already.
const alreadyExists = (name) =>
  validationError(`The domain ${name} already exists.`);

const DEFAULT_CAPABILITIES = { sending: 'enabled', receiving: 'disabled' };

/** `capabilities` over `base`: a capability left out keeps its value. */
const capabilitiesOf = (capabilities, base = DEFAULT_CAPABILITIES) => ({
  sending: capabilities?.sending ?? base.sending,
  receiving: capabilities?.receiving ?? base.receiving,
});

const noCapability = (c) =>
  c.sending !== 'enabled' && c.receiving !== 'enabled';

const badLabel = (field) =>
  validationError(
    `Invalid \`${field}\` field. Use letters, digits and hyphens, such as links.`,
  );

/** 422 for the settings of a new domain (create, claim or setup). */
export function checkSettings(fields) {
  if (noCapability(capabilitiesOf(fields.capabilities))) {
    return validationError('At least one capability must be enabled.');
  }
  for (const field of ['custom_return_path', 'tracking_subdomain']) {
    if (fields[field] !== undefined && !isLabels(fields[field])) {
      return badLabel(field);
    }
  }
  return undefined;
}

/** 422 for a domain the account can't add: a bad or taken name, bad settings. */
export function newDomainError(store, fields) {
  const badName = checkName(fields.name);
  if (badName) return badName;
  if (findDomainByName(store, fields.name)) return alreadyExists(fields.name);
  return checkSettings(fields);
}

// ---------- changes ----------

/**
 * Stores a new domain from `fields` (a create or claim request's, or a
 * setup entry's, already checked) with every record `status`; `pending`
 * means a check runs. No event: the caller emits one if it should.
 */
export function insertDomain(
  store,
  clock,
  fields,
  { status = 'not_started', dnsOk = true } = {},
) {
  const domain = {
    object: 'domain',
    id: fields.id ?? newId(),
    name: fields.name,
    status,
    created_at: clock.iso(),
    region: fields.region ?? 'us-east-1',
    // unverified: tracking starts off unless asked for.
    open_tracking: fields.open_tracking ?? false,
    click_tracking: fields.click_tracking ?? false,
    tls: fields.tls ?? 'opportunistic',
    custom_return_path: fields.custom_return_path ?? 'send',
    capabilities: capabilitiesOf(fields.capabilities),
    records: [],
    dnsOk,
    dnsProvider: fields.dnsProvider ?? null,
    forge: null,
    claim: null,
  };
  if (fields.tracking_subdomain) {
    domain.tracking_subdomain = fields.tracking_subdomain;
  }
  addRecords(domain, status);
  if (status === 'pending') beginCheck(domain, clock.now(), false);
  domain.status = statusOf(domain.records);
  store.collection(DOMAINS).set(domain.id, domain);
  return domain;
}

const UPDATABLE = [
  'open_tracking',
  'click_tracking',
  'tls',
  'tracking_subdomain',
];

/**
 * Applies a `PATCH /domains/{id}` body: a capability it leaves out keeps
 * its value, and one must stay on (Resend's docs); the tracking subdomain
 * can change but not go; new records start `not_started`. Answers a 422,
 * or undefined once applied.
 */
export function updateDomain(domain, body, ctx) {
  const tracking = body.tracking_subdomain;
  if (tracking !== undefined && !tracking) {
    return validationError(
      'The `tracking_subdomain` can be changed but not removed.',
    );
  }
  if (tracking !== undefined && !isLabels(tracking)) {
    return badLabel('tracking_subdomain');
  }
  const capabilities = capabilitiesOf(body.capabilities, domain.capabilities);
  if (noCapability(capabilities)) {
    return validationError('At least one capability must remain enabled.');
  }
  for (const key of UPDATABLE) {
    if (body[key] !== undefined) domain[key] = body[key];
  }
  domain.capabilities = capabilities;
  addRecords(domain, 'not_started');
  refresh(domain, ctx);
  return undefined;
}

// unverified: the return path Resend picks when none is given (its
// retrieve example shows the Forge record on `mail`).
const FORGE_LABELS = ['mail', 'forge'];

/**
 * Enables Forge on its return path `label` (stored lowercased) or a free
 * one, adding its CNAME as `pending` (Resend's Forge docs). Forge is set
 * once: when it is on already, nothing changes. Answers an error response,
 * or undefined.
 */
// unverified: the status of these errors, which Resend's docs name.
export function enableForge(domain, label, ctx) {
  if (domain.forge) return undefined;
  if (domain.capabilities.sending !== 'enabled') {
    return fakeError(
      422,
      'forge_unavailable',
      'Forge is only available for domains that send email.',
    );
  }
  const used = new Set(domain.records.map((r) => r.name.toLowerCase()));
  const chosen =
    label === undefined
      ? FORGE_LABELS.find((l) => !used.has(l))
      : label.toLowerCase();
  if (chosen === undefined || used.has(chosen)) {
    return fakeError(
      422,
      'return_path_unavailable',
      `The return path ${chosen ?? FORGE_LABELS[0]} is already in use on ${domain.name}.`,
    );
  }
  domain.forge = { label: chosen };
  addRecords(domain, 'pending');
  refresh(domain, ctx);
  return undefined;
}

/** Starts a new claim on the placeholder `domain`, replacing an old one. */
export function startClaim(domain, clock) {
  domain.claim = {
    id: newId(),
    status: 'pending',
    // unverified: the token's form (Resend's example: 32 hex digits).
    token: `resend-domain-verification=${randomBytes(16).toString('hex')}`,
    failure_reason: null,
    created_at: clock.iso(),
    expires_at: new Date(clock.now() + CLAIM_MS).toISOString(),
  };
}

/** Starts the check of the domain's claim, unless one runs or it's over. */
// unverified: verifying a claim that isn't pending changes nothing.
export function checkClaim(domain, now) {
  const { claim } = domain;
  if (claim.status === 'pending' && claim.verifyAt === undefined) {
    claim.verifyAt = now + CHECK_MS;
  }
}

// ---------- views ----------

function recordView(record) {
  const out = {
    record: record.record,
    name: record.name,
    type: record.type,
    ttl: record.ttl,
    status: record.status,
    value: record.value,
  };
  if (record.priority !== undefined) out.priority = record.priority;
  return out;
}

/** A domain as `GET /domains` lists it: no records. */
export const listItemView = (domain) => ({
  id: domain.id,
  name: domain.name,
  status: domain.status,
  created_at: domain.created_at,
  region: domain.region,
  open_tracking: domain.open_tracking,
  click_tracking: domain.click_tracking,
  capabilities: { ...domain.capabilities },
});

/** A domain as create answers it (Resend's example has no `object`). */
export function createdView(domain) {
  const out = {
    ...listItemView(domain),
    records: domain.records.map(recordView),
  };
  if (domain.tracking_subdomain) {
    out.tracking_subdomain = domain.tracking_subdomain;
  }
  return out;
}

/** A domain as get and Enable Forge answer it. */
// unverified: that `tls` is in it (Resend's example doesn't show it; the
// #219 lifecycle workflow read it back after an update).
export const domainView = (domain) => ({
  object: 'domain',
  ...createdView(domain),
  tls: domain.tls,
});

/**
 * Domain Connect links: mail always, tracking once the domain has a
 * tracking subdomain (Resend links its active tracking domain).
 */
// unverified: the urls, which only have to be links to the provider.
export function connectLinkView(domain) {
  if (!domain.dnsProvider) return { object: 'connect_link', supported: false };
  const provider = domain.dnsProvider;
  // The provider is a free-form name ("Cloudflare", "GoDaddy LLC"), so fold
  // it into one hostname label before it goes in the url.
  const host =
    provider
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'provider';
  const link = (purpose) => ({
    purpose,
    url: `https://domainconnect.${host}.test/v2/domainTemplates/providers/resend.com/services/${purpose}/apply?domain=${encodeURIComponent(domain.name)}`,
  });
  const links = [link('mail')];
  if (domain.tracking_subdomain) links.push(link('tracking'));
  return {
    object: 'connect_link',
    supported: true,
    dns_provider: provider,
    links,
  };
}

export function claimView(domain) {
  const { claim } = domain;
  return {
    object: 'domain_claim',
    id: claim.id,
    name: domain.name,
    status: claim.status,
    domain_id: domain.id,
    region: domain.region,
    record: { type: 'TXT', name: domain.name, value: claim.token, ttl: TTL },
    blocked_reason: null,
    failure_reason: claim.failure_reason,
    created_at: claim.created_at,
    expires_at: claim.expires_at,
  };
}
