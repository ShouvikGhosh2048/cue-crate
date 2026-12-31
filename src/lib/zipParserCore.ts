import { Inflate } from 'fflate';
import {
  DEFAULT_STEP_DURATIONS,
  type CrateManifest,
  type CrateSource,
  type CueMode,
  type ParsedZipCrate,
  type SkippedTrackNotice,
  type StepDurations,
  type TrackItem,
} from '../types/crate';

export interface ZipSafetyLimits {
  maxCompressedBytes: number;
  maxExtractedBytes: number;
  maxEntries: number;
  maxSingleFileBytes: number;
  maxManifestBytes?: number;
}

export const DEFAULT_MAX_MANIFEST_BYTES = 8 * 1024 * 1024; // 8 MiB
const MAX_CENTRAL_DIRECTORY_BYTES = 64 * 1024 * 1024; // 64 MiB
const EOCD_MIN_SIZE = 22;
const EOCD_MAX_SEARCH = 65535 + EOCD_MIN_SIZE;
const INFLATE_SLICE_SIZE = 8 * 1024;

export const DEFAULT_ZIP_LIMITS: ZipSafetyLimits = {
  maxCompressedBytes: 1536 * 1024 * 1024, // 1.5 GiB
  maxExtractedBytes: 2048 * 1024 * 1024, // 2 GiB
  maxEntries: 5000,
  maxSingleFileBytes: 60 * 1024 * 1024, // 60 MiB
  maxManifestBytes: DEFAULT_MAX_MANIFEST_BYTES,
};

export function formatLimitSize(bytes: number): string {
  const gib = 1024 * 1024 * 1024;
  if (bytes >= gib) {
    const val = bytes / gib;
    return `${Number.isInteger(val) ? val : val.toFixed(1)} GiB`;
  }
  return `${Math.round(bytes / (1024 * 1024))} MiB`;
}

const AUDIO_EXTENSIONS = new Set([
  '.mp3',
  '.wav',
  '.ogg',
  '.m4a',
  '.aac',
  '.flac',
  '.webm',
  '.opus',
]);

const IMAGE_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.avif',
]);

const MANIFEST_PRECEDENCE = ['crate.json', 'manifest.json', 'tracks.json'] as const;

export class ZipImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipImportError';
  }
}

export class ZipSourceReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipSourceReadError';
  }
}

interface ZipEntryMeta {
  path: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function createAbortError(): DOMException {
  return new DOMException('The operation was aborted.', 'AbortError');
}

function toSafeNumber(value: bigint, label: string): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new ZipImportError(`Zip archive ${label} exceeds safe integer bounds.`);
  }
  return Number(value);
}

async function readBlobSlice(
  blob: Blob,
  start: number,
  end: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (signal?.aborted) {
    throw createAbortError();
  }
  if (start < 0 || end < start || end > blob.size) {
    throw new ZipImportError('Zip archive header points outside the file bounds.');
  }

  const slice = blob.slice(start, end);
  try {
    let buffer: ArrayBuffer;
    if (typeof slice.arrayBuffer === 'function') {
      buffer = await slice.arrayBuffer();
    } else {
      buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          if (reader.result instanceof ArrayBuffer) {
            resolve(reader.result);
          } else {
            reject(new Error('Could not read archive bytes.'));
          }
        };
        reader.onerror = () =>
          reject(reader.error ?? new Error('Could not read archive bytes.'));
        reader.readAsArrayBuffer(slice);
      });
    }
    if (signal?.aborted) {
      throw createAbortError();
    }
    return new Uint8Array(buffer);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    if (err instanceof ZipImportError) {
      throw err;
    }
    throw new ZipSourceReadError(
      'Could not read the .zip. If it moved or changed, load it again.',
    );
  }
}

export function normalizeZipPath(rawPath: string): string {
  const replaced = rawPath.replace(/\\/g, '/').trim();
  if (!replaced) {
    throw new ZipImportError('Archive contains an empty file path.');
  }
  if (replaced.startsWith('/') || /^[a-zA-Z]:/.test(replaced)) {
    throw new ZipImportError(`Archive contains an unsafe absolute path: "${rawPath}".`);
  }

  const rawSegments = replaced.split('/');
  const normalizedSegments: string[] = [];

  for (const segment of rawSegments) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      throw new ZipImportError(
        `Archive contains a disallowed parent path traversal: "${rawPath}".`,
      );
    }
    normalizedSegments.push(segment);
  }

  return normalizedSegments.join('/');
}

function isIgnoredSystemEntry(normalizedPath: string): boolean {
  if (!normalizedPath) return true;
  const parts = normalizedPath.split('/');
  const base = parts[parts.length - 1] ?? '';
  if (parts[0] === '__MACOSX') return true;
  if (base === '.DS_Store' || base === 'Thumbs.db' || base.startsWith('._')) return true;
  return false;
}

function getExtension(path: string): string {
  const dot = path.lastIndexOf('.');
  if (dot < 0) return '';
  return path.slice(dot).toLowerCase();
}

