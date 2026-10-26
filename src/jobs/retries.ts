export const MAX_DELIVERY_ATTEMPTS = 5;
const BASE_MS = 30_000;
const CAP_MS = 15 * 60_000;

export function backoffMs(attempts: number, now = Date.now()): number {
  const shift = Math.max(0, attempts - 1);
  const delay = Math.min(CAP_MS, BASE_MS * 2 ** shift);
  return now + delay;
}
