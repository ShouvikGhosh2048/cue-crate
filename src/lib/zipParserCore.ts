import { Unzip, UnzipInflate, UnzipPassThrough } from 'fflate';
import {
  DEFAULT_STEP_DURATIONS,
  type CrateManifest,
  type CueMode,
  type ImportReport,
  type SkippedTrackNotice,
  type StepDurations,
  type TrackItem,
} from '../types/crate';

export interface ZipSafetyLimits {
  maxCompressedBytes: number;
  maxExtractedBytes: number;
  maxEntries: number;
  maxSingleFileBytes: number;
}

export const DEFAULT_ZIP_LIMITS: ZipSafetyLimits = {
  maxCompressedBytes: 250 * 1024 * 1024, // 250 MB
  maxExtractedBytes: 500 * 1024 * 1024, // 500 MB
  maxEntries: 500,
  maxSingleFileBytes: 60 * 1024 * 1024, // 60 MB
};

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

export interface RawParsedZipCrate {
  manifest: CrateManifest;
  files: Map<string, Uint8Array>;
  totalBytes: number;
  report: ImportReport;
}

export class ZipImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipImportError';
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
      throw new ZipImportError(`Archive contains a disallowed parent path traversal: "${rawPath}".`);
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

function findManifestPath(entries: Map<string, Uint8Array>): string {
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

export function extractZipEntriesStreaming(
  zipBytes: Uint8Array,
  limits: ZipSafetyLimits = DEFAULT_ZIP_LIMITS,
): Map<string, Uint8Array> {
  if (zipBytes.byteLength === 0) {
    throw new ZipImportError('The selected file is empty.');
  }
  if (zipBytes.byteLength > limits.maxCompressedBytes) {
    const mb = Math.round(limits.maxCompressedBytes / (1024 * 1024));
    throw new ZipImportError(
      `Archive exceeds the ${mb} MB compressed size limit.`,
    );
  }

  const entries = new Map<string, Uint8Array>();
  let entryCount = 0;
  let totalExtracted = 0;
  let fatalError: Error | null = null;

  const unzipper = new Unzip((file) => {
    if (fatalError) return;

    // Even ignored records require parsing and count against the archive budget.
    entryCount += 1;
    if (entryCount > limits.maxEntries) {
      fatalError = new ZipImportError(
        `Archive exceeds the maximum of ${limits.maxEntries} files.`,
      );
      return;
    }

    let normalized: string;
    try {
      normalized = normalizeZipPath(file.name);
    } catch (err) {
      fatalError = err instanceof Error ? err : new ZipImportError(String(err));
      return;
    }

    if (/[\\/]$/.test(file.name) || isIgnoredSystemEntry(normalized)) {
      return;
    }

    if (file.originalSize !== undefined && file.originalSize > limits.maxSingleFileBytes) {
      fatalError = new ZipImportError(
        `File "${normalized}" exceeds the per-file size limit.`,
      );
      return;
    }

    if (entries.has(normalized)) {
      fatalError = new ZipImportError(
        `Archive contains duplicate entry "${normalized}".`,
      );
      return;
    }

    const chunks: Uint8Array[] = [];
    let fileBytes = 0;

    file.ondata = (err, chunk, final) => {
      if (fatalError) return;
      if (err) {
        fatalError = new ZipImportError(
          `Could not decompress "${normalized}": ${err.message}`,
        );
        return;
      }

      fileBytes += chunk.byteLength;
      totalExtracted += chunk.byteLength;

      if (fileBytes > limits.maxSingleFileBytes) {
        const mb = Math.round(limits.maxSingleFileBytes / (1024 * 1024));
        fatalError = new ZipImportError(
          `File "${normalized}" exceeds the ${mb} MB per-file size limit.`,
        );
        return;
      }

      if (totalExtracted > limits.maxExtractedBytes) {
        const mb = Math.round(limits.maxExtractedBytes / (1024 * 1024));
        fatalError = new ZipImportError(
          `Uncompressed archive size exceeds the ${mb} MB safety limit.`,
        );
        return;
      }

      if (chunk.byteLength > 0) {
        chunks.push(chunk);
      }

      if (final) {
        const merged = new Uint8Array(fileBytes);
        let offset = 0;
        for (const piece of chunks) {
          merged.set(piece, offset);
          offset += piece.byteLength;
        }
        entries.set(normalized, merged);
      }
    };

    try {
      file.start();
    } catch (err) {
      fatalError = new ZipImportError(
        `Unsupported compression or corrupted entry "${normalized}": ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  });

  unzipper.register(UnzipPassThrough);
  unzipper.register(UnzipInflate);

  try {
    // DEFLATE can expand a single push over 1,000x before ondata sees it.
    const SLICE_SIZE = 8 * 1024;
    for (let offset = 0; offset < zipBytes.byteLength; offset += SLICE_SIZE) {
      if (fatalError) throw fatalError;
      const end = Math.min(offset + SLICE_SIZE, zipBytes.byteLength);
      const isFinal = end === zipBytes.byteLength;
      unzipper.push(zipBytes.subarray(offset, end), isFinal);
    }
  } catch (err) {
    if (fatalError) throw fatalError;
    if (err instanceof ZipImportError) throw err;
    throw new ZipImportError(
      `Could not read zip archive. Verify it is a valid .zip file (${
        err instanceof Error ? err.message : String(err)
      }).`,
    );
  }

  if (fatalError) {
    throw fatalError;
  }

  if (entries.size === 0) {
    throw new ZipImportError('Archive contains no readable files.');
  }

  return entries;
}

export function parseZipBuffer(
  zipBytes: Uint8Array,
  fallbackName = 'Untitled crate',
  limits: ZipSafetyLimits = DEFAULT_ZIP_LIMITS,
): RawParsedZipCrate {
  const entries = extractZipEntriesStreaming(zipBytes, limits);
  const manifestPath = findManifestPath(entries);
  const manifestDir = manifestPath.includes('/')
    ? manifestPath.slice(0, manifestPath.lastIndexOf('/'))
    : '';

  // Build case-insensitive lookup index to detect ambiguous collisions
  const lowerIndex = new Map<string, string[]>();
  for (const key of entries.keys()) {
    const lower = key.toLowerCase();
    const list = lowerIndex.get(lower);
    if (list) {
      list.push(key);
    } else {
      lowerIndex.set(lower, [key]);
    }
  }

  const lookupEntry = (
    rawRef: string,
  ): { resolvedKey: string; bytes: Uint8Array } | { error: string } => {
    let target: string;
    try {
      target = resolveRelativePath(manifestDir, rawRef);
    } catch (err) {
      return {
        error: err instanceof Error ? err.message : `Invalid path "${rawRef}".`,
      };
    }

    const exact = entries.get(target);
    if (exact) {
      return { resolvedKey: target, bytes: exact };
    }

    const matches = lowerIndex.get(target.toLowerCase()) ?? [];
    if (matches.length === 1) {
      const matchedKey = matches[0]!;
      return { resolvedKey: matchedKey, bytes: entries.get(matchedKey)! };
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

  const manifestBytes = entries.get(manifestPath)!;
  if (manifestBytes.byteLength > 2 * 1024 * 1024) {
    throw new ZipImportError('The crate manifest exceeds the 2 MiB limit.');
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
    throw new ZipImportError(`Manifest exceeds the maximum of ${limits.maxEntries} tracks.`);
  }

  const retainedFiles = new Map<string, Uint8Array>();
  let totalBytes = 0;

  const retainFile = (key: string, bytes: Uint8Array) => {
    if (!retainedFiles.has(key)) {
      retainedFiles.set(key, bytes);
      totalBytes += bytes.byteLength;
    }
  };

  let resolvedCrateCover: string | undefined;
  if (typeof rawCover === 'string' && rawCover.trim()) {
    const coverLookup = lookupEntry(rawCover);
    if ('error' in coverLookup) {
      warnings.push(`Crate cover skipped: ${coverLookup.error}`);
    } else if (!IMAGE_EXTENSIONS.has(getExtension(coverLookup.resolvedKey))) {
      warnings.push(`Crate cover "${rawCover}" is not a supported image format.`);
    } else {
      resolvedCrateCover = coverLookup.resolvedKey;
      retainFile(coverLookup.resolvedKey, coverLookup.bytes);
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
    const label = title ? `${artist ? `${artist} - ` : ''}${title}` : rawFile || `Track #${i + 1}`;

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

    if (audioLookup.bytes.byteLength === 0) {
      skippedTracks.push({
        label,
        reason: `Audio file "${rawFile}" is 0 bytes.`,
      });
      continue;
    }

    // Generate stable unique track ID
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
      } else {
        resolvedTrackCover = coverLookup.resolvedKey;
        retainFile(coverLookup.resolvedKey, coverLookup.bytes);
      }
    }

    retainFile(audioLookup.resolvedKey, audioLookup.bytes);

    validTracks.push({
      id: uniqueId,
      file: audioLookup.resolvedKey,
      title,
      artist,
      album: typeof rec.album === 'string' && rec.album.trim() ? rec.album.trim() : undefined,
      year,
      tags: cleanStringArray(rec.tags),
      aliases: cleanStringArray(rec.aliases),
      cueStart,
      cover: resolvedTrackCover,
    });
  }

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

  return {
    manifest,
    files: retainedFiles,
    totalBytes,
    report: {
      importedCount: validTracks.length,
      skippedTracks,
      warnings,
    },
  };
}