export function getMimeType(path: string): string {
  switch (getExtension(path)) {
    case '.mp3':
      return 'audio/mpeg';
    case '.wav':
      return 'audio/wav';
    case '.ogg':
    case '.opus':
      return 'audio/ogg';
    case '.m4a':
      return 'audio/mp4';
    case '.aac':
      return 'audio/aac';
    case '.flac':
      return 'audio/flac';
    case '.webm':
      return 'audio/webm';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.png':
      return 'image/png';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    case '.avif':
      return 'image/avif';
    default:
      return 'application/octet-stream';
  }
}

export function validateStepDurations(
  raw: unknown,
  warnings: string[],
): StepDurations {
  if (raw === undefined || raw === null) {
    return DEFAULT_STEP_DURATIONS;
  }
  if (!Array.isArray(raw) || raw.length !== 6) {
    warnings.push(
      'Invalid stepDurations in manifest (must contain exactly 6 numbers). Using default 1s to 16s steps.',
    );
    return DEFAULT_STEP_DURATIONS;
  }

  const parsed: number[] = [];
  for (let i = 0; i < 6; i++) {
    const value = raw[i];
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      warnings.push(
        'Invalid stepDurations value in manifest (all 6 steps must be positive finite numbers). Using defaults.',
      );
      return DEFAULT_STEP_DURATIONS;
    }
    if (i > 0 && value <= (parsed[i - 1] ?? 0)) {
      warnings.push(
        'stepDurations in manifest must be strictly increasing. Using defaults.',
      );
      return DEFAULT_STEP_DURATIONS;
    }
    parsed.push(value);
  }

  return [
    parsed[0]!,
    parsed[1]!,
    parsed[2]!,
    parsed[3]!,
    parsed[4]!,
    parsed[5]!,
  ];
}

function resolveRelativePath(baseDir: string, rawRef: string): string {
  const cleaned = rawRef.replace(/\\/g, '/').trim();
  if (!cleaned) {
    throw new ZipImportError('Manifest references an empty file path.');
  }
  if (cleaned.startsWith('/') || /^[a-zA-Z]:/.test(cleaned)) {
    throw new ZipImportError(`Manifest path must be relative: "${rawRef}".`);
  }

  const combined = baseDir ? `${baseDir}/${cleaned}` : cleaned;
  const parts = combined.split('/');
  const resolved: string[] = [];

  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      throw new ZipImportError(`Manifest reference escapes crate folder: "${rawRef}".`);
    }
    resolved.push(part);
  }

  return resolved.join('/');
}

function findManifestPath<T>(entries: Map<string, T>): string {
  type Candidate = { path: string; depth: number; precedence: number };
  const candidates: Candidate[] = [];

  for (const path of entries.keys()) {
    const parts = path.split('/');
    const filename = (parts[parts.length - 1] ?? '').toLowerCase();
    const precedence = MANIFEST_PRECEDENCE.indexOf(
      filename as (typeof MANIFEST_PRECEDENCE)[number],
    );
    if (precedence >= 0) {
      candidates.push({
        path,
        depth: parts.length - 1,
        precedence,
      });
    }
  }

  if (candidates.length === 0) {
    throw new ZipImportError(
      'No manifest found in archive. Include a crate.json (or manifest.json / tracks.json) file.',
    );
  }

  candidates.sort((a, b) => {
    if (a.depth !== b.depth) return a.depth - b.depth;
    if (a.precedence !== b.precedence) return a.precedence - b.precedence;
    return a.path.localeCompare(b.path);
  });

  const best = candidates[0]!;
  const second = candidates[1];
  if (
    second &&
    second.depth === best.depth &&
    second.precedence === best.precedence
  ) {
    throw new ZipImportError(
      `Archive contains multiple competing manifests at the same level: "${best.path}" and "${second.path}".`,
    );
  }

  return best.path;
}

function parseCueMode(raw: unknown, warnings: string[]): CueMode {
  if (raw === undefined || raw === null) return 'intro';
  if (raw === 'intro' || raw === 'custom' || raw === 'random') return raw;
  warnings.push(`Unknown defaultCueMode "${String(raw)}". Defaulting to Intro mode.`);
  return 'intro';
}

function cleanStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(trimmed);
    }
  }
  return result;
}

function slugifyId(input: string): string {
  const base = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return base || 'track';
}

