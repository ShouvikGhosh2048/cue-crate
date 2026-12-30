import {
  DEFAULT_ZIP_LIMITS,
  formatLimitSize,
  getMimeType,
  parseZipBuffer,
  parseZipStream,
  ZipImportError,
  type RawParsedZipCrate,
  type ZipSafetyLimits,
} from './zipParserCore';
import type { ParsedZipCrate } from '../types/crate';
import type { ZipWorkerRequest, ZipWorkerResponse } from '../workers/zipWorker';

export interface UrlDownloadProgress {
  loaded: number;
  total: number | null;
}

function createAbortError(): DOMException {
  return new DOMException('The operation was aborted.', 'AbortError');
}

function toParsedZipCrate(raw: RawParsedZipCrate): ParsedZipCrate {
  const blobMap = new Map<string, Blob>();
  for (const [path, data] of raw.files.entries()) {
    raw.files.delete(path);
    const buf =
      data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
        ? (data.buffer as ArrayBuffer)
        : data.slice().buffer;
    blobMap.set(path, new Blob([buf], { type: getMimeType(path) }));
  }

  return {
    manifest: raw.manifest,
    files: blobMap,
    totalBytes: raw.totalBytes,
    report: raw.report,
  };
}

async function parseFileOnMainThread(
  file: Blob,
  fallbackName: string,
  limits: ZipSafetyLimits,
  signal?: AbortSignal,
): Promise<ParsedZipCrate> {
  if (signal?.aborted) throw createAbortError();
  if (typeof file.stream === 'function') {
    const parsed = await parseZipStream(file.stream(), fallbackName, limits, file.size, signal);
    if (signal?.aborted) throw createAbortError();
    return parsed;
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (signal?.aborted) throw createAbortError();
  return toParsedZipCrate(parseZipBuffer(bytes, fallbackName, limits));
}

export async function parseZipCrate(
  bytes: Uint8Array,
  fallbackName: string,
  limits: ZipSafetyLimits = DEFAULT_ZIP_LIMITS,
  signal?: AbortSignal,
): Promise<ParsedZipCrate> {
  if (signal?.aborted) throw createAbortError();
  // Use Web Worker in browsers; fall back cleanly in jsdom/test environments
  if (typeof Worker !== 'undefined') {
    return parseZipInWorker({ kind: 'bytes', bytes }, fallbackName, limits, signal);
  }

  return toParsedZipCrate(parseZipBuffer(bytes, fallbackName, limits));
}

export async function parseZipFile(
  file: Blob,
  fallbackName: string,
  limits: ZipSafetyLimits = DEFAULT_ZIP_LIMITS,
  signal?: AbortSignal,
): Promise<ParsedZipCrate> {
  if (signal?.aborted) throw createAbortError();
  if (typeof Worker !== 'undefined') {
    return parseZipInWorker({ kind: 'file', file }, fallbackName, limits, signal);
  }

  return parseFileOnMainThread(file, fallbackName, limits, signal);
}

function parseZipInWorker(
  source: { kind: 'bytes'; bytes: Uint8Array } | { kind: 'file'; file: Blob },
  fallbackName: string,
  limits: ZipSafetyLimits,
  signal?: AbortSignal,
): Promise<ParsedZipCrate> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }

    let worker: Worker;
    try {
      worker = new Worker(new URL('../workers/zipWorker.ts', import.meta.url), {
        type: 'module',
      });
    } catch {
      // Fallback if bundler/runtime cannot spawn module worker
      if (source.kind === 'file') {
        void parseFileOnMainThread(source.file, fallbackName, limits, signal).then(
          resolve,
          reject,
        );
      } else {
        try {
          resolve(toParsedZipCrate(parseZipBuffer(source.bytes, fallbackName, limits)));
        } catch (err) {
          reject(err);
        }
      }
      return;
    }

    let settled = false;
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
      worker.terminate();
    };

    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onAbort = () => {
      fail(createAbortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    worker.onmessage = (event: MessageEvent<ZipWorkerResponse>) => {
      if (settled) return;
      try {
        const data = event.data;
        if (!data || !data.ok) {
          fail(new ZipImportError(data?.error || 'Archive extraction failed.'));
          return;
        }

        const blobMap = new Map<string, Blob>();
        for (let i = 0; i < data.files.length; i++) {
          const item = data.files[i]!;
          blobMap.set(item.path, item.blob);
        }
        data.files.length = 0;

        settled = true;
        cleanup();
        resolve({
          manifest: data.manifest,
          files: blobMap,
          totalBytes: data.totalBytes,
          report: data.report,
        });
      } catch (err) {
        fail(
          err instanceof Error
            ? new ZipImportError(err.message)
            : new ZipImportError('Archive extraction worker returned an unreadable response.'),
        );
      }
    };

    worker.onmessageerror = () => {
      fail(
        new ZipImportError(
          'Archive extraction worker could not transfer the extracted files. The archive may exceed browser memory limits.',
        ),
      );
    };

    worker.onerror = (event) => {
      fail(
        new ZipImportError(
          event.message || 'Archive extraction worker failed unexpectedly.',
        ),
      );
    };

    try {
      if (source.kind === 'file') {
        const message: ZipWorkerRequest = {
          file: source.file,
          fallbackName,
          limits,
        };
        worker.postMessage(message);
      } else {
        const copyBuffer = source.bytes.slice().buffer;
        const message: ZipWorkerRequest = {
          bytes: copyBuffer,
          fallbackName,
          limits,
        };
        worker.postMessage(message, [copyBuffer]);
      }
    } catch (err) {
      fail(
        err instanceof Error
          ? new ZipImportError(err.message)
          : new ZipImportError('Could not start archive extraction worker.'),
      );
    }
  });
}

