import type { TrackItem } from '../types/crate';

export function filterTracksByTags(
  tracks: TrackItem[],
  selectedTags: readonly string[],
): TrackItem[] {
  if (selectedTags.length === 0) return tracks;
  const normalizedSelected = new Set(selectedTags.map((t) => t.trim().toLowerCase()));
  return tracks.filter((track) =>
    track.tags.some((tag) => normalizedSelected.has(tag.trim().toLowerCase())),
  );
}

export function collectCrateTags(tracks: TrackItem[]): Array<{ tag: string; count: number }> {
  const counts = new Map<string, { tag: string; count: number }>();
  for (const track of tracks) {
    const seenOnTrack = new Set<string>();
    for (const tag of track.tags) {
      const key = tag.trim().toLowerCase();
      if (!key || seenOnTrack.has(key)) continue;
      seenOnTrack.add(key);
      const existing = counts.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        counts.set(key, { tag: tag.trim(), count: 1 });
      }
    }
  }

  return Array.from(counts.values()).sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return a.tag.localeCompare(b.tag);
  });
}

export function shuffleArray<T>(items: readonly T[], rng: () => number = Math.random): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i]!;
    arr[i] = arr[j]!;
    arr[j] = tmp;
  }
  return arr;
}

export interface ShuffleDrawResult {
  nextTrackId: string | null;
  nextBag: string[];
}

export function drawNextTrackId(
  poolTrackIds: readonly string[],
  existingBag: readonly string[],
  lastPlayedTrackId: string | null,
  rng: () => number = Math.random,
): ShuffleDrawResult {
  if (poolTrackIds.length === 0) {
    return { nextTrackId: null, nextBag: [] };
  }

  // Explicit single-track pool handling
  if (poolTrackIds.length === 1) {
    return { nextTrackId: poolTrackIds[0]!, nextBag: [] };
  }

  const poolSet = new Set(poolTrackIds);
  let bag = existingBag.filter((id) => poolSet.has(id));

  if (bag.length === 0) {
    bag = shuffleArray(poolTrackIds, rng);
    // Avoid immediate repeat across shuffle refills when pool has > 1 tracks
    if (lastPlayedTrackId && bag[0] === lastPlayedTrackId && bag.length > 1) {
      const swapIndex = 1 + Math.floor(rng() * (bag.length - 1));
      const tmp = bag[0]!;
      bag[0] = bag[swapIndex]!;
      bag[swapIndex] = tmp;
    }
  }

  const nextTrackId = bag[0]!;
  return {
    nextTrackId,
    nextBag: bag.slice(1),
  };
}
