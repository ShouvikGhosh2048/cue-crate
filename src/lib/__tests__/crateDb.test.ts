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
  });
});
