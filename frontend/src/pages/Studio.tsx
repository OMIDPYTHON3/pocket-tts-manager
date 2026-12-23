import * as React from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  AlertCircle,
  AlertTriangle,
  AudioLines,
  Check,
  CircleStop,
  Download,
  FileAudio,
  History as HistoryIcon,
  Loader2,
  Play,
  Radio,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Square,
  Volume2,
  X,
} from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { AudioPlayer } from "@/components/AudioPlayer";
import { ParameterControl, SupportBadge } from "@/components/ParameterControl";
import { StateBadge } from "@/components/States";
import { Waveform } from "@/components/Waveform";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select } from "@/components/ui/misc";
import { SimpleTooltip } from "@/components/ui/tooltip";
import { useAppState } from "@/context/AppState";
import { useToast } from "@/context/Toast";
import { useVoicePreview } from "@/hooks/useVoicePreview";
import { api, errorMessage, historyAudioUrl, streamWebSocketUrl } from "@/lib/api";
import { cn } from "@/lib/utils";
import {
  formatBytes,
  formatSeconds,
  modeLabel,
  qualityLabel,
  titleCase,
} from "@/lib/format";
import {
  LivePeakCollector,
  PcmStreamPlayer,
  generateRequestId,
} from "@/lib/streamPlayer";
import type {
  AudioSettings,
  GenerateResponse,
  GenerationMode,
  HistoryRecord,
  OutputFormat,
  QualityLevel,
} from "@/types";

const MAX_CHARS = 20_000;
const MAX_WORDS = 4_000;

type Phase =
  | "idle"
  | "preparing"
  | "connecting"
  | "buffering"
  | "streaming"
  | "rest"
  | "cancelling";

const PLAYER_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];

const MODES: {
  value: GenerationMode;
  title: string;
  short: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  badge: string;
}[] = [
  {
    value: "stream",
    title: "Real-time streaming",
    short: "Stream",
    description:
      "Incremental PCM chunks arrive over WebSocket and play immediately through Web Audio while the file is still being generated.",
    icon: Radio,
    badge: "WebSocket PCM",
  },
  {
    value: "auto_play",
    title: "Generate & auto play",
    short: "Auto play",
    description:
      "Synthesizes the complete file at the configured format, then starts playback automatically as soon as it is ready.",
    icon: Play,
    badge: "File + player",
  },
  {
    value: "generate_only",
    title: "Generate only",
    short: "File only",
    description:
      "Synthesizes and saves the audio file without starting playback. Replay or download it whenever you like.",
    icon: FileAudio,
    badge: "File + player",
  },
];

interface GenerationResult {
  id: string;
  status: string;
  error: string | null;
  duration_seconds: number;
  generation_seconds: number;
  ttfa_seconds: number | null;
  realtime_factor: number | null;
  chunks: number;
  sample_rate: number;
  channels: number;
  format: string;
  size_bytes: number | null;
  partial: boolean;
  has_audio: boolean;
  mode: GenerationMode;
  record: HistoryRecord | null;
  autoPlay: boolean;
  key: number;
}

interface StreamStats {
  chunks: number;
  generatedSeconds: number;
  ttfa: number | null;
}

function resamplePeaks(peaks: number[], targetBars: number): number[] {
  if (peaks.length === 0) return [];
  if (peaks.length <= targetBars) return peaks;
  const result: number[] = [];
  for (let i = 0; i < targetBars; i += 1) {
    const start = Math.floor((i * peaks.length) / targetBars);
    const end = Math.max(start + 1, Math.floor(((i + 1) * peaks.length) / targetBars));
    let max = 0;
    for (let j = start; j < end && j < peaks.length; j += 1) {
      const value = Math.abs(peaks[j]);
      if (value > max) max = value;
    }
    result.push(max);
  }
  return result;
}

function LiveWaveform({
  peaks,
  active,
  level,
}: {
  peaks: number[];
  active: boolean;
  level: number;
}) {
  const bars = 88;
  const data = React.useMemo(() => resamplePeaks(peaks, bars), [peaks]);
  const hasData = data.length > 0;
  return (
    <div
      className="relative flex h-28 items-center gap-[2px] overflow-hidden rounded-xl border border-white/[0.07] bg-black/30 px-3 transition-shadow duration-150"
      style={
        active
          ? {
              boxShadow: `inset 0 0 ${24 + level * 40}px rgba(139, 92, 246, ${0.06 + level * 0.2})`,
            }
          : undefined
      }
      role="img"
      aria-label={active ? "Live audio waveform" : "Audio waveform"}
    >
      {hasData
        ? data.map((value, index) => (
            <div
              key={index}
              className="min-w-0 flex-1 rounded-full bg-gradient-to-t from-violet-500/80 via-violet-400 to-cyan-300 transition-[height] duration-100 ease-out"
              style={{ height: `${Math.max(4, Math.min(100, value * 100))}%` }}
            />
          ))
        : Array.from({ length: bars }).map((_, index) => (
            <div
              key={index}
              className={cn(
                "min-w-0 flex-1 rounded-full bg-white/[0.07]",
                active && "animate-pulse",
              )}
              style={{
                height: active ? `${16 + ((index * 37) % 52)}%` : "10%",
                animationDelay: `${(index % 14) * 70}ms`,
              }}
            />
          ))}
      {active && hasData ? (
        <div className="pointer-events-none absolute inset-y-0 right-0 w-14 bg-gradient-to-l from-[#0c0e14] to-transparent" />
      ) : null}
    </div>
  );
}

