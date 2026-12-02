import type { StorageEstimateInfo } from './types';

export const LOW_SPACE_BYTES = 500 * 1024 * 1024;

export async function getStorageEstimate(): Promise<StorageEstimateInfo> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.estimate) {
      return { supported: false, quotaBytes: null, usageBytes: null, freeBytes: null, lowSpace: false };
    }
    const { quota, usage } = await navigator.storage.estimate();
    if (typeof quota !== 'number') {
      return { supported: false, quotaBytes: null, usageBytes: null, freeBytes: null, lowSpace: false };
    }
    const used = usage ?? 0;
    const free = Math.max(0, quota - used);
    return { supported: true, quotaBytes: quota, usageBytes: used, freeBytes: free, lowSpace: free < LOW_SPACE_BYTES };
  } catch {
    return { supported: false, quotaBytes: null, usageBytes: null, freeBytes: null, lowSpace: false };
  }
}
