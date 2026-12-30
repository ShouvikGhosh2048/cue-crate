import {
  createEmptyStats,
  type CrateStats,
  type ParsedZipCrate,
  type StoredCrate,
} from '../types/crate';

const DB_NAME = 'cue-crate-db';
const DB_VERSION = 1;
const CRATES_STORE = 'crates';
const BLOBS_STORE = 'blobs';
const SYNC_CHANNEL = 'cue-crate-sync';

export interface BlobRecord {
  key: string;
  crateId: string;
  revisionId: string;
  crateRevisionKey: string;
  path: string;
  data: ArrayBuffer;
  mimeType: string;
}

async function readBlobToArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') {
    return blob.arrayBuffer();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(reader.result);
      } else {
        reject(new Error('Could not convert Blob to ArrayBuffer.'));
      }
    };
    reader.onerror = () =>
      reject(reader.error ?? new Error('Failed to read Blob.'));
    reader.readAsArrayBuffer(blob);
  });
}

export interface CrateSyncMessage {
  type: 'crates-changed';
  crateId: string;
  action: 'saved' | 'replaced' | 'deleted' | 'stats';
}

export class StorageQuotaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StorageQuotaError';
  }
}

function generateId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// Each write opens a separate channel, so the writing tab also receives it.
const syncSource = generateId('tab');

export function makeBlobKey(crateId: string, revisionId: string, path: string): string {
  return `${crateId}::${revisionId}::${path}`;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(CRATES_STORE)) {
        db.createObjectStore(CRATES_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(BLOBS_STORE)) {
        const blobStore = db.createObjectStore(BLOBS_STORE, { keyPath: 'key' });
        blobStore.createIndex('byCrate', 'crateId', { unique: false });
        blobStore.createIndex('byRevision', 'crateRevisionKey', { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('Could not open IndexedDB storage.'));
  });
}

function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: string }).name;
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    name === 'QuotaExceeded'
  );
}

function broadcastSync(message: CrateSyncMessage): void {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const channel = new BroadcastChannel(SYNC_CHANNEL);
    channel.postMessage({ ...message, source: syncSource });
    channel.close();
  } catch {
    // Ignore broadcast failures in restricted contexts
  }
}

export function subscribeCrateSync(
  handler: (message: CrateSyncMessage) => void,
): () => void {
  if (typeof BroadcastChannel === 'undefined') {
    return () => {};
  }
  let channel: BroadcastChannel;
  try {
    channel = new BroadcastChannel(SYNC_CHANNEL);
  } catch {
    return () => {};
  }
  channel.onmessage = (event: MessageEvent<CrateSyncMessage & { source?: string }>) => {
    if (event.data?.type === 'crates-changed' && event.data.source !== syncSource) {
      handler(event.data);
    }
  };
  return () => channel.close();
}

export async function listCrates(): Promise<StoredCrate[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CRATES_STORE, 'readonly');
    const req = tx.objectStore(CRATES_STORE).getAll();
    req.onsuccess = () => {
      const items = (req.result as StoredCrate[]).sort((a, b) => {
        if (a.isBuiltIn && !b.isBuiltIn) return 1;
        if (!a.isBuiltIn && b.isBuiltIn) return -1;
        return b.importedAt - a.importedAt;
      });
      resolve(items);
    };
    req.onerror = () => reject(req.error ?? new Error('Could not list crates.'));
    tx.oncomplete = () => db.close();
    tx.onabort = () => db.close();
  });
}

export async function getCrate(crateId: string): Promise<StoredCrate | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CRATES_STORE, 'readonly');
    const req = tx.objectStore(CRATES_STORE).get(crateId);
    req.onsuccess = () => resolve((req.result as StoredCrate | undefined) ?? null);
    req.onerror = () => reject(req.error ?? new Error('Could not load crate.'));
    tx.oncomplete = () => db.close();
    tx.onabort = () => db.close();
  });
}

