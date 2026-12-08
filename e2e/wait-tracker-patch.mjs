import { readFileSync } from 'node:fs';
// The default export, read as the patch installs: a Node without
// registerHooks (before 22.15) can still import this file, as the runner
// does for N8N_MAIN.
import nodeModule from 'node:module';

/**
 * An e2e-only change to n8n, which the preload makes in n8n's own process
 * (not its task runner): n8n's WaitTracker looks for waiting executions to
 * resume every 60 s, hard-coded, so a 2 s Send and Wait time limit could
 * take a minute to end. A module hook rewrites that one interval in n8n's
 * `dist/wait-tracker.js` to `WAIT_POLL_MS` as n8n loads the file. The poll
 * does the same work as before (it schedules the executions due within
 * 70 s and resumes parents of finished sub-executions), only more often;
 * every other timer in n8n stays as it is.
 *
 * It patches n8n 2.50.8 only, and only when `startTracking` reads exactly
 * as it does there. Anything else is left alone and reported as not
 * patched, and a server case that needs short waits errors
 * (`t.waitPollMs()`).
 */

/**
 * The script of n8n's own process (`process.argv[1]`), its bin as `n8n
 * start` runs it: where the preload patches, and what the runner counts
 * as n8n (`preloadCoverage`). The task runner and worker threads differ.
 */
export const N8N_MAIN = /[\\/]n8n[\\/]bin[\\/]n8n$/;

/** The n8n `START_TRACKING` was copied from. */
export const PATCHED_N8N_VERSION = '2.50.8';
/** How often the patched WaitTracker polls, in ms. */
export const WAIT_POLL_MS = 500;

/** `WaitTracker.prototype.startTracking` in n8n 2.50.8's dist file. */
const START_TRACKING = [
  '    startTracking() {',
  '        this.mainTimer = setInterval(() => {',
  '            void this.getWaitingExecutions();',
  '            void this.resumeParentsOfFinishedSubExecutions();',
  '        }, 60000);',
  '        void this.getWaitingExecutions();',
  '        void this.resumeParentsOfFinishedSubExecutions();',
  "        this.logger.debug('Started tracking waiting executions');",
  '    }',
].join('\n');
const PATCHED = START_TRACKING.replace(
  '        }, 60000);',
  `        }, ${WAIT_POLL_MS});`,
);

/** How the URL of n8n's WaitTracker module ends. */
const WAIT_TRACKER_URL = /\/node_modules\/n8n\/dist\/wait-tracker\.js$/;

/**
 * n8n's `dist/wait-tracker.js` (`source`) with the WaitTracker polling
 * every `WAIT_POLL_MS`: `{ applied: true, pollMs, source }`. For any n8n
 * but 2.50.8 (`version`), or a `startTracking` that isn't there exactly
 * once as in 2.50.8, it changes nothing: `{ applied: false, reason }`.
 */
export function patchWaitTracker(source, version) {
  if (version !== PATCHED_N8N_VERSION) {
    return {
      applied: false,
      reason: `n8n is ${version === undefined ? 'of an unknown version' : version}, and the e2e patch (e2e/wait-tracker-patch.mjs) is for n8n ${PATCHED_N8N_VERSION} only`,
    };
  }
  const found = source.split(START_TRACKING).length - 1;
  if (found !== 1) {
    return {
      applied: false,
      reason: `n8n's dist/wait-tracker.js has ${found === 0 ? 'no' : found} startTracking() polling every 60 s as n8n ${PATCHED_N8N_VERSION} has it, so the e2e patch can't apply`,
    };
  }
  return {
    applied: true,
    pollMs: WAIT_POLL_MS,
    source: source.replace(START_TRACKING, () => PATCHED),
  };
}

/** The `version` of the n8n package `url` (a file in its dist) is in. */
function versionAt(url) {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', url), 'utf8'))
      .version;
  } catch {
    return undefined;
  }
}

const asText = (source) =>
  typeof source === 'string' ? source : Buffer.from(source).toString('utf8');

/**
 * Hooks module loading so that n8n's `dist/wait-tracker.js` is patched
 * (`patchWaitTracker`) as it loads. `report(outcome)` hears what happened:
 * `{ applied: true, pollMs }` or `{ applied: false, reason }`. A failure
 * of the hook itself leaves the file as it is and is reported the same way,
 * and so is a Node without `module.registerHooks()`, at once.
 */
export function installWaitTrackerPatch(report) {
  if (typeof nodeModule.registerHooks !== 'function') {
    report({
      applied: false,
      reason: `Node ${process.version} has no module.registerHooks(), which the e2e patch needs`,
    });
    return;
  }
  nodeModule.registerHooks({
    load(url, context, nextLoad) {
      const result = nextLoad(url, context);
      if (!WAIT_TRACKER_URL.test(url)) return result;
      let outcome;
      try {
        outcome =
          result.source == null
            ? {
                applied: false,
                reason: 'Node gave the e2e preload no source to patch',
              }
            : patchWaitTracker(asText(result.source), versionAt(url));
      } catch (error) {
        outcome = {
          applied: false,
          reason: `the e2e patch failed: ${error?.message ?? error}`,
        };
      }
      const { source, ...said } = outcome;
      report(said);
      return outcome.applied ? { ...result, source } : result;
    },
  });
}
