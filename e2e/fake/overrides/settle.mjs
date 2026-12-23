import { holdingDeliveries, settleDeliveries } from '../webhooks.mjs';
import {
  nextRunAt,
  settleAutomationRuns,
  settleDraining,
} from './automations-store.mjs';
import { nextBroadcastAt, settleBroadcasts } from './broadcasts-store.mjs';
import { nextImportAt, settleImports } from './contact-imports.mjs';
import { settleDomains } from './domains-store.mjs';
import { settleEmails } from './outbox.mjs';

/**
 * Plays what happens to an account's contacts on its own clock, up to now
 * and in time order: imports ending (they create and change contacts),
 * queued and scheduled broadcasts going out and automation runs stepping
 * (they read contacts). Each happens as of its own time, so it sees every
 * import that ended by then and none that ended later, whichever request
 * comes first. At the same instant an import ends first.
 *
 * Every override that reads or changes contacts, broadcasts or runs calls
 * it first, so the order can't differ between areas: the contacts,
 * broadcasts, automations and events areas, the emails and domains areas
 * (before their own `settleEmails` and `settleDomains`) and `GET /usage`.
 * `ctx` needs `account` and `emit(type, data, { at })`, as an override's
 * has.
 */
export function settleContacts(account, ctx) {
  const now = account.clock.now();
  // unverified: the order of what happens at the same instant (imports,
  // then broadcasts, then runs).
  for (;;) {
    const at = Math.min(
      nextImportAt(account),
      nextBroadcastAt(account),
      nextRunAt(account),
    );
    if (!(at <= now)) break;
    settleImports(account, at);
    settleBroadcasts(account, ctx, at);
    settleAutomationRuns(account, ctx, at);
  }
  // An import still running shows as in progress from 10 s.
  settleImports(account, now);
  settleDraining(account);
}

/**
 * Settles everything the account's clock has passed, in every area:
 * contacts, imports, broadcasts and runs (`settleContacts`), scheduled
 * emails (`settleEmails`), domain checks (`settleDomains`) and webhook
 * retries (`settleDeliveries`). The events this emits reach webhooks in
 * time order across the areas. The fake calls it when its clock moves
 * (`POST /__fake/clock`, `fake.settle`), the runner before it checks a
 * case, and the webhooks area before every override. `ctx` needs
 * `account` and `emit(type, data, { at })`, as an override's has.
 */
export function settleAccount(account, ctx) {
  holdingDeliveries(account, () => {
    settleContacts(account, ctx);
    settleEmails(account, ctx);
    settleDomains(account, ctx);
    settleDeliveries(account);
  });
}
