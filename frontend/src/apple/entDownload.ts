// Request shape: majd/ipatool@3411d57 and linusxiong/AssppWeb PR #98.
import { obtainKBSync, hardwareIDFromDeviceIdentifier } from './kbsync';
import { cachedKBSync, invalidateKBSync } from './kbsync/cache';
import { toBase64 } from './kbsync/bytes';
import { extractAndMergeCookies } from './cookies';
import { buildPlist } from './plist';
import { appleRequest } from './request';
import { parseStoreResponse } from './storeResponse';
import type { StoreDownloadEndpoint } from './config';
import type { Account, Cookie, Software } from '../types';

const ENT_PATH = '/WebObjects/DownloadDispatch.woa/wa/ent/download';
const ENT_USER_AGENT = 'Configurator/2.18 (Macintosh; OS X 15.3.2; 24D81) AppleWebKit/0620.2.4.11.6';

export function entDownloadEndpoint(raw: string | undefined, deviceId: string): StoreDownloadEndpoint | undefined {
  if (!raw) return;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.host !== 'downloaddispatch.itunes.apple.com' ||
      url.pathname !== ENT_PATH || url.search || url.hash || url.username || url.password) return;
    url.searchParams.set('guid', deviceId);
    return { host: url.hostname, path: url.pathname + url.search, externalVersionIdKey: 'externalVersionId' };
  } catch {
    return;
  }
}

export class EntDownloadHTTPError extends Error {
  constructor(public readonly status: number, public readonly empty: boolean) {
    super(`Apple ent/download: HTTP ${status}, ${empty ? 'empty' : 'unexpected response'}`);
  }
}

export class EntDownloadTerminalError extends Error {}

export async function fetchEntProduct(
  account: Account, app: Software, endpoint: StoreDownloadEndpoint, versionId: string,
  onCookies?: (cookies: Cookie[]) => void,
) {
  const hardwareID = hardwareIDFromDeviceIdentifier(account.deviceIdentifier);
  const dsid = Number(account.directoryServicesIdentifier);
  if (!Number.isSafeInteger(dsid) || dsid <= 0) throw new Error('ent/download requires a numeric account DSID');
  let cookies = [...account.cookies];

  async function send(kbsync: string) {
    const response = await appleRequest({
      method: 'POST', host: endpoint.host, path: endpoint.path,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
        'User-Agent': ENT_USER_AGENT,
        'X-Apple-Store-Front': account.storeFront || `${account.store}-1`,
        'X-Token': account.passwordToken,
        'iCloud-DSID': account.directoryServicesIdentifier,
        'X-Dsid': account.directoryServicesIdentifier,
      },
      body: buildPlist({
        creditDisplay: '', guid: account.deviceIdentifier, kbsync,
        salableAdamId: String(app.id),
        serialNumber: toBase64(Uint8Array.from([0x54, 0xc8, 0xb0, 0xa9, 0x88, ...hardwareID.subarray(2)])),
        externalVersionId: versionId,
      }),
      cookies,
    });
    cookies = extractAndMergeCookies(response.rawHeaders, cookies);
    onCookies?.(cookies);
    // appleRequest uses manual redirects. Never forward X-Token to a Location.
    if (response.status !== 200) throw new EntDownloadHTTPError(response.status, !response.body.trim());
    const parsed = parseStoreResponse(response, 'ent/download', false);
    if (parsed.action !== 'use') throw new Error('Unexpected ent/download response');
    const data = parsed.data;
    // Preserve structured authentication/license errors for the existing callers.
    if (data.failureType) return { data, updatedCookies: cookies };
    if (data.customerMessage) throw new EntDownloadTerminalError(String(data.customerMessage));
    const item = Array.isArray(data.songList) && data.songList.length === 1 ? data.songList[0] : undefined;
    const metadata = item?.metadata;
    if (data.dialog || data.action || (data.status !== undefined && Number(data.status) !== 0) ||
      !item?.URL || String(metadata?.itemId) !== String(app.id) ||
      String(metadata?.softwareVersionExternalIdentifier) !== versionId ||
      !metadata?.softwareVersionBundleId || (app.bundleID && metadata.softwareVersionBundleId !== app.bundleID)) {
      throw new Error('ent/download returned no matching app and version');
    }
    return { data, updatedCookies: cookies };
  }

  const cached = cachedKBSync(dsid, account.deviceIdentifier);
  if (cached) {
    try {
      return await send(cached);
    } catch (error) {
      // Regenerate only a cached blob rejected with the observed empty 403.
      // Expired login, license failures, rate limits and network errors stop here.
      if (!(error instanceof EntDownloadHTTPError && error.status === 403 && error.empty)) throw error;
      invalidateKBSync(dsid, account.deviceIdentifier, cached);
    }
  }
  const fresh = await obtainKBSync(account.deviceIdentifier, dsid, Boolean(cached));
  try {
    return await send(fresh);
  } catch (error) {
    if (error instanceof EntDownloadHTTPError && error.status === 403 && error.empty) {
      invalidateKBSync(dsid, account.deviceIdentifier, fresh);
    }
    throw error;
  }
}
