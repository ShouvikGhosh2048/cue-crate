import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileArchive,
  Globe,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  ImportReport,
  ParsedZipCrate,
  StoredCrate,
} from '../types/crate';
import {
  fetchZipFromUrl,
  parseZipFile,
  type UrlDownloadProgress,
} from '../lib/zipLoader';
import {
  deleteCrate,
  findDuplicateCrate,
  saveCrateAtomic,
} from '../lib/crateDb';
import { getDemoCrateUrl } from '../lib/demoCrate';
import { DEFAULT_ZIP_LIMITS, formatLimitSize } from '../lib/zipParserCore';

interface LoadCrateModalProps {
  initialUrl?: string | null;
  crates: StoredCrate[];
  onClose: () => void;
  onImported: (crate: StoredCrate, report: ImportReport) => Promise<void>;
  onDeleted: (crateId: string) => Promise<void>;
}

interface PendingDuplicate {
  parsed: ParsedZipCrate;
  existing: StoredCrate;
  sourceUrl?: string;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

const SAMPLE_MANIFEST_SNIPPET = `{
  "version": 1,
  "name": "90s Indie Essentials",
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
}`;

export function LoadCrateModal({
  initialUrl,
  crates,
  onClose,
  onImported,
  onDeleted,
}: LoadCrateModalProps) {
  const [urlInput, setUrlInput] = useState(initialUrl ?? '');
  const [isDragging, setIsDragging] = useState(false);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [downloadProgress, setDownloadProgress] =
    useState<UrlDownloadProgress | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [pendingDuplicate, setPendingDuplicate] =
    useState<PendingDuplicate | null>(null);
  const [lastReport, setLastReport] = useState<{
    crateName: string;
    report: ImportReport;
  } | null>(null);
  const [showSchema, setShowSchema] = useState(false);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const schemaRef = useRef<HTMLPreElement>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  useEffect(() => {
    if (showSchema) schemaRef.current?.scrollIntoView({ block: 'nearest' });
  }, [showSchema]);

  useEffect(() => {
    feedbackRef.current?.scrollIntoView({ block: 'nearest' });
  }, [busyLabel, pendingDuplicate, errorMessage, lastReport]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const commitParsedCrate = async (
    parsed: ParsedZipCrate,
    options: { replaceCrateId?: string; sourceUrl?: string; signal?: AbortSignal },
  ) => {
    const controller = options.signal ? null : new AbortController();
    const signal = options.signal ?? controller!.signal;
    if (controller) {
      abortRef.current = controller;
    }

    setBusyLabel('Saving crate to browser storage...');
    setErrorMessage(null);
    try {
      const saved = await saveCrateAtomic(parsed, {
        replaceCrateId: options.replaceCrateId,
        sourceUrl: options.sourceUrl,
        signal,
        onProgress: (written, total) => {
          if (total > 40) {
            setBusyLabel(
              `Saving crate to browser storage (${written.toLocaleString()} / ${total.toLocaleString()} files)...`,
            );
          }
        },
      });
      setPendingDuplicate(null);
      await onImported(saved, parsed.report);
      setLastReport({ crateName: saved.manifest.name, report: parsed.report });
      if (
        parsed.report.skippedTracks.length === 0 &&
        parsed.report.warnings.length === 0
      ) {
        onClose();
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setErrorMessage('Import cancelled.');
        return;
      }
      setErrorMessage(
        err instanceof Error ? err.message : 'Could not save crate.',
      );
    } finally {
      if (controller && abortRef.current === controller) {
        abortRef.current = null;
      }
      setBusyLabel(null);
    }
  };

  const finishParsedCrate = async (
    parsed: ParsedZipCrate,
    sourceUrl?: string,
    signal?: AbortSignal,
  ) => {
    if (signal?.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    const duplicate = await findDuplicateCrate(
      parsed.manifest.name,
      sourceUrl,
    );
    if (signal?.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    if (duplicate) {
      setBusyLabel(null);
      setPendingDuplicate({ parsed, existing: duplicate, sourceUrl });
      return;
    }
    await commitParsedCrate(parsed, { sourceUrl, signal });
  };

  const handleFileSelected = async (file: File | undefined) => {
    if (!file || busyLabel) return;
    setDownloadProgress(null);
    setLastReport(null);
    setPendingDuplicate(null);
    setErrorMessage(null);
    if (file.size > DEFAULT_ZIP_LIMITS.maxCompressedBytes) {
      setErrorMessage(
        `Archive exceeds the ${formatLimitSize(DEFAULT_ZIP_LIMITS.maxCompressedBytes)} compressed size limit.`,
      );
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setBusyLabel('Extracting archive and validating manifest...');
    try {
      const parsed = await parseZipFile(
        file,
        file.name,
        DEFAULT_ZIP_LIMITS,
        controller.signal,
      );
      await finishParsedCrate(parsed, undefined, controller.signal);
    } catch (err) {
      setBusyLabel(null);
      if (err instanceof DOMException && err.name === 'AbortError') {
        setErrorMessage('Import cancelled.');
        return;
      }
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Could not read the selected archive. Choose the file again.',
      );
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    }
  };

  const handleUrlSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim() || busyLabel) return;

    setErrorMessage(null);
    setLastReport(null);
    setPendingDuplicate(null);
    setBusyLabel('Downloading crate...');
    setDownloadProgress({ loaded: 0, total: null });

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const { blob, filename } = await fetchZipFromUrl(urlInput, {
        signal: controller.signal,
        onProgress: (p) => setDownloadProgress(p),
      });
      setDownloadProgress(null);
      setBusyLabel('Extracting archive and validating manifest...');
      const parsed = await parseZipFile(
        blob,
        filename,
        DEFAULT_ZIP_LIMITS,
        controller.signal,
      );
      await finishParsedCrate(parsed, urlInput.trim(), controller.signal);
    } catch (err) {
      setDownloadProgress(null);
      setBusyLabel(null);
      if (err instanceof DOMException && err.name === 'AbortError') {
        setErrorMessage('Import cancelled.');
        return;
      }
      setErrorMessage(
        err instanceof Error ? err.message : 'Download failed.',
      );
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    }
  };

  const handleCancelImport = () => {
    abortRef.current?.abort();
  };

  const handleDownloadSample = () => {
    const a = document.createElement('a');
    a.href = getDemoCrateUrl();
    a.download = 'cuecrate-classical-demo.zip';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const handleDeleteSavedCrate = async (crate: StoredCrate) => {
    if (busyLabel || crate.isBuiltIn) return;
    if (!window.confirm(`Delete “${crate.manifest.name}” and its stats from this browser?`)) return;
    setBusyLabel('Deleting crate...');
    setErrorMessage(null);
    try {
      await deleteCrate(crate.id);
      if (pendingDuplicate?.existing.id === crate.id) setPendingDuplicate(null);
      if (lastReport?.crateName === crate.manifest.name) setLastReport(null);
      await onDeleted(crate.id);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Could not delete crate.',
      );
    } finally {
      setBusyLabel(null);
      requestAnimationFrame(() => dialogRef.current?.querySelector<HTMLButtonElement>('button')?.focus());
    }
  };

  const progressPct =
    downloadProgress && downloadProgress.total && downloadProgress.total > 0
      ? Math.min(100, Math.round((downloadProgress.loaded / downloadProgress.total) * 100))
      : null;

  return (
    <dialog
      ref={dialogRef}
      className="fixed inset-0 m-0 h-full max-h-none w-full max-w-none items-center justify-center bg-transparent p-4 text-[var(--vinyl-ink)] open:flex backdrop:bg-[rgba(12,24,19,0.78)]"
      aria-labelledby="load-crate-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busyLabel) onClose();
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busyLabel) onClose();
      }}
    >
      <div className="record-sleeve flex max-h-[90dvh] w-full max-w-xl flex-col overflow-hidden rounded-lg wrap-anywhere">
        {/* Modal header */}
        <div className="flex items-center justify-between border-b border-[var(--sleeve-rule)] px-5 py-4">
          <div>
            <h2
              id="load-crate-title"
              className="font-display text-xl font-bold text-[var(--vinyl-ink)]"
            >
              Load a crate
            </h2>
            <p className="text-xs text-[var(--vinyl-ink-muted)]">
              Audio files stay in your browser using IndexedDB. Nothing is uploaded to a server.
            </p>
          </div>
          <button
            type="button"
            disabled={Boolean(busyLabel)}
            onClick={onClose}
            aria-label="Close load crate dialog"
            className="rounded-md p-1.5 text-[var(--vinyl-ink-muted)] hover:bg-[var(--sleeve-inset)] hover:text-[var(--vinyl-ink)] disabled:opacity-40"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-5 overflow-y-auto overscroll-contain px-5 py-5">
          {/* Drag-and-drop zip uploader */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              if (busyLabel) return;
              const file = e.dataTransfer.files[0];
              void handleFileSelected(file);
            }}
            className={[
              'flex flex-col items-start gap-3 rounded-md border-2 border-dashed p-5 transition-colors',
              isDragging
                ? 'border-[var(--obi-cobalt)] bg-[rgba(30,74,217,0.06)]'
                : 'border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-inset)]',
            ].join(' ')}
          >
            <div className="flex items-center gap-2.5 text-sm font-semibold text-[var(--vinyl-ink)]">
              <FileArchive className="shrink-0 h-5 w-5 text-[var(--obi-cobalt)]" aria-hidden="true" />
              <span>Drop a .zip archive containing audio tracks and crate.json</span>
            </div>
            <p className="text-xs text-[var(--vinyl-ink-muted)]">
              Supports MP3, WAV, OGG, M4A, AAC, FLAC, Opus, and WebM up to{' '}
              {formatLimitSize(DEFAULT_ZIP_LIMITS.maxCompressedBytes)} compressed.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <input
                ref={fileInputRef}
                type="file"
                accept=".zip,application/zip"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  void handleFileSelected(file);
                }}
              />
              <button
                type="button"
                disabled={Boolean(busyLabel)}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-md bg-[var(--obi-cobalt)] px-4 py-2 text-sm font-semibold text-white hover:bg-[var(--obi-cobalt-hover)] disabled:opacity-45"
              >
                <Upload className="h-4 w-4" aria-hidden="true" />
                <span>Choose .zip file</span>
              </button>

              <button
                type="button"
                onClick={handleDownloadSample}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-paper)] px-3.5 py-2 text-sm font-medium text-[var(--vinyl-ink)] hover:border-[var(--vinyl-ink)]"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>Download sample .zip</span>
              </button>
            </div>
          </div>

          {/* URL loader */}
          <form onSubmit={handleUrlSubmit} className="space-y-2">
            <label
              htmlFor="crate-url-input"
              className="flex items-center gap-1.5 text-sm font-semibold text-[var(--vinyl-ink)]"
            >
              <Globe className="h-4 w-4 text-[var(--vinyl-ink-muted)]" aria-hidden="true" />
              <span>Or load from a direct .zip URL</span>
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                id="crate-url-input"
                type="url"
                disabled={Boolean(busyLabel)}
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                placeholder="https://example.com/my-crate.zip"
                className="min-w-0 flex-1 rounded-md border border-[var(--sleeve-rule-strong)] bg-white px-3 py-2 text-sm text-[var(--vinyl-ink)] placeholder:text-[var(--vinyl-ink-muted)] focus:border-[var(--obi-cobalt)] disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={!urlInput.trim() || Boolean(busyLabel)}
                className="shrink-0 rounded-md border border-[var(--vinyl-ink)] bg-[var(--vinyl-ink)] px-4 py-2 text-sm font-semibold text-[var(--sleeve-paper)] hover:opacity-90 disabled:opacity-45"
              >
                Fetch crate
              </button>
            </div>
          </form>

          {/* Active progress & cancellation */}
          {busyLabel && (
            <div ref={feedbackRef} role="status" className="space-y-2 rounded-md border border-[var(--sleeve-rule-strong)] bg-white p-3.5">
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-[var(--vinyl-ink)]">
                <span>{busyLabel}</span>
                {downloadProgress && (
                  <span className="tabular-nums text-[var(--vinyl-ink-muted)]">
                    {progressPct !== null
                      ? `${progressPct}% (${formatBytes(downloadProgress.loaded)} / ${formatBytes(downloadProgress.total!)})`
                      : `${formatBytes(downloadProgress.loaded)} downloaded`}
                  </span>
                )}
              </div>
              <div className="relative h-2 overflow-hidden rounded-full bg-[var(--sleeve-inset)]">
                {progressPct !== null ? (
                  <div
                    className="h-full bg-[var(--obi-cobalt)] transition-all"
                    style={{ width: `${progressPct}%` }}
                  />
                ) : (
                  <div className="cue-progress-indeterminate h-full rounded-full bg-[var(--obi-cobalt)]" />
                )}
              </div>
              {abortRef.current && (
                <button
                  type="button"
                  onClick={handleCancelImport}
                  className="text-xs font-semibold text-[var(--stylus-red)] hover:underline"
                >
                  {downloadProgress ? 'Cancel download' : 'Cancel import'}
                </button>
              )}
            </div>
          )}

          {/* Duplicate resolution prompt */}
          {pendingDuplicate && !busyLabel && (
            <div ref={feedbackRef} className="space-y-3 rounded-md border border-[var(--artist-ochre)] bg-white p-4">
              <div className="flex items-start gap-2.5">
                <AlertTriangle
                  className="mt-0.5 h-5 w-5 shrink-0 text-[var(--artist-ochre)]"
                  aria-hidden="true"
                />
                <div className="space-y-1 text-sm">
                  <p className="font-semibold text-[var(--vinyl-ink)]">
                    A crate named "{pendingDuplicate.existing.manifest.name}" already exists.
                  </p>
                  <p className="text-xs text-[var(--vinyl-ink-muted)]">
                    Replace updates its audio files while keeping your streak stats, or import it as a separate copy.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() =>
                    void commitParsedCrate(pendingDuplicate.parsed, {
                      replaceCrateId: pendingDuplicate.existing.id,
                      sourceUrl: pendingDuplicate.sourceUrl,
                    })
                  }
                  className="rounded-md bg-[var(--obi-cobalt)] px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-[var(--obi-cobalt-hover)]"
                >
                  Replace existing
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void commitParsedCrate(
                      {
                        ...pendingDuplicate.parsed,
                        manifest: {
                          ...pendingDuplicate.parsed.manifest,
                          name: `${pendingDuplicate.parsed.manifest.name} (Copy)`,
                        },
                      },
                      { sourceUrl: pendingDuplicate.sourceUrl },
                    )
                  }
                  className="rounded-md border border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-paper)] px-3.5 py-1.5 text-sm font-medium text-[var(--vinyl-ink)] hover:border-[var(--vinyl-ink)]"
                >
                  Import as copy
                </button>
                <button
                  type="button"
                  onClick={() => setPendingDuplicate(null)}
                  className="px-2.5 py-1.5 text-sm text-[var(--vinyl-ink-muted)] hover:text-[var(--vinyl-ink)]"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* Error alert */}
          {errorMessage && (
            <div
              ref={feedbackRef}
              role="alert"
              className="flex items-start gap-2.5 rounded-md border border-[var(--stylus-red)] bg-white p-3.5 text-sm text-[var(--stylus-red)]"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Partial import report */}
          {lastReport && !busyLabel && (
            <div ref={feedbackRef} role="status" className="space-y-2 rounded-md border border-[var(--press-jade)] bg-white p-3.5 text-sm">
              <div className="flex items-center gap-2 font-semibold text-[var(--press-jade)]">
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  Imported "{lastReport.crateName}" ({lastReport.report.importedCount}{' '}
                  {lastReport.report.importedCount === 1 ? 'track' : 'tracks'} ready)
                </span>
              </div>
              {lastReport.report.warnings.length > 0 && (
                <ul className="list-disc space-y-1 pl-5 text-xs text-[var(--artist-ochre)]">
                  {lastReport.report.warnings.map((w, idx) => (
                    <li key={idx}>{w}</li>
                  ))}
                </ul>
              )}
              {lastReport.report.skippedTracks.length > 0 && (
                <div className="space-y-1 pt-1 text-xs text-[var(--vinyl-ink-muted)]">
                  <p className="font-medium text-[var(--vinyl-ink)]">
                    Skipped {lastReport.report.skippedTracks.length} track(s):
                  </p>
                  <ul className="list-disc space-y-0.5 pl-5">
                    {lastReport.report.skippedTracks.map((s, idx) => (
                      <li key={idx}>
                        <strong>{s.label}:</strong> {s.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-md bg-[var(--obi-cobalt)] px-3.5 py-1.5 text-xs font-semibold text-white"
                >
                  Start playing
                </button>
              </div>
            </div>
          )}

          {/* Saved crates management */}
          <div className="space-y-2 border-t border-[var(--sleeve-rule)] pt-4">
            <h3 className="text-sm font-semibold text-[var(--vinyl-ink)]">
              Saved crates in this browser
            </h3>
            <ul className="divide-y divide-[var(--sleeve-rule)] rounded-md border border-[var(--sleeve-rule)] bg-[var(--sleeve-paper)]">
              {crates.map((crate) => (
                <li
                  key={crate.id}
                  className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm"
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium text-[var(--vinyl-ink)]">
                      {crate.manifest.name}
                    </div>
                    <div className="text-xs tabular-nums text-[var(--vinyl-ink-muted)]">
                      {crate.manifest.tracks.length} {crate.manifest.tracks.length === 1 ? 'track' : 'tracks'}, {formatBytes(crate.sizeBytes)}
                      {crate.isBuiltIn ? ' (built-in demo)' : ''}
                    </div>
                  </div>
                  {!crate.isBuiltIn && (
                    <button
                      type="button"
                      disabled={Boolean(busyLabel)}
                      onClick={() => void handleDeleteSavedCrate(crate)}
                      aria-label={`Delete ${crate.manifest.name}`}
                      className="inline-flex shrink-0 items-center gap-1 rounded px-2 py-1 text-xs font-medium text-[var(--stylus-red)] hover:bg-[var(--sleeve-inset)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Delete</span>
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>

          {/* Collapsible crate.json format reference */}
          <div className="border-t border-[var(--sleeve-rule)] pt-3">
            <button
              type="button"
              onClick={() => setShowSchema((v) => !v)}
              aria-expanded={showSchema}
              className="text-xs font-semibold text-[var(--obi-cobalt)] hover:underline"
            >
              {showSchema ? 'Hide crate.json format' : 'View crate.json format'}
            </button>
            {showSchema && (
              <pre ref={schemaRef} className="mt-2 rounded-md border border-[var(--sleeve-rule)] bg-[var(--vinyl-ink)] p-3 text-xs whitespace-pre-wrap text-[var(--sleeve-paper)]">
                <code>{SAMPLE_MANIFEST_SNIPPET}</code>
              </pre>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
}
