import { nextRunAt, settleAutomationRuns } from './automations-store.mjs';
import { nextBroadcastAt, settleBroadcasts } from './broadcasts-store.mjs';
import { nextImportAt, settleImports } from './contact-imports.mjs';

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
}
