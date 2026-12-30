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

function scoreField(queryNorm: string, tokens: string[], fieldValue: string, weight: number): number {
  const fieldNorm = normalizeText(fieldValue);
  if (!fieldNorm) return 0;

  if (fieldNorm === queryNorm) return 120 * weight;
  if (fieldNorm.startsWith(queryNorm)) return 95 * weight;
  if (fieldNorm.includes(queryNorm)) return 75 * weight;

  if (tokens.length > 1 && tokens.every((tok) => fieldNorm.includes(tok))) {
    return 70 * weight;
  }

  const sub = subsequenceScore(queryNorm.replace(/\s+/g, ''), fieldNorm.replace(/\s+/g, ''));
  return sub * weight;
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

  const queryNorm = normalizeText(query);
  const tokens = queryNorm ? queryNorm.split(' ') : [];

  const matches: SearchMatch[] = [];

  for (const track of tracks) {
    const alreadyGuessed = guessedTrackIds.has(track.id);
    const needsDisambiguation = (titleCounts.get(normalizeText(track.title)) ?? 0) > 1;

    if (!queryNorm) {
      matches.push({
        track,
        score: alreadyGuessed ? 0 : 1,
        alreadyGuessed,
        needsDisambiguation,
      });
      continue;
    }

    const combined = `${track.artist} ${track.title} ${track.album ?? ''}`;
    let best = Math.max(
      scoreField(queryNorm, tokens, track.title, 1.25),
      scoreField(queryNorm, tokens, track.artist, 1.1),
      scoreField(queryNorm, tokens, combined, 1.0),
      track.album ? scoreField(queryNorm, tokens, track.album, 0.7) : 0,
    );

    for (const alias of track.aliases) {
      const aliasScore = scoreField(queryNorm, tokens, alias, 1.15);
      if (aliasScore > best) best = aliasScore;
    }

    if (best > 0) {
      matches.push({
        track,
        score: best,
        alreadyGuessed,
        needsDisambiguation,
      });
    }
  }

  matches.sort((a, b) => {
    if (a.alreadyGuessed !== b.alreadyGuessed) {
      return a.alreadyGuessed ? 1 : -1;
    }
    if (b.score !== a.score) return b.score - a.score;
    const artistCmp = a.track.artist.localeCompare(b.track.artist);
    if (artistCmp !== 0) return artistCmp;
    return a.track.title.localeCompare(b.track.title);
  });

  return matches.slice(0, limit);
}
