import type { TrackItem } from '../types/crate';

export function normalizeText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{M}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeArtist(artist: string): string {
  const base = normalizeText(artist)
    .replace(/\b(feat|featuring|ft)\b.*$/i, '')
    .replace(/^the\s+/, '')
    .trim();
  return base || normalizeText(artist);
}

export interface SearchMatch {
  track: TrackItem;
  score: number;
  alreadyGuessed: boolean;
  needsDisambiguation: boolean;
}

interface FieldScore {
  score: number;
  strong: boolean;
}

function subsequenceScore(needle: string, haystack: string): number {
  if (!needle || !haystack) return 0;
  let ni = 0;
  let consecutive = 0;
  let maxConsecutive = 0;

  for (let hi = 0; hi < haystack.length && ni < needle.length; hi++) {
    if (haystack[hi] === needle[ni]) {
      ni += 1;
      consecutive += 1;
      if (consecutive > maxConsecutive) maxConsecutive = consecutive;
    } else {
      consecutive = 0;
    }
  }

  if (ni !== needle.length) return 0;
  return 20 + Math.min(25, maxConsecutive * 4);
}

function scoreField(
  queryNorm: string,
  tokens: string[],
  fieldValue: string,
  weight: number,
): FieldScore {
  const fieldNorm = normalizeText(fieldValue);
  if (!fieldNorm) return { score: 0, strong: false };

  if (fieldNorm === queryNorm) return { score: 120 * weight, strong: true };
  if (fieldNorm.startsWith(queryNorm)) return { score: 95 * weight, strong: true };
  if (fieldNorm.includes(queryNorm)) return { score: 75 * weight, strong: true };

  if (tokens.length > 1 && tokens.every((tok) => fieldNorm.includes(tok))) {
    return { score: 70 * weight, strong: true };
  }

  const sub = subsequenceScore(
    queryNorm.replace(/\s+/g, ''),
    fieldNorm.replace(/\s+/g, ''),
  );
  return { score: sub * weight, strong: false };
}

export function searchTracks(
  tracks: TrackItem[],
  query: string,
  guessedTrackIds: ReadonlySet<string>,
  limit = 12,
): SearchMatch[] {
  // Detect duplicate normalized titles so UI disambiguates with artist and album
  const titleCounts = new Map<string, number>();
  for (const track of tracks) {
    const key = normalizeText(track.title);
    titleCounts.set(key, (titleCounts.get(key) ?? 0) + 1);
  }

  const trimmedRaw = query.trim();
  const queryNorm = normalizeText(trimmedRaw);
  const tokens = queryNorm ? queryNorm.split(' ') : [];
  const rawLower = trimmedRaw.toLowerCase();

  type Candidate = SearchMatch & { strong: boolean };
  const candidates: Candidate[] = [];

  for (const track of tracks) {
    const alreadyGuessed = guessedTrackIds.has(track.id);
    const needsDisambiguation =
      (titleCounts.get(normalizeText(track.title)) ?? 0) > 1;

    if (!trimmedRaw) {
      candidates.push({
        track,
        score: alreadyGuessed ? 0 : 1,
        alreadyGuessed,
        needsDisambiguation,
        strong: true,
      });
      continue;
    }

    // Punctuation-only queries (e.g. "???" or "!!!") normalize to empty; fall back to raw substring match
    if (!queryNorm) {
      const rawFields = [
        track.title,
        track.artist,
        track.album ?? '',
        ...track.aliases,
      ];
      if (rawFields.some((f) => f.toLowerCase().includes(rawLower))) {
        candidates.push({
          track,
          score: alreadyGuessed ? 10 : 75,
          alreadyGuessed,
          needsDisambiguation,
          strong: true,
        });
      }
      continue;
    }

    const combined = `${track.artist} ${track.title} ${track.album ?? ''}`;
    const fieldScores: FieldScore[] = [
      scoreField(queryNorm, tokens, track.title, 1.25),
      scoreField(queryNorm, tokens, track.artist, 1.1),
      scoreField(queryNorm, tokens, combined, 1.0),
    ];
    if (track.album) {
      fieldScores.push(scoreField(queryNorm, tokens, track.album, 0.7));
    }
    for (const alias of track.aliases) {
      fieldScores.push(scoreField(queryNorm, tokens, alias, 1.15));
    }

    let bestStrong = 0;
    let bestWeak = 0;
    for (const fs of fieldScores) {
      if (fs.strong) {
        if (fs.score > bestStrong) bestStrong = fs.score;
      } else if (fs.score > bestWeak) {
        bestWeak = fs.score;
      }
    }

    if (bestStrong > 0) {
      candidates.push({
        track,
        score: bestStrong,
        alreadyGuessed,
        needsDisambiguation,
        strong: true,
      });
    } else if (bestWeak > 0) {
      candidates.push({
        track,
        score: bestWeak,
        alreadyGuessed,
        needsDisambiguation,
        strong: false,
      });
    }
  }

  // Drop unrelated subsequence-only noise whenever any strong match exists (including already-guessed tracks)
  const hasStrongMatch = candidates.some((c) => c.strong);
  const filtered = hasStrongMatch
    ? candidates.filter((c) => c.strong)
    : candidates;

  filtered.sort((a, b) => {
    if (a.alreadyGuessed !== b.alreadyGuessed) {
      return a.alreadyGuessed ? 1 : -1;
    }
    if (b.score !== a.score) return b.score - a.score;
    const artistCmp = a.track.artist.localeCompare(b.track.artist);
    if (artistCmp !== 0) return artistCmp;
    return a.track.title.localeCompare(b.track.title);
  });

  return filtered.slice(0, limit).map(({ strong: _strong, ...match }) => match);
}