export async function findDuplicateCrate(
  name: string,
  sourceUrl?: string,
): Promise<StoredCrate | null> {
  const crates = await listCrates();
  const normalizedName = name.trim().toLowerCase();
  const normalizedUrl = sourceUrl?.trim();

  for (const crate of crates) {
    if (crate.isBuiltIn) continue;
    if (normalizedUrl && crate.sourceUrl?.trim() === normalizedUrl) {
      return crate;
    }
    if (crate.manifest.name.trim().toLowerCase() === normalizedName) {
      return crate;
    }
  }
  return null;
}

export async function saveCrateAtomic(
  parsed: ParsedZipCrate,
  options: {
    fixedId?: string;
    replaceCrateId?: string;
    sourceUrl?: string;
    isBuiltIn?: boolean;
    /** Test hook to simulate storage write failure during staging */
    simulateStageErrorAt?: number;
  } = {},
): Promise<StoredCrate> {
  const crateId = options.replaceCrateId ?? options.fixedId ?? generateId('crate');
  const revisionId = generateId('rev');
  const crateRevisionKey = `${crateId}::${revisionId}`;
  // Finish async reads before opening the transaction so it cannot auto-commit.
  const records: BlobRecord[] = [];
  for (const [path, blob] of parsed.files) {
    records.push({
      key: makeBlobKey(crateId, revisionId, path),
      crateId,
      revisionId,
      crateRevisionKey,
      path,
      data: await readBlobToArrayBuffer(blob),
      mimeType: blob.type || 'application/octet-stream',
    });
  }

  const db = await openDb();
  let action: CrateSyncMessage['action'] = 'saved';
  try {
    const saved = await new Promise<StoredCrate>((resolve, reject) => {
      // Serialize with other imports, stats updates, deletions and the orphan sweep.
      const tx = db.transaction([CRATES_STORE, BLOBS_STORE], 'readwrite');
      const crates = tx.objectStore(CRATES_STORE);
      const blobs = tx.objectStore(BLOBS_STORE);
      const read = crates.get(crateId);
      tx.onabort = () => reject(tx.error ?? new Error('Storage transaction aborted.'));
      read.onsuccess = () => {
        const existing = read.result as StoredCrate | undefined;
        if (existing && options.fixedId && options.isBuiltIn) {
          // Another tab initialized the demo while we were downloading it.
          tx.oncomplete = () => resolve(existing);
          return;
        }
        if (options.replaceCrateId && !existing) {
          reject(new Error('The crate was deleted in another tab. Import it again.'));
          tx.abort();
          return;
        }
        const stored: StoredCrate = {
          id: crateId,
          activeRevisionId: revisionId,
          isBuiltIn: options.isBuiltIn ?? existing?.isBuiltIn,
          sourceUrl: options.sourceUrl,
          importedAt: Date.now(),
          sizeBytes: parsed.totalBytes,
          manifest: parsed.manifest,
          stats: existing?.stats ?? createEmptyStats(),
        };
        if (existing) {
          action = 'replaced';
          const oldKey = `${crateId}::${existing.activeRevisionId}`;
          const keys = blobs.index('byRevision').openKeyCursor(oldKey);
          keys.onsuccess = () => {
            const cursor = keys.result;
            if (cursor) {
              blobs.delete(cursor.primaryKey);
              cursor.continue();
            }
          };
        }
        tx.oncomplete = () => resolve(stored);
        // Queue one buffer at a time to bound the outstanding structured clones.
        let index = 0;
        const writeNext = () => {
          if (index === records.length) {
            crates.put(stored);
          } else if (index === options.simulateStageErrorAt) {
            reject(new DOMException('Simulated quota exceeded', 'QuotaExceededError'));
            tx.abort();
          } else {
            blobs.put(records[index++]).onsuccess = writeNext;
          }
        };
        writeNext();
      };
    });
    if (saved.activeRevisionId === revisionId) {
      broadcastSync({ type: 'crates-changed', crateId, action });
    }
    return saved;
  } catch (err) {
    if (isQuotaError(err)) {
      throw new StorageQuotaError(
        'Browser storage is full. Delete an existing crate or use a smaller .zip archive and try again.',
      );
    }
    throw err;
  } finally {
    db.close();
  }
}

