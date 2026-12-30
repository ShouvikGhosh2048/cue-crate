/// <reference lib="webworker" />
import {
  DEFAULT_ZIP_LIMITS,
  parseZipBuffer,
  type ZipSafetyLimits,
} from '../lib/zipParserCore';
import type { CrateManifest, ImportReport } from '../types/crate';

export interface ZipWorkerRequest {
  bytes: ArrayBuffer;
  fallbackName: string;
  limits?: ZipSafetyLimits;
}

export interface ZipWorkerSuccess {
  ok: true;
  manifest: CrateManifest;
  files: Array<{ path: string; buffer: ArrayBuffer }>;
  totalBytes: number;
  report: ImportReport;
}

export interface ZipWorkerFailure {
  ok: false;
  error: string;
}

export type ZipWorkerResponse = ZipWorkerSuccess | ZipWorkerFailure;

self.onmessage = (event: MessageEvent<ZipWorkerRequest>) => {
  const { bytes, fallbackName, limits } = event.data;
  try {
    const parsed = parseZipBuffer(
      new Uint8Array(bytes),
      fallbackName,
      limits ?? DEFAULT_ZIP_LIMITS,
    );

    const files: Array<{ path: string; buffer: ArrayBuffer }> = [];
    const transferables: Transferable[] = [];

    for (const [path, data] of parsed.files.entries()) {
      const exactBuffer =
        data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
          ? (data.buffer as ArrayBuffer)
          : data.slice().buffer;
      files.push({ path, buffer: exactBuffer });
      transferables.push(exactBuffer);
    }

    const response: ZipWorkerSuccess = {
      ok: true,
      manifest: parsed.manifest,
      files,
      totalBytes: parsed.totalBytes,
      report: parsed.report,
    };

    self.postMessage(response, transferables);
  } catch (err) {
    const response: ZipWorkerFailure = {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to extract zip archive.',
    };
    self.postMessage(response);
  }
};
