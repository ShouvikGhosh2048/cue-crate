import {
  DEFAULT_ZIP_LIMITS,
  getMimeType,
  parseZipBuffer,
  ZipImportError,
  type ZipSafetyLimits,
} from './zipParserCore';
import type { ParsedZipCrate } from '../types/crate';
import type { ZipWorkerRequest, ZipWorkerResponse } from '../workers/zipWorker';

export interface UrlDownloadProgress {
  loaded: number;
  total: number | null;
}

export async function parseZipCrate(
  bytes: Uint8Array,
  fallbackName: string,
  limits: ZipSafetyLimits = DEFAULT_ZIP_LIMITS,
): Promise<ParsedZipCrate> {
  // Use Web Worker in browsers; fall back cleanly in jsdom/test environments
  if (typeof Worker !== 'undefined') {
    return parseZipInWorker(bytes, fallbackName, limits);
  }

  const raw = parseZipBuffer(bytes, fallbackName, limits);
  const blobMap = new Map<string, Blob>();
  for (const [path, data] of raw.files.entries()) {
    blobMap.set(path, new Blob([data.slice().buffer], { type: getMimeType(path) }));
  }

  return {
    manifest: raw.manifest,
    files: blobMap,
    totalBytes: raw.totalBytes,
    report: raw.report,
  };
}

function parseZipInWorker(
  bytes: Uint8Array,
  fallbackName: string,
  limits: ZipSafetyLimits,
): Promise<ParsedZipCrate> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('../workers/zipWorker.ts', import.meta.url), {
        type: 'module',
      });
    } catch {
      // Fallback if bundler/runtime cannot spawn module worker
      try {
        const raw = parseZipBuffer(bytes, fallbackName, limits);
        const blobMap = new Map<string, Blob>();
        for (const [path, data] of raw.files.entries()) {
          blobMap.set(path, new Blob([data.slice().buffer], { type: getMimeType(path) }));
        }
        resolve({
          manifest: raw.manifest,
          files: blobMap,
          totalBytes: raw.totalBytes,
          report: raw.report,
        });
      } catch (err) {
        reject(err);
      }
      return;
    }

    worker.onmessage = (event: MessageEvent<ZipWorkerResponse>) => {
      worker.terminate();
      const data = event.data;
      if (!data.ok) {
        reject(new ZipImportError(data.error));
        return;
      }

      const blobMap = new Map<string, Blob>();
      for (const file of data.files) {
        blobMap.set(file.path, new Blob([file.buffer], { type: getMimeType(file.path) }));
      }

      resolve({
        manifest: data.manifest,
        files: blobMap,
        totalBytes: data.totalBytes,
        report: data.report,
      });
    };

    worker.onerror = (event) => {
      worker.terminate();
      reject(
        new ZipImportError(
          event.message || 'Archive extraction worker failed unexpectedly.',
        ),
      );
    };

    const copyBuffer = bytes.slice().buffer;
    const message: ZipWorkerRequest = {
      bytes: copyBuffer,
      fallbackName,
      limits,
    };
    worker.postMessage(message, [copyBuffer]);
  });
}

export async function fetchZipFromUrl(
  rawUrl: string,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: UrlDownloadProgress) => void;
    limits?: ZipSafetyLimits;
  } = {},
): Promise<{ bytes: Uint8Array; filename: string }> {
  const limits = options.limits ?? DEFAULT_ZIP_LIMITS;
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl.trim());
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error('Only http and https URLs are supported.');
    }
  } catch {
    throw new ZipImportError('Enter a valid http:// or https:// link to a .zip crate.');
  }

  let response: Response;
  try {
    response = await fetch(parsedUrl.toString(), {
      signal: options.signal,
      mode: 'cors',
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new ZipImportError(
      'Could not download the crate from that URL. The host may be unreachable, the link may be wrong, or the server may block cross-origin requests (CORS). Download the .zip file directly and drop it here instead.',
    );
  }

  if (!response.ok) {
    throw new ZipImportError(
      `Download failed with HTTP ${response.status} ${response.statusText || ''}. Check the URL and try again.`.trim(),
    );
  }

  const contentLengthHeader = response.headers.get('content-length');
  const totalBytes =
    contentLengthHeader && /^\d+$/.test(contentLengthHeader)
      ? Number.parseInt(contentLengthHeader, 10)
      : null;

  if (totalBytes !== null && totalBytes > limits.maxCompressedBytes) {
    void response.body?.cancel().catch(() => {});
    const mb = Math.round(limits.maxCompressedBytes / (1024 * 1024));
    throw new ZipImportError(`Remote archive exceeds the ${mb} MB size limit.`);
  }

  const pathPart = parsedUrl.pathname.split('/').filter(Boolean).pop() ?? 'remote-crate.zip';
  let filename = pathPart;
  try {
    filename = decodeURIComponent(pathPart);
  } catch {
    // A literal '%' in a valid URL need not be a percent-encoded byte.
  }

  if (!response.body) {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (buf.byteLength > limits.maxCompressedBytes) {
      const mb = Math.round(limits.maxCompressedBytes / (1024 * 1024));
      throw new ZipImportError(`Remote archive exceeds the ${mb} MB size limit.`);
    }
    options.onProgress?.({ loaded: buf.byteLength, total: buf.byteLength });
    return { bytes: buf, filename };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  options.onProgress?.({ loaded: 0, total: totalBytes });

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        loaded += value.byteLength;
        if (loaded > limits.maxCompressedBytes) {
          await reader.cancel();
          const mb = Math.round(limits.maxCompressedBytes / (1024 * 1024));
          throw new ZipImportError(`Remote archive exceeds the ${mb} MB size limit.`);
        }
        chunks.push(value);
        options.onProgress?.({ loaded, total: totalBytes });
      }
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    if (err instanceof ZipImportError) throw err;
    throw new ZipImportError(
      'The download was interrupted before the archive finished transferring.',
    );
  }

  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { bytes: merged, filename };
}
