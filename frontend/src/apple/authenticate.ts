import i18n from '../i18n';
import { fetchBag, normalizeAuthURL } from './bag';
import { extractAndMergeCookies } from './cookies';
import { buildPlist, parsePlist } from './plist';
import { appleRequest } from './request';
import { prepareSigner, signAction } from './sap/client';
import { loginUserAgent } from './config';
import type { Account, Cookie } from '../types';
import type { SetupProgress } from './sap/client';

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export class AuthenticationError extends Error {
  constructor(message: string, public readonly codeRequired = false) {
    super(message);
    this.name = 'AuthenticationError';
  }
}

// Ported from Lakr233/AssppWeb #91 (f138860), #93 (c1dffe5) and #96 (485be0b).
const retryDelays = [10_000, 20_000];
const maxRedirects = 3;

function retryAfterMs(header?: string): number | undefined {
  const value = header?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

function waitForRetry(delay: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, delay);
    function abort() {
      clearTimeout(timer);
      reject(signal!.reason);
    }
    signal?.addEventListener('abort', abort, { once: true });
  });
}

function loginEndpoint(location: string, invalidAddressMessage: string, base?: URL): URL {
  let url: URL;
  try {
    url = new URL(location, base);
  } catch {
    throw new Error(invalidAddressMessage);
  }
  const validPath = url.hostname === 'auth.itunes.apple.com'
    ? /^\/auth\/v1\/native(?:\/fast)?\/?$/.test(url.pathname)
    : /^(?:buy|p\d+-buy)\.itunes\.apple\.com$/.test(url.hostname) &&
      /^\/WebObjects\/MZFinance\.woa\/wa\/authenticate\/?$/.test(url.pathname);
  if (!validPath || url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) {
    throw new Error(invalidAddressMessage);
  }
  return new URL(normalizeAuthURL(url.href));
}

export type LoginProgress = SetupProgress | { phase: 'retry'; status: number; seconds: number };

/** Both halves of a verification challenge share this instance in the browser. */
export class AuthenticationSession {
  private pod?: string;

  constructor(
    private readonly email: string,
    private readonly password: string,
    private readonly deviceId: string,
    private cookies: Cookie[] = [],
    private storeFront = '',
  ) {}

