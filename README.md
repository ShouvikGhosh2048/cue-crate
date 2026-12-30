# CueCrate

Bring your own `.zip` crate of music tracks and play a Heardle-style guessing game completely in the browser—no server, no uploads, and zero backend storage.

## Features

- **100% client-side:** Audio files and metadata are extracted in a Web Worker using `fflate` and stored locally in IndexedDB.
- **Load from local `.zip` or URL:** Drop a `.zip` archive into **Load crate** or enter a direct URL that allows cross-origin downloads. The `?pack=https://...` parameter pre-fills the URL for you to confirm. The built-in **Classical Masterworks (Demo)** contains 16 public-domain and CC0 recordings. See [recording sources and licenses](./public/DEMO_CREDITS.md).
- **Flexible cue modes:** Play classic **Intro** (`0:00`), **Custom cue** (`cueStart` from `crate.json`), or **Random clip** (samples several positions to avoid silence when possible).
- **Endless shuffle & tag filters:** Filter tracks by `tags` (OR semantics) with non-repeating Fisher–Yates shuffle bags, per-crate streak tracking, and right-artist feedback.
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

Zip your audio files together with a `crate.json` manifest (at the zip root or inside a single top-level folder):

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

You can also click **Load crate → Download sample .zip** inside the app to inspect a working reference pack.
