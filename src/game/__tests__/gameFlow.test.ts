import { describe, expect, it } from 'vitest';
import {
  applyDecodedCue,
  createRound,
  markStatsRecorded,
  submitSkip,
  submitTrackGuess,
} from '../reducer';
import {
  canonicalTagGroupsSignature,
  drawNextTrackId,
  filterTracksByTagGroups,
  MAX_SHUFFLE_BAGS,
  tagGroupsEqual,
  updateBoundedShuffleBag,
} from '../shuffleBag';
import { normalizeArtist, searchTracks } from '../../lib/search';
import { DEFAULT_STEP_DURATIONS, type RoundState, type TrackItem } from '../../types/crate';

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

const ANIME_TRACKS: TrackItem[] = [
  {
    id: 'a1',
    file: '1.mp3',
    title: 'Blue Bird',
    artist: 'Ikimonogakari',
    tags: ['anime opening', 'naruto'],
    aliases: [],
  },
  {
    id: 'a2',
    file: '2.mp3',
    title: 'Wind',
    artist: 'Akeboshi',
    tags: ['anime ending', 'naruto'],
    aliases: [],
  },
  {
    id: 'a3',
    file: '3.mp3',
    title: 'Cha-La Head-Cha-La',
    artist: 'Hironobu Kageyama',
    tags: ['anime opening', 'dbz'],
    aliases: [],
  },
  {
    id: 'a4',
    file: '4.mp3',
    title: 'Unravel',
    artist: 'TK',
    tags: ['anime opening', 'tokyo ghoul'],
    aliases: [],
  },
];

