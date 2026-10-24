import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/apple/kbsync/assets', () => ({ loadKBSyncAssets: vi.fn() }));

class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((event: { data: object }) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  postMessage = vi.fn();
  terminate = vi.fn();
  constructor() { FakeWorker.instances.push(this); }
}

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  FakeWorker.instances = [];
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, arrayBuffer: async () => new ArrayBuffer(4) }));
  const { loadKBSyncAssets } = await import('../../src/apple/kbsync/assets');
  vi.mocked(loadKBSyncAssets).mockResolvedValue({
    commerceKit: new Uint8Array(1), commerceCore: new Uint8Array(1), coreFP: new Uint8Array(1),
    coreFPICXS: new Uint8Array(1), storeAgent: new Uint8Array(1),
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('kbsync worker lifecycle', () => {
  it('transfers public resources and account identifiers, then releases the worker', async () => {
    const { generateKBSync } = await import('../../src/apple/kbsync/generate');
    const result = generateKBSync('aabbccddeeff', 123);
    await vi.advanceTimersByTimeAsync(0);
    const worker = FakeWorker.instances[0];
    const [request, transfers] = worker.postMessage.mock.calls[0];
    expect(Object.keys(request).sort()).toEqual(['assets', 'dsid', 'hardwareID', 'wasmBinary']);
    expect(request.dsid).toBe(123);
    expect(transfers).toHaveLength(7);
    worker.onmessage!({ data: { type: 'result', kbsync: new Uint8Array([1, 2, 3]).buffer } });
    expect(await result).toBe('AQID');
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['error', 'messageerror', 'timeout'])('rejects and releases the worker on %s', async (kind) => {
    const { generateKBSync } = await import('../../src/apple/kbsync/generate');
    const result = generateKBSync('aabbccddeeff', 123).catch((error: Error) => error);
    await vi.advanceTimersByTimeAsync(0);
    const worker = FakeWorker.instances[0];
    if (kind === 'error') worker.onerror!({ message: 'worker crashed' });
    if (kind === 'messageerror') worker.onmessageerror!();
    if (kind === 'timeout') await vi.advanceTimersByTimeAsync(6 * 60 * 1000);
    expect(await result).toBeInstanceOf(Error);
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects an invalid device before loading resources or creating a worker', async () => {
    const { generateKBSync } = await import('../../src/apple/kbsync/generate');
    await expect(generateKBSync('invalid', 123)).rejects.toThrow('six-byte');
    expect(fetch).not.toHaveBeenCalled();
    expect(FakeWorker.instances).toHaveLength(0);
  });
});
