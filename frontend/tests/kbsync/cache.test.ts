import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/apple/kbsync/generate', () => ({ generateKBSync: vi.fn() }));

beforeEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  localStorage.clear();
});

describe('account/device kbsync cache', () => {
  it('isolates accounts and devices and normalizes GUID case', async () => {
    const cache = await import('../../src/apple/kbsync/cache');
    cache.storeKBSync(1, 'AABBCCDDEEFF', 'AQID');
    expect(cache.cachedKBSync(1, 'aabbccddeeff')).toBe('AQID');
    expect(cache.cachedKBSync(2, 'aabbccddeeff')).toBeUndefined();
    expect(cache.cachedKBSync(1, '001122334455')).toBeUndefined();
  });

  it('retains newer data when an older request invalidates its rejected blob', async () => {
    const cache = await import('../../src/apple/kbsync/cache');
    cache.storeKBSync(1, 'aabbccddeeff', 'AQID');
    cache.storeKBSync(1, 'aabbccddeeff', 'BAUG');
    cache.invalidateKBSync(1, 'aabbccddeeff', 'AQID');
    expect(cache.cachedKBSync(1, 'aabbccddeeff')).toBe('BAUG');
  });

  it('does not resurrect rejected data if persistent removal fails', async () => {
    const cache = await import('../../src/apple/kbsync/cache');
    cache.storeKBSync(1, 'aabbccddeeff', 'AQID');
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked'); });
    cache.invalidateKBSync(1, 'aabbccddeeff', 'AQID');
    expect(cache.cachedKBSync(1, 'aabbccddeeff')).toBeUndefined();
    cache.storeKBSync(1, 'aabbccddeeff', 'BAUG');
    expect(cache.cachedKBSync(1, 'aabbccddeeff')).toBe('BAUG');
  });

  it('works in memory if browser storage is unavailable', async () => {
    const cache = await import('../../src/apple/kbsync/cache');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    cache.storeKBSync(1, 'aabbccddeeff', 'AQID');
    expect(cache.cachedKBSync(1, 'aabbccddeeff')).toBe('AQID');
  });

  it('ignores corrupted stored data', async () => {
    localStorage.setItem('asspp-kbsync-v1:1:aabbccddeeff', '<invalid>');
    const cache = await import('../../src/apple/kbsync/cache');
    expect(cache.cachedKBSync(1, 'aabbccddeeff')).toBeUndefined();
  });
});

describe('generation coordination', () => {
  it('shares in-flight work for the same account, then reuses the result', async () => {
    const { generateKBSync } = await import('../../src/apple/kbsync/generate');
    let finish!: (value: string) => void;
    vi.mocked(generateKBSync).mockReset().mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const { obtainKBSync } = await import('../../src/apple/kbsync');
    const first = obtainKBSync('aabbccddeeff', 1);
    const second = obtainKBSync('AABBCCDDEEFF', 1);
    expect(first).toBe(second);
    await vi.waitFor(() => expect(generateKBSync).toHaveBeenCalledOnce());
    finish('AQID');
    expect(await first).toBe('AQID');
    expect(await obtainKBSync('aabbccddeeff', 1)).toBe('AQID');
    expect(generateKBSync).toHaveBeenCalledOnce();
  });

  it('serializes different accounts and releases the queue after failure', async () => {
    const { generateKBSync } = await import('../../src/apple/kbsync/generate');
    let fail!: (error: Error) => void;
    vi.mocked(generateKBSync).mockReset()
      .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }))
      .mockResolvedValueOnce('BAUG');
    const { obtainKBSync } = await import('../../src/apple/kbsync');
    const first = obtainKBSync('aabbccddeeff', 1).catch((error: Error) => error.message);
    const second = obtainKBSync('001122334455', 2);
    await vi.waitFor(() => expect(generateKBSync).toHaveBeenCalledOnce());
    fail(new Error('failed'));
    expect(await first).toBe('failed');
    expect(await second).toBe('BAUG');
    expect(generateKBSync).toHaveBeenCalledTimes(2);
  });

  it('bypasses cached data for the one allowed replacement', async () => {
    const { storeKBSync } = await import('../../src/apple/kbsync/cache');
    storeKBSync(1, 'aabbccddeeff', 'AQID');
    const { generateKBSync } = await import('../../src/apple/kbsync/generate');
    vi.mocked(generateKBSync).mockReset().mockResolvedValue('BAUG');
    const { obtainKBSync } = await import('../../src/apple/kbsync');
    expect(await obtainKBSync('aabbccddeeff', 1, true)).toBe('BAUG');
    expect(generateKBSync).toHaveBeenCalledOnce();
  });
});
