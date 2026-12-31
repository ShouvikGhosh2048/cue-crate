export const CRATE_AGENT_PROMPT = `Build a CueCrate .zip music pack for my audio collection or chosen topic.

## What CueCrate expects
CueCrate is a browser-based Heardle-style music guessing game. Everything runs locally in the browser and audio is read lazily straight out of the .zip archive.

### Archive structure & limits
- Include a single UTF-8 JSON manifest named \`crate.json\` at the archive root (or inside one top-level folder). Never include two competing manifests at the same depth, and never use trailing commas.
- Limits:
  - Max compressed .zip size: 1.5 GiB
  - Max extracted size: 2 GiB
  - Max archive entries: 5,000 total (and max 5,000 tracks)
  - Max single file size: 60 MiB
  - Max \`crate.json\` size: 8 MiB
- Supported audio formats: \`.mp3\`, \`.wav\`, \`.ogg\`, \`.m4a\`, \`.aac\`, \`.flac\`, \`.webm\`, \`.opus\` (prefer \`.mp3\`, \`.m4a\`, or \`.ogg\` for widest browser playback support).
- Supported image formats: \`.jpg\`, \`.jpeg\`, \`.png\`, \`.webp\`, \`.gif\`, \`.avif\`.
- All paths in \`crate.json\` must be relative to \`crate.json\` using forward slashes (\`/\`), with no leading \`/\`, no \`..\`, and no case-insensitive path collisions.
- Do not encrypt or password-protect the .zip. Exclude OS metadata junk (\`__MACOSX/\`, \`.DS_Store\`, \`Thumbs.db\`, \`._*\`) and avoid writing redundant empty directory entries.

### \`crate.json\` schema (version 1)
\`\`\`json
{
  "version": 1,
  "name": "My Crate Name",
  "description": "Short one-line description of this collection.",
  "author": "Your Name",
  "cover": "cover.jpg",
  "defaultCueMode": "intro",
  "stepDurations": [1, 2, 4, 7, 11, 16],
  "tracks": [
    {
      "id": "unique-track-slug",
      "file": "audio/01-song-name.mp3",
      "title": "Song Title",
      "artist": "Artist Name",
      "album": "Album Name",
      "year": 2008,
      "tags": ["2000s", "pop", "synth-pop"],
      "aliases": ["Alternate Title", "Localized Spelling"],
      "cueStart": 0,
      "cover": "covers/01-song-name.jpg"
    }
  ]
}
\`\`\`

Field rules:
- Crate-level: \`tracks\` is required and non-empty. Optional: \`version\` (1), \`name\`, \`description\`, \`author\`, \`cover\`, \`defaultCueMode\` (\`"intro"\` | \`"custom"\` | \`"random"\`), \`stepDurations\` (exactly 6 strictly increasing positive numbers in seconds; default \`[1, 2, 4, 7, 11, 16]\`).
- Track-level required: \`file\`, \`title\`, \`artist\` (all non-empty strings).
- Track-level optional: \`id\` (unique string), \`album\`, \`year\` (integer), \`tags\` (string array), \`aliases\` (string array), \`cueStart\` (number in seconds, less than track duration), \`cover\` (relative image path).

## Curation & metadata audit
1. **No duplicate recordings:** Never include two separate track entries backed by the same recording (guessing the other copy would be scored wrong). Merge shared themes or collaborations into one entry.
2. **Clean titles and artists:**
   - For artist-based crates (Pop, Rock, Hip-Hop, Jazz): put the clean song title in \`title\` and performer in \`artist\` (CueCrate awards "Right artist" hints automatically).
   - For franchise-based crates (Anime, Games, Film): format \`title\` cleanly as \`<Franchise> - (<slot/type>) - <Song Title>\` without repeating the franchise name redundantly.
   - Omit placeholder album values like \`"Single"\`.
3. **Rich search \`aliases\`:** Put non-Latin/localized spellings, featured artists, remaster labels, and common alternate names in \`aliases\` so CueCrate's search box finds tracks however the player types them.
4. **Composable \`tags\` for AND + OR filtering:** CueCrate lets players combine tag groups such as \`(opening) AND (naruto OR dbz)\`. Tag each track along 2+ clean, orthogonal dimensions (for example: franchise/artist + category/era/mood/genre). Keep tag names consistent and concise. For large crates (200+ tracks), consider tagging the ~100 most recognizable songs with \`most-popular\` for an easy starter filter.

## Audio, cover art, and ZIP packaging
- **Optional 30s lossless trim (for intro-focused packs):** If the pack is meant for Intro mode (plays up to 16s) and you want a much smaller .zip without re-encoding, trim copies with:
  \`ffmpeg -y -v error -i "<src.mp3>" -t 30 -map 0:a:0 -c copy "<trimmed.mp3>"\`
  (Keep full-length files untouched as source, or skip trimming if I want Random clip mode across full songs.)
- **Covers:** Resize per-track covers to ~320x320 JPEG (~10–20 KB each) to keep the archive light. Optionally include a square 640x640 crate-level \`cover.jpg\` at the root that represents the crate without spoiling any individual track.
- **Fast ZIP compression:** Compress \`crate.json\` with \`ZIP_DEFLATED\`, and store already-compressed media (\`audio/*\`, \`covers/*\`, \`cover.jpg\`) uncompressed with \`ZIP_STORED\` (e.g. \`zip -0\` or Python \`zipfile.ZIP_STORED\`). Stored media enables instant zero-copy playback in CueCrate.

## Final verification before finishing
Run a quick script to confirm:
1. \`crate.json\` parses as valid UTF-8 JSON with no trailing commas.
2. Every track has non-empty \`file\`, \`title\`, \`artist\`, unique \`id\`, and points to a non-empty audio file inside the .zip.
3. Every referenced \`cover\` exists inside the .zip and uses a supported image extension.
4. Total archive entries <= 5,000, compressed size <= 1.5 GiB, no single file > 60 MiB, and no OS junk files are included.

## Next step
Start by asking me what kind of CueCrate pack I want to create (for example, a local folder of music files to package, or a specific topic/genre/franchise to curate) and whether I prefer Intro mode (30s trimmed) or full tracks for Random clip mode.`;

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}
