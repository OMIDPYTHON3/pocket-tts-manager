import * as React from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  AudioLines,
  Box,
  CircleStop,
  Cpu,
  Database,
  FileAudio,
  HardDrive,
  Loader2,
  MemoryStick,
  Mic2,
  Play,
  Power,
  RefreshCw,
  Thermometer,
  Zap,
} from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { StatCard, MetricRow } from "@/components/StatCard";
import { StateBadge } from "@/components/States";
import { Waveform } from "@/components/Waveform";
import { EnginePill } from "@/components/Layout";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/misc";
import { EmptyState } from "@/components/PageHeader";
import { useAppState } from "@/context/AppState";
import { useToast } from "@/context/Toast";
import { useVoicePreview } from "@/hooks/useVoicePreview";
import { api, errorMessage } from "@/lib/api";
import {
  formatBytes,
  formatDuration,
  formatPercent,
  formatRelative,
  formatSeconds,
  formatUptime,
  modeLabel,
  titleCase,
} from "@/lib/format";
import type { HistoryRecord, HistoryStats } from "@/types";

const MODE_ICON: Record<string, React.ComponentType<{ className?: string }>> = {
  stream: AudioLines,
  auto_play: Play,
  generate_only: FileAudio,
};

export default function Dashboard() {
  const navigate = useNavigate();
  const toast = useToast();
  const {
    engine,
    system,
    model,
    voices,
    selectedVoiceId,
    loadModel,
    unloadModel,
    reloadModel,
    refreshEngine,
  } = useAppState();
  const [recent, setRecent] = React.useState<HistoryRecord[]>([]);
  const [stats, setStats] = React.useState<HistoryStats | null>(null);
  const [historyLoading, setHistoryLoading] = React.useState(true);
  const [action, setAction] = React.useState<"load" | "unload" | "reload" | "cancel" | null>(null);
  const preview = useVoicePreview((message) => toast.error("Voice preview", message));

  const loadDashboardData = React.useCallback(async () => {
    try {
      const [list, summary] = await Promise.all([
        api.getHistory({ limit: 6 }),
        api.getHistoryStats(),
      ]);
      setRecent(list.items);
      setStats(summary);
    } catch {
      // Polling errors are surfaced through the global connection indicator.
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadDashboardData();
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadDashboardData();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [loadDashboardData]);

  React.useEffect(() => {
    if (engine?.last_generation?.finished_at) void loadDashboardData();
  }, [engine?.last_generation?.finished_at, loadDashboardData]);

  const selectedVoice = voices.find((voice) => voice.id === selectedVoiceId) ?? voices[0] ?? null;
  const active = engine?.active_generation ?? null;
  const busy = engine?.loading || engine?.state === "loading" || engine?.state === "unloading";
  const engineLoaded = Boolean(engine?.loaded);
  const modelInstalled = Boolean(model?.installed);

  const runEngineAction = async (kind: "load" | "unload" | "reload") => {
    if (action) return;
    setAction(kind);
    try {
      if (kind === "load") {
        await loadModel();
        toast.success("Model loaded", "The inference engine is ready.");
      } else if (kind === "unload") {
        await unloadModel();
        toast.info("Model unloaded", "Engine memory has been released.");
      } else {
        await reloadModel();
        toast.success("Model reloaded", "Runtime settings have been applied.");
      }
    } catch (error) {
      toast.error("Engine action failed", errorMessage(error));
    } finally {
      setAction(null);
    }
  };

  const cancelActive = async () => {
    if (!active || action) return;
    setAction("cancel");
    try {
      const result = await api.cancelGeneration(active.job_id);
      if (result.cancelled) toast.info("Cancellation requested", "Stopping the current generation…");
      else toast.info("Generation already finished");
      void refreshEngine();
    } catch (error) {
      toast.error("Could not cancel generation", errorMessage(error));
    } finally {
      setAction(null);
    }
  };

  const engineValue = !engine
    ? "…"
    : engine.state === "loaded"
      ? "Online"
      : engine.state === "loading"
        ? "Loading"
        : engine.state === "error"
          ? "Error"
          : engine.state === "unloading"
            ? "Stopping"
            : "Unloaded";

  const engineTone = engine?.state === "loaded" ? "emerald" : engine?.state === "error" ? "rose" : engine?.state === "loading" ? "amber" : "default";
  const cpuPercent = system?.cpu.percent ?? 0;
  const memPercent = system?.memory.percent ?? 0;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Studio overview"
        title="Dashboard"
        description="Your local speech synthesis workstation at a glance — engine health, model status, live system load and recent renders."
        actions={
          <>
            <Button variant="secondary" onClick={() => navigate("/voices")}>
              <Mic2 />
              Voice Library
            </Button>
            <Button onClick={() => navigate("/studio")}>
              <AudioLines />
              Open Studio
            </Button>
          </>
        }
      />

      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Inference engine"
          value={engineValue}
          hint={engine?.loaded ? engine.backends.label : engine?.error ? engine.error : "Load the model to start synthesizing"}
          icon={Cpu}
          tone={engineTone}
        />
        <StatCard
          label="Model"
          value={modelInstalled ? "Installed" : model ? "Not installed" : "…"}
          hint={
            modelInstalled
              ? `${model?.name} · ${formatBytes(model?.size_bytes)}`
              : "Open Model Manager to download and verify"
          }
          icon={Box}
          tone={modelInstalled ? "emerald" : "amber"}
        />
        <StatCard
          label="CPU load"
          value={system ? formatPercent(system.cpu.percent) : "…"}
          hint={
            system
              ? `${system.cpu.count_logical} logical cores${system.cpu.load_avg ? ` · load ${system.cpu.load_avg[0].toFixed(2)}` : ""}`
              : "Waiting for telemetry"
          }
          icon={Activity}
          tone="cyan"
        />
        <StatCard
          label="Memory"
          value={system ? formatPercent(system.memory.percent) : "…"}
          hint={
            system
              ? `${formatBytes(system.memory.used_bytes)} used of ${formatBytes(system.memory.total_bytes)}`
              : "Waiting for telemetry"
          }
          icon={MemoryStick}
          tone="violet"
        >
          {system ? (
            <Progress value={system.memory.percent} className="mt-3 h-1" />
          ) : null}
        </StatCard>
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
        <div className="space-y-5 xl:col-span-2">
          <section className="panel-strong overflow-hidden">
            <div className="relative border-b border-white/[0.06] bg-[radial-gradient(600px_150px_at_15%_0%,rgba(139,92,246,0.14),transparent_70%)] p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-[15px] font-semibold tracking-[-0.015em] text-white">Inference engine</h2>
                    <EnginePill />
                  </div>
                  <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-muted-foreground">
                    Native C++ PocketTTS runtime with ONNX Runtime. Generation runs exclusively on this machine.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {engineLoaded ? (
                    <>
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={action === "reload"}
                        disabled={Boolean(action) || Boolean(active) || busy}
                        onClick={() => void runEngineAction("reload")}
                      >
                        <RefreshCw />
                        Reload
                      </Button>
                      <Button
                        variant="destructive-outline"
                        size="sm"
                        loading={action === "unload"}
                        disabled={Boolean(action) || Boolean(active) || busy}
                        onClick={() => void runEngineAction("unload")}
                      >
                        <Power />
                        Unload
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="sm"
                      loading={action === "load" || engine?.state === "loading"}
                      disabled={Boolean(action) || busy || !modelInstalled}
                      onClick={() => void runEngineAction("load")}
                    >
                      <Zap />
                      Load model
                    </Button>
                  )}
                </div>
              </div>

              {engine?.state === "error" && engine.error ? (
                <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-rose-400/20 bg-rose-500/[0.07] px-3 py-2.5 text-[12.5px] text-rose-200">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-rose-300" />
                  <div>
                    <p className="font-medium text-rose-200">Engine error</p>
                    <p className="mt-0.5 text-rose-200/75">{engine.error}</p>
                  </div>
                </div>
              ) : null}

              {!modelInstalled && model ? (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-400/20 bg-amber-400/[0.06] px-3 py-2.5 text-[12.5px] text-amber-200">
                  <span className="flex items-center gap-2">
                    <AlertTriangle className="size-4 text-amber-300" />
                    The {model.name} files are not installed yet.
                  </span>
                  <Link to="/model" className="font-medium text-amber-100 underline-offset-4 hover:underline">
                    Open Model Manager
                  </Link>
                </div>
              ) : null}

              {engine?.state === "loading" ? (
                <div className="mt-4 rounded-lg border border-amber-400/20 bg-amber-400/[0.05] p-3">
                  <div className="mb-2 flex items-center gap-2 text-[12.5px] text-amber-200">
                    <Loader2 className="size-3.5 animate-spin" />
                    Loading ONNX sessions into memory — this usually takes a few seconds…
                  </div>
                  <Progress value={null} />
                </div>
              ) : null}
            </div>

            {active ? (
              <div className="border-b border-white/[0.06] bg-violet-500/[0.045] p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-violet-400/25 bg-violet-500/15 text-violet-200">
                      <Loader2 className="size-4 animate-spin" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-[13px] font-medium text-white">Generating speech</p>
                        <Badge variant="violet">{modeLabel(active.mode)}</Badge>
                        <Badge variant="secondary">{titleCase(active.phase)}</Badge>
                      </div>
                      <p className="mt-0.5 truncate text-[12px] text-muted-foreground">
                        {active.voice_name ?? "Voice"} · {active.chars} characters
                      </p>
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="destructive-outline"
                    loading={action === "cancel"}
                    disabled={action !== null}
                    onClick={() => void cancelActive()}
                  >
                    <CircleStop />
                    Cancel
                  </Button>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2">
                    <p className="text-[10px] uppercase tracking-wider text-zinc-500">Elapsed</p>
                    <p className="mt-0.5 font-mono text-[13px] text-zinc-100">{formatSeconds(active.elapsed_seconds, 1)}</p>
                  </div>
                  <div className="rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2">
                    <p className="text-[10px] uppercase tracking-wider text-zinc-500">Generated audio</p>
                    <p className="mt-0.5 font-mono text-[13px] text-zinc-100">{formatSeconds(active.generated_audio_seconds, 1)}</p>
                  </div>
                  <div className="rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2">
                    <p className="text-[10px] uppercase tracking-wider text-zinc-500">First chunk</p>
                    <p className="mt-0.5 font-mono text-[13px] text-zinc-100">
                      {active.ttfa_seconds !== null ? formatSeconds(active.ttfa_seconds, 2) : "…"}
                    </p>
                  </div>
                  <div className="rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2">
                    <p className="text-[10px] uppercase tracking-wider text-zinc-500">Chunks</p>
                    <p className="mt-0.5 font-mono text-[13px] text-zinc-100">{active.chunks}</p>
                  </div>
                </div>
              </div>
            ) : null}

            <div className="grid grid-cols-1 gap-x-8 gap-y-1 p-5 sm:grid-cols-2">
              <div className="divide-y divide-white/[0.05]">
                <MetricRow label="Backend" value={engine?.backends.label ?? "—"} />
                <MetricRow
                  label="Runtime"
                  value={engine?.runtime?.runtime || engine?.backends?.native?.library || "PocketTTS.cpp"}
                />
                <MetricRow
                  label="Threads"
                  value={
                    engine ? (
                      <span className="inline-flex items-center gap-2">
                        {engine.threads.active ?? engine.threads.configured}
                        <span className="text-zinc-500">
                          {engine.threads.reload_required ? `(configured ${engine.threads.configured})` : "active"}
                        </span>
                      </span>
                    ) : (
                      "—"
                    )
                  }
                />
                <MetricRow
                  label="Model load time"
                  value={engine?.load_seconds !== null && engine?.load_seconds !== undefined ? formatSeconds(engine.load_seconds, 2) : "—"}
                />
              </div>
              <div className="divide-y divide-white/[0.05]">
                <MetricRow
                  label="Model memory"
                  value={
                    engine?.load_info
                      ? `+${formatBytes(engine.load_info.rss_delta_bytes)} RSS`
                      : engine?.model_memory
                        ? `+${formatBytes(engine.model_memory.load_rss_delta_bytes)} RSS`
                        : "—"
                  }
                />
                <MetricRow
                  label="Parameters"
                  value={
                    engine
                      ? `T ${engine.parameters.temperature} · LSD ${engine.parameters.lsd_steps} · ${engine.parameters.sentence_pause_ms} ms`
                      : "—"
                  }
                />
                <MetricRow
                  label="Last generation"
                  value={
                    engine?.last_generation
                      ? `${formatSeconds(engine.last_generation.generation_seconds)} → ${formatSeconds(engine.last_generation.audio_seconds)} audio`
                      : "No generations yet"
                  }
                />
                <MetricRow
                  label="Last realtime factor"
                  value={
                    engine?.last_generation?.realtime_factor !== null && engine?.last_generation?.realtime_factor !== undefined
                      ? `${engine.last_generation.realtime_factor.toFixed(2)}×`
                      : "—"
                  }
                />
              </div>
            </div>
          </section>

          <section className="panel overflow-hidden">
            <div className="flex items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-4">
              <div>
                <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-white">Recent generations</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {stats ? `${stats.completed} completed · ${stats.total_audio_seconds.toFixed(1)}s of audio saved` : "Loading activity…"}
                </p>
              </div>
              <Link
                to="/history"
                className="inline-flex items-center gap-1 text-xs font-medium text-violet-300 transition-colors hover:text-violet-200"
              >
                View all
                <ArrowRight className="size-3.5" />
              </Link>
            </div>
            {historyLoading && recent.length === 0 ? (
              <div className="space-y-2 p-4">
                {[0, 1, 2].map((index) => (
                  <div key={index} className="h-12 animate-pulse rounded-lg bg-white/[0.035]" />
                ))}
              </div>
            ) : recent.length === 0 ? (
              <EmptyState
                className="m-4 border-0 bg-transparent"
                icon={<AudioLines />}
                title="No speech generated yet"
                description="Open the TTS Studio, write a line of text and generate your first render with the native engine."
                action={
                  <Button size="sm" onClick={() => navigate("/studio")}>
                    <Play />
                    Open TTS Studio
                  </Button>
                }
              />
            ) : (
              <div className="divide-y divide-white/[0.05]">
                {recent.map((item) => {
                  const Icon = MODE_ICON[item.mode] ?? AudioLines;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => navigate("/history")}
                      className="flex w-full items-center gap-3 px-5 py-3 text-left transition-colors hover:bg-white/[0.035]"
                    >
                      <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.07] bg-white/[0.035] text-zinc-300">
                        <Icon className="size-3.5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[12.5px] text-zinc-200">{item.text_preview || "Untitled generation"}</p>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-zinc-500">
                          <span>{item.voice_name || "Voice"}</span>
                          <span className="text-zinc-700">·</span>
                          <span>{modeLabel(item.mode)}</span>
                          <span className="text-zinc-700">·</span>
                          <span>{formatRelative(item.created_at)}</span>
                        </div>
                      </div>
                      <div className="hidden shrink-0 items-center gap-4 text-right sm:flex">
                        <div>
                          <p className="font-mono text-[11.5px] text-zinc-300">{formatDuration(item.duration_seconds)}</p>
                          <p className="text-[10px] text-zinc-600">
                            {item.realtime_factor ? `${item.realtime_factor.toFixed(2)}× RTF` : "audio"}
                          </p>
                        </div>
                      </div>
                      <StateBadge status={item.status} />
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </div>

        <div className="space-y-5">
          <section className="panel p-5">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-[14px] font-semibold text-white">System resources</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">Live host telemetry</p>
              </div>
              <Badge variant="success" className="gap-1">
                <span className="size-1.5 rounded-full bg-emerald-400" />
                Live
              </Badge>
            </div>

            {system ? (
              <>
                <div className="mt-5 flex items-center gap-5">
                  <div
                    className="relative flex size-[108px] shrink-0 items-center justify-center rounded-full"
                    style={{
                      background: `conic-gradient(hsl(var(--primary)) ${Math.min(100, cpuPercent) * 3.6}deg, rgba(255,255,255,0.06) 0deg)`,
                    }}
                  >
                    <div className="absolute inset-[7px] rounded-full bg-[#0d0f15]" />
                    <div className="relative text-center">
                      <p className="font-mono text-xl font-semibold tracking-tight text-white">{Math.round(cpuPercent)}%</p>
                      <p className="text-[9.5px] uppercase tracking-[0.14em] text-zinc-500">CPU</p>
                    </div>
                  </div>
                  <div className="min-w-0 flex-1 space-y-3">
                    <div>
                      <div className="mb-1 flex justify-between text-[11px]">
                        <span className="text-zinc-400">Memory</span>
                        <span className="font-mono text-zinc-300">{formatPercent(memPercent)}</span>
                      </div>
                      <Progress value={memPercent} className="h-1.5" />
                      <p className="mt-1 text-[10.5px] text-zinc-500">
                        {formatBytes(system.memory.used_bytes)} / {formatBytes(system.memory.total_bytes)}
                      </p>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-[11px]">
                      <div className="rounded-lg border border-white/[0.06] bg-black/15 px-2.5 py-1.5">
                        <p className="text-[9.5px] uppercase tracking-wider text-zinc-500">Process RSS</p>
                        <p className="mt-0.5 font-mono text-zinc-200">{formatBytes(system.process.rss_bytes)}</p>
                      </div>
                      <div className="rounded-lg border border-white/[0.06] bg-black/15 px-2.5 py-1.5">
                        <p className="text-[9.5px] uppercase tracking-wider text-zinc-500">Process CPU</p>
                        <p className="mt-0.5 font-mono text-zinc-200">{formatPercent(system.process.cpu_percent)}</p>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="mt-4 flex h-12 items-end gap-[3px]" aria-label="Per-core CPU load">
                  {system.cpu.per_core_percent.map((value, index) => (
                    <div key={index} className="relative flex-1 overflow-hidden rounded-sm bg-white/[0.05]" style={{ height: "100%" }}>
                      <div
                        className="absolute inset-x-0 bottom-0 rounded-sm bg-gradient-to-t from-violet-500/80 to-cyan-400/80 transition-[height] duration-500"
                        style={{ height: `${Math.max(4, Math.min(100, value))}%` }}
                        title={`Core ${index + 1}: ${value.toFixed(0)}%`}
                      />
                    </div>
                  ))}
                </div>

                <div className="mt-4 divide-y divide-white/[0.05]">
                  <MetricRow
                    label="CPU model"
                    value={<span className="line-clamp-1 max-w-[190px] text-[11.5px]">{system.cpu.model || system.platform.arch}</span>}
                  />
                  <MetricRow
                    label="Process threads"
                    value={<span className="font-mono">{system.process.threads}</span>}
                  />
                  <MetricRow
                    label="Uptime"
                    value={<span className="font-mono">{formatUptime(system.process.uptime_seconds)}</span>}
                  />
                  <MetricRow
                    label="Thermal"
                    value={
                      system.thermal.available ? (
                        <span className="inline-flex items-center gap-1.5">
                          <Thermometer className="size-3.5 text-amber-300" />
                          {system.thermal.max_celsius?.toFixed(1)}°C
                          <span className="text-[10px] text-zinc-500">{system.thermal.max_zone}</span>
                        </span>
                      ) : (
                        <span className="text-zinc-500">Not exposed</span>
                      )
                    }
                  />
                </div>
              </>
            ) : (
              <div className="space-y-3 py-4">
                <div className="h-24 animate-pulse rounded-xl bg-white/[0.04]" />
                <div className="h-3 w-2/3 animate-pulse rounded bg-white/[0.04]" />
              </div>
            )}
          </section>

          <section className="panel p-5">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-[14px] font-semibold text-white">Active voice</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">Selected reference profile</p>
              </div>
              <Link to="/voices" className="text-xs font-medium text-violet-300 hover:text-violet-200">
                Manage
              </Link>
            </div>
            {selectedVoice ? (
              <div className="mt-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="truncate text-[15px] font-semibold text-white">{selectedVoice.name}</p>
                      {selectedVoice.bundled ? <Badge variant="violet">Bundled</Badge> : null}
                    </div>
                    <p className="mt-0.5 text-[11.5px] text-muted-foreground">
                      {selectedVoice.reference.duration_seconds?.toFixed(2) ?? "—"}s reference ·{" "}
                      {selectedVoice.reference.sample_rate ? `${selectedVoice.reference.sample_rate / 1000} kHz` : "WAV"}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void preview.toggle(selectedVoice.id)}
                    className="flex size-9 shrink-0 items-center justify-center rounded-full border border-violet-400/30 bg-violet-500/15 text-violet-200 transition-all hover:bg-violet-500/25"
                    aria-label={preview.playingId === selectedVoice.id ? "Stop voice preview" : "Preview voice"}
                  >
                    {preview.playingId === selectedVoice.id ? (
                      <span className="flex gap-[3px]">
                        <span className="h-3.5 w-[3px] rounded-full bg-violet-200" />
                        <span className="h-3.5 w-[3px] rounded-full bg-violet-200" />
                      </span>
                    ) : (
                      <Play className="ml-0.5 size-3.5 fill-current" />
                    )}
                  </button>
                </div>
                <div className="mt-4 rounded-lg border border-white/[0.06] bg-black/20 px-3 py-2.5">
                  <Waveform
                    peaks={selectedVoice.peaks}
                    progress={1}
                    bars={100}
                    height={42}
                    accentClassName="text-violet-400/80"
                    mutedClassName="text-white/[0.08]"
                    ariaLabel={`${selectedVoice.name} waveform`}
                  />
                </div>
              </div>
            ) : (
              <div className="mt-4 rounded-lg border border-dashed border-white/[0.09] p-4 text-center text-xs text-muted-foreground">
                No voice profile selected. Add one in the Voice Library.
              </div>
            )}
          </section>

          <section className="panel p-5">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-[14px] font-semibold text-white">Model &amp; storage</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">Local model footprint</p>
              </div>
              <Link to="/model" className="text-xs font-medium text-violet-300 hover:text-violet-200">
                Details
              </Link>
            </div>
            <div className="mt-3 divide-y divide-white/[0.05]">
              <MetricRow label="Model" value={model?.name ?? "—"} />
              <MetricRow
                label="Integrity"
                value={
                  model ? (
                    <StateBadge
                      status={model.integrity === "ok" ? "ok" : model.integrity === "size_ok" ? "size_ok" : model.integrity === "missing" ? "missing" : "corrupted"}
                    />
                  ) : (
                    "—"
                  )
                }
              />
              <MetricRow label="Disk size" value={formatBytes(model?.size_bytes)} />
              <MetricRow
                label="Voices"
                value={
                  <span className="inline-flex items-center gap-1.5">
                    <Database className="size-3.5 text-zinc-500" />
                    {voices.length} profile{voices.length === 1 ? "" : "s"}
                  </span>
                }
              />
              <MetricRow
                label="Free disk"
                value={
                  system?.disk.free_bytes !== null && system?.disk.free_bytes !== undefined
                    ? formatBytes(system.disk.free_bytes)
                    : formatBytes(model?.disk_free_bytes)
                }
              />
              <MetricRow
                label="Project size"
                value={formatBytes(system?.disk.project_bytes)}
              />
            </div>
            <div className="mt-3 flex items-center gap-2 rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2 text-[11px] text-zinc-500">
              <HardDrive className="size-3.5 shrink-0 text-zinc-500" />
              <span className="truncate">All models, outputs and voices stay inside the project folder.</span>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
