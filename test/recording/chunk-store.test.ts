import 'fake-indexeddb/auto';
import { describe, it, expect } from 'vitest';
import { createChunkStore, listStoredSessions, openChunkStore } from '../../src/lib/recording/opfs-store';

const init = { roomId: 'R1', mime: 'video/webm', fileName: 'Teledentistry_R1_x.webm', startedAt: 1000 };

describe('IndexedDB chunk store (OPFS unavailable in jsdom)', () => {
  it('falls back to indexeddb, persists chunks in order and rebuilds the file', async () => {
    const store = await createChunkStore(init);
    expect(store.kind).toBe('indexeddb');
    await store.append(new Blob(['aaa']));
    await store.append(new Blob(['bb']));
    await store.append(new Blob(['c']));
    expect(store.meta.bytes).toBe(6);
    const file = await store.getFile();
    expect(file.size).toBe(6);
    expect(file.name).toBe(init.fileName);
    expect(file.type).toBe('video/webm');
    await store.remove();
  });

  it('keeps a recoverable session after a "crash" and removes it on discard', async () => {
    const store = await createChunkStore({ ...init, roomId: 'CRASH' });
    await store.append(new Blob([new Uint8Array(100)]));
    await store.setDuration(5000);
    const sessions = await listStoredSessions();
    const found = sessions.find((s) => s.id === store.meta.id)!;
    expect(found.status).toBe('recording');
    expect(found.bytes).toBe(100);
    expect(found.durationMs).toBe(5000);
    expect(found.roomId).toBe('CRASH');

    const reopened = await openChunkStore(found);
    expect((await reopened.getFile()).size).toBe(100);
    await reopened.remove();
    expect((await listStoredSessions()).find((s) => s.id === store.meta.id)).toBeUndefined();
  });

  it('marks completed', async () => {
    const store = await createChunkStore(init);
    await store.append(new Blob(['x']));
    await store.complete(1234);
    const s = (await listStoredSessions()).find((m) => m.id === store.meta.id)!;
    expect(s.status).toBe('completed');
    expect(s.durationMs).toBe(1234);
    await store.remove();
  });
});