function inflateBounded(
  compressed: Uint8Array,
  maxBytes: number,
  overflowMessage: string,
  entryPath: string,
): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  let totalOut = 0;
  let fatalError: Error | null = null;

  const inflater = new Inflate((chunk, _final) => {
    if (fatalError) return;
    totalOut += chunk.byteLength;
    if (totalOut > maxBytes) {
      fatalError = new ZipImportError(overflowMessage);
      return;
    }
    if (chunk.byteLength > 0) {
      chunks.push(chunk);
    }
  });

  try {
    if (compressed.byteLength === 0) {
      inflater.push(compressed, true);
    } else {
      for (let offset = 0; offset < compressed.byteLength; offset += INFLATE_SLICE_SIZE) {
        if (fatalError) throw fatalError;
        const end = Math.min(offset + INFLATE_SLICE_SIZE, compressed.byteLength);
        const isFinal = end === compressed.byteLength;
        inflater.push(compressed.subarray(offset, end), isFinal);
        if (fatalError) throw fatalError;
      }
    }
  } catch (err) {
    if (fatalError) throw fatalError;
    if (err instanceof ZipImportError) throw err;
    throw new ZipImportError(
      `Could not decompress "${entryPath}": ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }

  if (fatalError) throw fatalError;
  return chunks;
}

async function resolveEntryDataOffset(
  blob: Blob,
  entry: ZipEntryMeta,
  signal?: AbortSignal,
): Promise<number> {
  if (entry.localHeaderOffset + 30 > blob.size) {
    throw new ZipImportError(`Local file header for "${entry.path}" is truncated.`);
  }
  const lfh = await readBlobSlice(
    blob,
    entry.localHeaderOffset,
    entry.localHeaderOffset + 30,
    signal,
  );
  const view = new DataView(lfh.buffer, lfh.byteOffset, lfh.byteLength);
  if (view.getUint32(0, true) !== 0x04034b50) {
    throw new ZipImportError(`Corrupted local file header for "${entry.path}".`);
  }
  const lfhNameLen = view.getUint16(26, true);
  const lfhExtraLen = view.getUint16(28, true);
  const dataOffset = entry.localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
  if (dataOffset + entry.compressedSize > blob.size) {
    throw new ZipImportError(`Entry "${entry.path}" extends past the end of the archive.`);
  }
  return dataOffset;
}

function maxCompressedBytesFor(maxUncompressedBytes: number): number {
  // RFC 1951 worst-case Deflate overhead (~0.01%) plus 4 KiB framing headroom
  return maxUncompressedBytes + Math.ceil(maxUncompressedBytes * 0.01) + 4096;
}

async function readEntryAsBytes(
  blob: Blob,
  entry: ZipEntryMeta,
  maxBytes: number,
  overflowMessage: string,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
    throw new ZipImportError(
      `Unsupported compression method (${entry.compressionMethod}) for "${entry.path}".`,
    );
  }
  if (entry.uncompressedSize > maxBytes) {
    throw new ZipImportError(overflowMessage);
  }
  const effectiveMax = Math.min(maxBytes, entry.uncompressedSize);
  const maxCompressed =
    entry.compressionMethod === 0
      ? effectiveMax
      : maxCompressedBytesFor(effectiveMax);
  if (entry.compressedSize > maxCompressed) {
    throw new ZipImportError(overflowMessage);
  }
  const dataOffset = await resolveEntryDataOffset(blob, entry, signal);

  if (entry.compressionMethod === 0) {
    if (entry.compressedSize !== entry.uncompressedSize) {
      throw new ZipImportError(`Stored entry "${entry.path}" has mismatched sizes.`);
    }
    return readBlobSlice(blob, dataOffset, dataOffset + entry.compressedSize, signal);
  }

  const compressed = await readBlobSlice(
    blob,
    dataOffset,
    dataOffset + entry.compressedSize,
    signal,
  );
  const chunks = inflateBounded(compressed, effectiveMax, overflowMessage, entry.path);
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  if (total !== entry.uncompressedSize) {
    throw new ZipImportError(
      `File "${entry.path}" decompressed size does not match archive header.`,
    );
  }
  if (chunks.length === 1 && chunks[0]!.byteLength === total) {
    return chunks[0]!;
  }
  const merged = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    merged.set(c, pos);
    pos += c.byteLength;
  }
  return merged;
}

async function readEntryAsBlob(
  blob: Blob,
  entry: ZipEntryMeta,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Blob> {
  if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
    throw new ZipImportError(
      `Unsupported compression method (${entry.compressionMethod}) for "${entry.path}".`,
    );
  }
  const overflowMessage = `File "${entry.path}" exceeds the ${formatLimitSize(maxBytes)} per-file size limit.`;
  if (entry.uncompressedSize > maxBytes) {
    throw new ZipImportError(overflowMessage);
  }
  const effectiveMax = Math.min(maxBytes, entry.uncompressedSize);
  const maxCompressed =
    entry.compressionMethod === 0
      ? effectiveMax
      : maxCompressedBytesFor(effectiveMax);
  if (entry.compressedSize > maxCompressed) {
    throw new ZipImportError(overflowMessage);
  }
  const dataOffset = await resolveEntryDataOffset(blob, entry, signal);

  if (entry.compressionMethod === 0) {
    if (entry.compressedSize !== entry.uncompressedSize) {
      throw new ZipImportError(`Stored entry "${entry.path}" has mismatched sizes.`);
    }
    // Zero-copy slice directly from the source File/Blob
    return blob.slice(dataOffset, dataOffset + entry.compressedSize, getMimeType(entry.path));
  }

  const compressed = await readBlobSlice(
    blob,
    dataOffset,
    dataOffset + entry.compressedSize,
    signal,
  );
  const chunks = inflateBounded(compressed, effectiveMax, overflowMessage, entry.path);
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  if (total !== entry.uncompressedSize) {
    throw new ZipImportError(
      `File "${entry.path}" decompressed size does not match archive header.`,
    );
  }
  return new Blob(chunks as BlobPart[], { type: getMimeType(entry.path) });
}

async function readCentralDirectory(
  blob: Blob,
  limits: ZipSafetyLimits,
  signal?: AbortSignal,
): Promise<Map<string, ZipEntryMeta>> {
  if (blob.size === 0) {
    throw new ZipImportError('The selected file is empty.');
  }
  if (blob.size > limits.maxCompressedBytes) {
    throw new ZipImportError(
      `Archive exceeds the ${formatLimitSize(limits.maxCompressedBytes)} compressed size limit.`,
    );
  }
  if (blob.size < EOCD_MIN_SIZE) {
    throw new ZipImportError(
      'Could not read zip archive. Verify it is a valid .zip file.',
    );
  }

  const tailSize = Math.min(blob.size, EOCD_MAX_SEARCH);
  const tailStart = blob.size - tailSize;
  const tail = await readBlobSlice(blob, tailStart, blob.size, signal);
  const tailView = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);

  let eocdPos = -1;
  for (let pos = tail.byteLength - EOCD_MIN_SIZE; pos >= 0; pos--) {
    if (tailView.getUint32(pos, true) !== 0x06054b50) continue;
    const commentLen = tailView.getUint16(pos + 20, true);
    if (commentLen === tail.byteLength - (pos + EOCD_MIN_SIZE)) {
      eocdPos = pos;
      break;
    }
  }

  if (eocdPos < 0) {
    throw new ZipImportError(
      'Could not read zip archive. Verify it is a valid .zip file.',
    );
  }

  const diskNumber = tailView.getUint16(eocdPos + 4, true);
  const cdStartDisk = tailView.getUint16(eocdPos + 6, true);
  const diskEntries = tailView.getUint16(eocdPos + 8, true);
  let totalEntries = tailView.getUint16(eocdPos + 10, true);
  let cdSize = tailView.getUint32(eocdPos + 12, true);
  let cdOffset = tailView.getUint32(eocdPos + 16, true);

  const needsZip64 =
    diskNumber === 0xffff ||
    cdStartDisk === 0xffff ||
    diskEntries === 0xffff ||
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff;

  if (!needsZip64 && (diskNumber !== 0 || cdStartDisk !== 0)) {
    throw new ZipImportError('Split or multi-disk zip archives are not supported.');
  }

  if (needsZip64) {
    const eocdAbsPos = tailStart + eocdPos;
    if (eocdAbsPos < 20) {
      throw new ZipImportError('Zip64 archive header is missing or truncated.');
    }
    const locBytes =
      eocdPos >= 20
        ? tail.subarray(eocdPos - 20, eocdPos)
        : await readBlobSlice(blob, eocdAbsPos - 20, eocdAbsPos, signal);
    const locView = new DataView(
      locBytes.buffer,
      locBytes.byteOffset,
      locBytes.byteLength,
    );
    if (locView.getUint32(0, true) !== 0x07064b50) {
      throw new ZipImportError('Zip64 archive locator is missing or corrupted.');
    }
    const z64Disk = locView.getUint32(4, true);
    const z64EocdOffset = toSafeNumber(locView.getBigUint64(8, true), 'Zip64 offset');
    const z64TotalDisks = locView.getUint32(16, true);
    if (z64Disk !== 0 || z64TotalDisks > 1) {
      throw new ZipImportError('Split or multi-disk zip archives are not supported.');
    }
    if (z64EocdOffset + 56 > blob.size) {
      throw new ZipImportError('Zip64 archive header is truncated.');
    }
    const z64Bytes = await readBlobSlice(
      blob,
      z64EocdOffset,
      z64EocdOffset + 56,
      signal,
    );
    const z64View = new DataView(
      z64Bytes.buffer,
      z64Bytes.byteOffset,
      z64Bytes.byteLength,
    );
    if (z64View.getUint32(0, true) !== 0x06064b50) {
      throw new ZipImportError('Zip64 end-of-central-directory record is corrupted.');
    }
    const z64DiskNum = z64View.getUint32(16, true);
    const z64CdStartDisk = z64View.getUint32(20, true);
    if (z64DiskNum !== 0 || z64CdStartDisk !== 0) {
      throw new ZipImportError('Split or multi-disk zip archives are not supported.');
    }
    totalEntries = toSafeNumber(z64View.getBigUint64(32, true), 'entry count');
    cdSize = toSafeNumber(z64View.getBigUint64(40, true), 'central directory size');
    cdOffset = toSafeNumber(z64View.getBigUint64(48, true), 'central directory offset');
  }

  if (totalEntries > limits.maxEntries) {
    throw new ZipImportError(
      `Archive exceeds the maximum of ${limits.maxEntries} files.`,
    );
  }
  if (cdSize > MAX_CENTRAL_DIRECTORY_BYTES) {
    throw new ZipImportError('Zip central directory exceeds safety limits.');
  }
  if (cdOffset + cdSize > blob.size) {
    throw new ZipImportError('Zip central directory is truncated or corrupted.');
  }

  const cdBytes = await readBlobSlice(blob, cdOffset, cdOffset + cdSize, signal);
  const cdView = new DataView(cdBytes.buffer, cdBytes.byteOffset, cdBytes.byteLength);
  const decoder = new TextDecoder('utf-8', { fatal: false });

  const entries = new Map<string, ZipEntryMeta>();
  let cursor = 0;
  let entryCount = 0;
  let totalExtracted = 0;

  while (cursor < cdBytes.byteLength) {
    if (cursor + 46 > cdBytes.byteLength) {
      throw new ZipImportError('Zip central directory entry is truncated.');
    }
    if (cdView.getUint32(cursor, true) !== 0x02014b50) {
      throw new ZipImportError('Zip central directory signature is corrupted.');
    }

    entryCount += 1;
    if (entryCount > limits.maxEntries) {
      throw new ZipImportError(
        `Archive exceeds the maximum of ${limits.maxEntries} files.`,
      );
    }

    const gpFlag = cdView.getUint16(cursor + 8, true);
    const compressionMethod = cdView.getUint16(cursor + 10, true);
    let compressedSize = cdView.getUint32(cursor + 20, true);
    let uncompressedSize = cdView.getUint32(cursor + 24, true);
    const nameLen = cdView.getUint16(cursor + 28, true);
    const extraLen = cdView.getUint16(cursor + 30, true);
    const commentLen = cdView.getUint16(cursor + 32, true);
    let localHeaderOffset = cdView.getUint32(cursor + 42, true);

    const recordEnd = cursor + 46 + nameLen + extraLen + commentLen;
    if (recordEnd > cdBytes.byteLength) {
      throw new ZipImportError('Zip central directory entry extends past directory end.');
    }

    const rawName = decoder.decode(
      cdBytes.subarray(cursor + 46, cursor + 46 + nameLen),
    );

    if (
      uncompressedSize === 0xffffffff ||
      compressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      let exPos = cursor + 46 + nameLen;
      const exEnd = exPos + extraLen;
      let foundZip64 = false;
      while (exPos + 4 <= exEnd) {
        const headerId = cdView.getUint16(exPos, true);
        const dataSize = cdView.getUint16(exPos + 2, true);
        exPos += 4;
        if (exPos + dataSize > exEnd) break;
        if (headerId === 0x0001) {
          foundZip64 = true;
          let fieldPos = exPos;
          const fieldEnd = exPos + dataSize;
          if (uncompressedSize === 0xffffffff) {
            if (fieldPos + 8 > fieldEnd) {
              throw new ZipImportError('Truncated Zip64 uncompressed size field.');
            }
            uncompressedSize = toSafeNumber(
              cdView.getBigUint64(fieldPos, true),
              'uncompressed size',
            );
            fieldPos += 8;
          }
          if (compressedSize === 0xffffffff) {
            if (fieldPos + 8 > fieldEnd) {
              throw new ZipImportError('Truncated Zip64 compressed size field.');
            }
            compressedSize = toSafeNumber(
              cdView.getBigUint64(fieldPos, true),
              'compressed size',
            );
            fieldPos += 8;
          }
          if (localHeaderOffset === 0xffffffff) {
            if (fieldPos + 8 > fieldEnd) {
              throw new ZipImportError('Truncated Zip64 local header offset field.');
            }
            localHeaderOffset = toSafeNumber(
              cdView.getBigUint64(fieldPos, true),
              'local header offset',
            );
          }
          break;
        }
        exPos += dataSize;
      }
      if (!foundZip64) {
        throw new ZipImportError('Archive entry is missing required Zip64 metadata.');
      }
    }

    cursor = recordEnd;

    const normalized = normalizeZipPath(rawName);
    const isIgnored = /[\\/]$/.test(rawName) || isIgnoredSystemEntry(normalized);

    const maxSingleCompressed =
      compressionMethod === 0
        ? limits.maxSingleFileBytes
        : maxCompressedBytesFor(limits.maxSingleFileBytes);
    if (
      uncompressedSize > limits.maxSingleFileBytes ||
      compressedSize > maxSingleCompressed
    ) {
      throw new ZipImportError(
        `File "${normalized}" exceeds the ${formatLimitSize(limits.maxSingleFileBytes)} per-file size limit.`,
      );
    }

    totalExtracted += uncompressedSize;
    if (totalExtracted > limits.maxExtractedBytes) {
      throw new ZipImportError(
        `Uncompressed archive size exceeds the ${formatLimitSize(limits.maxExtractedBytes)} safety limit.`,
      );
    }

    if (isIgnored) {
      continue;
    }

    if ((gpFlag & 0x0001) !== 0 || compressionMethod === 99) {
      throw new ZipImportError(
        'Encrypted or password-protected zip archives are not supported.',
      );
    }

    if (entries.has(normalized)) {
      throw new ZipImportError(`Archive contains duplicate entry "${normalized}".`);
    }

    entries.set(normalized, {
      path: normalized,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
  }

  if (entries.size === 0) {
    throw new ZipImportError('Archive contains no readable files.');
  }

  return entries;
}

function buildCrateFromIndexedEntries(
  blob: Blob,
  entries: Map<string, ZipEntryMeta>,
  manifestPath: string,
  manifestBytes: Uint8Array,
  fallbackName: string,
  limits: ZipSafetyLimits,
): ParsedZipCrate {
  const manifestDir = manifestPath.includes('/')
    ? manifestPath.slice(0, manifestPath.lastIndexOf('/'))
    : '';

  const lowerIndex = new Map<string, string[]>();
  for (const key of entries.keys()) {
    const lower = key.normalize('NFC').toLowerCase();
    const list = lowerIndex.get(lower);
    if (list) {
      list.push(key);
    } else {
      lowerIndex.set(lower, [key]);
    }
  }

  const lookupEntry = (
    rawRef: string,
  ): { resolvedKey: string; value: ZipEntryMeta } | { error: string } => {
    let target: string;
    try {
      target = resolveRelativePath(manifestDir, rawRef);
    } catch (err) {
      return {
        error: err instanceof Error ? err.message : `Invalid path "${rawRef}".`,
      };
    }

    const exact = entries.get(target);
    if (exact !== undefined) {
      return { resolvedKey: target, value: exact };
    }

    const matches = lowerIndex.get(target.normalize('NFC').toLowerCase()) ?? [];
    if (matches.length === 1) {
      const matchedKey = matches[0]!;
      return { resolvedKey: matchedKey, value: entries.get(matchedKey)! };
    }
    if (matches.length > 1) {
      return {
        error: `Ambiguous case-insensitive match for "${rawRef}" (${matches.join(', ')}).`,
      };
    }

    return {
      error: `File "${rawRef}" was not found in the archive.`,
    };
  };

  const maxManifestBytes = limits.maxManifestBytes ?? DEFAULT_MAX_MANIFEST_BYTES;
  if (manifestBytes.byteLength > maxManifestBytes) {
    throw new ZipImportError(
      `The crate manifest exceeds the ${formatLimitSize(maxManifestBytes)} limit.`,
    );
  }
  let parsedJson: unknown;
  try {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(manifestBytes);
    parsedJson = JSON.parse(text);
  } catch {
    throw new ZipImportError(
      `Manifest "${manifestPath}" is not valid JSON. Check for syntax errors or trailing commas.`,
    );
  }

  const warnings: string[] = [];
  const skippedTracks: SkippedTrackNotice[] = [];

  let rawTracks: unknown[];
  let crateName = fallbackName.replace(/\.zip$/i, '').trim() || 'Untitled crate';
  let description: string | undefined;
  let author: string | undefined;
  let rawCover: unknown;
  let defaultCueMode: CueMode = 'intro';
  let stepDurations: StepDurations = DEFAULT_STEP_DURATIONS;
  let version = 1;

  if (Array.isArray(parsedJson)) {
    rawTracks = parsedJson;
  } else if (parsedJson && typeof parsedJson === 'object') {
    const obj = parsedJson as Record<string, unknown>;
    if (!Array.isArray(obj.tracks)) {
      throw new ZipImportError(
        `Manifest "${manifestPath}" must include a "tracks" array.`,
      );
    }
    rawTracks = obj.tracks;
    if (typeof obj.name === 'string' && obj.name.trim()) {
      crateName = obj.name.trim();
    }
    if (typeof obj.description === 'string' && obj.description.trim()) {
      description = obj.description.trim();
    }
    if (typeof obj.author === 'string' && obj.author.trim()) {
      author = obj.author.trim();
    }
    if (typeof obj.version === 'number' && Number.isFinite(obj.version)) {
      version = obj.version;
    }
    rawCover = obj.cover;
    defaultCueMode = parseCueMode(obj.defaultCueMode, warnings);
    stepDurations = validateStepDurations(obj.stepDurations, warnings);
  } else {
    throw new ZipImportError(
      `Manifest "${manifestPath}" must be a JSON object with a "tracks" array or a JSON array of tracks.`,
    );
  }

  if (rawTracks.length === 0) {
    throw new ZipImportError(`Manifest "${manifestPath}" lists zero tracks.`);
  }
  if (rawTracks.length > limits.maxEntries) {
    throw new ZipImportError(
      `Manifest exceeds the maximum of ${limits.maxEntries} tracks.`,
    );
  }

  const retainedEntries = new Map<string, ZipEntryMeta>();
  let totalBytes = 0;

  const isSupportedMethod = (entry: ZipEntryMeta) =>
    entry.compressionMethod === 0 || entry.compressionMethod === 8;

  const retainEntry = (key: string, value: ZipEntryMeta) => {
    if (!retainedEntries.has(key)) {
      retainedEntries.set(key, value);
      totalBytes += value.uncompressedSize;
    }
  };

  let resolvedCrateCover: string | undefined;
  if (typeof rawCover === 'string' && rawCover.trim()) {
    const coverLookup = lookupEntry(rawCover);
    if ('error' in coverLookup) {
      warnings.push(`Crate cover skipped: ${coverLookup.error}`);
    } else if (!IMAGE_EXTENSIONS.has(getExtension(coverLookup.resolvedKey))) {
      warnings.push(`Crate cover "${rawCover}" is not a supported image format.`);
    } else if (!isSupportedMethod(coverLookup.value)) {
      warnings.push(
        `Crate cover "${rawCover}" uses an unsupported zip compression method.`,
      );
    } else {
      resolvedCrateCover = coverLookup.resolvedKey;
      retainEntry(coverLookup.resolvedKey, coverLookup.value);
    }
  }

  const usedIds = new Set<string>();
  const validTracks: TrackItem[] = [];

  for (let i = 0; i < rawTracks.length; i++) {
    const item = rawTracks[i];
    if (!item || typeof item !== 'object') {
      skippedTracks.push({
        label: `Track #${i + 1}`,
        reason: 'Entry is not a valid track object.',
      });
      continue;
    }

    const rec = item as Record<string, unknown>;
    const rawFile = typeof rec.file === 'string' ? rec.file.trim() : '';
    const title = typeof rec.title === 'string' ? rec.title.trim() : '';
    const artist = typeof rec.artist === 'string' ? rec.artist.trim() : '';
    const label = title
      ? `${artist ? `${artist} - ` : ''}${title}`
      : rawFile || `Track #${i + 1}`;

    if (!rawFile || !title || !artist) {
      skippedTracks.push({
        label,
        reason: 'Each track requires non-empty "file", "title", and "artist" fields.',
      });
      continue;
    }

    const audioLookup = lookupEntry(rawFile);
    if ('error' in audioLookup) {
      skippedTracks.push({
        label,
        reason: audioLookup.error,
      });
      continue;
    }

    const ext = getExtension(audioLookup.resolvedKey);
    if (!AUDIO_EXTENSIONS.has(ext)) {
      skippedTracks.push({
        label,
        reason: `Unsupported audio file extension "${ext || '(none)'}" for "${rawFile}".`,
      });
      continue;
    }

    if (!isSupportedMethod(audioLookup.value)) {
      skippedTracks.push({
        label,
        reason: `Audio file "${rawFile}" uses an unsupported zip compression method (${audioLookup.value.compressionMethod}).`,
      });
      continue;
    }

    if (audioLookup.value.uncompressedSize === 0) {
      skippedTracks.push({
        label,
        reason: `Audio file "${rawFile}" is 0 bytes.`,
      });
      continue;
    }

    const baseId =
      typeof rec.id === 'string' && rec.id.trim()
        ? rec.id.trim()
        : slugifyId(`${artist}-${title}-${audioLookup.resolvedKey}`);
    let uniqueId = baseId;
    let suffix = 2;
    while (usedIds.has(uniqueId)) {
      uniqueId = `${baseId}-${suffix}`;
      suffix += 1;
    }
    if (uniqueId !== baseId && typeof rec.id === 'string' && rec.id.trim()) {
      warnings.push(`Duplicate track id "${baseId}" renamed to "${uniqueId}".`);
    }
    usedIds.add(uniqueId);

    let cueStart: number | undefined;
    if (rec.cueStart !== undefined && rec.cueStart !== null) {
      if (typeof rec.cueStart === 'number' && Number.isFinite(rec.cueStart)) {
        cueStart = rec.cueStart;
      } else {
        warnings.push(`Ignored non-numeric cueStart on "${title}".`);
      }
    }

    let year: number | undefined;
    if (typeof rec.year === 'number' && Number.isFinite(rec.year)) {
      year = Math.round(rec.year);
    }

    let resolvedTrackCover: string | undefined;
    if (typeof rec.cover === 'string' && rec.cover.trim()) {
      const coverLookup = lookupEntry(rec.cover);
      if ('error' in coverLookup) {
        warnings.push(`Cover skipped for "${title}": ${coverLookup.error}`);
      } else if (!IMAGE_EXTENSIONS.has(getExtension(coverLookup.resolvedKey))) {
        warnings.push(`Cover for "${title}" is not a supported image format.`);
      } else if (!isSupportedMethod(coverLookup.value)) {
        warnings.push(
          `Cover for "${title}" uses an unsupported zip compression method.`,
        );
      } else {
        resolvedTrackCover = coverLookup.resolvedKey;
        retainEntry(coverLookup.resolvedKey, coverLookup.value);
      }
    }

    retainEntry(audioLookup.resolvedKey, audioLookup.value);

    validTracks.push({
      id: uniqueId,
      file: audioLookup.resolvedKey,
      title,
      artist,
      album:
        typeof rec.album === 'string' && rec.album.trim()
          ? rec.album.trim()
          : undefined,
      year,
      tags: cleanStringArray(rec.tags),
      aliases: cleanStringArray(rec.aliases),
      cueStart,
      cover: resolvedTrackCover,
    });
  }

  entries.clear();

  if (validTracks.length === 0) {
    const firstReason = skippedTracks[0]?.reason ?? 'No valid audio tracks found.';
    throw new ZipImportError(`No playable tracks could be imported. ${firstReason}`);
  }

  const manifest: CrateManifest = {
    version,
    name: crateName,
    description,
    author,
    cover: resolvedCrateCover,
    defaultCueMode,
    stepDurations,
    tracks: validTracks,
  };

  const maxSingleFileBytes = limits.maxSingleFileBytes;
  const source: CrateSource = {
    async readBlob(path: string): Promise<Blob | null> {
      const entry = retainedEntries.get(path);
      if (!entry) return null;
      return readEntryAsBlob(blob, entry, maxSingleFileBytes);
    },
  };

  return {
    manifest,
    source,
    totalBytes,
    report: {
      importedCount: validTracks.length,
      skippedTracks,
      warnings,
    },
  };
}

