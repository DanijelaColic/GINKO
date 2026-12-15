/**
 * Best-effort in-memory rate limit for /api/questions (contact / FAQ form).
 */

type Bucket = { count: number; windowStart: number };

const WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_WINDOW = 8;

type GlobalStore = typeof globalThis & {
  __ginkoContactRateLimit?: Map<string, Bucket>;
};

function getStore(): Map<string, Bucket> {
  const g = globalThis as GlobalStore;
  if (!g.__ginkoContactRateLimit) g.__ginkoContactRateLimit = new Map();
  return g.__ginkoContactRateLimit;
}

export function checkContactAllowed(ip: string): {
  allowed: boolean;
  retryAfterSec: number;
} {
  const now = Date.now();
  const store = getStore();
  let bucket = store.get(ip);
  if (!bucket || now - bucket.windowStart >= WINDOW_MS) {
    bucket = { count: 0, windowStart: now };
    store.set(ip, bucket);
  }
  if (bucket.count >= MAX_PER_WINDOW) {
    const retryAfterSec = Math.max(
      1,
      Math.ceil((bucket.windowStart + WINDOW_MS - now) / 1000),
    );
    return { allowed: false, retryAfterSec };
  }
  bucket.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}
