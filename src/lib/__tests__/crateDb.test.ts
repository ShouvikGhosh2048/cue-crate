import { beforeEach, describe, expect, it } from 'vitest';
import {
  cleanupOrphanRevisions,
  deleteCrate,
  getCrate,
  getCrateBlob,
  listCrates,
  recordRoundResultAtomic,
  saveCrateAtomic,
  StorageQuotaError,
} from '../crateDb';
import { DEFAULT_STEP_DURATIONS, type ParsedZipCrate } from '../../types/crate';

function makeParsedCrate(name: string, fileCount = 2): ParsedZipCrate {
  const files = new Map<string, Blob>();
  const tracks = [];
  for (let i = 0; i < fileCount; i++) {
    const path = `audio/track-${i}.wav`;
    files.set(path, new Blob([new Uint8Array([1, 2, 3, i])], { type: 'audio/wav' }));
    tracks.push({
      id: `t-${i}`,
      file: path,
      title: `Track ${i}`,
      artist: `Artist ${i}`,
      tags: ['test'],
      aliases: [],
    });
  }
  return {
    manifest: {
      version: 1,
      name,
      defaultCueMode: 'intro',
      stepDurations: DEFAULT_STEP_DURATIONS,
      tracks,
    },
    files,
    totalBytes: fileCount * 4,
    report: { importedCount: fileCount, skippedTracks: [], warnings: [] },
  };
}

