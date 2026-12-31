export type PlaybackMode = 'idle' | 'snippet' | 'full';

export interface PlaybackSnapshot {
  isPlaying: boolean;
  mode: PlaybackMode;
  /** Elapsed seconds inside the active snippet (when mode === 'snippet') or track (when mode === 'full') */
  position: number;
  /** Active snippet cap or full track duration */
  duration: number;
  /** Audio-clock position when full-track playback last stopped or ended */
  stoppedAt?: number | null;
}

type PlaybackListener = (snapshot: PlaybackSnapshot) => void;

export function blobToArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') {
    return blob.arrayBuffer();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(reader.result);
      } else {
        reject(new Error('Could not read audio blob as ArrayBuffer.'));
      }
    };
    reader.onerror = () =>
      reject(reader.error ?? new Error('Failed to read audio blob.'));
    reader.readAsArrayBuffer(blob);
  });
}

export class CueAudioEngine {
  private ctx: AudioContext | null = null;
  private activeBuffer: AudioBuffer | null = null;
  private activeTrackKey: string | null = null;
  private decodeToken = 0;
  private playToken = 0;

  private activeSource: AudioBufferSourceNode | null = null;
  private activeGain: GainNode | null = null;
  private rafId: number | null = null;

  private mode: PlaybackMode = 'idle';
  private playbackStartCtxTime = 0;
  private playbackOffsetInClip = 0;
  private playbackDuration = 0;
  private lastFullStoppedAt: number | null = null;

  private listeners = new Set<PlaybackListener>();