export async function fetchZipFromUrl(
  rawUrl: string,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: UrlDownloadProgress) => void;
    limits?: ZipSafetyLimits;
  } = {},
): Promise<{ blob: Blob; filename: string }> {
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
    throw new ZipImportError(
      `Remote archive exceeds the ${formatLimitSize(limits.maxCompressedBytes)} size limit.`,
    );
  }

  const pathPart = parsedUrl.pathname.split('/').filter(Boolean).pop() ?? 'remote-crate.zip';
  let filename = pathPart;
  try {
    filename = decodeURIComponent(pathPart);
  } catch {
    // A literal '%' in a valid URL need not be a percent-encoded byte.
  }

  if (!response.body) {
    const blob = await response.blob();
    if (blob.size > limits.maxCompressedBytes) {
      throw new ZipImportError(
        `Remote archive exceeds the ${formatLimitSize(limits.maxCompressedBytes)} size limit.`,
      );
    }
    options.onProgress?.({ loaded: blob.size, total: blob.size });
    return { blob, filename };
  }

  options.onProgress?.({ loaded: 0, total: totalBytes });

  // Stream directly through a size-limiting TransformStream into Response.blob()
  // so downloaded chunks are never accumulated simultaneously in V8 heap memory.
  if (typeof TransformStream !== 'undefined' && typeof Response !== 'undefined') {
    let loaded = 0;
    let limitError: ZipImportError | null = null;
    const limiter = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        loaded += chunk.byteLength;
        if (loaded > limits.maxCompressedBytes) {
          limitError = new ZipImportError(
            `Remote archive exceeds the ${formatLimitSize(limits.maxCompressedBytes)} size limit.`,
          );
          controller.error(limitError);
          return;
        }
        options.onProgress?.({ loaded, total: totalBytes });
        controller.enqueue(chunk);
      },
    });

    try {
      const piped = response.body.pipeThrough(limiter);
      const blob = await new Response(piped, {
        headers: { 'content-type': 'application/zip' },
      }).blob();
      return { blob, filename };
    } catch (err) {
      if (limitError) throw limitError;
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      if (err instanceof ZipImportError) throw err;
      throw new ZipImportError(
        'The download was interrupted before the archive finished transferring.',
      );
    }
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        loaded += value.byteLength;
        if (loaded > limits.maxCompressedBytes) {
          void reader.cancel().catch(() => {});
          throw new ZipImportError(
            `Remote archive exceeds the ${formatLimitSize(limits.maxCompressedBytes)} size limit.`,
          );
        }
        chunks.push(value);
        options.onProgress?.({ loaded, total: totalBytes });
      }
    }
  } catch (err) {
    void reader.cancel().catch(() => {});
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    if (err instanceof ZipImportError) throw err;
    throw new ZipImportError(
      'The download was interrupted before the archive finished transferring.',
    );
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore if lock was already released.
    }
  }

  const blob = new Blob(chunks as BlobPart[], { type: 'application/zip' });
  chunks.length = 0;
  return { blob, filename };
}