describe('crateDb atomic persistence', () => {
  beforeEach(async () => {
    const existing = await listCrates();
    for (const c of existing) {
      await deleteCrate(c.id);
    }
  });

  it('rolls back staged blobs on quota failure and preserves existing crate intact', async () => {
    const initial = await saveCrateAtomic(makeParsedCrate('Original Crate', 2));
    const initialRev = initial.activeRevisionId;

    await expect(
      saveCrateAtomic(makeParsedCrate('Updated Crate', 3), {
        replaceCrateId: initial.id,
        simulateStageErrorAt: 1,
      }),
    ).rejects.toBeInstanceOf(StorageQuotaError);

    // Existing crate metadata and blobs must remain completely intact
    const afterFailure = await getCrate(initial.id);
    expect(afterFailure).not.toBeNull();
    expect(afterFailure!.manifest.name).toBe('Original Crate');
    expect(afterFailure!.activeRevisionId).toBe(initialRev);

    const blob0 = await getCrateBlob(initial.id, initialRev, 'audio/track-0.wav');
    expect(blob0).not.toBeNull();

    // No orphan blobs should be left over after rollback
    const swept = await cleanupOrphanRevisions();
    expect(swept).toBe(0);
  });

  it('replaces crate atomically, cleans old revision, and preserves stats', async () => {
    const saved = await saveCrateAtomic(makeParsedCrate('Deck A', 1));
    const oldRev = saved.activeRevisionId;

    const stats1 = await recordRoundResultAtomic(saved.id, {
      won: true,
      winningStageIndex: 1,
    });
    expect(stats1!.currentStreak).toBe(1);
    expect(stats1!.bestStreak).toBe(1);
    expect(stats1!.distribution[1]).toBe(1);

    const replaced = await saveCrateAtomic(makeParsedCrate('Deck A v2', 1), {
      replaceCrateId: saved.id,
    });
    expect(replaced.activeRevisionId).not.toBe(oldRev);
    expect(replaced.stats.currentStreak).toBe(1);

    // Old revision blob was cleaned up
    const oldBlob = await getCrateBlob(saved.id, oldRev, 'audio/track-0.wav');
    expect(oldBlob).toBeNull();

    // New revision blob is readable
    const newBlob = await getCrateBlob(
      saved.id,
      replaced.activeRevisionId,
      'audio/track-0.wav',
    );
    expect(newBlob).not.toBeNull();
  });

  it('keeps a result recorded while replacement files are being read', async () => {
    const saved = await saveCrateAtomic(makeParsedCrate('Original'));
    const replacement = makeParsedCrate('Updated');
    const blob = replacement.files.get('audio/track-0.wav')!;
    blob.arrayBuffer = async () => {
      await recordRoundResultAtomic(saved.id, { won: true });
      return new ArrayBuffer(4);
    };
    const updated = await saveCrateAtomic(replacement, { replaceCrateId: saved.id });
    expect(updated.stats.won).toBe(1);
    expect(await cleanupOrphanRevisions()).toBe(0);
  });

  it('does not replace an already initialized demo in a second tab', async () => {
    const options = { fixedId: 'demo', isBuiltIn: true };
    const [a, b] = await Promise.all([
      saveCrateAtomic(makeParsedCrate('Demo'), options),
      saveCrateAtomic(makeParsedCrate('Demo'), options),
    ]);
    expect(a.activeRevisionId).toBe(b.activeRevisionId);
    expect(await getCrateBlob(a.id, a.activeRevisionId, 'audio/track-0.wav')).not.toBeNull();
    expect(await cleanupOrphanRevisions()).toBe(0);
  });

  it('stages large crates across multiple batches and rolls back earlier batches on failure', async () => {
    const progressCalls: Array<[number, number]> = [];
    const saved = await saveCrateAtomic(makeParsedCrate('Large Crate', 55), {
      onProgress: (written, total) => progressCalls.push([written, total]),
    });
    expect(progressCalls.length).toBeGreaterThanOrEqual(2);
    expect(progressCalls[progressCalls.length - 1]).toEqual([55, 55]);
    expect(await getCrateBlob(saved.id, saved.activeRevisionId, 'audio/track-54.wav')).not.toBeNull();

    // Fail during batch 2 (> 40 files) and ensure batch 1 blobs are rolled back cleanly
    await expect(
      saveCrateAtomic(makeParsedCrate('Large Crate v2', 55), {
        replaceCrateId: saved.id,
        simulateStageErrorAt: 45,
      }),
    ).rejects.toBeInstanceOf(StorageQuotaError);

    const stillIntact = await getCrate(saved.id);
    expect(stillIntact!.manifest.name).toBe('Large Crate');
    expect(stillIntact!.activeRevisionId).toBe(saved.activeRevisionId);
    expect(await cleanupOrphanRevisions()).toBe(0);
  });

  it('protects in-flight batched staging from concurrent cleanupOrphanRevisions', async () => {
    const initial = await saveCrateAtomic(makeParsedCrate('Original', 2));
    const replacement = makeParsedCrate('Replacement 55', 55);

    let cleanedDuringStage = -1;
    let cleanupPromise: Promise<void> | null = null;
    const replaced = await saveCrateAtomic(replacement, {
      replaceCrateId: initial.id,
      onProgress: (written) => {
        if (written === 40 && !cleanupPromise) {
          cleanupPromise = cleanupOrphanRevisions().then((removed) => {
            cleanedDuringStage = removed;
          });
        }
      },
    });
    await cleanupPromise;

    expect(cleanedDuringStage).toBe(0);
    expect(replaced.manifest.name).toBe('Replacement 55');
    // Both batch-1 and batch-2 files must still exist after commit
    expect(await getCrateBlob(replaced.id, replaced.activeRevisionId, 'audio/track-0.wav')).not.toBeNull();
    expect(await getCrateBlob(replaced.id, replaced.activeRevisionId, 'audio/track-39.wav')).not.toBeNull();
    expect(await getCrateBlob(replaced.id, replaced.activeRevisionId, 'audio/track-54.wav')).not.toBeNull();
    // Original revision was cleaned up cleanly
    expect(await getCrateBlob(initial.id, initial.activeRevisionId, 'audio/track-0.wav')).toBeNull();
    expect(await cleanupOrphanRevisions()).toBe(0);
  });

  it('aborts commit without corrupting existing crate if staged files vanish before commit', async () => {
    const initial = await saveCrateAtomic(makeParsedCrate('Safe Original', 2));
    const replacement = makeParsedCrate('Interrupted 55', 55);

    // Wait for cleanup after batch 1 completes with an expired lease so batch 1 blobs are swept.
    const batch2FirstBlob = replacement.files.get('audio/track-40.wav')!;
    batch2FirstBlob.arrayBuffer = async () => {
      const removed = await cleanupOrphanRevisions();
      expect(removed).toBe(40);
      return new Uint8Array([1, 2, 3, 40]).buffer;
    };

    await expect(
      saveCrateAtomic(replacement, {
        replaceCrateId: initial.id,
        leaseTtlMs: -1,
      }),
    ).rejects.toThrow(/interrupted/i);

    // Original crate and blobs remain 100% intact
    const intact = await getCrate(initial.id);
    expect(intact!.manifest.name).toBe('Safe Original');
    expect(intact!.activeRevisionId).toBe(initial.activeRevisionId);
    expect(await getCrateBlob(initial.id, initial.activeRevisionId, 'audio/track-0.wav')).not.toBeNull();
    expect(await cleanupOrphanRevisions()).toBe(0);
  });

  it('rolls back staged blobs when aborted via AbortSignal and isolates oversized files by budget', async () => {
    const initial = await saveCrateAtomic(makeParsedCrate('Base', 1));
    const replacement = makeParsedCrate('Aborted 55', 55);
    const controller = new AbortController();

    await expect(
      saveCrateAtomic(replacement, {
        replaceCrateId: initial.id,
        signal: controller.signal,
        onProgress: (written) => {
          if (written === 40) controller.abort();
        },
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    const intact = await getCrate(initial.id);
    expect(intact!.manifest.name).toBe('Base');
    expect(await cleanupOrphanRevisions()).toBe(0);

    // Verify pre-read 32 MiB budget splits before an oversized file is read
    const budgeted = makeParsedCrate('Budgeted', 3);
    const fakeSizedBlob = (reportedSize: number): Blob => {
      const real = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/wav' });
      Object.defineProperty(real, 'size', { value: reportedSize });
      return real;
    };
    budgeted.files.set('audio/track-0.wav', fakeSizedBlob(20 * 1024 * 1024));
    budgeted.files.set('audio/track-1.wav', fakeSizedBlob(20 * 1024 * 1024));
    budgeted.files.set('audio/track-2.wav', fakeSizedBlob(5 * 1024 * 1024));

    const batchEnds: number[] = [];
    await saveCrateAtomic(budgeted, {
      onProgress: (written) => batchEnds.push(written),
    });
    // track-0 (20 MiB) alone -> batch 1 ends at 1; track-1 (20 MiB) + track-2 (5 MiB) -> batch 2 ends at 3
    expect(batchEnds).toEqual([1, 3]);
  });
});
