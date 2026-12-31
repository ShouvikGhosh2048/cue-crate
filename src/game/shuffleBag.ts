import type { TagFilterGroups, TrackItem } from '../types/crate';

export function normalizeTagGroups(
  tagGroups: readonly (readonly string[])[],
): TagFilterGroups {
  const result: TagFilterGroups = [];
  for (const group of tagGroups) {
    const seen = new Set<string>();
    const cleaned: string[] = [];
    for (const raw of group) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const key = trimmed.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        cleaned.push(trimmed);
      }
    }
    if (cleaned.length > 0) {
      result.push(cleaned);
    }
  }
  return result;
}

export function canonicalTagGroupsSignature(
  tagGroups: readonly (readonly string[])[],
): string {
  const canonicalGroups: string[][] = [];
  const seenGroupKeys = new Set<string>();

  for (const group of tagGroups) {
    const seen = new Set<string>();
    const lowered: string[] = [];
    for (const raw of group) {
      const key = raw.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      lowered.push(key);
    }
    if (lowered.length === 0) continue;
    lowered.sort();
    const groupKey = JSON.stringify(lowered);
    if (!seenGroupKeys.has(groupKey)) {
      seenGroupKeys.add(groupKey);
      canonicalGroups.push(lowered);
    }
  }

  if (canonicalGroups.length === 0) {
    return '[]';
  }

  canonicalGroups.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return JSON.stringify(canonicalGroups);
}

export function tagGroupsEqual(
  a: readonly (readonly string[])[],
  b: readonly (readonly string[])[],
): boolean {
  return canonicalTagGroupsSignature(a) === canonicalTagGroupsSignature(b);
}

/**
 * Conjunctive Normal Form (AND of OR-groups):
 * A track matches when it contains at least one tag from EVERY non-empty group.
 * Example: [["anime opening"], ["naruto", "dbz"]] => (anime opening) AND (naruto OR dbz).
 */
export function filterTracksByTagGroups(
  tracks: TrackItem[],
  tagGroups: readonly (readonly string[])[],
): TrackItem[] {
  const groupSets: Array<Set<string>> = [];
  for (const group of tagGroups) {
    const set = new Set<string>();
    for (const raw of group) {
      const key = raw.trim().toLowerCase();
      if (key) set.add(key);
    }
    if (set.size > 0) {
      groupSets.push(set);
    }
  }

  if (groupSets.length === 0) return tracks;

  return tracks.filter((track) => {
    const trackTagSet = new Set(track.tags.map((t) => t.trim().toLowerCase()));
    return groupSets.every((groupSet) => {
      for (const requiredTag of groupSet) {
        if (trackTagSet.has(requiredTag)) return true;
      }
      return false;
    });
  });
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

export const MAX_SHUFFLE_BAGS = 8;

export function updateBoundedShuffleBag(
  bags: Map<string, string[]>,
  key: string,
  nextBag: string[],
  maxBags = MAX_SHUFFLE_BAGS,
): void {
  bags.delete(key);
  bags.set(key, nextBag);
  while (bags.size > maxBags) {
    const oldestKey = bags.keys().next().value;
    if (oldestKey === undefined) break;
    bags.delete(oldestKey);
  }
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
