/// <reference lib="webworker" />
import {
  DEFAULT_ZIP_LIMITS,
  getMimeType,
  parseZipBuffer,
  parseZipStream,
  type ZipSafetyLimits,
} from '../lib/zipParserCore';
import type { CrateManifest, ImportReport } from '../types/crate';

export type ZipWorkerRequest =
  | {
      bytes: ArrayBuffer;
      file?: undefined;
      fallbackName: string;
      limits?: ZipSafetyLimits;
    }
  | {
      file: Blob;
      bytes?: undefined;
      fallbackName: string;
      limits?: ZipSafetyLimits;
    };

export interface ZipWorkerSuccess {
  ok: true;
  manifest: CrateManifest;
  files: Array<{ path: string; blob: Blob }>;
  totalBytes: number;
  report: ImportReport;
}

export interface ZipWorkerFailure {
  ok: false;
  error: string;
}

export type ZipWorkerResponse = ZipWorkerSuccess | ZipWorkerFailure;

self.onmessage = async (event: MessageEvent<ZipWorkerRequest>) => {
  const { fallbackName, limits } = event.data;
  const effectiveLimits = limits ?? DEFAULT_ZIP_LIMITS;
  try {
    const files: Array<{ path: string; blob: Blob }> = [];
    let manifest: CrateManifest;
    let totalBytes: number;
    let report: ImportReport;

    if (event.data.file && typeof event.data.file.stream === 'function') {
      const parsed = await parseZipStream(
        event.data.file.stream(),
        fallbackName,
        effectiveLimits,
        event.data.file.size,
      );
      manifest = parsed.manifest;
      totalBytes = parsed.totalBytes;
      report = parsed.report;
      for (const [path, blob] of parsed.files.entries()) {
        files.push({ path, blob });
      }
      parsed.files.clear();
    } else {
      const rawBytes = event.data.file
        ? new Uint8Array(await event.data.file.arrayBuffer())
        : new Uint8Array(event.data.bytes);
      const parsed = parseZipBuffer(rawBytes, fallbackName, effectiveLimits);
      manifest = parsed.manifest;
      totalBytes = parsed.totalBytes;
      report = parsed.report;
      for (const [path, data] of parsed.files.entries()) {
        parsed.files.delete(path);
        const buf =
          data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
            ? (data.buffer as ArrayBuffer)
            : data.slice().buffer;
        files.push({ path, blob: new Blob([buf], { type: getMimeType(path) }) });
      }
    }

    const response: ZipWorkerSuccess = {
      ok: true,
      manifest,
      files,
      totalBytes,
      report,
    };

    self.postMessage(response);
  } catch (err) {
    const response: ZipWorkerFailure = {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to extract zip archive.',
    };
    self.postMessage(response);
  }
};
