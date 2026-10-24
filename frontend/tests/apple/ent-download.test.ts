import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchBag } from '../../src/apple/bag';
import { getCurrentVersionId } from '../../src/apple/currentVersion';
import { getDownloadInfo } from '../../src/apple/download';
import { entDownloadEndpoint } from '../../src/apple/entDownload';
import { obtainKBSync } from '../../src/apple/kbsync';
import { cachedKBSync, invalidateKBSync } from '../../src/apple/kbsync/cache';
import { buildPlist, parsePlist } from '../../src/apple/plist';
import { appleRequest } from '../../src/apple/request';
import { listVersions } from '../../src/apple/versionFinder';
import { getVersionMetadata } from '../../src/apple/versionLookup';
import type { Account, Software } from '../../src/types';

vi.mock('../../src/apple/bag', () => ({ fetchBag: vi.fn() }));
vi.mock('../../src/apple/currentVersion', () => ({ getCurrentVersionId: vi.fn() }));
vi.mock('../../src/apple/request', () => ({ appleRequest: vi.fn() }));
vi.mock('../../src/apple/kbsync', async (original) => ({ ...await original<object>(), obtainKBSync: vi.fn() }));
vi.mock('../../src/apple/kbsync/cache', () => ({ cachedKBSync: vi.fn(), invalidateKBSync: vi.fn() }));

const endpoint = 'https://downloaddispatch.itunes.apple.com/WebObjects/DownloadDispatch.woa/wa/ent/download';
const account = {
  email: 'fixture@example.invalid', password: 'never sent here', appleId: 'fixture', store: '143465',
  storeFront: '143465-19,34', firstName: '', lastName: '', passwordToken: 'test-token',
  directoryServicesIdentifier: '12345678901', cookies: [], deviceIdentifier: 'aabbccddeeff', pod: '11',
} satisfies Account;
const app = { id: 461703208, bundleID: 'com.example.fixture' } as Software;
const success = {
  status: 0, songList: [{ URL: 'https://example.apple.com/app.ipa', sinfs: [{ id: 1, sinf: 'AQID' }],
    metadata: { itemId: app.id, softwareVersionBundleId: app.bundleID, softwareVersionExternalIdentifier: 101,
      softwareVersionExternalIdentifiers: [100, 101], bundleShortVersionString: '1.2.3', bundleVersion: '123' },
  }],
};
const response = (data: Record<string, unknown>, status = 200) => ({ status, statusText: '', headers: {}, rawHeaders: [], body: buildPlist(data) });
const empty = (status: number) => ({ ...response({}, status), body: '' });

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(fetchBag).mockResolvedValue({ authURL: '', entDownloadURL: endpoint });
  vi.mocked(getCurrentVersionId).mockResolvedValue('101');
  vi.mocked(obtainKBSync).mockResolvedValue('AQID');
});

const operations = [
  { name: 'history', run: () => listVersions(account, app), pinned: false },
  { name: 'metadata', run: () => getVersionMetadata(account, app, '101'), pinned: true },
  { name: 'latest download', run: () => getDownloadInfo(account, app), pinned: false },
  { name: 'historical download', run: () => getDownloadInfo(account, app, '101'), pinned: true },
];

