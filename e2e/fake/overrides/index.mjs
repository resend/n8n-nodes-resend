import * as contacts from './contacts.mjs';

/**
 * The area modules. Each exports `overrides` (keyed by `METHOD /template` as
 * in the spec) and may export `seed(account, setup, helpers)`, which fills a
 * new account from its case's `setup` (see `Setup` in store.mjs).
 */
const AREAS = { contacts };

/** Merges the areas' overrides; two areas may not claim one operation. */
function mergeOverrides(areas) {
  const out = {};
  for (const [area, mod] of Object.entries(areas)) {
    for (const [key, override] of Object.entries(mod.overrides ?? {})) {
      if (key in out) {
        throw new Error(`Two areas override ${key} (the second is ${area})`);
      }
      out[key] = override;
    }
  }
  return out;
}

/** Per-operation overrides, keyed by `METHOD /template` as in the spec. */
export const overrides = mergeOverrides(AREAS);

/** The areas' setup seeders, run in order on every new account. */
export const seeds = Object.values(AREAS)
  .map((mod) => mod.seed)
  .filter(Boolean);