export async function openZipCrate(
  blob: Blob,
  fallbackName = 'Untitled crate',
  limits: ZipSafetyLimits = DEFAULT_ZIP_LIMITS,
  signal?: AbortSignal,
): Promise<ParsedZipCrate> {
  const entries = await readCentralDirectory(blob, limits, signal);
  const manifestPath = findManifestPath(entries);
  const manifestEntry = entries.get(manifestPath)!;
  const maxManifestBytes = limits.maxManifestBytes ?? DEFAULT_MAX_MANIFEST_BYTES;
  const overflowMessage = `The crate manifest exceeds the ${formatLimitSize(maxManifestBytes)} limit.`;

  if (manifestEntry.uncompressedSize > maxManifestBytes) {
    entries.clear();
    throw new ZipImportError(overflowMessage);
  }

  const manifestBytes = await readEntryAsBytes(
    blob,
    manifestEntry,
    maxManifestBytes,
    overflowMessage,
    signal,
  );

  return buildCrateFromIndexedEntries(
    blob,
    entries,
    manifestPath,
    manifestBytes,
    fallbackName,
    limits,
  );
}

export async function openZipCrateFromBytes(
  zipBytes: Uint8Array,
  fallbackName = 'Untitled crate',
  limits: ZipSafetyLimits = DEFAULT_ZIP_LIMITS,
  signal?: AbortSignal,
): Promise<ParsedZipCrate> {
  const blob = new Blob([zipBytes as BlobPart], { type: 'application/zip' });
  return openZipCrate(blob, fallbackName, limits, signal);
}