for (const operation of operations) {
  describe(operation.name, () => {
    it('uses the pinned ent/download request without the legacy chain', async () => {
      vi.mocked(appleRequest).mockResolvedValueOnce(response(success));
      const result = await operation.run();
      expect(appleRequest).toHaveBeenCalledOnce();
      const request = vi.mocked(appleRequest).mock.calls[0][0];
      expect(request.host).toBe('downloaddispatch.itunes.apple.com');
      expect(request.path).toBe('/WebObjects/DownloadDispatch.woa/wa/ent/download?guid=aabbccddeeff');
      expect(request.headers).toMatchObject({ 'X-Token': 'test-token', 'X-Apple-Store-Front': '143465-19,34',
        'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' });
      expect(parsePlist(request.body!)).toEqual({ creditDisplay: '', guid: account.deviceIdentifier,
        kbsync: 'AQID', salableAdamId: String(app.id), serialNumber: btoa(String.fromCharCode(0x54, 0xc8, 0xb0, 0xa9, 0x88, 0xcc, 0xdd, 0xee, 0xff)),
        externalVersionId: '101' });
      expect(request.body).not.toContain(account.password);
      expect(getCurrentVersionId).toHaveBeenCalledTimes(operation.pinned ? 0 : 1);
      if ('versions' in result) expect(result.versions).toEqual(['101', '100']);
      if ('metadata' in result) expect(result.metadata.displayVersion).toBe('1.2.3');
      if ('output' in result) expect(result.output.bundleShortVersionString).toBe('1.2.3');
    });

    it('reuses cached data and does not generate again', async () => {
      vi.mocked(cachedKBSync).mockReturnValue('BAUG');
      vi.mocked(appleRequest).mockResolvedValueOnce(response(success));
      await operation.run();
      expect(obtainKBSync).not.toHaveBeenCalled();
      expect(parsePlist(vi.mocked(appleRequest).mock.calls[0][0].body!).kbsync).toBe('BAUG');
    });

    it('replaces a rejected cached blob once, keeping cookies and the selected version', async () => {
      vi.mocked(cachedKBSync).mockReturnValue('BAUG');
      vi.mocked(appleRequest)
        .mockResolvedValueOnce({ ...empty(403), rawHeaders: [['set-cookie', 'store-cookie=rotated; Domain=.itunes.apple.com; Path=/; Secure']] })
        .mockResolvedValueOnce(response(success));
      const result = await operation.run();
      expect(obtainKBSync).toHaveBeenCalledExactlyOnceWith(account.deviceIdentifier, 12345678901, true);
      expect(invalidateKBSync).toHaveBeenCalledExactlyOnceWith(12345678901, account.deviceIdentifier, 'BAUG');
      expect(appleRequest).toHaveBeenCalledTimes(2);
      const request = vi.mocked(appleRequest).mock.calls[1][0];
      expect(parsePlist(request.body!).externalVersionId).toBe('101');
      expect(request.cookies).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'store-cookie', value: 'rotated' })]));
      expect(result.updatedCookies).toEqual(request.cookies);
      expect(account.cookies).toEqual([]);
    });

    it.each(['2034', '2042', '9610'])('preserves structured Apple failure %s without regeneration or fallback', async (failureType) => {
      vi.mocked(cachedKBSync).mockReturnValue('BAUG');
      vi.mocked(appleRequest).mockResolvedValueOnce(response({ failureType, customerMessage: 'Apple account error' }));
      await expect(operation.run()).rejects.toThrow();
      expect(appleRequest).toHaveBeenCalledOnce();
      expect(obtainKBSync).not.toHaveBeenCalled();
      expect(invalidateKBSync).not.toHaveBeenCalled();
    });

    it.each([401, 429])('does not retry HTTP %i', async (status) => {
      vi.mocked(cachedKBSync).mockReturnValue('BAUG');
      vi.mocked(appleRequest).mockResolvedValueOnce(empty(status));
      await expect(operation.run()).rejects.toThrow(`HTTP ${status}`);
      expect(appleRequest).toHaveBeenCalledOnce();
      expect(obtainKBSync).not.toHaveBeenCalled();
    });

    it('keeps both endpoint diagnostics when ent and the legacy chain fail', async () => {
      vi.mocked(appleRequest).mockResolvedValue(empty(403));
      await expect(operation.run()).rejects.toThrow(/volumeStore.*ent\/download.*403/);
      expect(appleRequest).toHaveBeenCalledTimes(2);
      expect(obtainKBSync).toHaveBeenCalledOnce();
    });
  });
}

it('keeps a working legacy path if the new endpoint fails', async () => {
  vi.mocked(appleRequest).mockResolvedValueOnce({ ...empty(500), rawHeaders: [['set-cookie', 'store-cookie=rotated; Domain=.itunes.apple.com; Path=/; Secure']] })
    .mockResolvedValueOnce(response(success));
  expect((await listVersions(account, app)).versions).toEqual(['101', '100']);
  expect(appleRequest).toHaveBeenCalledTimes(2);
  expect(vi.mocked(appleRequest).mock.calls[1][0].host).toBe('p11-buy.itunes.apple.com');
  expect(vi.mocked(appleRequest).mock.calls[1][0].cookies).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'store-cookie', value: 'rotated' })]));
  expect(getCurrentVersionId).toHaveBeenCalledOnce();
});

it('does not follow redirects with account credentials', async () => {
  vi.mocked(appleRequest).mockResolvedValueOnce({ ...empty(302), headers: { location: 'https://example.invalid/collect' } })
    .mockResolvedValueOnce(empty(403));
  await expect(listVersions(account, app)).rejects.toThrow('ent/download');
  expect(vi.mocked(appleRequest).mock.calls.some(([r]) => r.host === 'example.invalid')).toBe(false);
});

it.each(['itemId', 'softwareVersionBundleId', 'softwareVersionExternalIdentifier', 'URL'])('rejects mismatched or missing %s', async (field) => {
  const data = structuredClone(success);
  if (field === 'URL') data.songList[0].URL = '';
  else (data.songList[0].metadata as Record<string, unknown>)[field] = 'other';
  vi.mocked(appleRequest).mockResolvedValueOnce(response(data)).mockResolvedValueOnce(empty(403));
  await expect(listVersions(account, app)).rejects.toThrow('no matching app and version');
});

it('preserves an explicit customer error', async () => {
  vi.mocked(appleRequest).mockResolvedValueOnce(response({ customerMessage: 'This item is unavailable' }));
  await expect(listVersions(account, app)).rejects.toThrow('This item is unavailable');
  expect(appleRequest).toHaveBeenCalledOnce();
});

it.each([
  'http://downloaddispatch.itunes.apple.com/WebObjects/DownloadDispatch.woa/wa/ent/download',
  endpoint.replace('downloaddispatch.itunes.apple.com', 'example.invalid'),
  `${endpoint}?other=1`, `${endpoint}#fragment`, endpoint.replace('https://', 'https://user@'),
  endpoint.replace('/ent/download', '/ent/%64ownload'),
])('rejects an unapproved Bag endpoint: %s', (url) => {
  expect(entDownloadEndpoint(url, account.deviceIdentifier)).toBeUndefined();
});
