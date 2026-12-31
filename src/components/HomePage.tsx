import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FolderPlus,
  Loader2,
  Play,
} from 'lucide-react';
import type { LoadedCrate } from '../types/crate';
import type { ThemeMode } from '../lib/theme';
import { CRATE_AGENT_PROMPT, copyTextToClipboard } from '../lib/agentPrompt';
import { getDemoCrateUrl } from '../lib/demoCrate';
import { BrandLogo } from './BrandLogo';
import { ThemeToggle } from './ThemeToggle';

interface HomePageProps {
  theme: ThemeMode;
  onChangeTheme: (next: ThemeMode) => void;
  sessionCrates: LoadedCrate[];
  activeCrateId: string | null;
  demoLoading: boolean;
  demoError: string | null;
  onTryDemo: () => void;
  onOpenLoadModal: () => void;
  onResumeCrate: (crateId: string) => void;
}

const PREVIEW_BAR_HEIGHTS = [
  16, 24, 36, 28, 46, 58, 42, 54, 68, 50, 38,
  62, 76, 60, 46, 66, 54, 38, 56, 70, 52, 42, 60, 48,
  38, 52, 64, 58, 44, 54, 68, 58, 46, 50, 62, 52,
  40, 58, 66, 54, 44, 58, 72, 56, 44, 52, 64, 50,
  38, 50, 60, 54, 42, 56, 68, 58, 44, 50, 64, 52,
  42, 54, 62, 50, 36, 48, 58, 46, 36, 42, 32, 24,
] as const;

const PREVIEW_STEPS = [1, 2, 4, 7, 11, 16] as const;

