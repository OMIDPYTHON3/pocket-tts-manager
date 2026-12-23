/**
 * Real-time PCM stream player for the WebSocket TTS endpoint.
 *
 * Chunks arrive as mono float32 PCM at 24 kHz. They are buffered until the
 * configured pre-buffer duration (or stream completion) is reached, then
 * scheduled back-to-back on the Web Audio clock for click-free playback.
 */

interface ScheduledSegment {
  duration: number;
  start: number;
  end: number;
  rate: number;
}

export interface PlaybackInfo {
  playedSeconds: number;
  scheduledSeconds: number;
  started: boolean;
  finished: boolean;
}

export interface StreamPlayerOptions {
  prebufferMs: number;
  playbackRate?: number;
  volume?: number;
  sampleRate?: number;
}

export class PcmStreamPlayer {
  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private timeData: Uint8Array<ArrayBuffer> | null = null;
  private sources = new Set<AudioBufferSourceNode>();
  private pending: AudioBuffer[] = [];
  private pendingDuration = 0;
  private segments: ScheduledSegment[] = [];
  private nextTime = 0;
  private started = false;
  private completed = false;
  private stopped = false;
  private prebufferSeconds: number;
  private playbackRate: number;
  private volume: number;
  private sampleRate: number;

  constructor(options: StreamPlayerOptions) {
    this.prebufferSeconds = Math.max(0.02, options.prebufferMs / 1000);
    this.playbackRate = options.playbackRate ?? 1;
    this.volume = options.volume ?? 1;
    this.sampleRate = options.sampleRate ?? 24000;
  }

  async init(): Promise<void> {
    if (this.ctx) return;
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) {
      throw new Error("Web Audio is not supported by this browser.");
    }
    const ctx = new Ctor();
    this.ctx = ctx;
    const gain = ctx.createGain();
    gain.gain.value = this.volume;
    gain.connect(ctx.destination);
    this.gain = gain;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.72;
    gain.connect(analyser);
    this.analyser = analyser;
    this.timeData = new Uint8Array(new ArrayBuffer(analyser.fftSize));
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
  }

  get startedPlayback(): boolean {
    return this.started;
  }

  setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    if (this.gain && this.ctx) {
      this.gain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.02);
    }
  }

  setPlaybackRate(rate: number): void {
    // New chunks schedule at the updated rate; already-scheduled audio keeps
    // its scheduled rate so the playback clock stays continuous.
    this.playbackRate = Math.max(0.25, Math.min(4, rate));
  }

  enqueue(samples: Float32Array): void {
    if (this.stopped || this.completed || !this.ctx) return;
    if (samples.length === 0) return;
    const buffer = this.ctx.createBuffer(1, samples.length, this.sampleRate);
    buffer.getChannelData(0).set(samples);
    this.pending.push(buffer);
    this.pendingDuration += buffer.duration;
    if (this.started) {
      this.flushPending();
    } else if (this.pendingDuration >= this.prebufferSeconds) {
      this.startPlayback();
    }
  }

  finish(): void {
    if (this.stopped) return;
    this.completed = true;
    if (!this.started && this.pending.length > 0) {
      this.startPlayback();
    }
  }

  private startPlayback(): void {
    if (this.started || this.stopped || !this.ctx) return;
    this.started = true;
    this.nextTime = this.ctx.currentTime + 0.06;
    this.flushPending();
  }

  private flushPending(): void {
    const ctx = this.ctx;
    const gain = this.gain;
    if (!ctx || !gain || this.stopped) return;
    for (const buffer of this.pending) {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = this.playbackRate;
      source.connect(gain);
      const now = ctx.currentTime;
      if (this.nextTime < now + 0.02) {
        // Generation fell behind playback (underrun): restart smoothly.
        this.nextTime = now + 0.03;
      }
      const start = this.nextTime;
      const rate = this.playbackRate;
      const duration = buffer.duration / rate;
      source.start(start);
      this.nextTime += duration;
      this.segments.push({ duration: buffer.duration, start, end: start + duration, rate });
      this.sources.add(source);
      source.onended = () => {
        this.sources.delete(source);
      };
    }
    this.pending = [];
    this.pendingDuration = 0;
  }

  getPlaybackInfo(): PlaybackInfo {
    if (!this.ctx) {
      return { playedSeconds: 0, scheduledSeconds: 0, started: false, finished: false };
    }
    const now = this.ctx.currentTime;
    let played = 0;
    let scheduled = this.pendingDuration;
    let lastEnd = 0;
    for (const seg of this.segments) {
      scheduled += seg.duration;
      lastEnd = Math.max(lastEnd, seg.end);
      if (now <= seg.start) continue;
      if (now >= seg.end) {
        played += seg.duration;
      } else {
        played += Math.min(seg.duration, (now - seg.start) * seg.rate);
      }
    }
    const finished =
      this.completed &&
      this.started &&
      this.pending.length === 0 &&
      this.segments.length > 0 &&
      now >= lastEnd;
    return {
      playedSeconds: Math.max(0, played),
      scheduledSeconds: scheduled,
      started: this.started,
      finished,
    };
  }

  getLevel(): number {
    if (!this.analyser || !this.timeData || this.stopped || this.sources.size === 0) return 0;
    this.analyser.getByteTimeDomainData(this.timeData);
    let sum = 0;
    for (let i = 0; i < this.timeData.length; i += 1) {
      const value = (this.timeData[i] - 128) / 128;
      sum += value * value;
    }
    const rms = Math.sqrt(sum / this.timeData.length);
    return Math.min(1, rms * 3.2);
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    for (const source of this.sources) {
      try {
        source.stop();
      } catch {
        // already stopped
      }
    }
    this.sources.clear();
    this.pending = [];
    this.segments = [];
    const ctx = this.ctx;
    this.ctx = null;
    this.gain = null;
    this.analyser = null;
    this.timeData = null;
    if (ctx) {
      void ctx.close().catch(() => undefined);
    }
  }
}

export function generateRequestId(): string {
  const bytes = new Uint8Array(8);
  if (window.crypto?.getRandomValues) {
    window.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `g_${hex}`;
}

/** Streaming waveform envelope builder mirroring the backend's peak layout. */
export class LivePeakCollector {
  private peaks: number[] = [];
  private readonly maxPoints: number;
  private readonly samplesPerPoint: number;
  private bucketMax = 0;
  private bucketSamples = 0;

  constructor(maxPoints = 140, samplesPerPoint = 900) {
    this.maxPoints = maxPoints;
    this.samplesPerPoint = samplesPerPoint;
  }

  add(samples: Float32Array): void {
    for (let i = 0; i < samples.length; i += 1) {
      const value = Math.abs(samples[i]);
      if (value > this.bucketMax) this.bucketMax = value;
      this.bucketSamples += 1;
      if (this.bucketSamples >= this.samplesPerPoint) {
        this.peaks.push(this.bucketMax);
        this.bucketMax = 0;
        this.bucketSamples = 0;
        if (this.peaks.length > this.maxPoints) {
          const merged: number[] = [];
          for (let j = 0; j < this.peaks.length; j += 2) {
            merged.push(Math.max(this.peaks[j] ?? 0, this.peaks[j + 1] ?? 0));
          }
          this.peaks = merged;
        }
      }
    }
  }

  getPeaks(): number[] {
    const all = this.bucketMax > 0 ? [...this.peaks, this.bucketMax] : [...this.peaks];
    if (all.length === 0) return [];
    const max = Math.max(...all, 0.0001);
    return all.map((value) => Math.round(Math.min(1, value / max) * 1000) / 1000);
  }
}