export async function getCrateBlob(
  crateId: string,
  revisionId: string,
  path: string,
): Promise<Blob | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(BLOBS_STORE, 'readonly');
    const req = tx.objectStore(BLOBS_STORE).get(makeBlobKey(crateId, revisionId, path));
    req.onsuccess = () => {
      const rec = req.result as BlobRecord | undefined;
      resolve(rec ? new Blob([rec.data], { type: rec.mimeType }) : null);
    };
    req.onerror = () => reject(req.error ?? new Error('Could not load file blob.'));
    tx.oncomplete = () => db.close();
    tx.onabort = () => db.close();
  });
}

export async function deleteCrate(crateId: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([CRATES_STORE, BLOBS_STORE], 'readwrite');
    tx.objectStore(CRATES_STORE).delete(crateId);
    const index = tx.objectStore(BLOBS_STORE).index('byCrate');
    const cursorReq = index.openCursor(IDBKeyRange.only(crateId));
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Could not delete crate.'));
    tx.onabort = () => reject(tx.error ?? new Error('Delete aborted.'));
  }).finally(() => db.close());

  broadcastSync({
    type: 'crates-changed',
    crateId,
    action: 'deleted',
  });
}

export async function recordRoundResultAtomic(
  crateId: string,
  result: { won: boolean; winningStageIndex?: number },
): Promise<CrateStats | null> {
  const db = await openDb();
  const updatedStats = await new Promise<CrateStats | null>((resolve, reject) => {
    const tx = db.transaction(CRATES_STORE, 'readwrite');
    const store = tx.objectStore(CRATES_STORE);
    const getReq = store.get(crateId);

    getReq.onsuccess = () => {
      const crate = getReq.result as StoredCrate | undefined;
      if (!crate) {
        resolve(null);
        return;
      }

      const prev = crate.stats ?? createEmptyStats();
      const dist: [number, number, number, number, number, number] = [
        prev.distribution[0],
        prev.distribution[1],
        prev.distribution[2],
        prev.distribution[3],
        prev.distribution[4],
        prev.distribution[5],
      ];

      let nextStreak = 0;
      if (result.won) {
        nextStreak = prev.currentStreak + 1;
        const idx = result.winningStageIndex ?? 0;
        if (idx >= 0 && idx < 6) {
          dist[idx] = (dist[idx] ?? 0) + 1;
        }
      }

      const nextStats: CrateStats = {
        played: prev.played + 1,
        won: prev.won + (result.won ? 1 : 0),
        currentStreak: nextStreak,
        bestStreak: Math.max(prev.bestStreak, nextStreak),
        distribution: dist,
      };

      store.put({ ...crate, stats: nextStats });
      tx.oncomplete = () => resolve(nextStats);
    };

    getReq.onerror = () => reject(getReq.error ?? new Error('Failed to update stats.'));
    tx.onerror = () => reject(tx.error ?? new Error('Stats update failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('Stats transaction aborted.'));
  }).finally(() => db.close());

  if (updatedStats) {
    broadcastSync({
      type: 'crates-changed',
      crateId,
      action: 'stats',
    });
  }

  return updatedStats;
}

export async function cleanupOrphanRevisions(): Promise<number> {
  const db = await openDb();
  try {
    return await new Promise<number>((resolve, reject) => {
      const tx = db.transaction([CRATES_STORE, BLOBS_STORE], 'readwrite');
      const blobs = tx.objectStore(BLOBS_STORE);
      const req = tx.objectStore(CRATES_STORE).getAll();
      let removed = 0;
      req.onsuccess = () => {
        const activePairs = new Set((req.result as StoredCrate[]).map(
          (crate) => `${crate.id}::${crate.activeRevisionId}`,
        ));
        // Inspect index keys without loading every saved audio file into memory.
        const keys = blobs.index('byRevision').openKeyCursor();
        keys.onsuccess = () => {
          const cursor = keys.result;
          if (!cursor) return;
          if (!activePairs.has(cursor.key as string)) {
            blobs.delete(cursor.primaryKey);
            removed += 1;
          }
          cursor.continue();
        };
      };
      tx.oncomplete = () => resolve(removed);
      tx.onabort = () => reject(tx.error ?? new Error('Crate cleanup aborted.'));
    });
  } finally {
    db.close();
  }
}
