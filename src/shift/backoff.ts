/**
 * Exponential backoff for rate-limit/quota conditions (docs/PLAN.md Milestone 10, item 3): used
 * both between a Tirion connection-lost retry within one attempt, and once before the no-Tirion
 * fallback takes over on a quota/usage-limit report, so the shift slows down rather than hammering
 * an already-rate-limited provider. Every delay is capped so a single backoff can never itself eat
 * an unreasonable slice of `SHIFT_HOURS`.
 */

export const DEFAULT_BACKOFF_BASE_MS = 2_000;
export const DEFAULT_BACKOFF_MAX_MS = 60_000;

/** The delay before retry number `attempt` (1-based): `base * 2^(attempt-1)`, capped at `maxMs`.
 * `attempt <= 0` returns 0 (no backoff before the first try). */
export function backoffDelayMs(
  attempt: number,
  baseMs: number = DEFAULT_BACKOFF_BASE_MS,
  maxMs: number = DEFAULT_BACKOFF_MAX_MS
): number {
  if (attempt <= 0) return 0;
  const delay = baseMs * 2 ** (attempt - 1);
  return Math.min(delay, maxMs);
}
