import {
  createEmptyStats,
  type CrateStats,
  type ParsedZipCrate,
  type StoredCrate,
} from '../types/crate';

const DB_NAME = 'cue-crate-db';
const DB_VERSION = 2;
const CRATES_STORE = 'crates';
const BLOBS_STORE = 'blobs';
const STAGING_STORE = 'staging';
const SYNC_CHANNEL = 'cue-crate-sync';
const STAGING_LEASE_TTL_MS = 2 * 60 * 1000;

interface StagingLease {
  crateRevisionKey: string;
  crateId: string;
  revisionId: string;
  expiresAt: number;
}

function createAbortError(): DOMException {
  return new DOMException('The operation was aborted.', 'AbortError');
}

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
      if (!db.objectStoreNames.contains(STAGING_STORE)) {
        db.createObjectStore(STAGING_STORE, { keyPath: 'crateRevisionKey' });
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

const STAGE_BATCH_MAX_FILES = 40;
const STAGE_BATCH_MAX_BYTES = 32 * 1024 * 1024; // 32 MiB per staging transaction

function deleteRevisionAndLease(db: IDBDatabase, crateRevisionKey: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction([BLOBS_STORE, STAGING_STORE], 'readwrite');
    const blobs = tx.objectStore(BLOBS_STORE);
    const staging = tx.objectStore(STAGING_STORE);
    staging.delete(crateRevisionKey);
    const keys = blobs.index('byRevision').openKeyCursor(crateRevisionKey);
    keys.onsuccess = () => {
      const cursor = keys.result;
      if (cursor) {
        blobs.delete(cursor.primaryKey);
        cursor.continue();
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Could not clean up staged blobs.'));
    tx.onabort = () => reject(tx.error ?? new Error('Blob cleanup transaction aborted.'));
  });
}

function putStagingLease(db: IDBDatabase, lease: StagingLease): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STAGING_STORE, 'readwrite');
    tx.objectStore(STAGING_STORE).put(lease);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Could not register staging lease.'));
    tx.onabort = () => reject(tx.error ?? new Error('Staging lease transaction aborted.'));
  });
}

