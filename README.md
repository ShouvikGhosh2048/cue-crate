# CueCrate

Bring your own `.zip` crate of music tracks and play a Heardle-style guessing game completely in the browser—no server, no uploads, and no audio files saved to browser storage.

## Features

- **100% client-side & zero hidden storage:** Audio entries are indexed lazily from the `.zip` Central Directory and read on demand via `Blob.slice()` for the current tab session only—nothing is uploaded and no audio blobs are copied into IndexedDB. Lightweight stats, filter preferences, and shuffle bags persist in `localStorage`.
- **Homepage & self-contained AI agent prompt:** Land on a clean overview to try the built-in **Classical Masterworks (Demo)** (16 public-domain and CC0 recordings; see [recording sources and licenses](./public/DEMO_CREDITS.md)), load your own local `.zip`, or copy a self-contained prompt so any AI coding agent can build a valid CueCrate `.zip` from your local music folder.
- **Flexible cue modes:** Play classic **Intro** (`0:00`), **Custom cue** (`cueStart` from `crate.json`), or **Random clip** (samples several positions to avoid silence when possible).
- **Endless shuffle & AND / OR tag filters:** Combine tag groups with OR within a group and AND across groups—such as `(anime opening) AND (naruto OR dbz)`—with non-repeating Fisher–Yates shuffle bags, per-crate streak tracking, and right-artist feedback.
- **Real waveform Cue Strip:** Sample-accurate Web Audio playback with smooth fade envelopes, real decoded waveform peaks in the unlocked window, and masked locked segments.

## Running locally

```bash
npm install
npm run dev
```

Other scripts:

- `npm run typecheck` — TypeScript check
- `npm test` — Run unit and component tests (Vitest + React Testing Library)
- `npm run build` — Production build

## Creating a crate `.zip`

Zip your audio files together with a `crate.json` manifest (at the zip root or inside a single top-level folder). Storing already-compressed media (`audio/*`, `covers/*`, `cover.jpg`) with `ZIP_STORED` enables instant zero-copy playback in CueCrate:

```json
{
  "version": 1,
  "name": "90s Indie Essentials",
  "description": "Shoegaze, Britpop, and college radio staples",
  "defaultCueMode": "intro",
  "stepDurations": [1, 2, 4, 7, 11, 16],
  "tracks": [
    {
      "file": "audio/01-only-shallow.mp3",
      "title": "Only Shallow",
      "artist": "My Bloody Valentine",
      "album": "Loveless",
      "year": 1991,
      "tags": ["shoegaze", "90s"],
      "aliases": ["Only Shallow (Remastered)"],
      "cueStart": 0,
      "cover": "covers/loveless.jpg"
    }
  ]
}
```

### Field reference

- **Required per track:** `file`, `title`, `artist`
- **Optional per track:** `id`, `album`, `year`, `tags`, `aliases`, `cueStart` (seconds), `cover`
- **Optional crate fields:** `name`, `description`, `author`, `cover`, `defaultCueMode` (`"intro" | "custom" | "random"`), `stepDurations` (exactly 6 strictly increasing positive numbers in seconds)
- **Supported audio formats:** `.mp3`, `.wav`, `.ogg`, `.m4a`, `.aac`, `.flac`, `.webm`, `.opus`. Playback depends on the browser's audio decoders.
- **Import limits:** 1.5 GiB compressed, 2 GiB extracted, 60 MiB per file, 8 MiB for the manifest, 5,000 archive entries (including folders), and 5,000 tracks.

You can click **Copy agent prompt** or **Download sample .zip** on the homepage (or inside **Load crate**) to get started quickly.
