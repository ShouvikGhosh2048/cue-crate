import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { zipSync } from 'fflate';
import {
  DEFAULT_ZIP_LIMITS,
  parseZipBuffer,
  parseZipStream,
  ZipImportError,
} from '../zipParserCore';
import { DEFAULT_STEP_DURATIONS } from '../../types/crate';

const enc = (str: string) => new TextEncoder().encode(str);
const fakeAudio = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x01, 0x02, 0x03, 0x04]);

describe('zipParserCore', () => {
  it('round-trips the built-in public/demo-crate.zip through the production importer', () => {
    const demoBytes = new Uint8Array(
      readFileSync(resolve(process.cwd(), 'public/demo-crate.zip')),
    );
    const parsed = parseZipBuffer(demoBytes, 'cuecrate-classical-demo.zip');

    expect(parsed.manifest.name).toBe('Classical Masterworks (Demo)');
    expect(parsed.manifest.cover).toBe('cover.jpg');
    expect(parsed.files.get('cover.jpg')?.byteLength).toBeGreaterThan(5_000);
    expect(parsed.manifest.tracks).toHaveLength(16);
    expect(parsed.manifest.stepDurations).toEqual(DEFAULT_STEP_DURATIONS);
    expect(parsed.report.skippedTracks).toHaveLength(0);
    expect(parsed.report.warnings).toHaveLength(0);

    for (const track of parsed.manifest.tracks) {
      const file = parsed.files.get(track.file);
      expect(file).toBeDefined();
      expect(file!.byteLength).toBeGreaterThan(100_000);
      expect(track.cover).toBeDefined();
      expect(parsed.files.get(track.cover!)?.byteLength).toBeGreaterThan(5_000);
    }
  });

  it('resolves nested wrapper folder, manifest precedence, and relative paths', () => {
    const zip = zipSync({
      '__MACOSX/my-pack/._crate.json': enc('junk'),
      'my-pack/.DS_Store': enc('junk'),
      'my-pack/tracks.json': enc(JSON.stringify({ tracks: [] })),
      'my-pack/crate.json': enc(
        JSON.stringify({
          name: 'Nested Crate',
          tracks: [
            {
              file: 'audio\\01-song.mp3',
              title: 'First Cut',
              artist: 'The Testers',
              tags: ['indie', 'Indie', ' 90s '],
            },
          ],
        }),
      ),
      'my-pack/audio/01-song.mp3': fakeAudio,
    });

    const parsed = parseZipBuffer(zip, 'fallback.zip');
    expect(parsed.manifest.name).toBe('Nested Crate');
    expect(parsed.manifest.tracks).toHaveLength(1);
    expect(parsed.manifest.tracks[0]!.file).toBe('my-pack/audio/01-song.mp3');
    expect(parsed.manifest.tracks[0]!.tags).toEqual(['indie', '90s']);
  });

  it('rejects path traversal and absolute paths', () => {
    const traversalZip = zipSync({
      '../evil.mp3': fakeAudio,
      'crate.json': enc(JSON.stringify({ tracks: [] })),
    });
    expect(() => parseZipBuffer(traversalZip)).toThrow(ZipImportError);

    const absZip = zipSync({
      '/abs/song.mp3': fakeAudio,
      'crate.json': enc(JSON.stringify({ tracks: [] })),
    });
    expect(() => parseZipBuffer(absZip)).toThrow(ZipImportError);
  });

  it('enforces bounded extraction limits', () => {
    const zip = zipSync({
      'crate.json': enc(
        JSON.stringify({
          tracks: [{ file: 'big.mp3', title: 'Big', artist: 'Band' }],
        }),
      ),
      'big.mp3': new Uint8Array(512),
    });

    expect(() =>
      parseZipBuffer(zip, 'test.zip', {
        ...DEFAULT_ZIP_LIMITS,
        maxSingleFileBytes: 128,
      }),
    ).toThrow(/per-file size limit/i);

    expect(() =>
      parseZipBuffer(zip, 'test.zip', {
        ...DEFAULT_ZIP_LIMITS,
        maxEntries: 1,
      }),
    ).toThrow(/maximum of 1 files/i);
  });

  it('counts ignored entries and bounds manifest expansion independently of audio size', () => {
    const manifest = enc(JSON.stringify({ tracks: Array(3).fill({
      file: 'a.mp3', title: 'A', artist: 'B',
    }) }));
    const files = { 'crate.json': manifest, 'a.mp3': fakeAudio };
    const limits = { ...DEFAULT_ZIP_LIMITS, maxEntries: 2 };
    expect(() => parseZipBuffer(zipSync(files), 'test', limits)).toThrow(/2 tracks/);
    expect(() => parseZipBuffer(zipSync({ ...files, '.DS_Store': fakeAudio }), 'test', limits))
      .toThrow(/2 files/);
    expect(() =>
      parseZipBuffer(zipSync({ 'crate.json': new Uint8Array(1024) }), 'test', {
        ...DEFAULT_ZIP_LIMITS,
        maxManifestBytes: 512,
      }),
    ).toThrow(/manifest exceeds/i);
  });

  it('extracts archives via ReadableStream identically to buffer parsing', async () => {
    const zip = zipSync({
      'crate.json': enc(
        JSON.stringify({
          name: 'Streamed Crate',
          tracks: [{ file: 'audio/01.mp3', title: 'Stream Song', artist: 'Stream Band' }],
        }),
      ),
      'audio/01.mp3': fakeAudio,
    });

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const mid = Math.floor(zip.byteLength / 2);
        controller.enqueue(zip.subarray(0, mid));
        controller.enqueue(zip.subarray(mid));
        controller.close();
      },
    });

    const parsed = await parseZipStream(stream, 'stream.zip', DEFAULT_ZIP_LIMITS, zip.byteLength);
    expect(parsed.manifest.name).toBe('Streamed Crate');
    expect(parsed.manifest.tracks).toHaveLength(1);
    const audioBlob = parsed.files.get('audio/01.mp3');
    expect(audioBlob).toBeDefined();
    const audioBytes = await new Promise<Uint8Array>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(audioBlob!);
    });
    expect(audioBytes).toEqual(fakeAudio);
    expect(parsed.report.skippedTracks).toHaveLength(0);
    expect(parsed.report.warnings).toHaveLength(0);
  });

  it('rejects immediately on invalid streamed entry without waiting for further reads', async () => {
    const badZip = zipSync({
      '../evil.mp3': fakeAudio,
      'crate.json': enc(JSON.stringify({ tracks: [] })),
    });

    let cancelCount = 0;
    let pullCount = 0;
    const stalledStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pullCount += 1;
        if (pullCount === 1) {
          controller.enqueue(badZip);
        }
        // Intentionally never enqueue or close on subsequent pulls (simulates stalled stream).
      },
      cancel() {
        cancelCount += 1;
      },
    });

    await expect(
      parseZipStream(stalledStream, 'bad.zip', DEFAULT_ZIP_LIMITS),
    ).rejects.toBeInstanceOf(ZipImportError);
    expect(cancelCount).toBe(1);
  });

  it('enforces size limits on ignored system entries and aborts stalled streams via AbortSignal', async () => {
    const oversizedIgnored = zipSync({
      '__MACOSX/._junk': new Uint8Array(512),
      'crate.json': enc(JSON.stringify({ tracks: [{ file: 'a.mp3', title: 'A', artist: 'B' }] })),
      'a.mp3': fakeAudio,
    });
    expect(() =>
      parseZipBuffer(oversizedIgnored, 'test.zip', {
        ...DEFAULT_ZIP_LIMITS,
        maxSingleFileBytes: 128,
      }),
    ).toThrow(/per-file size limit/i);

    const controller = new AbortController();
    const stalledForever = new ReadableStream<Uint8Array>({
      pull() {
        // Never resolves or enqueues.
      },
      cancel() {
        // Stalled cancel() must not block AbortError propagation.
        return new Promise<void>(() => {});
      },
    });
    setTimeout(() => controller.abort(), 10);
    await expect(
      parseZipStream(stalledForever, 'stalled.zip', DEFAULT_ZIP_LIMITS, undefined, controller.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('validates the six-stage stepDurations contract and warns on invalid values', () => {
    const zip = zipSync({
      'crate.json': enc(
        JSON.stringify({
          name: 'Bad Steps',
          stepDurations: [1, 4, 4, 7, 11, 16],
          tracks: [{ file: 'a.mp3', title: 'Song A', artist: 'Artist A' }],
        }),
      ),
      'a.mp3': fakeAudio,
    });

    const parsed = parseZipBuffer(zip);
    expect(parsed.manifest.stepDurations).toEqual(DEFAULT_STEP_DURATIONS);
    expect(parsed.report.warnings.some((w) => /strictly increasing/i.test(w))).toBe(true);
  });

  it('rejects ambiguous case-insensitive file collisions and reports skipped tracks', () => {
    const zip = zipSync({
      'crate.json': enc(
        JSON.stringify({
          name: 'Mixed',
          tracks: [
            { file: 'ok.mp3', title: 'Good Song', artist: 'Good Artist' },
            { file: 'missing.mp3', title: 'Missing Song', artist: 'Ghost' },
            { file: 'Audio/Dup.mp3', title: 'Ambiguous', artist: 'Clone' },
          ],
        }),
      ),
      'ok.mp3': fakeAudio,
      'audio/dup.mp3': fakeAudio,
      'AUDIO/DUP.MP3': fakeAudio,
    });

    const parsed = parseZipBuffer(zip);
    expect(parsed.manifest.tracks).toHaveLength(1);
    expect(parsed.report.skippedTracks).toHaveLength(2);
    expect(parsed.report.skippedTracks[1]!.reason).toMatch(/ambiguous/i);
  });
});
