/** A per-account clock that starts at a fixed time and only moves on demand. */
export function createClock(startIso = '2026-01-15T10:00:00.000Z') {
  let current = Date.parse(startIso);
  if (Number.isNaN(current)) throw new Error(`Invalid clock start ${startIso}`);
  return {
    now: () => current,
    iso: () => new Date(current).toISOString(),
    advance(ms) {
      if (!Number.isFinite(ms) || ms < 0) {
        throw new Error(`Cannot advance the clock by ${ms}`);
      }
      current += ms;
    },
    set(iso) {
      const next = Date.parse(iso);
      if (Number.isNaN(next)) throw new Error(`Invalid clock time ${iso}`);
      current = next;
    },
  };
}

const UNITS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 };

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
    throw new Error(
      `Invalid duration ${JSON.stringify(value)}: use milliseconds or a string like 250ms, 3s, 2m or 1h`,
    );
  }
  return Number(match[1]) * UNITS[match[2]];
}
