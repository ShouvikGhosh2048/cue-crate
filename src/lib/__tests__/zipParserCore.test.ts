import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { zipSync } from 'fflate';
import {
  computeCrateId,
  DEFAULT_ZIP_LIMITS,
  openZipCrate,
  openZipCrateFromBytes,
  ZipImportError,
  ZipSourceReadError,
} from '../zipParserCore';
import { DEFAULT_STEP_DURATIONS } from '../../types/crate';

const enc = (str: string) => new TextEncoder().encode(str);
const fakeAudio = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x01, 0x02, 0x03, 0x04]);

async function blobToUint8Array(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer());
  }
  return new Promise((resolveBytes, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolveBytes(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error ?? new Error('Read failed'));
    reader.readAsArrayBuffer(blob);
  });
}

describe('zipParserCore (lazy Central-Directory reader)', () => {
  it('round-trips the built-in public/demo-crate.zip lazily through openZipCrate', async () => {
    const demoBytes = new Uint8Array(
      readFileSync(resolve(process.cwd(), 'public/demo-crate.zip')),
    );
    const parsed = await openZipCrateFromBytes(demoBytes, 'cuecrate-classical-demo.zip');

    expect(parsed.manifest.name).toBe('Classical Masterworks (Demo)');
    expect(parsed.manifest.cover).toBe('cover.jpg');
    const crateCover = await parsed.source.readBlob('cover.jpg');
    expect(crateCover?.size).toBeGreaterThan(5_000);
    expect(parsed.manifest.tracks).toHaveLength(16);
    expect(parsed.manifest.stepDurations).toEqual(DEFAULT_STEP_DURATIONS);
    expect(parsed.report.skippedTracks).toHaveLength(0);
    expect(parsed.report.warnings).toHaveLength(0);

    for (const track of parsed.manifest.tracks) {
      const file = await parsed.source.readBlob(track.file);
      expect(file).not.toBeNull();
      expect(file!.size).toBeGreaterThan(100_000);
      expect(track.cover).toBeDefined();
      const trackCover = await parsed.source.readBlob(track.cover!);
      expect(trackCover?.size).toBeGreaterThan(5_000);
    }
  });

  it('supports both ZIP_STORED (zero-copy) and ZIP_DEFLATED entries lazily', async () => {
    const storedAudio = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const deflatedAudio = new Uint8Array(512).fill(0x41);
    const zip = zipSync({
      'crate.json': [
        enc(
          JSON.stringify({
            name: 'Mixed Compression',
            tracks: [
              { file: 'audio/stored.mp3', title: 'Stored', artist: 'Band A' },
              { file: 'audio/deflated.mp3', title: 'Deflated', artist: 'Band B' },
            ],
          }),
        ),
        { level: 6 },
      ],
      'audio/stored.mp3': [storedAudio, { level: 0 }],
      'audio/deflated.mp3': [deflatedAudio, { level: 9 }],
    });

    const parsed = await openZipCrateFromBytes(zip, 'mixed.zip');
    const b1 = await parsed.source.readBlob('audio/stored.mp3');
    const b2 = await parsed.source.readBlob('audio/deflated.mp3');
    expect(await blobToUint8Array(b1!)).toEqual(storedAudio);
    expect(await blobToUint8Array(b2!)).toEqual(deflatedAudio);
    // Unreferenced files are not exposed
    expect(await parsed.source.readBlob('crate.json')).toBeNull();
  });

  it('reads Local File Header extra-field lengths independently of Central Directory', async () => {
    // Build a valid stored zip, then insert 8 bytes of extra field into the LFH only
    // and adjust the Central Directory offset in EOCD accordingly.
    const zip = zipSync(
      {
        'crate.json': enc(
          JSON.stringify({
            name: 'LFH Extra Mismatch',
            tracks: [{ file: 'a.mp3', title: 'Track A', artist: 'Artist A' }],
          }),
        ),
        'a.mp3': fakeAudio,
      },
      { level: 0 },
    );

    // Find LFH for a.mp3 (second LFH signature 0x04034b50)
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    let secondLfh = -1;
    for (let i = 1; i < zip.byteLength - 4; i++) {
      if (view.getUint32(i, true) === 0x04034b50) {
        secondLfh = i;
        break;
      }
    }
    expect(secondLfh).toBeGreaterThan(0);

    const lfhNameLen = view.getUint16(secondLfh + 26, true);
    const lfhExtraLen = view.getUint16(secondLfh + 28, true);
    const insertAt = secondLfh + 30 + lfhNameLen + lfhExtraLen;
    const extraPad = new Uint8Array([0x55, 0x54, 0x04, 0x00, 0x01, 0x02, 0x03, 0x04]);

    const patched = new Uint8Array(zip.byteLength + extraPad.byteLength);
    patched.set(zip.subarray(0, insertAt), 0);
    patched.set(extraPad, insertAt);
    patched.set(zip.subarray(insertAt), insertAt + extraPad.byteLength);

    const pv = new DataView(patched.buffer);
    // Update LFH extra length
    pv.setUint16(secondLfh + 28, lfhExtraLen + extraPad.byteLength, true);
    // Update EOCD CD offset (+extraPad.byteLength)
    const eocdPos = patched.byteLength - 22;
    expect(pv.getUint32(eocdPos, true)).toBe(0x06054b50);
    const oldCdOffset = pv.getUint32(eocdPos + 16, true);
    pv.setUint32(eocdPos + 16, oldCdOffset + extraPad.byteLength, true);

    const parsed = await openZipCrateFromBytes(patched, 'lfh-mismatch.zip');
    const audioBlob = await parsed.source.readBlob('a.mp3');
    expect(await blobToUint8Array(audioBlob!)).toEqual(fakeAudio);
  });

  it('resolves nested wrapper folder, manifest precedence, and relative paths', async () => {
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

    const parsed = await openZipCrateFromBytes(zip, 'fallback.zip');
    expect(parsed.manifest.name).toBe('Nested Crate');
    expect(parsed.manifest.tracks).toHaveLength(1);
    expect(parsed.manifest.tracks[0]!.file).toBe('my-pack/audio/01-song.mp3');
    expect(parsed.manifest.tracks[0]!.tags).toEqual(['indie', '90s']);
  });

  it('rejects path traversal, absolute paths, and encrypted entries', async () => {
    const traversalZip = zipSync({
      '../evil.mp3': fakeAudio,
      'crate.json': enc(JSON.stringify({ tracks: [] })),
    });
    await expect(openZipCrateFromBytes(traversalZip)).rejects.toBeInstanceOf(
      ZipImportError,
    );

    const absZip = zipSync({
      '/abs/song.mp3': fakeAudio,
      'crate.json': enc(JSON.stringify({ tracks: [] })),
    });
    await expect(openZipCrateFromBytes(absZip)).rejects.toBeInstanceOf(
      ZipImportError,
    );

    // Flip general purpose bit 0 (encrypted) on a CD entry
    const encZip = zipSync({
      'crate.json': enc(
        JSON.stringify({ tracks: [{ file: 'a.mp3', title: 'A', artist: 'B' }] }),
      ),
      'a.mp3': fakeAudio,
    });
    const ev = new DataView(encZip.buffer, encZip.byteOffset, encZip.byteLength);
    const eocd = encZip.byteLength - 22;
    const cdOffset = ev.getUint32(eocd + 16, true);
    ev.setUint16(cdOffset + 8, ev.getUint16(cdOffset + 8, true) | 0x0001, true);
    await expect(openZipCrateFromBytes(encZip)).rejects.toThrow(/encrypted/i);
  });

  it('enforces bounded extraction limits including ignored entries and deflate bomb caps', async () => {
    const zip = zipSync({
      'crate.json': enc(
        JSON.stringify({
          tracks: [{ file: 'big.mp3', title: 'Big', artist: 'Band' }],
        }),
      ),
      'big.mp3': new Uint8Array(512),
    });

    await expect(
      openZipCrateFromBytes(zip, 'test.zip', {
        ...DEFAULT_ZIP_LIMITS,
        maxSingleFileBytes: 128,
      }),
    ).rejects.toThrow(/per-file size limit/i);

    await expect(
      openZipCrateFromBytes(zip, 'test.zip', {
        ...DEFAULT_ZIP_LIMITS,
        maxEntries: 1,
      }),
    ).rejects.toThrow(/maximum of 1 files/i);

    const oversizedIgnored = zipSync({
      '__MACOSX/._junk': new Uint8Array(512),
      'crate.json': enc(
        JSON.stringify({ tracks: [{ file: 'a.mp3', title: 'A', artist: 'B' }] }),
      ),
      'a.mp3': fakeAudio,
    });
    await expect(
      openZipCrateFromBytes(oversizedIgnored, 'test.zip', {
        ...DEFAULT_ZIP_LIMITS,
        maxSingleFileBytes: 128,
      }),
    ).rejects.toThrow(/per-file size limit/i);

    // Spoofed CD uncompressedSize smaller than actual deflated payload (zip-bomb defense)
    const bombZip = zipSync({
      'crate.json': enc(
        JSON.stringify({ tracks: [{ file: 'bomb.mp3', title: 'Bomb', artist: 'X' }] }),
      ),
      'bomb.mp3': [new Uint8Array(2048).fill(0x00), { level: 9 }],
    });
    const bv = new DataView(bombZip.buffer, bombZip.byteOffset, bombZip.byteLength);
    const eocd = bombZip.byteLength - 22;
    let cursor = bv.getUint32(eocd + 16, true);
    const cdEnd = cursor + bv.getUint32(eocd + 12, true);
    while (cursor < cdEnd) {
      const nameLen = bv.getUint16(cursor + 28, true);
      const extraLen = bv.getUint16(cursor + 30, true);
      const commentLen = bv.getUint16(cursor + 32, true);
      const name = new TextDecoder().decode(
        bombZip.subarray(cursor + 46, cursor + 46 + nameLen),
      );
      if (name === 'bomb.mp3') {
        // Lie about uncompressed size in CD header (pretend it is 32 bytes)
        bv.setUint32(cursor + 24, 32, true);
      }
      cursor += 46 + nameLen + extraLen + commentLen;
    }

    const openedBomb = await openZipCrateFromBytes(bombZip, 'bomb.zip', {
      ...DEFAULT_ZIP_LIMITS,
      maxSingleFileBytes: 512,
    });
    await expect(openedBomb.source.readBlob('bomb.mp3')).rejects.toThrow(
      /per-file size limit/i,
    );
  });

  it('bounds manifest expansion and counts ignored entries independently', async () => {
    const manifest = enc(
      JSON.stringify({
        tracks: Array(3).fill({ file: 'a.mp3', title: 'A', artist: 'B' }),
      }),
    );
    const files = { 'crate.json': manifest, 'a.mp3': fakeAudio };
    const limits = { ...DEFAULT_ZIP_LIMITS, maxEntries: 2 };
    await expect(
      openZipCrateFromBytes(zipSync(files), 'test', limits),
    ).rejects.toThrow(/2 tracks/);
    await expect(
      openZipCrateFromBytes(zipSync({ ...files, '.DS_Store': fakeAudio }), 'test', limits),
    ).rejects.toThrow(/2 files/);
    await expect(
      openZipCrateFromBytes(zipSync({ 'crate.json': new Uint8Array(1024) }), 'test', {
        ...DEFAULT_ZIP_LIMITS,
        maxManifestBytes: 512,
      }),
    ).rejects.toThrow(/manifest exceeds/i);
  });

  it('respects AbortSignal before reading', async () => {
    const controller = new AbortController();
    controller.abort();
    const blob = new Blob([zipSync({ 'a.txt': enc('hi') }) as BlobPart]);
    await expect(
      openZipCrate(blob, 'aborted.zip', DEFAULT_ZIP_LIMITS, controller.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('validates the six-stage stepDurations contract and warns on invalid values', async () => {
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

    const parsed = await openZipCrateFromBytes(zip);
    expect(parsed.manifest.stepDurations).toEqual(DEFAULT_STEP_DURATIONS);
    expect(parsed.report.warnings.some((w) => /strictly increasing/i.test(w))).toBe(true);
  });

  it('rejects ambiguous case-insensitive file collisions and reports skipped tracks', async () => {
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

    const parsed = await openZipCrateFromBytes(zip);
    expect(parsed.manifest.tracks).toHaveLength(1);
    expect(parsed.report.skippedTracks).toHaveLength(2);
    expect(parsed.report.skippedTracks[1]!.reason).toMatch(/ambiguous/i);
  });

  it('computes deterministic crate IDs across reloads', async () => {
    const zip = zipSync({
      'crate.json': enc(
        JSON.stringify({
          name: 'Anime Mix',
          tracks: [
            { file: 'a.mp3', title: 'Blue Bird', artist: 'Ikimonogakari' },
            { file: 'b.mp3', title: 'Cha-La Head-Cha-La', artist: 'Hironobu Kageyama' },
          ],
        }),
      ),
      'a.mp3': fakeAudio,
      'b.mp3': fakeAudio,
    });

    const first = await openZipCrateFromBytes(zip);
    const second = await openZipCrateFromBytes(zip);
    expect(computeCrateId(first.manifest)).toBe(computeCrateId(second.manifest));
    expect(computeCrateId(first.manifest)).toMatch(/^crate-[0-9a-f]{16}$/);
  });

  it('matches NFD macOS zip filenames against NFC manifest paths', async () => {
    const nfdName = 'Beyonce\u0301.mp3';
    const nfcName = 'Beyonc\u00e9.mp3';
    const zip = zipSync({
      'crate.json': enc(
        JSON.stringify({
          name: 'Accents',
          tracks: [{ file: nfcName, title: 'Halo', artist: 'Beyoncé' }],
        }),
      ),
      [nfdName]: fakeAudio,
    });

    const parsed = await openZipCrateFromBytes(zip);
    expect(parsed.manifest.tracks).toHaveLength(1);
    const audio = await parsed.source.readBlob(parsed.manifest.tracks[0]!.file);
    expect(audio).not.toBeNull();
    expect(await blobToUint8Array(audio!)).toEqual(fakeAudio);
  });

  it('caps compressed input size even when uncompressedSize is spoofed small', async () => {
    // 100 KiB incompressible PRNG data stays ~100 KiB even after Deflate
    const noisy = new Uint8Array(100 * 1024);
    let seed = 0x12345678;
    for (let i = 0; i < noisy.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      noisy[i] = (seed >>> 24) & 0xff;
    }
    const zip = zipSync({
      'crate.json': enc(
        JSON.stringify({
          tracks: [{ file: 'big-compressed.mp3', title: 'Big', artist: 'X' }],
        }),
      ),
      'big-compressed.mp3': [noisy, { level: 1 }],
    });

    // Lie in CD header: claim uncompressedSize = 32 bytes while compressedSize stays ~100 KiB
    const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    const eocd = zip.byteLength - 22;
    let cursor = dv.getUint32(eocd + 16, true);
    const cdEnd = cursor + dv.getUint32(eocd + 12, true);
    while (cursor < cdEnd) {
      const nameLen = dv.getUint16(cursor + 28, true);
      const extraLen = dv.getUint16(cursor + 30, true);
      const commentLen = dv.getUint16(cursor + 32, true);
      const name = new TextDecoder().decode(zip.subarray(cursor + 46, cursor + 46 + nameLen));
      if (name === 'big-compressed.mp3') {
        dv.setUint32(cursor + 24, 32, true);
      }
      cursor += 46 + nameLen + extraLen + commentLen;
    }

    await expect(
      openZipCrateFromBytes(zip, 'spoofed.zip', {
        ...DEFAULT_ZIP_LIMITS,
        maxSingleFileBytes: 1024,
      }),
    ).rejects.toThrow(/per-file size limit/i);
  });

  it('throws ZipSourceReadError when the underlying zip blob becomes unreadable', async () => {
    const zip = zipSync(
      {
        'crate.json': enc(
          JSON.stringify({
            name: 'Disappearing File',
            tracks: [{ file: 'a.mp3', title: 'Track A', artist: 'Artist A' }],
          }),
        ),
        'a.mp3': fakeAudio,
      },
      { level: 0 },
    );

    const backingBlob = new Blob([zip as BlobPart], { type: 'application/zip' });
    let failReads = false;
    const flakyBlob = {
      size: backingBlob.size,
      type: backingBlob.type,
      slice(start?: number, end?: number, contentType?: string) {
        if (failReads) {
          return {
            size: Math.max(0, (end ?? backingBlob.size) - (start ?? 0)),
            arrayBuffer: async () => {
              throw new DOMException('File changed', 'NotReadableError');
            },
          } as unknown as Blob;
        }
        return backingBlob.slice(start, end, contentType);
      },
    } as unknown as Blob;

    const parsed = await openZipCrate(flakyBlob, 'flaky.zip');
    failReads = true;
    await expect(parsed.source.readBlob('a.mp3')).rejects.toBeInstanceOf(
      ZipSourceReadError,
    );
  });

  it('prevents deflated entries from bypassing aggregate extraction limits via spoofed uncompressedSize', async () => {
    const zip = zipSync({
      'crate.json': enc(
        JSON.stringify({
          tracks: [{ file: 'sneaky.mp3', title: 'Sneaky', artist: 'X' }],
        }),
      ),
      'sneaky.mp3': [new Uint8Array(4096).fill(0x41), { level: 9 }],
    });

    // Lie in CD header: declare uncompressedSize = 33 bytes so aggregate sum passes 512-byte limit
    const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    const eocd = zip.byteLength - 22;
    let cursor = dv.getUint32(eocd + 16, true);
    const cdEnd = cursor + dv.getUint32(eocd + 12, true);
    while (cursor < cdEnd) {
      const nameLen = dv.getUint16(cursor + 28, true);
      const extraLen = dv.getUint16(cursor + 30, true);
      const commentLen = dv.getUint16(cursor + 32, true);
      const name = new TextDecoder().decode(zip.subarray(cursor + 46, cursor + 46 + nameLen));
      if (name === 'sneaky.mp3') {
        dv.setUint32(cursor + 24, 33, true);
      }
      cursor += 46 + nameLen + extraLen + commentLen;
    }

    const parsed = await openZipCrateFromBytes(zip, 'sneaky.zip', {
      ...DEFAULT_ZIP_LIMITS,
      maxSingleFileBytes: 8192,
      maxExtractedBytes: 512,
    });
    await expect(parsed.source.readBlob('sneaky.mp3')).rejects.toBeInstanceOf(
      ZipImportError,
    );
  });
});