export function HomePage({
  theme,
  onChangeTheme,
  sessionCrates,
  activeCrateId,
  demoLoading,
  demoError,
  onTryDemo,
  onOpenLoadModal,
  onResumeCrate,
}: HomePageProps) {
  const [copied, setCopied] = useState(false);
  const [copyFallback, setCopyFallback] = useState(false);
  const [showPrompt, setShowPrompt] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const resumeTarget =
    sessionCrates.find((c) => c.id === activeCrateId) ?? sessionCrates[0] ?? null;

  const handleCopyPrompt = async () => {
    const ok = await copyTextToClipboard(CRATE_AGENT_PROMPT);
    if (ok) {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      setCopied(true);
      setCopyFallback(false);
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 2200);
    } else {
      setShowPrompt(true);
      setCopyFallback(true);
    }
  };

  const handleDownloadSample = () => {
    const a = document.createElement('a');
    a.href = getDemoCrateUrl();
    a.download = 'cuecrate-classical-demo.zip';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  return (
    <div className="min-h-screen px-3 py-4 sm:px-6 sm:py-6">
      <div className="mx-auto w-full max-w-[740px]">
        {/* Persistent top header rail — matches Play view 1:1 */}
        <header className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-1 text-[var(--felt-ink)]">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <BrandLogo />
            <span className="hidden text-xs font-medium text-[var(--felt-ink-muted)] sm:inline">
              Bring your crate, guess the track
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {resumeTarget && (
              <button
                type="button"
                onClick={() => onResumeCrate(resumeTarget.id)}
                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--riso-mint-border)] bg-[var(--riso-mint-wash)] px-3 py-1 text-xs font-semibold text-[var(--riso-mint-fg)] transition-colors hover:bg-[var(--riso-mint-wash-hover)]"
              >
                <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                <span className="max-w-[170px] truncate">
                  Resume {resumeTarget.manifest.name}
                </span>
              </button>
            )}

            <ThemeToggle theme={theme} onChange={onChangeTheme} />
          </div>
        </header>

        {/* Brushed Hi-Fi Receiver Faceplate */}
        <main className="record-sleeve overflow-hidden rounded-[11px]">
          {/* Upper deck: editorial lead + recessed tactile transport bay */}
          <section className="border-b border-[var(--sleeve-rule)] px-5 py-6 sm:px-6">
            <div className="grid grid-cols-1 items-center gap-5 sm:grid-cols-[minmax(0,1.22fr)_minmax(0,0.98fr)] sm:gap-6">
              <div className="space-y-3">
                <h1 className="max-w-[15ch] font-display text-[29px] font-extrabold leading-[1.06] tracking-[-0.025em] text-[var(--vinyl-ink)] sm:text-[34px]">
                  Guess your own music library, one cue at a time.
                </h1>
                <p className="max-w-[42ch] text-sm leading-[1.58] text-[var(--vinyl-ink-muted)]">
                  Play Heardle-style rounds with your own .zip crate, or copy our
                  prompt and have an AI agent pack one.
                </p>
              </div>

              {/* Recessed tactile transport switch bay */}
              <div
                className="flex flex-col gap-2 rounded-[9px] border border-[var(--sleeve-rule)] bg-[var(--sleeve-inset)] p-3.5"
                style={{ boxShadow: 'var(--bay-inset-shadow)' }}
              >
                <button
                  type="button"
                  disabled={demoLoading}
                  onClick={onTryDemo}
                  className="riso-btn-primary inline-flex w-full items-center gap-2.5 rounded-md px-3.5 py-2.5 text-[13px] font-semibold transition-all disabled:opacity-60"
                >
                  {demoLoading ? (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
                  ) : (
                    <Play className="h-4 w-4 shrink-0 fill-current" aria-hidden="true" />
                  )}
                  <span>
                    {demoLoading ? 'Opening demo…' : 'Try demo crate'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={onOpenLoadModal}
                  className="inline-flex w-full items-center gap-2.5 rounded-md border border-[var(--btn-sec-border)] bg-[var(--btn-sec-bg)] px-3.5 py-2.5 text-[13px] font-semibold text-[var(--btn-sec-ink)] transition-colors hover:border-[var(--btn-sec-hover-border)] hover:bg-[var(--btn-sec-hover)]"
                >
                  <FolderPlus className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Load your crate</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleCopyPrompt()}
                  className={[
                    'inline-flex w-full items-center gap-2.5 rounded-md border px-3.5 py-2.5 text-[13px] font-semibold transition-colors',
                    copied
                      ? 'border-[var(--press-jade)] bg-[var(--jade-wash)] text-[var(--press-jade)]'
                      : 'border-[var(--btn-ter-border)] bg-[var(--btn-ter-bg)] text-[var(--btn-ter-ink)] hover:border-[var(--sleeve-rule-strong)] hover:bg-[var(--btn-ter-hover)]',
                  ].join(' ')}
                >
                  {copied ? (
                    <>
                      <Check className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>Copied prompt</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>Copy agent prompt</span>
                    </>
                  )}
                </button>

                <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 pt-1 text-xs">
                  <button
                    type="button"
                    aria-expanded={showPrompt}
                    aria-controls="agent-prompt-preview"
                    onClick={() => setShowPrompt((v) => !v)}
                    className="font-medium text-[var(--vinyl-ink-muted)] underline decoration-[var(--sleeve-rule-strong)] underline-offset-3 hover:text-[var(--vinyl-ink)] hover:decoration-[var(--vinyl-ink)]"
                  >
                    {showPrompt ? 'Hide prompt' : 'Preview prompt'}
                  </button>

                  <button
                    type="button"
                    onClick={handleDownloadSample}
                    className="inline-flex items-center gap-1 font-medium text-[var(--vinyl-ink-muted)] underline decoration-[var(--sleeve-rule-strong)] underline-offset-3 hover:text-[var(--vinyl-ink)] hover:decoration-[var(--vinyl-ink)]"
                  >
                    <Download className="h-3 w-3" aria-hidden="true" />
                    <span>Sample .zip</span>
                  </button>
                </div>
              </div>
            </div>

            {demoError && (
              <p
                role="alert"
                className="mt-4 rounded-md border border-[var(--stylus-red)] bg-[var(--surface-elevated)] px-3.5 py-2.5 text-xs font-medium text-[var(--stylus-red)]"
              >
                {demoError}
              </p>
            )}

            {copyFallback && (
              <p
                role="status"
                className="mt-4 text-xs font-semibold text-[var(--artist-ochre)]"
              >
                Clipboard blocked. Select and copy the prompt below.
              </p>
            )}

            {showPrompt && (
              <div
                id="agent-prompt-preview"
                className="mt-4 space-y-2 rounded-lg border border-[var(--drawer-border)] bg-[var(--drawer-bg)] p-4"
              >
                <p className="text-xs font-semibold text-[var(--drawer-head)]">
                  Covers the crate.json schema, tags and aliases, 30s lossless trims,
                  and .zip packing.
                </p>
                <pre className="max-h-72 overflow-y-auto text-xs leading-relaxed whitespace-pre-wrap select-all text-[var(--drawer-code)] [color-scheme:dark] [scrollbar-color:var(--drawer-head)_transparent]">
                  <code>{CRATE_AGENT_PROMPT}</code>
                </pre>
              </div>
            )}
          </section>

          {/* Smoked-glass 6-Stage Fluoroscan Cue Strip Preview (matte, zero glow) */}
          <section
            aria-hidden="true"
            className="border-b border-[var(--sleeve-rule)] bg-[var(--meter-band-bg)] px-5 py-5 sm:px-6"
          >
            <div className="fluoroscan-window relative h-[66px] w-full overflow-hidden rounded-[7px] sm:h-[70px]">
              {/* Locked region hatching */}
              <div
                className="cue-locked-hatch absolute inset-y-0 right-0"
                style={{ left: '25%' }}
              />
              {/* Unlocked matte glass wash */}
              <div
                className="absolute inset-y-0 left-0 bg-[var(--strip-unlocked-bg)]"
                style={{ width: '25%' }}
              />
              {/* Played wash */}
              <div
                className="absolute inset-y-0 left-0 bg-[var(--strip-played-bg)]"
                style={{ width: '15%' }}
              />

              {/* 72-bar deterministic intro envelope clipped to unlocked 4s (25%) */}
              <div
                className="pointer-events-none absolute inset-0 flex items-center gap-[1.5px] px-1"
                style={{ clipPath: 'inset(0 75% 0 0)' }}
              >
                {PREVIEW_BAR_HEIGHTS.map((height, idx) => (
                  <span
                    key={idx}
                    className="flex-1 rounded-[1px]"
                    style={{
                      height: `${height}%`,
                      backgroundColor:
                        idx <= 10
                          ? 'var(--strip-bar-played)'
                          : 'var(--strip-bar-unlocked)',
                    }}
                  />
                ))}
              </div>

              {/* Proportional stage dividers */}
              {[6.25, 12.5, 25, 43.75, 68.75].map((pct) => (
                <div
                  key={pct}
                  className="pointer-events-none absolute inset-y-0"
                  style={{
                    left: `${pct}%`,
                    width: pct === 25 ? '2px' : '1px',
                    backgroundColor:
                      pct === 25 ? 'var(--strip-gate-ink)' : 'var(--ink-divider)',
                  }}
                />
              ))}

              {/* Crisp ivory playhead needle */}
              <div
                className="pointer-events-none absolute inset-y-0 w-[2px] bg-[var(--strip-playhead)]"
                style={{ left: '15%' }}
              />
            </div>

            <div className="font-mono-meter mt-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11.5px]">
              <div className="inline-flex items-center gap-2 text-[var(--vinyl-ink-muted)]">
                <span className="h-[7px] w-[7px] rounded-full bg-[var(--press-jade)]" />
                <strong className="font-semibold text-[var(--vinyl-ink)]">2.4s</strong>
                <span>of 4s unlocked</span>
              </div>
              <div className="inline-flex items-center gap-3">
                {PREVIEW_STEPS.map((step) => (
                  <span
                    key={step}
                    className={
                      step === 4
                        ? 'font-semibold text-[var(--accent-text)]'
                        : step < 4
                          ? 'text-[var(--vinyl-ink)]'
                          : 'text-[var(--vinyl-ink-muted)] opacity-75'
                    }
                  >
                    {step}s
                  </span>
                ))}
              </div>
            </div>
          </section>

          {/* Lower 3-bay recessed console */}
          <section
            aria-labelledby="how-a-round-plays"
            className="bg-[var(--sleeve-inset)] px-5 py-5 sm:px-6 sm:py-6"
          >
            <h2
              id="how-a-round-plays"
              className="mb-3.5 font-display text-[15.5px] font-bold text-[var(--vinyl-ink)]"
            >
              How it works
            </h2>

            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-lg border border-[var(--sleeve-rule)] bg-[var(--bay-card-bg)] p-3.5">
                <dt className="mb-1.5 flex items-center gap-2 text-[13px] font-bold text-[var(--vinyl-ink)]">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent-text)]"
                  />
                  <span>Six cues</span>
                </dt>
                <dd className="text-[12.5px] leading-[1.54] text-[var(--vinyl-ink-muted)]">
                  Start with 1s. Each miss or skip unlocks more, up to 16s.
                  Right-artist guesses are marked.
                </dd>
              </div>

              <div className="rounded-lg border border-[var(--sleeve-rule)] bg-[var(--bay-card-bg)] p-3.5">
                <dt className="mb-1.5 flex items-center gap-2 text-[13px] font-bold text-[var(--vinyl-ink)]">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--press-jade)]"
                  />
                  <span>Cue modes and tags</span>
                </dt>
                <dd className="text-[12.5px] leading-[1.54] text-[var(--vinyl-ink-muted)]">
                  Play intros, custom cues, or random clips. Filter by tags, like
                  <span className="font-mono-meter mt-1.5 inline-block max-w-full rounded border border-[var(--riso-mint-border)] bg-[var(--riso-mint-wash)] px-1.5 py-0.5 text-[10.5px] font-medium wrap-anywhere text-[var(--riso-mint-fg)]">
                    opening AND (naruto OR dbz)
                  </span>
                </dd>
              </div>

              <div className="rounded-lg border border-[var(--sleeve-rule)] bg-[var(--bay-card-bg)] p-3.5">
                <dt className="mb-1.5 flex items-center gap-2 text-[13px] font-bold text-[var(--vinyl-ink)]">
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--vinyl-ink)] opacity-70"
                  />
                  <span>Local to this tab</span>
                </dt>
                <dd className="text-[12.5px] leading-[1.54] text-[var(--vinyl-ink-muted)]">
                  Your music stays in your .zip and is never uploaded. Only progress
                  and preferences are saved.
                </dd>
              </div>
            </dl>
          </section>
        </main>
      </div>
    </div>
  );
}
