// Account/device-bound FairPlay data stays in this browser, separately from
// Account records so refreshing a token cannot overwrite the cache.
const CACHE_PREFIX = 'asspp-kbsync-v1';
const memory = new Map<string, string>();
const rejected = new Map<string, string>();

function key(dsid: number, deviceIdentifier: string): string {
  return `${CACHE_PREFIX}:${dsid}:${deviceIdentifier.toLowerCase()}`;
}

function valid(blob: unknown): blob is string {
  return typeof blob === 'string' && blob.length > 0 && blob.length <= 65536 &&
    blob.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(blob);
}

export function cachedKBSync(dsid: number, deviceIdentifier: string): string | undefined {
  const id = key(dsid, deviceIdentifier);
  const current = memory.get(id);
  if (current) return current;
  try {
    const stored = localStorage.getItem(id);
    if (valid(stored) && rejected.get(id) !== stored) {
      memory.set(id, stored);
      return stored;
    }
  } catch {
    // Private or unavailable storage falls back to the in-memory cache.
  }
}

export function storeKBSync(dsid: number, deviceIdentifier: string, blob: string): void {
  if (!valid(blob)) throw new Error('Invalid kbsync data');
  const id = key(dsid, deviceIdentifier);
  memory.set(id, blob);
  try {
    localStorage.setItem(id, blob);
  } catch {
    // A quota failure must not break a completed generation.
  }
}

export function invalidateKBSync(dsid: number, deviceIdentifier: string, blob: string): void {
  const id = key(dsid, deviceIdentifier);
  rejected.set(id, blob);
  if (memory.get(id) === blob) memory.delete(id);
  try {
    if (localStorage.getItem(id) === blob) localStorage.removeItem(id);
  } catch {
    // The rejection marker prevents reading it again even if removal failed.
  }
}