export async function saveCrateAtomic(
  parsed: ParsedZipCrate,
  options: {
    fixedId?: string;
    replaceCrateId?: string;
    sourceUrl?: string;
    isBuiltIn?: boolean;
    signal?: AbortSignal;
    onProgress?: (written: number, total: number) => void;
    /** Test hook to simulate storage write failure during staging */
    simulateStageErrorAt?: number;
    /** Test hook to override staging lease TTL in milliseconds */
    leaseTtlMs?: number;
  } = {},
): Promise<StoredCrate> {
  if (options.signal?.aborted) {
    throw createAbortError();
  }

  const crateId = options.replaceCrateId ?? options.fixedId ?? generateId('crate');
  const revisionId = generateId('rev');
  const crateRevisionKey = `${crateId}::${revisionId}`;
  const fileEntries = Array.from(parsed.files.entries());
  const totalFiles = fileEntries.length;
  const leaseTtlMs = options.leaseTtlMs ?? STAGING_LEASE_TTL_MS;

  const makeLease = (): StagingLease => ({
    crateRevisionKey,
    crateId,
    revisionId,
    expiresAt: Date.now() + leaseTtlMs,
  });

  const db = await openDb();
  let action: CrateSyncMessage['action'] = 'saved';
  let hasLeaseOrStaged = false;

  try {
    // Register a persistent staging lease before writing any blobs so concurrent
    // tabs running cleanupOrphanRevisions() will not delete our in-flight revision.
    await putStagingLease(db, makeLease());
    hasLeaseOrStaged = true;

    // Phase 1: Stage blobs in bounded transactions so large crates never hold
    // hundreds of megabytes of pending writes in a single IDB transaction.
    let offset = 0;
    while (offset < totalFiles) {
      if (options.signal?.aborted) {
        throw createAbortError();
      }

      const batch: BlobRecord[] = [];
      let batchBytes = 0;
      const batchStartIndex = offset;

      while (offset < totalFiles) {
        const [path, blob] = fileEntries[offset]!;
        // Check size budget before reading the next blob so oversized files get isolated.
        if (
          batch.length >= STAGE_BATCH_MAX_FILES ||
          (batch.length > 0 && batchBytes + blob.size > STAGE_BATCH_MAX_BYTES)
        ) {
          break;
        }
        const data = await readBlobToArrayBuffer(blob);
        if (options.signal?.aborted) {
          throw createAbortError();
        }
        batch.push({
          key: makeBlobKey(crateId, revisionId, path),
          crateId,
          revisionId,
          crateRevisionKey,
          path,
          data,
          mimeType: blob.type || 'application/octet-stream',
        });
        batchBytes += Math.max(blob.size, data.byteLength);
        offset += 1;
      }

      await new Promise<void>((resolve, reject) => {
        if (options.signal?.aborted) {
          reject(createAbortError());
          return;
        }
        const tx = db.transaction([BLOBS_STORE, STAGING_STORE], 'readwrite');
        const blobs = tx.objectStore(BLOBS_STORE);
        const staging = tx.objectStore(STAGING_STORE);
        let settled = false;
        const cleanupAbort = () => {
          options.signal?.removeEventListener('abort', onAbort);
        };
        const onAbort = () => {
          if (settled) return;
          settled = true;
          cleanupAbort();
          reject(createAbortError());
          try {
            tx.abort();
          } catch {
            // Transaction may already be finishing.
          }
        };
        options.signal?.addEventListener('abort', onAbort, { once: true });

        tx.onabort = () => {
          if (settled) return;
          settled = true;
          cleanupAbort();
          reject(tx.error ?? new Error('Storage transaction aborted.'));
        };
        tx.oncomplete = () => {
          if (settled) return;
          settled = true;
          cleanupAbort();
          resolve();
        };

        // Refresh lease TTL on every batch so long imports stay protected.
        staging.put(makeLease());

        let i = 0;
        const writeNext = () => {
          if (settled || i === batch.length) return;
          const globalIndex = batchStartIndex + i;
          if (globalIndex === options.simulateStageErrorAt) {
            settled = true;
            cleanupAbort();
            reject(new DOMException('Simulated quota exceeded', 'QuotaExceededError'));
            tx.abort();
            return;
          }
          blobs.put(batch[i++]!).onsuccess = writeNext;
        };
        writeNext();
      });

      // Drop batch references immediately so GC can reclaim ArrayBuffers between batches.
      batch.length = 0;
      options.onProgress?.(offset, totalFiles);
    }

    if (options.signal?.aborted) {
      throw createAbortError();
    }

    // Phase 2: Atomically verify staged blob count, switch crate metadata, clear lease, and prune old blobs.
    const saved = await new Promise<StoredCrate>((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(createAbortError());
        return;
      }
      const tx = db.transaction([CRATES_STORE, BLOBS_STORE, STAGING_STORE], 'readwrite');
      const crates = tx.objectStore(CRATES_STORE);
      const blobs = tx.objectStore(BLOBS_STORE);
      const staging = tx.objectStore(STAGING_STORE);
      const read = crates.get(crateId);
      let settled = false;
      const cleanupAbort = () => {
        options.signal?.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanupAbort();
        reject(createAbortError());
        try {
          tx.abort();
        } catch {
          // Transaction may already be committing.
        }
      };
      options.signal?.addEventListener('abort', onAbort, { once: true });

      tx.onabort = () => {
        if (settled) return;
        settled = true;
        cleanupAbort();
        reject(tx.error ?? new Error('Storage transaction aborted.'));
      };
      read.onsuccess = () => {
        if (settled) return;
        const existing = read.result as StoredCrate | undefined;
        if (existing && options.fixedId && options.isBuiltIn) {
          // Another tab initialized the demo while we were staging; discard our staged revision.
          staging.delete(crateRevisionKey);
          const stagedKeys = blobs.index('byRevision').openKeyCursor(crateRevisionKey);
          stagedKeys.onsuccess = () => {
            const cursor = stagedKeys.result;
            if (cursor) {
              blobs.delete(cursor.primaryKey);
              cursor.continue();
            }
          };
          tx.oncomplete = () => {
            if (settled) return;
            settled = true;
            cleanupAbort();
            resolve(existing);
          };
          return;
        }
        if (options.replaceCrateId && !existing) {
          settled = true;
          cleanupAbort();
          reject(new Error('The crate was deleted in another tab. Import it again.'));
          tx.abort();
          return;
        }

        const countReq = blobs.index('byRevision').count(crateRevisionKey);
        countReq.onsuccess = () => {
          if (settled) return;
          if (countReq.result !== totalFiles) {
            settled = true;
            cleanupAbort();
            reject(
              new Error(
                'Staged crate files were interrupted before saving finished. Please import the crate again.',
              ),
            );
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
          staging.delete(crateRevisionKey);
          tx.oncomplete = () => {
            if (settled) return;
            settled = true;
            cleanupAbort();
            resolve(stored);
          };
          crates.put(stored);
        };
      };
    });

    hasLeaseOrStaged = false;
    if (saved.activeRevisionId === revisionId) {
      broadcastSync({ type: 'crates-changed', crateId, action });
    }
    return saved;
  } catch (err) {
    if (hasLeaseOrStaged) {
      await deleteRevisionAndLease(db, crateRevisionKey).catch(() => {});
    }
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
      const tx = db.transaction([CRATES_STORE, BLOBS_STORE, STAGING_STORE], 'readwrite');
      const blobs = tx.objectStore(BLOBS_STORE);
      const staging = tx.objectStore(STAGING_STORE);
      const cratesReq = tx.objectStore(CRATES_STORE).getAll();
      let removed = 0;

      cratesReq.onsuccess = () => {
        const protectedPairs = new Set(
          (cratesReq.result as StoredCrate[]).map(
            (crate) => `${crate.id}::${crate.activeRevisionId}`,
          ),
        );
        const leasesReq = staging.getAll();
        leasesReq.onsuccess = () => {
          const now = Date.now();
          for (const lease of leasesReq.result as StagingLease[]) {
            if (lease.expiresAt > now) {
              protectedPairs.add(lease.crateRevisionKey);
            } else {
              staging.delete(lease.crateRevisionKey);
            }
          }

          // Inspect index keys without loading every saved audio file into memory.
          const keys = blobs.index('byRevision').openKeyCursor();
          keys.onsuccess = () => {
            const cursor = keys.result;
            if (!cursor) return;
            if (!protectedPairs.has(cursor.key as string)) {
              blobs.delete(cursor.primaryKey);
              removed += 1;
            }
            cursor.continue();
          };
        };
      };
      tx.oncomplete = () => resolve(removed);
      tx.onabort = () => reject(tx.error ?? new Error('Crate cleanup aborted.'));
    });
  } finally {
    db.close();
  }
}