function fnv1a32(input: string, seed: number): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Deterministic 64-bit crate fingerprint (synchronous, works without crypto.subtle).
 * Re-dropping the same crate in a future session restores local stats and shuffle bags.
 */
export function computeCrateId(manifest: CrateManifest): string {
  const trackSigs = manifest.tracks
    .map(
      (t) =>
        `${t.file.trim().toLowerCase()}\0${t.title.trim().toLowerCase()}\0${t.artist.trim().toLowerCase()}`,
    )
    .sort();
  const payload = `${manifest.name.trim().toLowerCase()}\n${trackSigs.join('\n')}`;
  const hi = fnv1a32(payload, 0x811c9dc5).toString(16).padStart(8, '0');
  const lo = fnv1a32(`cuecrate:${payload}`, 0x9e3779b9).toString(16).padStart(8, '0');
  return `crate-${hi}${lo}`;
}

/**
 * Deterministic fingerprint of the crate's track ID -> (file, title, artist) mapping.
 * Allows preserving crate-level stats if track IDs are reassigned while rejecting stale
 * persisted rounds and shuffle bags that would point at the wrong song.
 */
export function computeTrackMapHash(
  tracks: readonly Pick<TrackItem, 'id' | 'file' | 'title' | 'artist'>[],
): string {
  const entries = tracks
    .map(
      (t) =>
        `${t.id}\0${t.file.trim().toLowerCase()}\0${t.title.trim().toLowerCase()}\0${t.artist.trim().toLowerCase()}`,
    )
    .sort();
  const payload = entries.join('\n');
  const hi = fnv1a32(payload, 0x811c9dc5).toString(16).padStart(8, '0');
  const lo = fnv1a32(`trackmap:${payload}`, 0x9e3779b9).toString(16).padStart(8, '0');
  return `${hi}${lo}`;
}
