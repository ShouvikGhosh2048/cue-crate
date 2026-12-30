import { describe, expect, it } from 'vitest';
import {
  createRound,
  markStatsRecorded,
  submitSkip,
  submitTrackGuess,
} from '../reducer';
import { drawNextTrackId, filterTracksByTags } from '../shuffleBag';
import { normalizeArtist, searchTracks } from '../../lib/search';
import { DEFAULT_STEP_DURATIONS, type TrackItem } from '../../types/crate';
import { loadPersistedRound, savePersistedRound } from '../../lib/persistence';

const TRACKS: TrackItem[] = [
  {
    id: 't1',
    file: 'a.mp3',
    title: 'Ode to Joy',
    artist: 'Ludwig van Beethoven',
    album: 'Symphony No. 9',
    tags: ['classical', 'german'],
    aliases: ['Beethoven 9th'],
  },
  {
    id: 't2',
    file: 'b.mp3',
    title: 'Für Elise',
    artist: 'Ludwig van Beethoven',
    album: 'Bagatelle',
    tags: ['classical', 'piano'],
    aliases: [],
  },
  {
    id: 't3',
    file: 'c.mp3',
    title: 'Ode to Joy',
    artist: 'Another Orchestra',
    album: 'Live Tribute',
    tags: ['orchestral'],
    aliases: [],
  },
];

describe('gameplay reducer, search, shuffle bag, and reload persistence', () => {
  it('scores exact, right-artist, miss, prevents duplicates, and ends on 6th attempt', () => {
    let round = createRound({
      crateId: 'c1',
      revisionId: 'r1',
      trackId: 't1',
      cueMode: 'intro',
      stepDurations: DEFAULT_STEP_DURATIONS,
      activeTags: [],
    });

    // Same artist, wrong track
    round = submitTrackGuess(round, TRACKS[1]!, TRACKS[0]!);
    expect(round.guesses).toHaveLength(1);
    expect(round.guesses[0]).toMatchObject({ kind: 'guess', outcome: 'artist' });
    expect(round.status).toBe('playing');

    // Duplicate track ID is ignored
    const afterDup = submitTrackGuess(round, TRACKS[1]!, TRACKS[0]!);
    expect(afterDup.guesses).toHaveLength(1);

    // Wrong artist & wrong track (even with same title)
    round = submitTrackGuess(round, TRACKS[2]!, TRACKS[0]!);
    expect(round.guesses[1]).toMatchObject({ kind: 'guess', outcome: 'miss' });

    // Skip through to attempt 6 -> immediate loss
    round = submitSkip(round); // 3
    round = submitSkip(round); // 4
    round = submitSkip(round); // 5
    expect(round.status).toBe('playing');
    round = submitSkip(round); // 6
    expect(round.status).toBe('lost');
    expect(round.guesses).toHaveLength(6);

    // Further guesses/skips are no-ops
    expect(submitTrackGuess(round, TRACKS[0]!, TRACKS[0]!).status).toBe('lost');

    // Stats recorded flag flips once
    const marked = markStatsRecorded(round);
    expect(marked.statsRecorded).toBe(true);
    expect(markStatsRecorded(marked)).toBe(marked);
  });

  it('uses OR semantics for tag filters and avoids immediate repeats on shuffle refill', () => {
    const filtered = filterTracksByTags(TRACKS, ['piano', 'orchestral']);
    expect(filtered.map((t) => t.id)).toEqual(['t2', 't3']);

    // 1-track pool works without looping
    const single = drawNextTrackId(['t1'], [], 't1');
    expect(single.nextTrackId).toBe('t1');

    // Multi-track refill never immediately repeats lastPlayedTrackId
    for (let trial = 0; trial < 20; trial++) {
      const draw = drawNextTrackId(['t1', 't2'], [], 't1');
      expect(draw.nextTrackId).toBe('t2');
    }
  });

  it('searches aliases and flags duplicate titles for disambiguation', () => {
    const aliasMatches = searchTracks(TRACKS, 'Beethoven 9th', new Set());
    expect(aliasMatches[0]?.track.id).toBe('t1');
    expect(aliasMatches[0]?.needsDisambiguation).toBe(true);
  });

  it('keeps distinct non-Latin artists and titles searchable', () => {
    const tracks = [
      { ...TRACKS[0]!, title: '夜空', artist: '月' },
      { ...TRACKS[1]!, title: '清晨', artist: '日' },
    ];
    expect(normalizeArtist('月')).not.toBe(normalizeArtist('日'));
    expect(searchTracks(tracks, '清晨', new Set()).map((m) => m.track.id)).toEqual(['t2']);
  });

  it('persists and restores active round state cleanly across reload', () => {
    const round = submitSkip(
      createRound({
        crateId: 'persist-test',
        revisionId: 'rev-1',
        trackId: 't1',
        cueMode: 'random',
        stepDurations: DEFAULT_STEP_DURATIONS,
        activeTags: ['classical'],
      }),
    );
    const frozen = { ...round, cueOffset: 12.5 };
    savePersistedRound(frozen);

    const loaded = loadPersistedRound('persist-test');
    expect(loaded).toEqual(frozen);
  });
});
