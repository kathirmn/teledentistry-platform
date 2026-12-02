/** Above this size we skip header patching (it needs the whole file in memory). */
export const MAX_PATCH_BYTES = 1.5 * 1024 * 1024 * 1024;

const log = (m: string) => {
  if (typeof console !== 'undefined') console.info(`[recorder] ${m}`);
};

/**
 * Add the missing Duration element to a WebM blob. Never throws: on any failure
 * (non-webm, too large, parse error) the original blob is returned.
 */
export async function patchWebmDuration(blob: Blob, durationMs: number): Promise<Blob> {
  try {
    if (!/webm/i.test(blob.type) || durationMs <= 0) return blob;
    if (blob.size >= MAX_PATCH_BYTES) {
      log(`skipping duration patch: file is ${(blob.size / 1024 ** 3).toFixed(2)} GB (>= 1.5 GB)`);
      return blob;
    }
    const fixWebmDuration = (await import('fix-webm-duration')).default;
    const fixed = await fixWebmDuration(blob, durationMs, { logger: false });
    return fixed && fixed.size > 0 ? fixed : blob;
  } catch (e) {
    log(`duration patch failed, keeping original: ${(e as Error)?.message ?? e}`);
    return blob;
  }
}

interface WritableLike {
  write(data: Blob): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}
interface FileHandleLike {
  getFile(): Promise<File>;
  createWritable(): Promise<WritableLike>;
}

/**
 * After the streamed file has been closed, re-open it and rewrite with a
 * Duration element. Returns true when the file was rewritten. Failure-tolerant.
 */
export async function patchFileHandleDuration(handle: FileHandleLike, durationMs: number): Promise<boolean> {
  try {
    const file = await handle.getFile();
    if (!/webm/i.test(file.type || 'video/webm') && !/\.webm$/i.test(file.name)) return false;
    if (file.size >= MAX_PATCH_BYTES) {
      log('skipping duration patch for streamed file (>= 1.5 GB)');
      return false;
    }
    const typed = file.type ? file : new File([file], file.name, { type: 'video/webm' });
    const fixed = await patchWebmDuration(typed, durationMs);
    if (fixed === typed) return false;
    const w = await handle.createWritable();
    try {
      await w.write(fixed);
      await w.close();
    } catch (e) {
      try { await w.abort?.(); } catch { /* ignore */ }
      throw e;
    }
    return true;
  } catch (e) {
    log(`streamed-file duration patch failed: ${(e as Error)?.message ?? e}`);
    return false;
  }
}
