import { afterEach, describe, expect, it, vi } from 'vitest';
import { assetsReady, ensureInstalled } from '../../src/apple/sap/assets';

const original = ['CommerceKit', 'CommerceCore', 'CoreFP', 'CoreFP.icxs'];
const installedFour = { ready: false, available: original, missing: ['storeagent'], fetching: false, error: null };

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('SAP asset upgrade compatibility', () => {
  it('keeps login ready with the existing four files', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => installedFour });
    vi.stubGlobal('fetch', fetch);
    expect(await assetsReady()).toBe(true);
    await ensureInstalled({});
    expect(fetch.mock.calls.every(([, init]) => init?.method !== 'POST')).toBe(true);
  });

  it('downloads the fifth file before allowing kbsync generation', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => installedFour })
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ...installedFour, ready: true, available: [...original, 'storeagent'], missing: [] }) });
    vi.stubGlobal('fetch', fetch);
    const prepared = ensureInstalled({ 'X-Access-Token': 'fixture' }, undefined, [...original, 'storeagent']);
    await vi.advanceTimersByTimeAsync(3000);
    await prepared;
    expect(fetch).toHaveBeenCalledWith('/api/sap/assets/fetch', { method: 'POST', headers: { 'X-Access-Token': 'fixture' } });
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});
