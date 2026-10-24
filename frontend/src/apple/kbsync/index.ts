// Based on linusxiong/AssppWeb PR #98 (67338e3). Keep generation lazy and
// serialize different accounts so multiple large emulator heaps cannot overlap.
import { cachedKBSync, storeKBSync } from './cache';
import { generateKBSync } from './generate';

export { hardwareIDFromDeviceIdentifier } from './generate';

const inFlight = new Map<string, Promise<string>>();
let queue: Promise<void> = Promise.resolve();

export function obtainKBSync(deviceIdentifier: string, dsid: number, force = false): Promise<string> {
  if (!force) {
    const cached = cachedKBSync(dsid, deviceIdentifier);
    if (cached) return Promise.resolve(cached);
  }
  const key = `${dsid}:${deviceIdentifier.toLowerCase()}`;
  const existing = inFlight.get(key);
  if (existing) return existing;
  const pending = queue.then(() => generateKBSync(deviceIdentifier, dsid)).then((blob) => {
    storeKBSync(dsid, deviceIdentifier, blob);
    return blob;
  });
  inFlight.set(key, pending);
  queue = pending.then(() => undefined, () => undefined);
  pending.then(() => inFlight.delete(key), () => inFlight.delete(key));
  return pending;
}
