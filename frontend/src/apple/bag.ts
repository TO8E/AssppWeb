import { authHeaders } from '../api/client';
import { parsePlist } from './plist';

export interface BagOutput {
  authURL: string;
  entDownloadURL?: string;
}

export const defaultAuthURL =
  'https://auth.itunes.apple.com/auth/v1/native/fast/';

const NATIVE_AUTH_HOST = 'auth.itunes.apple.com';
const legacyAuthPath = '/WebObjects/MZFinance.woa/wa/authenticate';
const legacyAuthHostPattern = /^(?:buy|p\d+-buy)\.itunes\.apple\.com$/;

// Both initial URLs and redirect targets can contain the bare legacy path.
// The bare legacy path can return a 301 without Location (ipatool PR #609).
// Preserve the native route Apple selected. Only the explicit fast route
// needs its historical trailing slash.
export function normalizeAuthURL(rawURL: string): string {
  let url: URL;
  try {
    url = new URL(rawURL);
  } catch {
    return rawURL;
  }
  if (
    legacyAuthHostPattern.test(url.hostname) &&
    url.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !url.hash &&
    (!url.port || url.port === '443') &&
    url.pathname === legacyAuthPath
  ) {
    url.pathname = `${legacyAuthPath}/`;
    return url.toString();
  }
  if (url.hostname === NATIVE_AUTH_HOST && url.pathname === '/auth/v1/native/fast') {
    url.pathname = '/auth/v1/native/fast/';
    return url.toString();
  }
  return rawURL;
}

// Fetches the bag via the backend proxy.
// The backend fetches it using Node.js native HTTPS.
// The bag response is public data (Apple service URLs, no credentials).
export async function fetchBag(deviceId: string, purpose: 'login' | 'store' = 'store'): Promise<BagOutput> {
  try {
    const params = new URLSearchParams({ guid: deviceId });
    if (purpose === 'login') params.set('purpose', 'login');
    const resp = await fetch(`/api/bag?${params}`, {
      headers: authHeaders(),
      signal: AbortSignal.timeout(30_000),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({ error: resp.statusText }));
      console.warn(
        `[Bag] Proxy request failed, using default auth endpoint: ${err.error || `HTTP ${resp.status}`}`,
      );
      return { authURL: defaultAuthURL };
    }

    const xml = await resp.text();
    const dict = parsePlist(xml) as Record<string, any>;

    // authenticateAccount used to live inside the urlBag dict; newer bag
    // responses move it to the plist root, so prefer the root and fall back.
    const urlBag = dict.urlBag as Record<string, any> | undefined;
    const authURL =
      (dict.authenticateAccount as string | undefined) ??
      (urlBag?.authenticateAccount as string | undefined);

    if (!authURL) {
      console.warn(
        "[Bag] authenticateAccount URL not found in bag, using default auth endpoint",
      );
    }

    const entDownloadURL = dict.volumeStoreDownloadProduct ?? urlBag?.volumeStoreDownloadProduct;
    return {
      authURL: authURL ? normalizeAuthURL(authURL) : defaultAuthURL,
      ...(typeof entDownloadURL === 'string' ? { entDownloadURL } : {}),
    };
  } catch (error) {
    console.warn(
      `[Bag] Failed to fetch/parse bag, using default auth endpoint: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return { authURL: defaultAuthURL };
  }
}
