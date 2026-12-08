import { HOUR_MS, MINUTE_MS, SECOND_MS } from './util.mjs';

/** The last time a JS Date holds; past it `toISOString()` throws. */
const LAST_DATE = '+275760-09-13T00:00:00.000Z';

/** Whether `ms` is a time a JS Date holds: finite and within ±8.64e15. */
const isTime = (ms) => !Number.isNaN(new Date(ms).getTime());

/**
 * A per-account clock that starts at a fixed time and only moves on demand.
 * It stays a time a JS Date holds: a move past one throws and leaves it.
 */
export function createClock(startIso = '2026-01-15T10:00:00.000Z') {
  let current = Date.parse(startIso);
  if (!isTime(current)) throw new Error(`Invalid clock start ${startIso}`);
  return {
    now: () => current,
    iso: () => new Date(current).toISOString(),
    advance(ms) {
      if (!Number.isFinite(ms) || ms < 0) {
        throw new Error(`Cannot advance the clock by ${ms}`);
      }
      const next = current + ms;
      if (!isTime(next)) {
        throw new Error(
          `Cannot advance the clock by ${ms} ms from ${new Date(current).toISOString()}: that is past ${LAST_DATE}, the last time a date holds`,
        );
      }
      current = next;
    },
    set(iso) {
      const next = Date.parse(iso);
      if (!isTime(next)) throw new Error(`Invalid clock time ${iso}`);
      current = next;
    },
  };
}

const UNITS = { ms: 1, s: SECOND_MS, m: MINUTE_MS, h: HOUR_MS };

/** Milliseconds from a number of ms or a string like `250ms`, `3s`, `2m`, `1h`. */
export function parseDuration(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return value;
  }
  const match =
    typeof value === 'string'
      ? /^(\d+(?:\.\d+)?)(ms|s|m|h)$/.exec(value.trim())
      : null;
  if (!match) {
    // JSON shows Infinity and NaN as null.
    const shown =
      typeof value === 'number' ? String(value) : JSON.stringify(value);
    throw new Error(
      `Invalid duration ${shown}: use milliseconds or a string like 250ms, 3s, 2m or 1h`,
    );
  }
  return Number(match[1]) * UNITS[match[2]];
}

/**
 * Moves `clock` as a clock step's `{ advance }` (a duration,
 * `parseDuration`) or `{ set }` (a time `Date.parse` reads) says, the way
 * `POST /__fake/clock` does, and the case validator before a case runs.
 * Throws, leaving the clock, for anything the clock control refuses.
 */
export function moveClock(clock, { advance, set } = {}) {
  if (advance !== undefined) clock.advance(parseDuration(advance));
  else if (typeof set === 'string') clock.set(set);
  else throw new Error('Send `advance` (duration) or `set` (ISO time)');
}
