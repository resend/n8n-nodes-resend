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