  async authenticate(
    code?: string,
    onProgress?: (progress: LoginProgress) => void,
    signal?: AbortSignal,
  ): Promise<Account> {
    signal?.throwIfAborted();
    const bag = await fetchBag(this.deviceId, code ? 'verification' : 'password');
    signal?.throwIfAborted();
    let endpoint = loginEndpoint(bag.authURL, i18n.t(code
      ? 'errors.auth.verificationEndpointUnavailable'
      : 'errors.auth.invalidEndpoint'));

    const body = buildPlist({
      appleId: this.email,
      attempt: code ? '2' : '1',
      guid: this.deviceId,
      password: code ? this.password + code : this.password,
      rmp: '0',
      why: 'signIn',
    });

    const statuses: number[] = [];
    let retries = 0;
    let redirects = 0;
    let retriedStoreFailure = false;
    for (;;) {
      signal?.throwIfAborted();
      await prepareSigner(this.deviceId, onProgress);
      signal?.throwIfAborted();
      onProgress?.({ phase: 'signing' });
      const signature = await signAction(new TextEncoder().encode(body), this.deviceId);
      signal?.throwIfAborted();
      const response = await appleRequest({
        method: 'POST',
        host: endpoint.hostname,
        path: endpoint.pathname + endpoint.search,
        headers: {
          'User-Agent': loginUserAgent,
          'Content-Type': 'application/x-apple-plist',
          'X-Apple-ActionSignature': base64(signature),
          ...(!code && this.storeFront && { 'X-Apple-Store-Front': this.storeFront }),
        },
        body,
        cookies: this.cookies,
      });
      signal?.throwIfAborted();
      this.cookies = extractAndMergeCookies(response.rawHeaders, this.cookies, endpoint);
      this.storeFront = response.headers['x-set-apple-store-front'] || this.storeFront;
      this.pod = response.headers.pod || this.pod;

      const { status, headers } = response;
      statuses.push(status);
      const details = {
        endpoint: endpoint.hostname + endpoint.pathname,
        statuses: statuses.join(' → '),
      };
      if (headers['x-apple-amd-action']?.trim()) {
        throw new AuthenticationError(i18n.t('errors.auth.deviceVerification'));
      }
      if ([301, 302, 303, 307, 308].includes(status)) {
        const location = headers.location?.trim();
        if (!location) {
          throw new Error(i18n.t('errors.auth.redirectMissing', details));
        }
        if (redirects >= maxRedirects) {
          throw new Error(i18n.t('errors.auth.redirectLimit', { ...details, limit: maxRedirects }));
        }
        endpoint = loginEndpoint(location, i18n.t('errors.auth.redirectRejected', details), endpoint);
        redirects++;
        continue;
      }

      const transient = [204, 404, 429].includes(status) || (status >= 500 && status < 600);
      const payload = response.body.trim();
      let dict: Record<string, any> | undefined;
      if (payload) {
        try {
          dict = parsePlist(payload);
        } catch {
          if (!transient) throw new Error(i18n.t('errors.auth.invalidResponse', { status }));
        }
      }
      const failureMessage = dict?.dialog?.explanation ?? dict?.customerMessage;
      if (dict?.failureType === '1008') {
        throw new AuthenticationError(failureMessage || i18n.t('errors.auth.deviceVerification'));
      }
      if (transient && !dict?.failureType && !failureMessage) {
        const requested = retryAfterMs(headers['retry-after']);
        if (requested !== undefined && (requested > 30_000 || (code && requested > 0))) {
          throw new AuthenticationError(i18n.t('errors.auth.retryLater', { status, seconds: Math.ceil(requested / 1000) }));
        }
        if (code) {
          throw new AuthenticationError(i18n.t('errors.auth.verificationNoResult', details));
        }
        if (retries >= retryDelays.length) {
          throw new Error(i18n.t('errors.auth.transientFailure', details));
        }
        const delay = requested === undefined ? retryDelays[retries] : Math.max(1000, requested);
        retries++;
        onProgress?.({ phase: 'retry', status, seconds: Math.ceil(delay / 1000) });
        await waitForRetry(delay, signal);
        continue;
      }

      if (!payload) throw new Error(i18n.t('errors.auth.emptyBody', details));
      if (!dict) throw new Error(i18n.t('errors.auth.invalidResponse', { status }));
      if (status !== 200) {
        throw new Error(failureMessage || i18n.t('errors.auth.invalidResponse', { status }));
      }
      if (!code && dict.failureType === '' && dict.customerMessage === 'MZFinance.BadLogin.Configurator_message') {
        throw new AuthenticationError(i18n.t('errors.auth.requiresVerification'), true);
      }
      if (dict.failureType === '-5000' && code) {
        throw new AuthenticationError(failureMessage || i18n.t('errors.auth.verificationNoResult', details));
      }
      if (dict.failureType === '-5000' && !retriedStoreFailure) {
        retriedStoreFailure = true;
        continue;
      }
      if (dict.failureType === '5005') throw new Error(failureMessage || i18n.t('errors.auth.invalidCode'));
      const info = dict.accountInfo;
      if (!info) throw new Error(failureMessage ?? i18n.t('errors.auth.missingAccountInfo'));
      const address = info.address;
      if (!address) throw new Error(failureMessage ?? i18n.t('errors.auth.missingAddress'));

      return {
        email: this.email,
        password: this.password,
        appleId: info.appleId ?? '',
        store: this.storeFront.split('-')[0],
        storeFront: this.storeFront || undefined,
        firstName: address.firstName ?? '',
        lastName: address.lastName ?? '',
        passwordToken: dict.passwordToken ?? '',
        directoryServicesIdentifier: String(dict.dsPersonId ?? ''),
        cookies: this.cookies,
        deviceIdentifier: this.deviceId,
        pod: this.pod,
      };
    }
  }
}

export function authenticate(
  email: string,
  password: string,
  code?: string,
  existingCookies?: Cookie[],
  deviceId = '',
  onProgress?: (progress: SetupProgress) => void,
): Promise<Account> {
  const session = new AuthenticationSession(email, password, deviceId, existingCookies);
  return session.authenticate(code, onProgress && ((progress) => {
    if (progress.phase !== 'retry') onProgress(progress);
  }));
}