export default function Studio() {
  const location = useLocation();
  const navigate = useNavigate();
  const toast = useToast();
  const {
    engine,
    model,
    voices,
    selectedVoiceId,
    settings,
    loadModel,
    refreshEngine,
    selectVoice,
    saveSettings,
  } = useAppState();

  // ---- editor -------------------------------------------------------------
  const [text, setText] = React.useState("");
  const [mode, setMode] = React.useState<GenerationMode>("stream");
  const modeSyncedRef = React.useRef(false);
  const [pendingVoiceId, setPendingVoiceId] = React.useState<string | null>(null);
  const [voiceSwitching, setVoiceSwitching] = React.useState(false);
  const preview = useVoicePreview((message) => toast.error("Voice preview", message));

  // ---- audio draft (persisted through PATCH /api/settings) ----------------
  const [audioDraft, setAudioDraft] = React.useState<AudioSettings | null>(null);
  const audioDraftRef = React.useRef<AudioSettings | null>(null);
  const settingsRef = React.useRef(settings);
  const [audioSaving, setAudioSaving] = React.useState(false);

  // ---- live player controls ------------------------------------------------
  const [playerRate, setPlayerRate] = React.useState(1);
  const [playerVolume, setPlayerVolume] = React.useState(1);
  const playerRateRef = React.useRef(1);
  const playerVolumeRef = React.useRef(1);

  // ---- run state -----------------------------------------------------------
  const [phase, setPhase] = React.useState<Phase>("idle");
  const phaseRef = React.useRef<Phase>("idle");
  const [error, setError] = React.useState<string | null>(null);
  const [result, setResult] = React.useState<GenerationResult | null>(null);
  const [elapsed, setElapsed] = React.useState(0);
  const [livePeaks, setLivePeaks] = React.useState<number[]>([]);
  const [streamLevel, setStreamLevel] = React.useState(0);
  const [streamStats, setStreamStats] = React.useState<StreamStats>({
    chunks: 0,
    generatedSeconds: 0,
    ttfa: null,
  });

  const wsRef = React.useRef<WebSocket | null>(null);
  const playerRef = React.useRef<PcmStreamPlayer | null>(null);
  const collectorRef = React.useRef<LivePeakCollector | null>(null);
  const timerRef = React.useRef<number | null>(null);
  const startedAtRef = React.useRef(0);
  const activeRequestRef = React.useRef<string | null>(null);
  const cancelRequestedRef = React.useRef(false);

  const updatePhase = React.useCallback((next: Phase) => {
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const clearTimer = React.useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const stopLivePlayer = React.useCallback(() => {
    const player = playerRef.current;
    playerRef.current = null;
    collectorRef.current = null;
    if (player) player.stop();
  }, []);

  const abortLiveTransport = React.useCallback(() => {
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        ws.close();
      } catch {
        // already closed
      }
    }
    stopLivePlayer();
  }, [stopLivePlayer]);

  const startTimer = React.useCallback(() => {
    clearTimer();
    startedAtRef.current = Date.now();
    setElapsed(0);
    timerRef.current = window.setInterval(() => {
      setElapsed((Date.now() - startedAtRef.current) / 1000);
      const player = playerRef.current;
      if (!player) return;
      setStreamLevel(player.getLevel());
      if (phaseRef.current === "buffering" && player.startedPlayback) {
        phaseRef.current = "streaming";
        setPhase("streaming");
      }
      const collector = collectorRef.current;
      if (collector) setLivePeaks(collector.getPeaks());
    }, 100);
  }, [clearTimer]);

  // -------------------------------------------------------------------------
  // Sync context settings into local drafts
  // -------------------------------------------------------------------------
  React.useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  React.useEffect(() => {
    const audio = settings?.settings.audio;
    if (audio) {
      audioDraftRef.current = audio;
      setAudioDraft(audio);
    }
  }, [settings?.settings.audio]);

  React.useEffect(() => {
    if (!settings || modeSyncedRef.current) return;
    modeSyncedRef.current = true;
    setMode(settings.settings.generation.mode);
  }, [settings]);

  // Prefill when coming from History ("Open in Studio").
  React.useEffect(() => {
    const state = location.state as {
      text?: string;
      voiceId?: string | null;
      mode?: GenerationMode;
    } | null;
    if (state && typeof state.text === "string") {
      setText(state.text);
      if (
        state.mode === "stream" ||
        state.mode === "auto_play" ||
        state.mode === "generate_only"
      ) {
        setMode(state.mode);
        modeSyncedRef.current = true;
      }
      if (state.voiceId) setPendingVoiceId(state.voiceId);
    }
    if (state) navigate(location.pathname, { replace: true, state: null });
    // Run once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  React.useEffect(() => {
    if (!pendingVoiceId) return;
    if (!voices.some((voice) => voice.id === pendingVoiceId)) return;
    const id = pendingVoiceId;
    setPendingVoiceId(null);
    if (id === selectedVoiceId) return;
    void selectVoice(id).catch((err) => toast.error("Could not select voice", errorMessage(err)));
  }, [pendingVoiceId, voices, selectedVoiceId, selectVoice, toast]);

  // Cleanup on unmount.
  React.useEffect(() => {
    return () => {
      clearTimer();
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        try {
          ws.close();
        } catch {
          // already closed
        }
      }
      const player = playerRef.current;
      playerRef.current = null;
      if (player) player.stop();
      const requestId = activeRequestRef.current;
      activeRequestRef.current = null;
      if (requestId) {
        void api.cancelGeneration(requestId).catch(() => undefined);
      }
    };
  }, [clearTimer]);

  const busy = phase !== "idle";
  const engineLoading = engine?.state === "loading" || engine?.state === "unloading";
  const modelMissing = model !== null && !model.installed;
  const externalGeneration = engine?.active_generation ?? null;
  const serverBusy = Boolean(externalGeneration) && !busy;

  const effectiveVoice =
    voices.find((voice) => voice.id === selectedVoiceId) ??
    voices.find((voice) => voice.id === settings?.selected_voice_id) ??
    voices[0] ??
    null;
  const effectiveVoiceId = effectiveVoice?.id ?? null;

  const trimmed = text.trim();
  const wordCount = trimmed ? trimmed.split(/\s+/).length : 0;
  const charCount = text.length;
  const wordsOver = wordCount > MAX_WORDS;
  const textValid = trimmed.length > 0 && charCount <= MAX_CHARS && !wordsOver;

  const canGenerate =
    !busy &&
    !serverBusy &&
    !engineLoading &&
    !modelMissing &&
    Boolean(effectiveVoiceId) &&
    Boolean(audioDraft) &&
    textValid;

  const formatParam = (key: string) => settings?.parameter_info[key];

  // -------------------------------------------------------------------------
  // Audio draft updates / persistence
  // -------------------------------------------------------------------------
  const updateAudioDraft = React.useCallback((patch: Partial<AudioSettings>) => {
    const previous = audioDraftRef.current;
    if (!previous) return;
    const next = { ...previous, ...patch };
    audioDraftRef.current = next;
    setAudioDraft(next);
  }, []);

  const commitAudio = React.useCallback(
    async (patch: Partial<AudioSettings>) => {
      const previous = audioDraftRef.current;
      if (!previous) return;
      updateAudioDraft(patch);
      setAudioSaving(true);
      try {
        await saveSettings({ audio: patch });
      } catch (err) {
        const serverAudio = settingsRef.current?.settings.audio;
        if (serverAudio) {
          audioDraftRef.current = serverAudio;
          setAudioDraft(serverAudio);
        }
        toast.error("Could not update audio setting", errorMessage(err));
      } finally {
        setAudioSaving(false);
      }
    },
    [saveSettings, toast, updateAudioDraft],
  );

  const handleModeChange = (next: GenerationMode) => {
    if (busy || next === mode) return;
    const previous = mode;
    setMode(next);
    modeSyncedRef.current = true;
    void saveSettings({ generation: { mode: next } }).catch((err) => {
      setMode(previous);
      toast.error("Could not save generation mode", errorMessage(err));
    });
  };

  const handleVoiceChange = async (voiceId: string) => {
    if (!voiceId || busy || voiceSwitching || voiceId === effectiveVoiceId) return;
    preview.stop();
    setVoiceSwitching(true);
    try {
      await selectVoice(voiceId);
      const picked = voices.find((voice) => voice.id === voiceId);
      toast.success("Voice selected", picked ? picked.name : undefined);
    } catch (err) {
      toast.error("Could not select voice", errorMessage(err));
    } finally {
      setVoiceSwitching(false);
    }
  };

  const changePlayerRate = (rate: number) => {
    setPlayerRate(rate);
    playerRateRef.current = rate;
    playerRef.current?.setPlaybackRate(rate);
  };

  const changePlayerVolume = (volume: number) => {
    setPlayerVolume(volume);
    playerVolumeRef.current = volume;
    playerRef.current?.setVolume(volume);
  };

  // -------------------------------------------------------------------------
  // Generation
  // -------------------------------------------------------------------------
  const applyResult = React.useCallback(
    (payload: GenerateResponse, runMode: GenerationMode, autoPlay: boolean) => {
      setResult({
        id: payload.id,
        status: payload.status,
        error: payload.error,
        duration_seconds: payload.duration_seconds,
        generation_seconds: payload.generation_seconds,
        ttfa_seconds: payload.ttfa_seconds,
        realtime_factor: payload.realtime_factor,
        chunks: payload.chunks,
        sample_rate: payload.sample_rate,
        channels: payload.channels,
        format: payload.format,
        size_bytes: payload.size_bytes,
        partial: payload.partial,
        has_audio: payload.has_audio,
        mode: runMode,
        record: payload.record ?? null,
        autoPlay,
        key: Date.now(),
      });
    },
    [],
  );

  const startStream = async (
    cleanedText: string,
    voiceId: string,
    requestId: string,
    audio: AudioSettings,
  ) => {
    const player = new PcmStreamPlayer({
      prebufferMs: audio.stream_buffer_ms,
      sampleRate: 24000,
      playbackRate: playerRateRef.current,
      volume: playerVolumeRef.current,
    });
    playerRef.current = player;
    await player.init();
    collectorRef.current = new LivePeakCollector(140, 900);
    updatePhase("connecting");

    const ws = new WebSocket(streamWebSocketUrl());
    ws.binaryType = "arraybuffer";
    wsRef.current = ws;
    let finished = false;

    ws.onopen = () => {
      try {
        ws.send(
          JSON.stringify({
            type: "start",
            text: cleanedText,
            voice_id: voiceId,
            request_id: requestId,
          }),
        );
      } catch {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
    };

    ws.onmessage = (event: MessageEvent) => {
      if (typeof event.data === "string") {
        let msg: { type?: string; [key: string]: unknown };
        try {
          msg = JSON.parse(event.data) as { type?: string; [key: string]: unknown };
        } catch {
          return;
        }

        if (msg.type === "started") {
          updatePhase("buffering");
          return;
        }

        if (msg.type === "chunk") {
          const generated = typeof msg.generated_seconds === "number" ? msg.generated_seconds : 0;
          setStreamStats((prev) => ({
            ...prev,
            chunks: prev.chunks + 1,
            generatedSeconds: generated || prev.generatedSeconds,
            ttfa:
              prev.ttfa ??
              Number(Math.max(0, (Date.now() - startedAtRef.current) / 1000).toFixed(2)),
          }));
          return;
        }

        if (msg.type === "complete") {
          if (finished) return;
          finished = true;
          const payload = msg as unknown as GenerateResponse;
          if (activeRequestRef.current === requestId) activeRequestRef.current = null;
          clearTimer();
          const cancelled = payload.status === "cancelled";
          const failed = payload.status === "failed";
          if (cancelled || failed) {
            stopLivePlayer();
          } else {
            const collector = collectorRef.current;
            if (collector) setLivePeaks(collector.getPeaks());
            playerRef.current?.finish();
          }
          updatePhase("idle");
          if (failed) {
            const message = payload.error || "Speech generation failed";
            setError(message);
            toast.error("Generation failed", message);
          } else {
            applyResult(payload, "stream", false);
            if (cancelled) {
              toast.info(
                "Stream cancelled",
                payload.partial ? "Partial audio was kept." : "No audio was kept.",
              );
            } else {
              toast.success(
                "Stream complete",
                payload.partial ? "Partial audio was saved." : "Audio saved to History.",
              );
            }
          }
          void refreshEngine();
          try {
            ws.close();
          } catch {
            // already closed
          }
          return;
        }

        if (msg.type === "error") {
          if (finished) return;
          finished = true;
          if (activeRequestRef.current === requestId) activeRequestRef.current = null;
          clearTimer();
          stopLivePlayer();
          updatePhase("idle");
          const message = typeof msg.message === "string" ? msg.message : "Streaming failed";
          setError(message);
          toast.error("Streaming failed", message);
          void refreshEngine();
          try {
            ws.close();
          } catch {
            // already closed
          }
        }
        return;
      }

      if (event.data instanceof ArrayBuffer) {
        const samples = new Float32Array(event.data);
        const activePlayer = playerRef.current;
        if (activePlayer) activePlayer.enqueue(samples);
        collectorRef.current?.add(samples);
      }
    };

    ws.onclose = () => {
      if (wsRef.current === ws) wsRef.current = null;
      if (finished) return;
      finished = true;
      if (activeRequestRef.current === requestId) activeRequestRef.current = null;
      clearTimer();
      stopLivePlayer();
      updatePhase("idle");
      if (cancelRequestedRef.current) {
        toast.info("Stream cancelled", "The streaming connection closed before completion.");
      } else {
        const message = "The streaming connection closed before the generation finished.";
        setError(message);
        toast.error("Stream ended unexpectedly", message);
      }
      void refreshEngine();
    };
  };

  const runRest = async (
    cleanedText: string,
    voiceId: string,
    requestId: string,
    runMode: GenerationMode,
  ) => {
    updatePhase("rest");
    let payload: GenerateResponse;
    try {
      payload = await api.generate({
        text: cleanedText,
        voice_id: voiceId,
        mode: runMode,
        request_id: requestId,
      });
    } finally {
      if (activeRequestRef.current === requestId) activeRequestRef.current = null;
      void refreshEngine();
    }
    clearTimer();
    updatePhase("idle");
    if (payload.status === "failed") {
      const message = payload.error || "Speech generation failed";
      setError(message);
      toast.error("Generation failed", message);
      return;
    }
    const autoPlay = runMode === "auto_play" && payload.status !== "cancelled";
    applyResult(payload, runMode, autoPlay);
    if (payload.status === "cancelled") {
      toast.info(
        "Generation cancelled",
        payload.partial ? "Partial audio was kept." : "No audio was kept.",
      );
    } else if (autoPlay) {
      toast.success("Speech generated", "Playback starts automatically.");
    } else {
      toast.success("Speech generated", "Audio saved to History.");
    }
  };

  const beginRun = () => {
    abortLiveTransport();
    clearTimer();
    cancelRequestedRef.current = false;
    activeRequestRef.current = null;
    setResult(null);
    setError(null);
    setLivePeaks([]);
    setStreamLevel(0);
    setStreamStats({ chunks: 0, generatedSeconds: 0, ttfa: null });
    setElapsed(0);
  };

  const startGeneration = async () => {
    if (busy || !audioDraftRef.current) return;
    const cleanedText = text.trim();
    if (!cleanedText) {
      setError("Enter some text to synthesize.");
      return;
    }
    if (cleanedText.length > MAX_CHARS) {
      setError(`Text is too long (${cleanedText.length.toLocaleString()} characters). The limit is ${MAX_CHARS.toLocaleString()}.`);
      return;
    }
    if (wordCount > MAX_WORDS) {
      setError(`Text is too long (${wordCount.toLocaleString()} words). The limit is ${MAX_WORDS.toLocaleString()} words.`);
      return;
    }
    if (!effectiveVoiceId) {
      setError("Select a voice profile in the Voice Library before generating.");
      return;
    }
    if (modelMissing) {
      setError("The model files are not installed. Download them in Model Manager first.");
      return;
    }

    beginRun();
    startTimer();
    updatePhase("preparing");
    const currentAudio = audioDraftRef.current;

    try {
      if (!engine?.loaded) {
        await loadModel();
      }
      const saved = await saveSettings({
        audio: currentAudio,
        generation: { mode, voice_id: effectiveVoiceId },
      });
      audioDraftRef.current = saved.settings.audio;
      setAudioDraft(saved.settings.audio);

      const requestId = generateRequestId();
      activeRequestRef.current = requestId;
      if (mode === "stream") {
        await startStream(cleanedText, effectiveVoiceId, requestId, saved.settings.audio);
      } else {
        await runRest(cleanedText, effectiveVoiceId, requestId, mode);
      }
    } catch (err) {
      activeRequestRef.current = null;
      clearTimer();
      abortLiveTransport();
      updatePhase("idle");
      const message = errorMessage(err);
      setError(message);
      toast.error("Generation failed", message);
      void refreshEngine();
    }
  };

  const cancelGeneration = async () => {
    const requestId = activeRequestRef.current;
    if (!requestId || phase === "idle" || phase === "cancelling") return;
    cancelRequestedRef.current = true;
    updatePhase("cancelling");

    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: "cancel" }));
      } catch {
        // ignore; disconnect handles cancellation
      }
    }
    // Stop audible streaming right away; the server finishes and reports the partial result.
    const player = playerRef.current;
    playerRef.current = null;
    collectorRef.current = null;
    if (player) player.stop();

    try {
      const res = await api.cancelGeneration(requestId);
      if (!res.cancelled && activeRequestRef.current === requestId) {
        if (mode === "stream" && ws && ws.readyState === WebSocket.OPEN) {
          // The WebSocket cancel message is already on its way; wait for complete.
          return;
        }
        updatePhase(mode === "stream" ? "buffering" : "rest");
        toast.info(
          "Could not cancel yet",
          "The generation is still starting or already finishing.",
        );
      }
    } catch (err) {
      if (mode !== "stream") {
        updatePhase("rest");
        toast.error("Cancel request failed", errorMessage(err));
      }
    }
  };

  // -------------------------------------------------------------------------
  // Helpers for UI
  // -------------------------------------------------------------------------
  const phaseLabel = (() => {
    switch (phase) {
      case "preparing":
        return engine?.loaded
          ? "Applying generation settings…"
          : "Loading model into memory — this usually takes a few seconds…";
      case "connecting":
        return "Connecting to the streaming endpoint…";
      case "buffering":
        return "Buffering the first audio chunks…";
      case "streaming":
        return "Streaming live — playback started";
      case "rest":
        return mode === "auto_play"
          ? "Generating speech — it will play automatically when ready…"
          : "Generating speech on the CPU…";
      case "cancelling":
        return "Cancelling generation…";
      default:
        return "";
    }
  })();

  const generateLabel = busy
    ? "Generating…"
    : serverBusy
      ? "Engine busy"
      : !effectiveVoiceId
        ? "Select a voice"
        : modelMissing
          ? "Model not installed"
          : !textValid
            ? "Enter text to generate"
            : engine?.loaded
              ? "Generate speech"
              : "Load model & generate";

  const resultId = result ? (result.record?.id ?? result.id) : "";
  const outputDescription = audioDraft
    ? `${audioDraft.output_format.toUpperCase()} · ${(audioDraft.sample_rate / 1000).toFixed(audioDraft.sample_rate % 1000 === 0 ? 0 : 1)} kHz · ${audioDraft.channels === 1 ? "mono" : "stereo"}`
    : "—";

  const numericKeys: {
    key: "speed" | "pitch" | "temperature" | "lsd_steps" | "sentence_pause_ms";
  }[] = [
    { key: "speed" },
    { key: "pitch" },
    { key: "temperature" },
    { key: "lsd_steps" },
    { key: "sentence_pause_ms" },
  ];

  const streamPhaseActive =
    mode === "stream" &&
    (phase === "connecting" ||
      phase === "buffering" ||
      phase === "streaming" ||
      phase === "rest" ||
      phase === "preparing");

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Synthesis workspace"
        title="TTS Studio"
        description="Write a script, pick a voice and render speech locally with the native Pocket TTS engine. Stream it live or save a finished file."
        actions={
          <Link to="/settings" className={cn(buttonVariants({ variant: "secondary", size: "sm" }))}>
            <Settings2 />
            Audio settings
          </Link>
        }
      />

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        {/* ---------------------------------------------------------------- */}
        {/* Main column                                                      */}
        {/* ---------------------------------------------------------------- */}
        <div className="min-w-0 space-y-5">
          {/* Script */}
          <section className="panel-strong overflow-hidden">
            <div className="flex items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <AudioLines className="size-4 text-violet-300" />
                <h2 className="text-[13px] font-semibold text-zinc-100">Script</h2>
              </div>
              <div className="flex items-center gap-1.5">
                <span
                  className={cn(
                    "rounded-md border border-white/[0.06] bg-black/20 px-2 py-0.5 font-mono text-[10.5px] tabular-nums",
                    charCount > MAX_CHARS ? "text-rose-300" : "text-zinc-500",
                  )}
                >
                  {charCount.toLocaleString()} / {MAX_CHARS.toLocaleString()}
                </span>
                <span
                  className={cn(
                    "rounded-md border border-white/[0.06] bg-black/20 px-2 py-0.5 font-mono text-[10.5px] tabular-nums",
                    wordsOver ? "text-rose-300" : "text-zinc-500",
                  )}
                >
                  {wordCount.toLocaleString()} / {MAX_WORDS.toLocaleString()} words
                </span>
              </div>
            </div>
            <div className="p-4">
              <label htmlFor="studio-script" className="sr-only">
                Text to synthesize
              </label>
              <textarea
                id="studio-script"
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                  if (error) setError(null);
                }}
                maxLength={MAX_CHARS}
                rows={9}
                disabled={busy}
                placeholder="Type or paste the text you want the voice to speak…"
                className="glass-input min-h-[190px] w-full resize-y px-4 py-3.5 text-[15px] leading-relaxed shadow-inner disabled:opacity-60"
                spellCheck
              />
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11.5px] text-muted-foreground">
                  Punctuation and sentence breaks shape pacing. Empty for now.
                </p>
                <div className="flex items-center gap-1.5">
                  {text ? (
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={busy}
                      onClick={() => setText("")}
                    >
                      <X />
                      Clear
                    </Button>
                  ) : null}
                </div>
              </div>
            </div>
          </section>

          {/* Mode + generate */}
          <section className="panel p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-[13.5px] font-semibold text-zinc-100">Generation mode</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Choose how audio is delivered and played. Mode choice is persisted to settings.
                </p>
              </div>
              <Badge variant="secondary">{modeLabel(mode)}</Badge>
            </div>

            <div
              className="mt-4 grid grid-cols-1 gap-2.5 lg:grid-cols-3"
              role="radiogroup"
              aria-label="Generation mode"
            >
              {MODES.map((option) => {
                const Icon = option.icon;
                const active = mode === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    disabled={busy}
                    onClick={() => handleModeChange(option.value)}
                    className={cn(
                      "group relative flex flex-col rounded-xl border p-3.5 text-left transition-all duration-150 disabled:cursor-not-allowed disabled:opacity-55",
                      active
                        ? "border-primary/55 bg-primary/[0.11] shadow-[0_0_0_1px_rgba(139,92,246,0.12),0_16px_40px_-24px_rgba(139,92,246,0.8)]"
                        : "border-white/[0.075] bg-white/[0.02] hover:border-white/[0.15] hover:bg-white/[0.045]",
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div
                        className={cn(
                          "flex size-8 items-center justify-center rounded-lg border transition-colors",
                          active
                            ? "border-violet-400/35 bg-violet-500/20 text-violet-200"
                            : "border-white/[0.08] bg-white/[0.04] text-zinc-400 group-hover:text-zinc-200",
                        )}
                      >
                        <Icon className="size-4" />
                      </div>
                      <div
                        className={cn(
                          "flex size-4 items-center justify-center rounded-full border transition-colors",
                          active
                            ? "border-primary bg-primary text-white"
                            : "border-white/[0.16] bg-transparent",
                        )}
                        aria-hidden="true"
                      >
                        {active ? <Check className="size-2.5" /> : null}
                      </div>
                    </div>
                    <div className="mt-3 flex items-center gap-1.5">
                      <p className={cn("text-[13px] font-semibold", active ? "text-white" : "text-zinc-200")}>
                        {option.title}
                      </p>
                    </div>
                    <p className="mt-1 text-[11.5px] leading-relaxed text-muted-foreground">
                      {option.description}
                    </p>
                    <span className="mt-2.5 inline-flex w-fit items-center rounded-full border border-white/[0.07] bg-black/20 px-2 py-0.5 text-[10px] font-medium text-zinc-400">
                      {option.badge}
                    </span>
                  </button>
                );
              })}
            </div>

            {modelMissing ? (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-400/20 bg-amber-400/[0.06] px-3 py-2.5 text-[12.5px] text-amber-200">
                <span className="flex items-center gap-2">
                  <AlertTriangle className="size-4 shrink-0 text-amber-300" />
                  The model files are not installed yet, so speech cannot be generated.
                </span>
                <Link
                  to="/model"
                  className="font-medium text-amber-100 underline-offset-4 hover:underline"
                >
                  Open Model Manager
                </Link>
              </div>
            ) : null}

            {engine?.state === "error" && engine.error ? (
              <div className="mt-4 flex items-start gap-2 rounded-lg border border-rose-400/20 bg-rose-500/[0.07] px-3 py-2.5 text-[12.5px] text-rose-200">
                <AlertCircle className="mt-0.5 size-4 shrink-0 text-rose-300" />
                <span>{engine.error}</span>
              </div>
            ) : null}

            {serverBusy && externalGeneration ? (
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-400/20 bg-amber-400/[0.06] px-3 py-2.5 text-[12.5px] text-amber-200">
                <span className="flex items-center gap-2">
                  <Loader2 className="size-3.5 shrink-0 animate-spin text-amber-300" />
                  The engine is busy with another generation
                  {externalGeneration.voice_name ? ` (${externalGeneration.voice_name})` : ""} —
                  elapsed {formatSeconds(externalGeneration.elapsed_seconds, 1)}.
                </span>
                <Link
                  to="/"
                  className="font-medium text-amber-100 underline-offset-4 hover:underline"
                >
                  Cancel from Dashboard
                </Link>
              </div>
            ) : null}

            <div className="mt-5 flex flex-col gap-3 border-t border-white/[0.06] pt-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 text-[11.5px] leading-relaxed text-muted-foreground">
                <p className="truncate">
                  Voice:{" "}
                  <span className="font-medium text-zinc-200">
                    {effectiveVoice?.name ?? "none selected"}
                  </span>
                  {" · "}
                  Output: <span className="text-zinc-300">{outputDescription}</span>
                </p>
                <p className="mt-0.5 flex flex-wrap items-center gap-1.5">
                  {engineLoading ? (
                    <span className="inline-flex items-center gap-1.5 text-amber-300">
                      <Loader2 className="size-3 animate-spin" />
                      Model is loading into memory…
                    </span>
                  ) : engine?.loaded ? (
                    <span className="text-emerald-300/90">Engine online · {engine.threads.active ?? engine.threads.configured} threads</span>
                  ) : (
                    <span className="text-zinc-500">
                      Model is unloaded — generating will load it first.
                    </span>
                  )}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  size="lg"
                  className="min-w-[190px]"
                  disabled={!canGenerate}
                  loading={busy}
                  onClick={() => void startGeneration()}
                >
                  {!busy ? (
                    mode === "stream" ? (
                      <Radio />
                    ) : mode === "auto_play" ? (
                      <Play />
                    ) : (
                      <Sparkles />
                    )
                  ) : null}
                  {generateLabel}
                </Button>
              </div>
            </div>
          </section>

          {/* Active generation */}
          {busy ? (
            <section className="panel-strong overflow-hidden animate-fade-up">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] bg-[radial-gradient(500px_120px_at_10%_0%,rgba(139,92,246,0.14),transparent_70%)] px-5 py-4">
                <div className="flex min-w-0 items-center gap-3">
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-violet-400/25 bg-violet-500/15 text-violet-200">
                    <Loader2 className="size-4 animate-spin" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-[13.5px] font-semibold text-white">
                        {mode === "stream" ? "Live streaming" : "Generating speech"}
                      </p>
                      <Badge variant="violet">{modeLabel(mode)}</Badge>
                      <Badge variant="secondary">{titleCase(phase)}</Badge>
                    </div>
                    <p className="mt-0.5 text-[12px] text-muted-foreground">{phaseLabel}</p>
                  </div>
                </div>
                <Button
                  variant="destructive-outline"
                  size="sm"
                  loading={phase === "cancelling"}
                  disabled={phase === "cancelling"}
                  onClick={() => void cancelGeneration()}
                >
                  <CircleStop />
                  {phase === "cancelling" ? "Cancelling…" : "Cancel"}
                </Button>
              </div>

              <div className="space-y-4 p-4">
                {mode === "stream" ? (
                  <>
                    <LiveWaveform
                      peaks={livePeaks}
                      active={streamPhaseActive}
                      level={streamLevel}
                    />
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      <div className="rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2">
                        <p className="text-[10px] uppercase tracking-wider text-zinc-500">Elapsed</p>
                        <p className="mt-0.5 font-mono text-[13px] text-zinc-100">
                          {formatSeconds(elapsed, 1)}
                        </p>
                      </div>
                      <div className="rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2">
                        <p className="text-[10px] uppercase tracking-wider text-zinc-500">Generated audio</p>
                        <p className="mt-0.5 font-mono text-[13px] text-zinc-100">
                          {formatSeconds(streamStats.generatedSeconds, 2)}
                        </p>
                      </div>
                      <div className="rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2">
                        <p className="text-[10px] uppercase tracking-wider text-zinc-500">First chunk</p>
                        <p className="mt-0.5 font-mono text-[13px] text-zinc-100">
                          {streamStats.ttfa !== null ? formatSeconds(streamStats.ttfa, 2) : "…"}
                        </p>
                      </div>
                      <div className="rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2">
                        <p className="text-[10px] uppercase tracking-wider text-zinc-500">Chunks</p>
                        <p className="mt-0.5 font-mono text-[13px] text-zinc-100">
                          {streamStats.chunks}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                      <span>
                        PCM float32 · 24 kHz mono over WebSocket. Audio starts after a{" "}
                        {audioDraft?.stream_buffer_ms ?? 300} ms pre-buffer.
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          className={cn(
                            "size-1.5 rounded-full",
                            phase === "streaming"
                              ? "bg-emerald-400 shadow-[0_0_8px_2px_rgba(52,211,153,0.5)]"
                              : "animate-pulse bg-amber-400",
                          )}
                        />
                        {phase === "streaming" ? "Playing live" : "Waiting for audio"}
                      </span>
                    </div>
                  </>
                ) : (
                  <div className="space-y-3">
                    <div className="flex h-16 items-end justify-center gap-1.5 rounded-xl border border-white/[0.07] bg-black/25 px-4">
                      {Array.from({ length: 40 }).map((_, index) => (
                        <div
                          key={index}
                          className="w-1.5 animate-pulse rounded-full bg-gradient-to-t from-violet-500/70 to-cyan-300/80"
                          style={{
                            height: `${18 + ((index * 29) % 70)}%`,
                            animationDelay: `${(index % 12) * 80}ms`,
                          }}
                        />
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-muted-foreground">
                      <span>
                        Rendering on CPU — the audio file is encoded and saved automatically when
                        finished.
                      </span>
                      <span className="font-mono text-zinc-300">{formatSeconds(elapsed, 1)}</span>
                    </div>
                  </div>
                )}
              </div>
            </section>
          ) : null}

          {/* Error */}
          {error && !busy ? (
            <div className="flex items-start gap-3 rounded-xl border border-rose-400/25 bg-rose-500/[0.08] px-4 py-3.5 text-[13px] text-rose-100 animate-fade-up">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-rose-300" />
              <div className="min-w-0 flex-1">
                <p className="font-semibold text-rose-200">Generation could not complete</p>
                <p className="mt-0.5 leading-relaxed text-rose-100/80">{error}</p>
              </div>
              <button
                type="button"
                onClick={() => setError(null)}
                className="rounded-md p-1 text-rose-300/70 transition-colors hover:bg-rose-500/15 hover:text-rose-100"
                aria-label="Dismiss error"
              >
                <X className="size-3.5" />
              </button>
            </div>
          ) : null}

          {/* Result */}
          {result && !busy ? (
            <section className="panel-strong overflow-hidden animate-fade-up">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/[0.06] bg-[radial-gradient(500px_130px_at_10%_0%,rgba(34,211,238,0.08),transparent_70%)] px-5 py-4">
                <div className="flex min-w-0 items-center gap-3">
                  <div
                    className={cn(
                      "flex size-9 shrink-0 items-center justify-center rounded-xl border",
                      result.status === "completed"
                        ? "border-emerald-400/25 bg-emerald-500/10 text-emerald-300"
                        : "border-amber-400/25 bg-amber-500/10 text-amber-300",
                    )}
                  >
                    {result.status === "completed" ? (
                      <AudioLines className="size-4" />
                    ) : (
                      <CircleStop className="size-4" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-[14px] font-semibold text-white">
                        {result.status === "completed" ? "Generated audio" : "Generation cancelled"}
                      </h2>
                      <StateBadge status={result.status} />
                      <Badge variant="secondary">{modeLabel(result.mode)}</Badge>
                      {result.partial ? <Badge variant="warning">Partial audio</Badge> : null}
                    </div>
                    <p className="mt-0.5 text-[11.5px] text-muted-foreground">
                      {effectiveVoice?.name ?? result.record?.voice_name ?? "Voice"} ·{" "}
                      {result.record?.chars ?? trimmed.length} characters · saved to History
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {result.has_audio ? (
                    <a
                      href={historyAudioUrl(resultId, true)}
                      download
                      className={cn(buttonVariants({ variant: "secondary", size: "sm" }))}
                    >
                      <Download />
                      Download {result.format.toUpperCase()}
                    </a>
                  ) : null}
                  <Link
                    to="/history"
                    state={{ expandId: resultId }}
                    className={cn(buttonVariants({ variant: "ghost", size: "sm" }))}
                  >
                    <HistoryIcon />
                    View in History
                  </Link>
                </div>
              </div>

              <div className="space-y-4 p-5">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                  <div className="rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2">
                    <p className="text-[10px] uppercase tracking-wider text-zinc-500">Audio</p>
                    <p className="mt-0.5 font-mono text-[13px] text-zinc-100">
                      {formatSeconds(result.duration_seconds, 2)}
                    </p>
                  </div>
                  <div className="rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2">
                    <p className="text-[10px] uppercase tracking-wider text-zinc-500">Generation</p>
                    <p className="mt-0.5 font-mono text-[13px] text-zinc-100">
                      {formatSeconds(result.generation_seconds, 2)}
                    </p>
                  </div>
                  <div className="rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2">
                    <p className="text-[10px] uppercase tracking-wider text-zinc-500">First chunk</p>
                    <p className="mt-0.5 font-mono text-[13px] text-zinc-100">
                      {result.ttfa_seconds !== null ? formatSeconds(result.ttfa_seconds, 2) : "—"}
                    </p>
                  </div>
                  <div className="rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2">
                    <p className="text-[10px] uppercase tracking-wider text-zinc-500">Realtime factor</p>
                    <p className="mt-0.5 font-mono text-[13px] text-zinc-100">
                      {result.realtime_factor !== null
                        ? `${result.realtime_factor.toFixed(2)}×`
                        : "—"}
                    </p>
                  </div>
                  <div className="rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2">
                    <p className="text-[10px] uppercase tracking-wider text-zinc-500">Output</p>
                    <p className="mt-0.5 truncate font-mono text-[12px] text-zinc-100">
                      {result.format.toUpperCase()} · {result.sample_rate / 1000} kHz ·{" "}
                      {result.channels === 1 ? "mono" : "stereo"}
                    </p>
                  </div>
                  <div className="rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2">
                    <p className="text-[10px] uppercase tracking-wider text-zinc-500">File size</p>
                    <p className="mt-0.5 font-mono text-[13px] text-zinc-100">
                      {formatBytes(result.size_bytes)}
                    </p>
                  </div>
                </div>

                {result.error ? (
                  <div className="flex items-start gap-2 rounded-lg border border-amber-400/20 bg-amber-400/[0.06] px-3 py-2.5 text-[12.5px] text-amber-200">
                    <AlertCircle className="mt-0.5 size-4 shrink-0 text-amber-300" />
                    <span>{result.error}</span>
                  </div>
                ) : null}

                {result.has_audio ? (
                  <div>
                    <AudioPlayer
                      key={result.key}
                      src={historyAudioUrl(resultId)}
                      downloadUrl={historyAudioUrl(resultId, true)}
                      recordId={resultId}
                      autoPlay={result.autoPlay}
                    />
                    <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
                      {result.mode === "stream" ? (
                        <span>
                          Streamed live over WebSocket and saved as{" "}
                          <span className="font-mono text-zinc-400">
                            {result.record?.file ?? `${resultId}.${result.format}`}
                          </span>
                          .
                        </span>
                      ) : result.autoPlay ? (
                        <span>Auto-play mode — playback started as soon as the file was ready.</span>
                      ) : (
                        <span>Saved to History. Use play, seek, volume and player speed above.</span>
                      )}
                    </p>
                  </div>
                ) : (
                  <div className="rounded-lg border border-dashed border-white/[0.1] bg-black/15 px-4 py-5 text-center text-[12.5px] leading-relaxed text-muted-foreground">
                    {result.status === "cancelled"
                      ? "No audio file was kept for this cancelled generation. Partial audio is only saved when it was generated and “Keep partial streams” is enabled in Settings."
                      : "No audio file is available for this generation."}
                  </div>
                )}
              </div>
            </section>
          ) : null}

          {/* Idle guidance */}
          {!busy && !result && !error ? (
            <section className="panel flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-3">
                <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-white/[0.07] bg-white/[0.035] text-violet-300">
                  <Sparkles className="size-4" />
                </div>
                <div>
                  <h3 className="text-[13px] font-semibold text-zinc-200">
                    Ready when you are
                  </h3>
                  <p className="mt-0.5 max-w-xl text-[12px] leading-relaxed text-muted-foreground">
                    {engine?.loaded
                      ? "The engine is loaded and warm. Type a script, choose a mode and press Generate speech."
                      : "The first generation loads the model into memory (usually a few seconds). Real-time streaming begins playing after the configured pre-buffer."}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2 text-[11px] text-zinc-500">
                <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.07] bg-black/20 px-2.5 py-1">
                  <span className="size-1.5 rounded-full bg-emerald-400" />
                  Local · private · offline
                </span>
              </div>
            </section>
          ) : null}
        </div>

        {/* ---------------------------------------------------------------- */}
        {/* Sidebar                                                          */}
        {/* ---------------------------------------------------------------- */}
        <aside className="min-w-0 space-y-5">
          {/* Voice */}
          <section className="panel p-5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-[13.5px] font-semibold text-zinc-100">Voice</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Reference profile for this generation
                </p>
              </div>
              <Link
                to="/voices"
                className="text-[11.5px] font-medium text-violet-300 hover:text-violet-200"
              >
                Library
              </Link>
            </div>

            {voices.length === 0 ? (
              <div className="mt-4 rounded-lg border border-dashed border-white/[0.1] p-4 text-center text-xs text-muted-foreground">
                No voice profiles yet.{" "}
                <Link to="/voices" className="font-medium text-violet-300 hover:text-violet-200">
                  Add a voice
                </Link>
                .
              </div>
            ) : (
              <>
                <div className="mt-4 flex items-center gap-2">
                  <Select
                    value={effectiveVoiceId ?? ""}
                    disabled={busy || voiceSwitching}
                    onChange={(event) => void handleVoiceChange(event.target.value)}
                    aria-label="Voice profile"
                    wrapperClassName="min-w-0 flex-1"
                    className="text-[13px]"
                  >
                    {voices.map((voice) => (
                      <option key={voice.id} value={voice.id}>
                        {voice.name}
                        {voice.bundled ? " (bundled)" : ""}
                      </option>
                    ))}
                  </Select>
                  <SimpleTooltip
                    content={
                      preview.playingId === effectiveVoiceId
                        ? "Stop preview"
                        : "Preview reference recording"
                    }
                  >
                    <Button
                      variant="secondary"
                      size="icon"
                      disabled={!effectiveVoice || busy}
                      onClick={() => {
                        if (effectiveVoiceId) void preview.toggle(effectiveVoiceId);
                      }}
                      aria-label={
                        preview.playingId === effectiveVoiceId
                          ? "Stop voice preview"
                          : "Preview selected voice"
                      }
                      className={cn(
                        preview.playingId === effectiveVoiceId &&
                          "border-violet-400/40 bg-violet-500/20 text-violet-100",
                      )}
                    >
                      {voiceSwitching ? (
                        <Loader2 className="animate-spin" />
                      ) : preview.playingId === effectiveVoiceId ? (
                        <Square className="size-3.5 fill-current" />
                      ) : (
                        <Play className="ml-0.5 fill-current" />
                      )}
                    </Button>
                  </SimpleTooltip>
                </div>

                {effectiveVoice ? (
                  <div className="mt-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-[13.5px] font-semibold text-white">
                        {effectiveVoice.name}
                      </span>
                      {effectiveVoice.bundled ? (
                        <Badge variant="violet">Bundled</Badge>
                      ) : (
                        <Badge variant="secondary">Custom</Badge>
                      )}
                      {effectiveVoice.id === selectedVoiceId ? (
                        <Badge variant="success">Default</Badge>
                      ) : null}
                    </div>
                    <div className="mt-3 rounded-lg border border-white/[0.06] bg-black/20 px-2.5 py-2">
                      <Waveform
                        peaks={effectiveVoice.peaks}
                        progress={preview.playingId === effectiveVoice.id ? 0.65 : 1}
                        bars={72}
                        height={38}
                        accentClassName="text-violet-300/90"
                        mutedClassName="text-white/[0.08]"
                        ariaLabel={`${effectiveVoice.name} reference waveform`}
                      />
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-2 text-[11px]">
                      <div className="rounded-lg border border-white/[0.06] bg-black/15 px-2.5 py-1.5">
                        <p className="text-[9.5px] uppercase tracking-wider text-zinc-500">Reference</p>
                        <p className="mt-0.5 font-mono text-zinc-200">
                          {effectiveVoice.reference.duration_seconds !== undefined
                            ? `${effectiveVoice.reference.duration_seconds.toFixed(2)} s`
                            : "—"}
                        </p>
                      </div>
                      <div className="rounded-lg border border-white/[0.06] bg-black/15 px-2.5 py-1.5">
                        <p className="text-[9.5px] uppercase tracking-wider text-zinc-500">Sample rate</p>
                        <p className="mt-0.5 font-mono text-zinc-200">
                          {effectiveVoice.reference.sample_rate
                            ? `${(effectiveVoice.reference.sample_rate / 1000).toFixed(1)} kHz`
                            : "24 kHz"}
                        </p>
                      </div>
                    </div>
                    <p className="mt-2.5 text-[11px] leading-relaxed text-muted-foreground">
                      The reference recording conditions the model; the selected default is saved
                      for new generations.
                    </p>
                  </div>
                ) : null}
              </>
            )}
          </section>

          {/* Quick audio settings */}
          <section className="panel p-5">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="size-4 text-violet-300" />
                <h2 className="text-[13.5px] font-semibold text-zinc-100">Synthesis parameters</h2>
              </div>
              <span className="inline-flex items-center gap-1 text-[10.5px] text-zinc-500">
                {audioSaving ? (
                  <>
                    <Loader2 className="size-3 animate-spin" /> Saving
                  </>
                ) : (
                  <>
                    <Check className="size-3 text-emerald-400" /> Synced
                  </>
                )}
              </span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              Every change is saved to backend settings and applied to the next generation.
            </p>

            {audioDraft ? (
              <>
                <div className="mt-4 space-y-4">
                  {numericKeys.map(({ key }) => {
                    const info = formatParam(key);
                    if (!info) return null;
                    return (
                      <ParameterControl
                        key={key}
                        info={info}
                        value={audioDraft[key]}
                        disabled={busy}
                        onChange={(value) =>
                          updateAudioDraft({ [key]: value } as Partial<AudioSettings>)
                        }
                        onCommit={() => {
                          const current = audioDraftRef.current;
                          if (current) {
                            void commitAudio({ [key]: current[key] } as Partial<AudioSettings>);
                          }
                        }}
                      />
                    );
                  })}
                </div>

                <div className="my-4 h-px bg-white/[0.06]" />

                <div className="space-y-4">
                  {formatParam("output_format") ? (
                    <ParameterControl
                      info={formatParam("output_format")!}
                      value={audioDraft.output_format}
                      disabled={busy}
                      choiceStyle="segmented"
                      choiceLabels={{ wav: "WAV", flac: "FLAC", mp3: "MP3", ogg: "OGG" }}
                      onChange={(value) =>
                        void commitAudio({ output_format: value as OutputFormat })
                      }
                    />
                  ) : null}
                  <div className="grid grid-cols-2 gap-3">
                    {formatParam("sample_rate") ? (
                      <ParameterControl
                        info={formatParam("sample_rate")!}
                        value={String(audioDraft.sample_rate)}
                        disabled={busy}
                        onChange={(value) =>
                          void commitAudio({ sample_rate: Number(value) })
                        }
                      />
                    ) : null}
                    {formatParam("quality") ? (
                      <ParameterControl
                        info={formatParam("quality")!}
                        value={audioDraft.quality}
                        disabled={busy}
                        choiceLabels={{
                          standard: "Standard",
                          high: "High",
                          maximum: "Maximum",
                        }}
                        onChange={(value) =>
                          void commitAudio({ quality: value as QualityLevel })
                        }
                      />
                    ) : null}
                  </div>
                  <p className="rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
                    Output format, sample rate and quality are{" "}
                    <span className="text-cyan-300/90">post-processing</span> steps applied to saved
                    files. The model always renders 24 kHz mono; streaming always plays 24 kHz mono
                    PCM.
                  </p>
                </div>

                <div className="mt-4 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-3.5">
                  <span className="text-[11px] text-zinc-500">
                    Current file: {outputDescription} · {qualityLabel(audioDraft.quality)}
                  </span>
                  <Link
                    to="/settings"
                    className="shrink-0 text-[11.5px] font-medium text-violet-300 hover:text-violet-200"
                  >
                    All settings
                  </Link>
                </div>
              </>
            ) : (
              <div className="mt-4 space-y-3">
                <div className="h-8 animate-pulse rounded-lg bg-white/[0.04]" />
                <div className="h-8 animate-pulse rounded-lg bg-white/[0.04]" />
                <div className="h-8 animate-pulse rounded-lg bg-white/[0.04]" />
              </div>
            )}
          </section>

          {/* Live stream player */}
          <section className="panel p-5">
            <div className="flex items-center gap-2">
              <Volume2 className="size-4 text-cyan-300" />
              <h2 className="text-[13.5px] font-semibold text-zinc-100">Live stream player</h2>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              Player-only controls for real-time streaming playback. They never change the audio
              baked by speech speed or saved to the file.
            </p>

            {audioDraft && formatParam("stream_buffer_ms") ? (
              <div className="mt-4">
                <ParameterControl
                  info={formatParam("stream_buffer_ms")!}
                  value={audioDraft.stream_buffer_ms}
                  disabled={busy}
                  onChange={(value) => {
                    if (typeof value === "number") {
                      updateAudioDraft({ stream_buffer_ms: Math.round(value) });
                    }
                  }}
                  onCommit={() => {
                    const current = audioDraftRef.current;
                    if (current) {
                      void commitAudio({ stream_buffer_ms: current.stream_buffer_ms });
                    }
                  }}
                />
              </div>
            ) : null}

            <div className="mt-4 grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1.5 block text-[12px] font-medium text-zinc-300">
                  Playback speed
                </label>
                <Select
                  value={String(playerRate)}
                  onChange={(event) => changePlayerRate(Number(event.target.value))}
                  aria-label="Live playback speed"
                >
                  {PLAYER_RATES.map((rate) => (
                    <option key={rate} value={rate}>
                      {rate}×
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <label className="mb-1.5 block text-[12px] font-medium text-zinc-300">
                  Volume
                </label>
                <div className="flex h-9 items-center gap-2 rounded-lg border border-white/[0.08] bg-black/20 px-2.5">
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={playerVolume}
                    onChange={(event) => changePlayerVolume(Number(event.target.value))}
                    className="h-1 w-full cursor-pointer accent-violet-400"
                    aria-label="Live playback volume"
                  />
                  <span className="w-8 shrink-0 text-right font-mono text-[10.5px] text-zinc-400">
                    {Math.round(playerVolume * 100)}%
                  </span>
                </div>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <SupportBadge support="player" />
              <span className="text-[10.5px] text-zinc-500">
                Applies while streaming and to the next stream you start.
              </span>
            </div>
            <div className="mt-3 rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
              Saved results use their own player controls (speed, volume, seek) so you can audition a
              file without changing its contents.
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