describe('gameplay reducer, search, AND/OR tag filters, and shuffle bag', () => {

  it('scores exact, right-artist, miss, prevents duplicates, and ends on 6th attempt', () => {
    let round = createRound({
      revisionId: 'r1',
      trackId: 't1',
      cueMode: 'intro',
      stepDurations: DEFAULT_STEP_DURATIONS,
      activeTagGroups: [],
    });

    round = submitTrackGuess(round, TRACKS[1]!, TRACKS[0]!);
    expect(round.guesses).toHaveLength(1);
    expect(round.guesses[0]).toMatchObject({ kind: 'guess', outcome: 'artist' });
    expect(round.status).toBe('playing');

    const afterDup = submitTrackGuess(round, TRACKS[1]!, TRACKS[0]!);
    expect(afterDup.guesses).toHaveLength(1);

    round = submitTrackGuess(round, TRACKS[2]!, TRACKS[0]!);
    expect(round.guesses[1]).toMatchObject({ kind: 'guess', outcome: 'miss' });

    round = submitSkip(round);
    round = submitSkip(round);
    round = submitSkip(round);
    expect(round.status).toBe('playing');
    round = submitSkip(round);
    expect(round.status).toBe('lost');
    expect(round.guesses).toHaveLength(6);

    expect(submitTrackGuess(round, TRACKS[0]!, TRACKS[0]!).status).toBe('lost');

    const marked = markStatsRecorded(round);
    expect(marked.statsRecorded).toBe(true);
    expect(markStatsRecorded(marked)).toBe(marked);
  });

  it('supports OR within a group and AND across groups like (anime opening) & (naruto || dbz)', () => {
    // Pure OR (single group)
    const orOnly = filterTracksByTagGroups(TRACKS, [['piano', 'orchestral']]);
    expect(orOnly.map((t) => t.id)).toEqual(['t2', 't3']);

    // Combined AND of OR-groups: (anime opening) & (naruto || dbz)
    const combined = filterTracksByTagGroups(ANIME_TRACKS, [
      ['anime opening'],
      ['naruto', 'dbz'],
    ]);
    expect(combined.map((t) => t.id)).toEqual(['a1', 'a3']);

    // Canonical equality ignores group order, tag order, and case
    expect(
      tagGroupsEqual(
        [['anime opening'], ['naruto', 'dbz']],
        [['DBZ', 'Naruto'], ['Anime Opening']],
      ),
    ).toBe(true);
    expect(canonicalTagGroupsSignature([])).toBe('[]');
    expect(canonicalTagGroupsSignature([[]])).toBe('[]');
    expect(
      canonicalTagGroupsSignature([['anime opening'], ['naruto', 'dbz']]),
    ).toBe(
      canonicalTagGroupsSignature([['DBZ', 'Naruto'], ['Anime Opening']]),
    );
  });

  it('avoids immediate repeats on shuffle refill', () => {
    const single = drawNextTrackId(['t1'], [], 't1');
    expect(single.nextTrackId).toBe('t1');

    for (let trial = 0; trial < 20; trial++) {
      const draw = drawNextTrackId(['t1', 't2'], [], 't1');
      expect(draw.nextTrackId).toBe('t2');
    }
  });

  it('evicts the least-recently-used shuffle bag when more than MAX_SHUFFLE_BAGS distinct filters are used', () => {
    const bags = new Map<string, string[]>();
    for (let i = 0; i < MAX_SHUFFLE_BAGS; i++) {
      updateBoundedShuffleBag(bags, `filter-${i}`, [`track-${i}`]);
    }
    expect(bags.size).toBe(MAX_SHUFFLE_BAGS);

    // Touch filter-0 so filter-1 becomes the oldest entry
    updateBoundedShuffleBag(bags, 'filter-0', ['track-0-refreshed']);
    // Adding a 9th distinct filter evicts filter-1 while retaining filter-0 and filter-8
    updateBoundedShuffleBag(bags, 'filter-8', ['track-8']);

    expect(bags.size).toBe(MAX_SHUFFLE_BAGS);
    expect(bags.has('filter-1')).toBe(false);
    expect(bags.get('filter-0')).toEqual(['track-0-refreshed']);
    expect(bags.get('filter-8')).toEqual(['track-8']);
  });

  it('searches aliases and flags duplicate titles for disambiguation', () => {
    const aliasMatches = searchTracks(TRACKS, 'Beethoven 9th', new Set());
    expect(aliasMatches[0]?.track.id).toBe('t1');
    expect(aliasMatches[0]?.needsDisambiguation).toBe(true);

    // Strong matches suppress unrelated subsequence-only noise (even when already guessed)
    const strongOnly = searchTracks(TRACKS, 'beeth', new Set(['t1', 't2']));
    expect(strongOnly.map((m) => m.track.id)).toEqual(['t1', 't2']);

    // Punctuation-only queries do not match arbitrary tracks
    expect(searchTracks(TRACKS, '???', new Set())).toHaveLength(0);
    const punctTracks: TrackItem[] = [
      ...TRACKS,
      {
        id: 't4',
        file: 'd.mp3',
        title: 'Who???',
        artist: 'Mystery',
        tags: [],
        aliases: [],
      },
    ];
    expect(searchTracks(punctTracks, '???', new Set()).map((m) => m.track.id)).toEqual(['t4']);
  });

  it('keeps distinct non-Latin artists and titles searchable', () => {
    const tracks = [
      { ...TRACKS[0]!, title: '夜空', artist: '月' },
      { ...TRACKS[1]!, title: '清晨', artist: '日' },
    ];
    expect(normalizeArtist('月')).not.toBe(normalizeArtist('日'));
    expect(searchTracks(tracks, '清晨', new Set()).map((m) => m.track.id)).toEqual(['t2']);
  });

  it('applies decoded cue metadata to an active round', () => {
    const base: RoundState = createRound({
      revisionId: 'r1',
      trackId: 't1',
      cueMode: 'intro',
      stepDurations: DEFAULT_STEP_DURATIONS,
      activeTagGroups: [],
    });
    const updated = applyDecodedCue(base, {
      cueOffset: 0,
      cueWarning: 'Short track',
      effectiveSteps: [0.5, 1, 2, 3, 4, 6],
    });
    expect(updated.cueOffset).toBe(0);
    expect(updated.cueWarning).toBe('Short track');
    expect(updated.effectiveSteps).toEqual([0.5, 1, 2, 3, 4, 6]);
  });
});
