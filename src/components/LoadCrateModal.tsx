import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileArchive,
  Upload,
  X,
} from 'lucide-react';
import type {
  ImportReport,
  LoadedCrate,
  ParsedZipCrate,
} from '../types/crate';
import { parseZipFile } from '../lib/zipLoader';
import { getDemoCrateUrl } from '../lib/demoCrate';
import {
  computeCrateId,
  DEFAULT_ZIP_LIMITS,
  formatLimitSize,
} from '../lib/zipParserCore';
import { loadCrateStats, migrateLegacyIndexedDbMetadata } from '../lib/persistence';
import { CRATE_AGENT_PROMPT, copyTextToClipboard } from '../lib/agentPrompt';

interface LoadCrateModalProps {
  crates: LoadedCrate[];
  onClose: () => void;
  onImported: (crate: LoadedCrate, report: ImportReport) => void;
  onCloseCrate: (crateId: string) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function createRevisionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `rev-${crypto.randomUUID()}`;
  }
  return `rev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function LoadCrateModal({
  crates,
  onClose,
  onImported,
  onCloseCrate,
}: LoadCrateModalProps) {
  const [isDragging, setIsDragging] = useState(false);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [lastReport, setLastReport] = useState<{
    crateName: string;
    report: ImportReport;
  } | null>(null);
  const [promptCopied, setPromptCopied] = useState(false);
  const [promptCopyError, setPromptCopyError] = useState(false);

  const dialogRef = useRef<HTMLDialogElement>(null);
  const feedbackRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  useEffect(() => {
    feedbackRef.current?.scrollIntoView({ block: 'nearest' });
  }, [busyLabel, errorMessage, lastReport]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const commitParsedCrate = (parsed: ParsedZipCrate) => {
    const crateId = computeCrateId(parsed.manifest);
    const loaded: LoadedCrate = {
      id: crateId,
      revisionId: createRevisionId(),
      loadedAt: Date.now(),
      sizeBytes: parsed.totalBytes,
      manifest: parsed.manifest,
      stats: loadCrateStats(crateId),
      source: parsed.source,
    };

    onImported(loaded, parsed.report);
    setLastReport({ crateName: loaded.manifest.name, report: parsed.report });
    if (
      parsed.report.skippedTracks.length === 0 &&
      parsed.report.warnings.length === 0
    ) {
      onClose();
    }
  };

  const handleFileSelected = async (file: File | undefined) => {
    if (!file || busyLabel) return;
    setLastReport(null);
    setErrorMessage(null);
    if (file.size > DEFAULT_ZIP_LIMITS.maxCompressedBytes) {
      setErrorMessage(
        `Archive exceeds the ${formatLimitSize(DEFAULT_ZIP_LIMITS.maxCompressedBytes)} compressed size limit.`,
      );
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setBusyLabel('Reading crate…');
    try {
      await migrateLegacyIndexedDbMetadata();
      const parsed = await parseZipFile(
        file,
        file.name,
        DEFAULT_ZIP_LIMITS,
        controller.signal,
      );
      commitParsedCrate(parsed);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setErrorMessage('Import cancelled.');
        return;
      }
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Could not read that .zip. Choose it again.',
      );
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setBusyLabel(null);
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

  const handleCopyPrompt = async () => {
    const ok = await copyTextToClipboard(CRATE_AGENT_PROMPT);
    if (ok) {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      setPromptCopied(true);
      setPromptCopyError(false);
      copyTimerRef.current = window.setTimeout(() => {
        setPromptCopied(false);
        copyTimerRef.current = null;
      }, 2000);
    } else {
      setPromptCopyError(true);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="fixed inset-0 m-0 h-full max-h-none w-full max-w-none items-center justify-center bg-transparent p-4 text-[var(--vinyl-ink)] open:flex backdrop:bg-[var(--backdrop-scrim)] backdrop:backdrop-blur-[2px]"
      aria-labelledby="load-crate-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busyLabel) onClose();
      }}
      onClose={() => {
        if (!dialogRef.current?.open) onClose();
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busyLabel) onClose();
      }}
    >
      <div className="record-sleeve flex max-h-[90dvh] w-full max-w-xl flex-col overflow-hidden rounded-lg wrap-anywhere">
        {/* Modal header */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--sleeve-rule)] px-5 py-4">
          <div>
            <h2
              id="load-crate-title"
              className="font-display text-xl font-bold text-[var(--vinyl-ink)]"
            >
              Load crate
            </h2>
            <p className="text-xs text-[var(--vinyl-ink-muted)]">
              Your .zip stays on this device. Nothing is uploaded.
            </p>
          </div>
          <button
            type="button"
            disabled={Boolean(busyLabel)}
            onClick={onClose}
            aria-label="Close load crate dialog"
            className="inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded-md text-[var(--vinyl-ink-muted)] hover:bg-[var(--sleeve-inset)] hover:text-[var(--vinyl-ink)] disabled:opacity-40"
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
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                setIsDragging(false);
              }
            }}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              if (busyLabel) return;
              const file = e.dataTransfer.files[0];
              void handleFileSelected(file);
            }}
            className={[
              'flex flex-col items-start gap-3 rounded-md border-2 border-dashed p-5 transition-all',
              isDragging
                ? 'border-[var(--obi-cobalt)] bg-[var(--obi-wash)] ring-2 ring-[var(--obi-cobalt)]/20'
                : 'border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-inset)] hover:border-[var(--obi-cobalt)]/60',
            ].join(' ')}
          >
            <div className="flex items-center gap-2.5 text-sm font-semibold text-[var(--vinyl-ink)]">
              <FileArchive className="h-5 w-5 shrink-0 text-[var(--obi-cobalt)]" aria-hidden="true" />
              <span>
                {isDragging
                  ? 'Drop to load'
                  : 'Drop a .zip archive with audio and crate.json'}
              </span>
            </div>
            <p className="text-xs text-[var(--vinyl-ink-muted)]">
              MP3, WAV, OGG, M4A, AAC, FLAC, Opus, WebM. Max{' '}
              {formatLimitSize(DEFAULT_ZIP_LIMITS.maxCompressedBytes)}.
            </p>
            <div className="flex flex-wrap items-center gap-2.5">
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
                className="inline-flex items-center gap-1.5 rounded-md bg-[var(--obi-cobalt)] px-4 py-2 text-sm font-semibold text-[var(--btn-primary-fg)] hover:bg-[var(--obi-cobalt-hover)] disabled:opacity-45"
              >
                <Upload className="h-4 w-4" aria-hidden="true" />
                <span>Choose .zip</span>
              </button>

              <button
                type="button"
                onClick={handleDownloadSample}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--sleeve-rule-strong)] bg-[var(--sleeve-paper)] px-3.5 py-2 text-sm font-medium text-[var(--vinyl-ink)] hover:border-[var(--vinyl-ink)]"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>Sample .zip</span>
              </button>
            </div>
          </div>

          {/* Active progress & cancellation */}
          {busyLabel && (
            <div
              ref={feedbackRef}
              role="status"
              className="space-y-2 rounded-md border border-[var(--sleeve-rule-strong)] bg-[var(--surface-elevated)] p-3.5"
            >
              <div className="text-xs font-medium text-[var(--vinyl-ink)]">
                {busyLabel}
              </div>
              <div className="relative h-2 overflow-hidden rounded-full bg-[var(--sleeve-inset)]">
                <div className="cue-progress-indeterminate h-full rounded-full bg-[var(--obi-cobalt)]" />
              </div>
              <button
                type="button"
                onClick={handleCancelImport}
                className="text-xs font-semibold text-[var(--stylus-red)] hover:underline"
              >
                Cancel
              </button>
            </div>
          )}

          {/* Error alert */}
          {errorMessage && (
            <div
              ref={feedbackRef}
              role="alert"
              className="flex items-start gap-2.5 rounded-md border border-[var(--stylus-red)] bg-[var(--surface-elevated)] p-3.5 text-sm text-[var(--stylus-red)]"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Partial import report */}
          {lastReport && !busyLabel && (
            <div
              ref={feedbackRef}
              role="status"
              className="space-y-2 rounded-md border border-[var(--press-jade)] bg-[var(--surface-elevated)] p-3.5 text-sm"
            >
              <div className="flex items-center gap-2 font-semibold text-[var(--press-jade)]">
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  Loaded "{lastReport.crateName}" ({lastReport.report.importedCount}{' '}
                  {lastReport.report.importedCount === 1 ? 'track' : 'tracks'})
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
                    Skipped {lastReport.report.skippedTracks.length}{' '}
                    {lastReport.report.skippedTracks.length === 1 ? 'track' : 'tracks'}:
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
                  className="rounded-md bg-[var(--obi-cobalt)] px-3.5 py-1.5 text-xs font-semibold text-[var(--btn-primary-fg)]"
                >
                  Start playing
                </button>
              </div>
            </div>
          )}

          {/* Open session crates */}
          {crates.length > 0 && (
            <div className="space-y-2 border-t border-[var(--sleeve-rule)] pt-4">
              <h3 className="text-sm font-semibold text-[var(--vinyl-ink)]">
                Open crates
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
                        {crate.manifest.tracks.length}{' '}
                        {crate.manifest.tracks.length === 1 ? 'track' : 'tracks'},{' '}
                        {formatBytes(crate.sizeBytes)}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={Boolean(busyLabel)}
                      onClick={() => onCloseCrate(crate.id)}
                      aria-label={`Close ${crate.manifest.name}`}
                      className="inline-flex shrink-0 items-center gap-1 rounded px-2 py-1 text-xs font-medium text-[var(--vinyl-ink-muted)] hover:bg-[var(--sleeve-inset)] hover:text-[var(--vinyl-ink)]"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Close</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Quick link to copy the AI agent prompt */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--sleeve-rule)] pt-3">
            <span className="text-xs text-[var(--vinyl-ink-muted)]">
              Need to pack a music folder?
            </span>
            <button
              type="button"
              onClick={() => void handleCopyPrompt()}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--vinyl-ink)] hover:text-[var(--accent-text)]"
            >
              {promptCopied ? (
                <>
                  <Check className="h-3.5 w-3.5 text-[var(--press-jade)]" aria-hidden="true" />
                  <span>Copied prompt</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Copy agent prompt</span>
                </>
              )}
            </button>
          </div>

          {promptCopyError && (
            <p role="status" className="text-xs text-[var(--artist-ochre)]">
              Clipboard blocked. Copy it from Preview prompt on Home.
            </p>
          )}
        </div>
      </div>
    </dialog>
  );
}
