// Tiny in-memory cache for the product list.
//
// Why: if 5000 users open the shop together, they should not all hit the
// database for the same product list. First request fills the cache, the
// rest are served from memory for 60s. Any product create/edit/delete
// clears it immediately, so shoppers never see stale prices for long.
// Production multi-instance note: swap this Map for Redis/CDN cache.

const TTL_MS = 60_000;
const entries = new Map<string, { value: unknown; expiresAt: number }>();

export function cacheGet<T>(key: string): T | null {
  const entry = entries.get(key);
  if (!entry || entry.expiresAt <= Date.now()) {
    entries.delete(key);
    return null;
  }
  return entry.value as T;
}

export function cacheSet(key: string, value: unknown) {
  entries.set(key, { value, expiresAt: Date.now() + TTL_MS });
}

export function cacheClear() {
  entries.clear();
}
