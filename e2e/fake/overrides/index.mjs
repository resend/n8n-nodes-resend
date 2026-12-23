import { ENGINE_SETUP_KEYS } from '../store.mjs';
import * as automations from './automations.mjs';
import * as broadcasts from './broadcasts.mjs';
import * as contacts from './contacts.mjs';
import * as domains from './domains.mjs';
import * as emails from './emails.mjs';
import * as events from './events.mjs';
import * as inboxDrafts from './inbox-drafts.mjs';
import * as inboxThreads from './inbox-threads.mjs';
import * as inboxes from './inboxes.mjs';
import * as logs from './logs.mjs';
import * as oauth from './oauth.mjs';
import * as receiving from './receiving.mjs';
import * as securityChecks from './security-checks.mjs';
import * as templates from './templates.mjs';
import * as usage from './usage.mjs';
import * as webhooks from './webhooks.mjs';

/**
 * The area modules. Each exports `overrides` (keyed by `METHOD /template` as
 * in the spec) and may export `seed(account, setup, { newId, spec })`,
 * which fills a new account from its case's `setup`, with `setupKeys`, the
 * `setup` keys that seed handles (see `Setup` in store.mjs). Seeds run in
 * this order: broadcasts name the segments and topics contacts seeds, and
 * inbox threads make their inboxes on the domains domains seeds.
 */
const AREAS = {
  contacts,
  domains,
  emails,
  receiving,
  logs,
  usage,
  templates,
  broadcasts,
  events,
  automations,
  webhooks,
  inboxes,
  inboxThreads,
  inboxDrafts,
  oauth,
  securityChecks,
};

/**
 * The areas' overrides, seeders and setup keys, merged. Two areas may not
 * claim one operation or one setup key, and a seeding area must declare
 * its keys.
 */
export function combineAreas(areas) {
  const overrides = {};
  const seeds = [];
  const keyOwners = new Map(ENGINE_SETUP_KEYS.map((key) => [key, 'engine']));
  for (const [area, mod] of Object.entries(areas)) {
    for (const [key, override] of Object.entries(mod.overrides ?? {})) {
      if (key in overrides) {
        throw new Error(`Two areas override ${key} (the second is ${area})`);
      }
      overrides[key] = override;
    }
    if (!mod.seed) continue;
    if (!Array.isArray(mod.setupKeys) || mod.setupKeys.length === 0) {
      throw new Error(`The ${area} area seeds but declares no setupKeys`);
    }
    for (const key of mod.setupKeys) {
      if (keyOwners.has(key)) {
        throw new Error(
          `Setup key ${key} belongs to ${keyOwners.get(key)} and ${area}`,
        );
      }
      keyOwners.set(key, area);
    }
    seeds.push(mod.seed);
  }
  return { overrides, seeds, setupKeys: [...keyOwners.keys()] };
}

const combined = combineAreas(AREAS);

/** Per-operation overrides, keyed by `METHOD /template` as in the spec. */
export const overrides = combined.overrides;

/** The areas' setup seeders, run in order on every new account. */
export const seeds = combined.seeds;

/** Every key a case's `setup` may have: the engine's and the areas'. */
export const setupKeys = combined.setupKeys;