  subscribe(listener: PlaybackListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): PlaybackSnapshot {
    if (this.mode === 'idle' || !this.ctx || !this.activeSource) {
      return {
        isPlaying: false,
        mode: 'idle',
        position: 0,
        duration: this.playbackDuration,
        stoppedAt: this.lastFullStoppedAt,
      };
    }

    const elapsed = Math.max(0, this.ctx.currentTime - this.playbackStartCtxTime);
    const position = Math.min(this.playbackDuration, this.playbackOffsetInClip + elapsed);
    return {
      isPlaying: true,
      mode: this.mode,
      position,
      duration: this.playbackDuration,
      stoppedAt: this.lastFullStoppedAt,
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) {
        throw new Error('This browser does not support Web Audio playback.');
      }
      this.ctx = new AudioCtx();
    }
    return this.ctx;
  }

  async ensureRunningFromGesture(): Promise<AudioContext> {
    const ctx = this.ensureContext();
    const state = ctx.state as string;
    // Handle standard 'suspended' and iOS Safari 'interrupted' states
    if (state === 'suspended' || state === 'interrupted') {
      await ctx.resume();
    }
    return ctx;
  }

  async decodeTrack(
    trackKey: string,
    source: Blob | ArrayBuffer,
  ): Promise<AudioBuffer | null> {
    if (this.activeTrackKey === trackKey && this.activeBuffer) {
      this.stop();
      return this.activeBuffer;
    }
    this.stop({ clearStoppedAt: true });

    const token = ++this.decodeToken;
    this.activeBuffer = null;
    this.activeTrackKey = null;

    const ctx = this.ensureContext();
    const arrayBuffer =
      source instanceof ArrayBuffer ? source : await blobToArrayBuffer(source);

    // Bail out if a newer track decode started while reading bytes
    if (token !== this.decodeToken) {
      return null;
    }

    const decoded = await ctx.decodeAudioData(arrayBuffer);

    // Bail out if stale after decode completed
    if (token !== this.decodeToken) {
      return null;
    }

    this.activeBuffer = decoded;
    this.activeTrackKey = trackKey;
    return decoded;
  }

  releaseActiveTrack(): void {
    this.decodeToken += 1;
    this.stop({ clearStoppedAt: true });
    this.activeBuffer = null;
    this.activeTrackKey = null;
  }

  stop(options?: { clearStoppedAt?: boolean }): void {
    // Capture audio-clock position before tearing down activeSource (accurate even in hidden tabs)
    if (options?.clearStoppedAt) {
      this.lastFullStoppedAt = null;
    } else if (this.mode === 'full' && this.activeSource) {
      this.lastFullStoppedAt = this.getSnapshot().position;
    }

    // Also cancel playback waiting for a suspended AudioContext to resume.
    this.playToken += 1;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    if (this.activeSource) {
      try {
        this.activeSource.onended = null;
        this.activeSource.stop();
      } catch {
        // Already stopped
      }
      try {
        this.activeSource.disconnect();
      } catch {
        // Already disconnected
      }
      this.activeSource = null;
    }

    if (this.activeGain) {
      try {
        this.activeGain.disconnect();
      } catch {
        // Already disconnected
      }
      this.activeGain = null;
    }

    this.mode = 'idle';
    this.playbackOffsetInClip = 0;
    this.emit();
  }

  async playSnippet(cueOffset: number, allowedDuration: number): Promise<void> {
    const buffer = this.activeBuffer;
    if (!buffer) return;
    const token = ++this.playToken;
    const ctx = await this.ensureRunningFromGesture();
    if (token !== this.playToken) return;
    this.stop();

    const safeStart = Math.max(0, Math.min(buffer.duration, cueOffset));
    const available = Math.max(0, buffer.duration - safeStart);
    const playDuration = Math.min(allowedDuration, available);
    if (playDuration <= 0) return;

    const source = ctx.createBufferSource();
    source.buffer = buffer;

    const gain = ctx.createGain();
    const now = ctx.currentTime;
    const fadeIn = Math.min(0.015, playDuration * 0.2);
    const fadeOut = Math.min(0.045, playDuration * 0.25);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(1, now + fadeIn);
    if (playDuration > fadeIn + fadeOut) {
      gain.gain.setValueAtTime(1, now + playDuration - fadeOut);
    }
    gain.gain.linearRampToValueAtTime(0.0001, now + playDuration);

    source.connect(gain);
    gain.connect(ctx.destination);

    this.activeSource = source;
    this.activeGain = gain;
    this.mode = 'snippet';
    this.playbackStartCtxTime = now;
    this.playbackOffsetInClip = 0;
    this.playbackDuration = playDuration;

    source.onended = () => {
      if (this.activeSource === source) {
        this.stop();
      }
    };

    source.start(now, safeStart, playDuration);
    this.startProgressLoop();
  }

  async playFullFrom(startSeconds: number): Promise<void> {
    const buffer = this.activeBuffer;
    if (!buffer) return;
    const token = ++this.playToken;
    const ctx = await this.ensureRunningFromGesture();
    if (token !== this.playToken) return;
    this.stop();

    const safeStart = Math.max(0, Math.min(Math.max(0, buffer.duration - 0.05), startSeconds));
    const remaining = Math.max(0.05, buffer.duration - safeStart);

    const source = ctx.createBufferSource();
    source.buffer = buffer;

    const gain = ctx.createGain();
    const now = ctx.currentTime;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(1, now + 0.015);

    source.connect(gain);
    gain.connect(ctx.destination);

    this.activeSource = source;
    this.activeGain = gain;
    this.mode = 'full';
    this.lastFullStoppedAt = null;
    this.playbackStartCtxTime = now;
    this.playbackOffsetInClip = safeStart;
    this.playbackDuration = buffer.duration;

    source.onended = () => {
      if (this.activeSource === source) {
        this.stop();
      }
    };

    source.start(now, safeStart, remaining);
    this.startProgressLoop();
  }

  private startProgressLoop(): void {
    const tick = () => {
      if (this.mode === 'idle' || !this.activeSource) {
        this.rafId = null;
        return;
      }
      this.emit();
      this.rafId = requestAnimationFrame(tick);
    };
    this.emit();
    this.rafId = requestAnimationFrame(tick);
  }

  dispose(): void {
    this.releaseActiveTrack();
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.listeners.clear();
  }
}
