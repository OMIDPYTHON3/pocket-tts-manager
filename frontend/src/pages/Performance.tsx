import * as React from "react";
import { Link } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  BatteryCharging,
  CheckCircle2,
  Clock,
  Cpu,
  Gauge,
  HardDrive,
  Info,
  Loader2,
  MemoryStick,
  Play,
  Power,
  RefreshCw,
  RotateCw,
  Server,
  Settings2,
  Thermometer,
  Timer,
  Trash2,
  Zap,
} from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { StatCard } from "@/components/StatCard";
import { ConfirmDialog } from "@/components/States";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Slider } from "@/components/ui/slider";
import { SimpleTooltip } from "@/components/ui/tooltip";
import { useAppState } from "@/context/AppState";
import { useToast } from "@/context/Toast";
import { api, errorMessage } from "@/lib/api";
import {
  formatBytes,
  formatDateTime,
  formatPercent,
  formatRelative,
  formatSeconds,
  formatUptime,
  titleCase,
} from "@/lib/format";
import { cn } from "@/lib/utils";
import type { BenchmarkItem, EngineStatus, SystemSnapshot } from "@/types";

const MAX_SAMPLES = 60;

function Sparkline({
  values,
  color,
  fill,
}: {
  values: number[];
  color: string;
  fill: string;
}) {
  const width = 240;
  const height = 56;
  const data = values.length > 1 ? values : [values[0] ?? 0, values[0] ?? 0];
  const points = data
    .map((value, index) => {
      const clamped = Math.max(0, Math.min(100, value));
      const x = (index / (data.length - 1)) * width;
      const y = height - (clamped / 100) * (height - 2) - 1;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");
  const area = `0,${height} ${points} ${width},${height}`;
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className="h-14 w-full"
      aria-hidden="true"
    >
      <polygon points={area} fill={fill} />
      <polyline
        points={points}
        fill="none"
        stroke={color}
        strokeWidth={1.75}
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

function MetricCell({
  label,
  value,
  hint,
}: {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2">
      <p className="text-[9.5px] uppercase tracking-wider text-zinc-500">{label}</p>
      <p className="mt-0.5 truncate font-mono text-[11.5px] text-zinc-200">{value}</p>
      {hint ? <p className="mt-0.5 text-[10px] leading-snug text-zinc-500">{hint}</p> : null}
    </div>
  );
}

function engineStateMeta(engine: EngineStatus | null): {
  label: string;
  tone: "default" | "violet" | "emerald" | "amber" | "rose";
} {
  switch (engine?.state) {
    case "loaded":
      return { label: "Loaded", tone: "emerald" };
    case "loading":
      return { label: "Loading", tone: "amber" };
    case "unloading":
      return { label: "Unloading", tone: "amber" };
    case "error":
      return { label: "Error", tone: "rose" };
    case "unloaded":
      return { label: "Unloaded", tone: "default" };
    default:
      return { label: "Checking…", tone: "default" };
  }
}

function SystemSection({
  system,
  cpuHistory,
  memHistory,
}: {
  system: SystemSnapshot | null;
  cpuHistory: number[];
  memHistory: number[];
}) {
  if (!system) {
    return (
      <div className="space-y-4">
        <div className="h-32 animate-pulse rounded-xl bg-white/[0.035]" />
        <div className="h-24 animate-pulse rounded-xl bg-white/[0.035]" />
      </div>
    );
  }
  const cores = system.cpu.per_core_percent;
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div className="rounded-xl border border-white/[0.07] bg-black/20 p-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-[11px] font-medium uppercase tracking-[0.11em] text-zinc-500">
                CPU utilisation
              </p>
              <p className="mt-1 font-mono text-[24px] font-semibold leading-none tracking-[-0.03em] text-zinc-100">
                {formatPercent(system.cpu.percent, 1)}
              </p>
            </div>
            <div className="text-right text-[10.5px] leading-relaxed text-zinc-500">
              <p>
                {system.cpu.count_logical} logical
                {system.cpu.count_physical ? ` · ${system.cpu.count_physical} physical` : ""}
              </p>
              {system.cpu.frequency_mhz ? (
                <p className="font-mono">{Math.round(system.cpu.frequency_mhz)} MHz</p>
              ) : null}
            </div>
          </div>
          <Sparkline values={cpuHistory} color="#a78bfa" fill="rgba(139, 92, 246, 0.12)" />
          <div className="mt-1 flex items-center justify-between text-[10.5px] text-zinc-500">
            <span className="truncate">{system.cpu.model ?? "CPU"}</span>
            {system.cpu.load_avg ? (
              <span className="shrink-0 font-mono">
                load {system.cpu.load_avg.map((v) => v.toFixed(2)).join(" / ")}
              </span>
            ) : null}
          </div>
        </div>

        <div className="rounded-xl border border-white/[0.07] bg-black/20 p-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-[11px] font-medium uppercase tracking-[0.11em] text-zinc-500">
                System memory
              </p>
              <p className="mt-1 font-mono text-[24px] font-semibold leading-none tracking-[-0.03em] text-zinc-100">
                {formatPercent(system.memory.percent, 1)}
              </p>
            </div>
            <div className="text-right text-[10.5px] leading-relaxed text-zinc-500">
              <p className="font-mono">
                {formatBytes(system.memory.used_bytes)} / {formatBytes(system.memory.total_bytes)}
              </p>
              <p className="font-mono">{formatBytes(system.memory.available_bytes)} available</p>
            </div>
          </div>
          <Sparkline values={memHistory} color="#22d3ee" fill="rgba(34, 211, 238, 0.1)" />
          <div className="mt-1 flex items-center justify-between text-[10.5px] text-zinc-500">
            <span>Swap</span>
            <span className="font-mono">
              {system.memory.swap_total_bytes > 0
                ? `${formatBytes(system.memory.swap_used_bytes)} / ${formatBytes(system.memory.swap_total_bytes)}`
                : "Not configured"}
            </span>
          </div>
        </div>
      </div>

      <div>
        <div className="mb-2 flex items-center justify-between gap-2">
          <p className="text-[11px] font-semibold uppercase tracking-[0.13em] text-zinc-500">
            Per-core utilisation
          </p>
          <span className="font-mono text-[10.5px] text-zinc-500">{cores.length} cores</span>
        </div>
        {cores.length > 0 ? (
          <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 sm:grid-cols-3 lg:grid-cols-4">
            {cores.map((value, index) => (
              <div key={index} className="flex items-center gap-2">
                <span className="w-8 shrink-0 text-right font-mono text-[10px] text-zinc-500">
                  {String(index).padStart(2, "0")}
                </span>
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.06]">
                  <div
                    className={cn(
                      "h-full rounded-full transition-[width] duration-500",
                      value > 85
                        ? "bg-gradient-to-r from-amber-500 to-rose-400"
                        : "bg-gradient-to-r from-violet-500 to-cyan-400",
                    )}
                    style={{ width: `${Math.max(2, Math.min(100, value))}%` }}
                  />
                </div>
                <span className="w-8 shrink-0 font-mono text-[10px] text-zinc-400">
                  {value.toFixed(0)}%
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-[11.5px] text-muted-foreground">
            Per-core readings are not exposed by this platform.
          </p>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
        <MetricCell
          label="Process RSS"
          value={formatBytes(system.process.rss_bytes)}
          hint={`PID ${system.process.pid} · ${system.process.threads} OS threads`}
        />
        <MetricCell
          label="Process CPU"
          value={formatPercent(system.process.cpu_percent, 1)}
          hint={`VMS ${formatBytes(system.process.vms_bytes)}`}
        />
        <MetricCell
          label="Process uptime"
          value={formatUptime(system.process.uptime_seconds)}
          hint={`Host up ${formatUptime(system.uptime_seconds)}`}
        />
        <MetricCell
          label="Thermal"
          value={
            system.thermal.available && system.thermal.max_celsius !== null
              ? `${system.thermal.max_celsius.toFixed(1)} °C`
              : titleCase(system.thermal.status)
          }
          hint={
            system.thermal.available
              ? system.thermal.max_zone ?? system.thermal.note ?? "Sensor readings"
              : system.thermal.note ?? "No thermal sensors exposed"
          }
        />
        <MetricCell
          label="Disk free"
          value={formatBytes(system.disk.free_bytes)}
          hint={`Project ${formatBytes(system.disk.project_bytes)} · Models ${formatBytes(system.disk.models_bytes)}`}
        />
        <MetricCell
          label="Outputs & voices"
          value={formatBytes(system.disk.outputs_bytes)}
          hint={`Voices ${formatBytes(system.disk.voices_bytes)}`}
        />
        <MetricCell
          label="Battery"
          value={
            system.battery
              ? `${Math.round(system.battery.percent)}%${system.battery.plugged ? " · AC" : ""}`
              : "Not present"
          }
          hint={
            system.battery && system.battery.secsleft !== null
              ? `${formatUptime(system.battery.secsleft)} remaining`
              : "No battery reported"
          }
        />
        <MetricCell
          label="FFmpeg tools"
          value={system.tools.ffmpeg_available ? "Available" : "Missing"}
          hint={
            system.tools.ffprobe_available ? "ffmpeg + ffprobe detected" : "ffprobe not detected"
          }
        />
      </div>

      {system.thermal.available && system.thermal.zones.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {system.thermal.zones.map((zone) => (
            <span
              key={zone.name}
              className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.07] bg-black/20 px-2 py-0.5 font-mono text-[10.5px] text-zinc-400"
            >
              <Thermometer className="size-3 text-amber-300/80" />
              {zone.name} · {zone.celsius.toFixed(1)} °C
            </span>
          ))}
        </div>
      ) : null}

      <div className="rounded-xl border border-white/[0.06] bg-black/15 p-3.5 text-[11.5px] text-zinc-400">
        <div className="grid grid-cols-1 gap-x-5 gap-y-1.5 sm:grid-cols-2">
          <div className="flex justify-between gap-2">
            <span className="text-zinc-500">Platform</span>
            <span className="text-right text-zinc-200">
              {system.platform.os} {system.platform.os_release} · {system.platform.arch}
            </span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-zinc-500">Python</span>
            <span className="text-right font-mono text-zinc-200">
              {system.platform.python_version}
              {system.platform.python_executable_is_venv ? " (venv)" : ""}
            </span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-zinc-500">App version</span>
            <span className="text-right font-mono text-zinc-200">{system.app_version}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-zinc-500">Sample time</span>
            <span className="text-right text-zinc-200">{formatDateTime(system.timestamp)}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function EnginePanel({
  engine,
  acting,
  onAction,
}: {
  engine: EngineStatus | null;
  acting: null | "load" | "unload" | "reload";
  onAction: (kind: "load" | "unload" | "reload") => void;
}) {
  if (!engine) {
    return (
      <div className="space-y-3">
        <div className="h-20 animate-pulse rounded-xl bg-white/[0.035]" />
        <div className="h-32 animate-pulse rounded-xl bg-white/[0.035]" />
      </div>
    );
  }
  const meta = engineStateMeta(engine);
  const busyTransition = engine.state === "loading" || engine.state === "unloading";
  const activeJob = engine.active_generation;
  const canReload = !busyTransition && acting === null && !activeJob;
  const canUnload = canReload && engine.loaded;
  const canLoad = !busyTransition && acting === null && !engine.loaded;
  const runtime = engine.runtime;
  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              variant={
                meta.label === "Loaded"
                  ? "success"
                  : meta.label === "Error"
                    ? "danger"
                    : meta.label === "Loading" || meta.label === "Unloading"
                      ? "warning"
                      : "secondary"
              }
            >
              {busyTransition ? <Loader2 className="animate-spin" /> : null}
              {meta.label}
            </Badge>
            {engine.loaded ? (
              <Badge variant="violet">{runtime.label ?? runtime.backend ?? "Engine"}</Badge>
            ) : null}
          </div>
          <p className="mt-2 text-[11.5px] leading-relaxed text-muted-foreground">
            {engine.loaded
              ? `Loaded ${engine.loaded_at ? formatRelative(engine.loaded_at) : ""}${engine.load_seconds !== null ? ` in ${formatSeconds(engine.load_seconds, 2)}` : ""}.`
              : engine.error
                ? engine.error
                : "The model is not loaded. Load it to run synthesis and benchmarks."}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
          {engine.loaded ? (
            <>
              <SimpleTooltip
                content={
                  activeJob
                    ? "Wait for the active generation to finish"
                    : "Unload and reload the model with current thread settings"
                }
              >
                <span>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!canReload}
                    loading={acting === "reload"}
                    onClick={() => onAction("reload")}
                  >
                    <RotateCw />
                    Reload
                  </Button>
                </span>
              </SimpleTooltip>
              <Button
                variant="ghost"
                size="sm"
                disabled={!canUnload}
                loading={acting === "unload"}
                onClick={() => onAction("unload")}
              >
                <Power />
                Unload
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              disabled={!canLoad}
              loading={acting === "load" || busyTransition}
              onClick={() => onAction("load")}
            >
              <Zap />
              Load model
            </Button>
          )}
        </div>
      </div>

      {engine.threads.reload_required ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-400/25 bg-amber-400/[0.07] px-3 py-2.5 text-[11.5px] text-amber-200">
          <span className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-300" />
            Configured thread count ({engine.threads.configured}) differs from the active engine (
            {engine.threads.active ?? "—"}).
          </span>
          <Button
            variant="secondary"
            size="xs"
            disabled={!canReload}
            loading={acting === "reload"}
            onClick={() => onAction("reload")}
          >
            <RotateCw />
            Apply &amp; reload
          </Button>
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-2">
        <MetricCell
          label="Threads"
          value={`${engine.threads.active ?? "—"} active / ${engine.threads.configured} configured`}
          hint={
            engine.threads.reload_required
              ? "Reload required to apply"
              : "CPU intra-op threads"
          }
        />
        <MetricCell
          label="Backend"
          value={engine.backends.label || runtime.label || "—"}
          hint={
            runtime.library
              ? runtime.library
              : engine.backends.native.available
                ? "Native library available"
                : "Native library unavailable"
          }
        />
        <MetricCell
          label="Loaded size"
          value={formatBytes(engine.model_memory?.load_rss_delta_bytes ?? null)}
          hint="Process RSS increase at load"
        />
        <MetricCell
          label="Process RSS now"
          value={formatBytes(engine.model_memory?.process_rss_bytes ?? engine.model_memory?.load_rss_delta_bytes ?? null)}
          hint="Measured by the inference manager"
        />
      </div>

      {engine.loaded ? (
        <div className="rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2.5">
          <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-500">
            Runtime inference parameters
          </p>
          <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] sm:grid-cols-4">
            <div className="flex justify-between gap-1">
              <span className="text-zinc-500">Temp</span>
              <span className="font-mono text-zinc-200">{engine.parameters.temperature}</span>
            </div>
            <div className="flex justify-between gap-1">
              <span className="text-zinc-500">LSD</span>
              <span className="font-mono text-zinc-200">{engine.parameters.lsd_steps}</span>
            </div>
            <div className="flex justify-between gap-1">
              <span className="text-zinc-500">Pause</span>
              <span className="font-mono text-zinc-200">{engine.parameters.sentence_pause_ms} ms</span>
            </div>
            <div className="flex justify-between gap-1">
              <span className="text-zinc-500">Tokens</span>
              <span className="font-mono text-zinc-200">{engine.parameters.max_text_tokens}</span>
            </div>
          </div>
          <p className="mt-2 text-[10.5px] leading-relaxed text-zinc-500">
            {engine.runtime.runtime ?? engine.runtime.providers?.join(", ") ?? "Local CPU inference"}
          </p>
        </div>
      ) : null}

      {activeJob ? (
        <div className="rounded-lg border border-violet-400/20 bg-violet-500/[0.07] px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-2 text-[12px] font-medium text-violet-100">
              <Loader2 className="size-3.5 animate-spin text-violet-300" />
              Active {activeJob.kind} job
              {activeJob.mode ? ` · ${titleCase(activeJob.mode)}` : ""}
            </span>
            <span className="font-mono text-[11px] text-violet-200/80">
              {formatSeconds(activeJob.elapsed_seconds, 1)}
            </span>
          </div>
          <p className="mt-1 text-[11px] text-violet-200/65">
            {activeJob.voice_name ?? "Voice"} · {activeJob.chars} chars · phase {titleCase(activeJob.phase)}
            {activeJob.chunks > 0 ? ` · ${activeJob.chunks} chunks` : ""}
          </p>
        </div>
      ) : null}

      {engine.last_generation ? (
        <div className="rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2.5">
          <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-zinc-500">
            Last generation
          </p>
          <div className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-3">
            <div>
              <p className="text-zinc-500">Generation</p>
              <p className="font-mono text-zinc-200">
                {formatSeconds(engine.last_generation.generation_seconds, 2)}
              </p>
            </div>
            <div>
              <p className="text-zinc-500">Audio</p>
              <p className="font-mono text-zinc-200">
                {formatSeconds(engine.last_generation.audio_seconds, 2)}
              </p>
            </div>
            <div>
              <p className="text-zinc-500">Realtime factor</p>
              <p className="font-mono text-zinc-200">
                {engine.last_generation.realtime_factor !== null
                  ? `${engine.last_generation.realtime_factor.toFixed(2)}×`
                  : "—"}
              </p>
            </div>
            <div>
              <p className="text-zinc-500">First audio</p>
              <p className="font-mono text-zinc-200">
                {engine.last_generation.ttfa_seconds !== null
                  ? formatSeconds(engine.last_generation.ttfa_seconds, 2)
                  : "—"}
              </p>
            </div>
            <div>
              <p className="text-zinc-500">Status</p>
              <p className="font-mono text-zinc-200">{titleCase(engine.last_generation.status)}</p>
            </div>
            <div>
              <p className="text-zinc-500">Threads</p>
              <p className="font-mono text-zinc-200">{engine.last_generation.threads ?? "—"}</p>
            </div>
          </div>
        </div>
      ) : null}

      <div className="rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
        <Info className="mr-1.5 inline size-3.5 -translate-y-px text-zinc-500" />
        {engine.backends.preference === "native"
          ? "Native backend is preferred for this platform. The engine runs entirely on the local CPU."
          : "Engine backend is selected automatically from the available local runtimes."}
      </div>
    </div>
  );
}

export default function Performance() {
  const toast = useToast();
  const {
    engine,
    system,
    settings,
    refreshEngine,
    refreshSystem,
    refreshSettings,
    loadModel,
    unloadModel,
    reloadModel,
    saveSettings,
    selectedVoiceId,
  } = useAppState();

  const [cpuHistory, setCpuHistory] = React.useState<number[]>([]);
  const [memHistory, setMemHistory] = React.useState<number[]>([]);
  const systemStamp = system?.timestamp;
  React.useEffect(() => {
    if (!system) return;
    setCpuHistory((prev) =>
      [...prev, Math.max(0, Math.min(100, system.cpu.percent))].slice(-MAX_SAMPLES),
    );
    setMemHistory((prev) =>
      [...prev, Math.max(0, Math.min(100, system.memory.percent))].slice(-MAX_SAMPLES),
    );
    // Sample once per backend timestamp.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [systemStamp]);

  const [engineAction, setEngineAction] = React.useState<null | "load" | "unload" | "reload">(
    null,
  );
  const handleEngineAction = async (kind: "load" | "unload" | "reload") => {
    if (engineAction) return;
    setEngineAction(kind);
    try {
      if (kind === "load") {
        await loadModel();
        toast.success("Model loaded", "Local inference engine is ready.");
      } else if (kind === "unload") {
        await unloadModel();
        toast.success("Model unloaded", "Engine memory has been released.");
      } else {
        await reloadModel();
        toast.success("Model reloaded", "The engine is using the current thread settings.");
        void refreshSettings();
      }
      void refreshEngine();
      void refreshSystem();
    } catch (err) {
      toast.error(
        kind === "load"
          ? "Could not load model"
          : kind === "unload"
            ? "Could not unload model"
            : "Could not reload model",
        errorMessage(err),
      );
      void refreshEngine();
    } finally {
      setEngineAction(null);
    }
  };

  // ---- Thread count --------------------------------------------------------
  const serverThreads = settings?.settings.performance.threads ?? 2;
  const [threads, setThreads] = React.useState(serverThreads);
  React.useEffect(() => {
    setThreads(serverThreads);
  }, [serverThreads]);
  const threadsDirty = threads !== serverThreads;
  const [savingThreads, setSavingThreads] = React.useState(false);
  const saveThreads = async () => {
    if (!threadsDirty || savingThreads) return;
    setSavingThreads(true);
    try {
      const saved = await saveSettings({ performance: { threads } });
      const needsReload = saved.requires_reload.includes("performance.threads");
      toast.success(
        "Thread count saved",
        needsReload && engine?.loaded
          ? "Reload the engine to apply the new thread count to the loaded model."
          : "The new thread count will be used when the model loads.",
      );
      void refreshEngine();
    } catch (err) {
      toast.error("Could not save thread count", errorMessage(err));
    } finally {
      setSavingThreads(false);
    }
  };

  // ---- Benchmarks ----------------------------------------------------------
  const [benchmarks, setBenchmarks] = React.useState<BenchmarkItem[]>([]);
  const [benchLoading, setBenchLoading] = React.useState(true);
  const [benchError, setBenchError] = React.useState<string | null>(null);
  const [benchmarking, setBenchmarking] = React.useState(false);
  const [benchElapsed, setBenchElapsed] = React.useState(0);
  const [clearOpen, setClearOpen] = React.useState(false);
  const [clearing, setClearing] = React.useState(false);
  const [refreshing, setRefreshing] = React.useState(false);

  const loadBenchmarks = React.useCallback(async (silent = false) => {
    if (!silent) setBenchLoading(true);
    try {
      const data = await api.getBenchmarks();
      setBenchmarks(data.items);
      setBenchError(null);
    } catch (err) {
      if (!silent) setBenchError(errorMessage(err));
    } finally {
      if (!silent) setBenchLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void loadBenchmarks();
  }, [loadBenchmarks]);

  React.useEffect(() => {
    if (!benchmarking) return;
    const started = Date.now();
    setBenchElapsed(0);
    const timer = window.setInterval(() => {
      setBenchElapsed((Date.now() - started) / 1000);
    }, 100);
    return () => window.clearInterval(timer);
  }, [benchmarking]);

  const runBenchmark = async () => {
    if (benchmarking) return;
    if (!engine?.loaded) {
      toast.info("Load the model first", "Benchmarks run real synthesis, so the engine must be loaded.");
      return;
    }
    if (engine.active_generation) {
      toast.info("Engine busy", "Wait for the active generation to finish first.");
      return;
    }
    setBenchmarking(true);
    try {
      const response = await api.runBenchmark(selectedVoiceId);
      setBenchmarks(response.items);
      setBenchError(null);
      const item = response.benchmark;
      toast.success(
        "Benchmark complete",
        `${formatSeconds(item.generation_seconds, 2)} for ${formatSeconds(item.audio_seconds, 2)} of audio${
          item.realtime_factor !== null ? ` · ${item.realtime_factor.toFixed(2)}× realtime` : ""
        }.`,
      );
      void refreshEngine();
    } catch (err) {
      toast.error("Benchmark failed", errorMessage(err));
      void refreshEngine();
    } finally {
      setBenchmarking(false);
    }
  };

  const clearBenchmarks = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      const response = await api.clearBenchmarks();
      setBenchmarks([]);
      setClearOpen(false);
      toast.success(
        "Benchmarks cleared",
        response.removed > 0
          ? `Removed ${response.removed} stored benchmark run${response.removed === 1 ? "" : "s"}.`
          : "There were no benchmark runs stored.",
      );
    } catch (err) {
      toast.error("Could not clear benchmarks", errorMessage(err));
    } finally {
      setClearing(false);
    }
  };

  const refreshEverything = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await Promise.all([
        refreshEngine(),
        refreshSystem(),
        refreshSettings(),
        loadBenchmarks(true),
      ]);
    } finally {
      setRefreshing(false);
    }
  };

  const latestBenchmark = benchmarks[0] ?? null;
  const avgRtf = React.useMemo(() => {
    const values = benchmarks
      .map((item) => item.realtime_factor)
      .filter((value): value is number => value !== null && Number.isFinite(value));
    if (values.length === 0) return null;
    return values.reduce((sum, value) => sum + value, 0) / values.length;
  }, [benchmarks]);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Diagnostics"
        title="Performance"
        description="Real CPU, memory, process, thermal and disk telemetry side by side with the local inference engine, thread configuration and measured benchmarks."
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              loading={refreshing}
              onClick={() => void refreshEverything()}
            >
              <RefreshCw />
              Refresh
            </Button>
            <Button
              variant="secondary"
              size="sm"
              loading={benchmarking}
              disabled={!engine?.loaded || benchmarking || Boolean(engine?.active_generation)}
              onClick={() => void runBenchmark()}
            >
              <Play />
              {benchmarking ? `Benchmarking… ${formatSeconds(benchElapsed, 1)}` : "Run benchmark"}
            </Button>
          </>
        }
      />

      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Engine"
          value={engineStateMeta(engine).label}
          hint={
            engine
              ? engine.loaded
                ? `${engine.backends.active ?? "local"} backend · ${engine.threads.active ?? engine.threads.configured} threads`
                : "Model is not loaded in memory"
              : "Contacting backend…"
          }
          icon={Server}
          tone={
            engine?.loaded ? "emerald" : engine?.state === "error" ? "rose" : engine?.loading ? "amber" : "default"
          }
        />
        <StatCard
          label="CPU load"
          value={system ? formatPercent(system.cpu.percent, 1) : "…"}
          hint={
            system
              ? `${system.cpu.count_logical} logical cores${system.cpu.load_avg ? ` · load ${system.cpu.load_avg[0]?.toFixed(2)}` : ""}`
              : "Waiting for sample"
          }
          icon={Cpu}
          tone="violet"
        />
        <StatCard
          label="Memory"
          value={system ? formatPercent(system.memory.percent, 1) : "…"}
          hint={
            system
              ? `${formatBytes(system.memory.used_bytes)} used of ${formatBytes(system.memory.total_bytes)}`
              : "Waiting for sample"
          }
          icon={MemoryStick}
          tone="cyan"
        />
        <StatCard
          label="Backend process"
          value={system ? formatBytes(system.process.rss_bytes) : "…"}
          hint={
            system
              ? `PID ${system.process.pid} · ${formatUptime(system.process.uptime_seconds)} uptime`
              : "Waiting for sample"
          }
          icon={Activity}
          tone="amber"
        />
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <section className="panel-strong overflow-hidden">
          <div className="flex items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-3.5">
            <div className="flex items-center gap-2">
              <Gauge className="size-4 text-violet-300" />
              <h2 className="text-[13px] font-semibold text-zinc-100">System telemetry</h2>
            </div>
            <span className="inline-flex items-center gap-1.5 text-[10.5px] text-zinc-500">
              <span className="size-1.5 animate-pulse rounded-full bg-emerald-400" />
              Live · polled every 2 s
            </span>
          </div>
          <div className="p-4 sm:p-5">
            <SystemSection system={system} cpuHistory={cpuHistory} memHistory={memHistory} />
          </div>
        </section>

        <div className="min-w-0 space-y-5">
          <section className="panel-strong overflow-hidden">
            <div className="flex items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-3.5">
              <div className="flex items-center gap-2">
                <Server className="size-4 text-violet-300" />
                <h2 className="text-[13px] font-semibold text-zinc-100">Inference engine</h2>
              </div>
              <span
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10.5px] font-medium",
                  engine?.loaded
                    ? "border-emerald-400/25 bg-emerald-400/10 text-emerald-300"
                    : "border-white/[0.08] bg-white/[0.04] text-zinc-400",
                )}
              >
                {engine?.loaded ? "Online" : engine?.loading ? "Loading" : "Offline"}
              </span>
            </div>
            <div className="p-4 sm:p-5">
              <EnginePanel
                engine={engine}
                acting={engineAction}
                onAction={(kind) => void handleEngineAction(kind)}
              />
            </div>
          </section>

          <section className="panel p-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2">
                <Cpu className="size-4 text-cyan-300" />
                <div>
                  <h2 className="text-[13.5px] font-semibold text-zinc-100">CPU threads</h2>
                  <p className="mt-0.5 text-[11.5px] leading-relaxed text-muted-foreground">
                    Intra-op threads used by the ONNX runtime for inference.
                  </p>
                </div>
              </div>
              <span className="rounded-md border border-white/[0.07] bg-black/25 px-2 py-0.5 font-mono text-[11px] text-zinc-100">
                {threads} / 16
              </span>
            </div>

            <div className="mt-4">
              <Slider
                value={[threads]}
                min={1}
                max={16}
                step={1}
                disabled={savingThreads || !settings}
                onValueChange={(next) => setThreads(next[0] ?? threads)}
                aria-label="Inference CPU threads"
              />
              <div className="mt-1.5 flex justify-between font-mono text-[10px] text-zinc-600">
                <span>1</span>
                <span>8</span>
                <span>16</span>
              </div>
            </div>

            <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
              More threads can speed up generation on multi-core CPUs, but the model is small and
              diminishing returns or contention are possible. Changing this value requires a model
              reload while the engine is loaded.
            </p>

            {engine?.threads.reload_required ? (
              <div className="mt-3 flex items-center gap-2 rounded-lg border border-amber-400/20 bg-amber-400/[0.06] px-3 py-2 text-[11.5px] text-amber-200">
                <AlertTriangle className="size-3.5 shrink-0 text-amber-300" />
                Engine is running with {engine.threads.active} thread
                {engine.threads.active === 1 ? "" : "s"}. Reload the model to apply {threads}.
              </div>
            ) : null}

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-4">
              <span className="text-[11px] text-zinc-500">
                {threadsDirty ? "Unsaved change" : "Saved in settings"}
              </span>
              <div className="flex items-center gap-2">
                {threadsDirty ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={savingThreads}
                    onClick={() => setThreads(serverThreads)}
                  >
                    Reset
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  loading={savingThreads}
                  disabled={!threadsDirty || savingThreads}
                  onClick={() => void saveThreads()}
                >
                  Save threads
                </Button>
              </div>
            </div>
          </section>
        </div>
      </div>

      <section className="panel overflow-hidden">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/[0.06] px-5 py-4">
          <div className="flex items-start gap-2.5">
            <Timer className="mt-0.5 size-4 text-amber-300" />
            <div>
              <h2 className="text-[13.5px] font-semibold text-zinc-100">Benchmarks</h2>
              <p className="mt-0.5 max-w-2xl text-[11.5px] leading-relaxed text-muted-foreground">
                Each run performs real local synthesis of a fixed sample passage using the loaded
                model, the selected voice and the current audio settings. Runs are stored locally
                and do not create History entries.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="hidden items-center gap-2 sm:flex">
              <Badge variant="secondary">{benchmarks.length} saved</Badge>
              {avgRtf !== null ? (
                <Badge variant="info">Avg {avgRtf.toFixed(2)}× realtime</Badge>
              ) : null}
              {latestBenchmark ? (
                <Badge variant="violet">Latest {formatRelative(latestBenchmark.created_at)}</Badge>
              ) : null}
            </div>
            <Button
              variant="secondary"
              size="sm"
              disabled={!engine?.loaded || benchmarking || Boolean(engine?.active_generation)}
              loading={benchmarking}
              onClick={() => void runBenchmark()}
            >
              <Play />
              {benchmarking ? `Running… ${formatSeconds(benchElapsed, 1)}` : "Run benchmark"}
            </Button>
            <Button
              variant="destructive-outline"
              size="sm"
              disabled={benchmarks.length === 0 || benchmarking}
              onClick={() => setClearOpen(true)}
            >
              <Trash2 />
              Clear
            </Button>
          </div>
        </div>

        {!engine?.loaded ? (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] bg-amber-400/[0.04] px-5 py-3 text-[12px] text-amber-200">
            <span className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-300" />
              The model is not loaded. Load it to run a benchmark; stored results remain available
              below.
            </span>
            <Button
              variant="secondary"
              size="xs"
              disabled={engineAction !== null || engine?.state === "loading"}
              loading={engineAction === "load"}
              onClick={() => void handleEngineAction("load")}
            >
              <Zap />
              Load model
            </Button>
          </div>
        ) : null}

        {benchmarking ? (
          <div className="flex items-center gap-3 border-b border-white/[0.06] bg-violet-500/[0.05] px-5 py-3 text-[12px] text-violet-100">
            <Loader2 className="size-4 animate-spin text-violet-300" />
            <span>
              Running real synthesis benchmark — elapsed{" "}
              <span className="font-mono">{formatSeconds(benchElapsed, 1)}</span>. The first run
              after loading can take longer while caches warm up.
            </span>
          </div>
        ) : null}

        {benchLoading ? (
          <div className="space-y-2 p-4">
            {[0, 1, 2].map((index) => (
              <div key={index} className="h-12 animate-pulse rounded-lg bg-white/[0.035]" />
            ))}
          </div>
        ) : benchError ? (
          <div className="flex flex-col items-center gap-2 px-5 py-10 text-center">
            <AlertTriangle className="size-5 text-rose-300" />
            <p className="text-[13px] font-semibold text-zinc-200">Could not load benchmarks</p>
            <p className="text-[12px] text-muted-foreground">{benchError}</p>
            <Button variant="secondary" size="sm" onClick={() => void loadBenchmarks()}>
              <RefreshCw />
              Try again
            </Button>
          </div>
        ) : benchmarks.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-5 py-10 text-center">
            <div className="mb-3 flex size-11 items-center justify-center rounded-xl border border-white/[0.08] bg-white/[0.035] text-zinc-400">
              <Timer className="size-5" />
            </div>
            <p className="text-[13px] font-semibold text-zinc-200">No benchmarks yet</p>
            <p className="mt-1 max-w-md text-[12px] leading-relaxed text-muted-foreground">
              Run a benchmark on the loaded model to measure time-to-first-audio, total generation
              time and realtime factor on this machine.
            </p>
            <Button
              className="mt-4"
              size="sm"
              disabled={!engine?.loaded || Boolean(engine?.active_generation)}
              loading={benchmarking}
              onClick={() => void runBenchmark()}
            >
              <Play />
              Run first benchmark
            </Button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-[12px]">
              <thead className="border-b border-white/[0.06] bg-black/20 text-[10px] uppercase tracking-[0.1em] text-zinc-500">
                <tr>
                  <th className="px-5 py-2.5 font-medium">When</th>
                  <th className="px-3 py-2.5 text-right font-medium">Realtime factor</th>
                  <th className="px-3 py-2.5 text-right font-medium">TTFA</th>
                  <th className="px-3 py-2.5 text-right font-medium">Generation</th>
                  <th className="px-3 py-2.5 text-right font-medium">Audio</th>
                  <th className="px-3 py-2.5 text-right font-medium">Threads</th>
                  <th className="px-3 py-2.5 font-medium">Voice / settings</th>
                  <th className="px-5 py-2.5 text-right font-medium">Backend</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.045]">
                {benchmarks.map((item) => (
                  <tr key={item.id} className="transition-colors hover:bg-white/[0.025]">
                    <td className="whitespace-nowrap px-5 py-3">
                      <SimpleTooltip content={formatDateTime(item.created_at)}>
                        <span className="text-zinc-300">{formatRelative(item.created_at)}</span>
                      </SimpleTooltip>
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right">
                      {item.realtime_factor !== null ? (
                        <span
                          className={cn(
                            "font-mono font-medium",
                            item.realtime_factor >= 1 ? "text-emerald-300" : "text-amber-300",
                          )}
                        >
                          {item.realtime_factor.toFixed(2)}×
                        </span>
                      ) : (
                        <span className="text-zinc-600">—</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-zinc-300">
                      {item.ttfa_seconds !== null ? formatSeconds(item.ttfa_seconds, 2) : "—"}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-zinc-300">
                      {formatSeconds(item.generation_seconds, 2)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-zinc-300">
                      {formatSeconds(item.audio_seconds, 2)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-3 text-right font-mono text-zinc-300">
                      {item.threads}
                    </td>
                    <td className="max-w-[230px] px-3 py-3">
                      <p className="truncate text-zinc-200">{item.voice_name}</p>
                      <p className="mt-0.5 truncate font-mono text-[10.5px] text-zinc-500">
                        T {item.temperature} · LSD {item.lsd_steps} · “{item.text}”
                      </p>
                    </td>
                    <td className="whitespace-nowrap px-5 py-3 text-right font-mono text-[11px] text-zinc-400">
                      {item.backend ?? "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] px-5 py-3 text-[11px] text-zinc-500">
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="size-3.5 text-emerald-400" />
            Measurements come from the real engine, not estimates.
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Settings2 className="size-3.5" />
            Audio settings are managed in{" "}
            <Link to="/settings" className="font-medium text-violet-300 hover:text-violet-200">
              Settings
            </Link>
          </span>
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-zinc-600">
        <span className="inline-flex items-center gap-1.5">
          <Clock className="size-3.5" />
          Telemetry timestamp {system ? formatDateTime(system.timestamp) : "—"}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <HardDrive className="size-3.5" />
          Disk {formatBytes(system?.disk.free_bytes ?? null)} free
        </span>
        <span className="inline-flex items-center gap-1.5">
          <BatteryCharging className="size-3.5" />
          {system?.battery ? "Battery reported" : "No battery sensor"}
        </span>
      </div>

      <ConfirmDialog
        open={clearOpen}
        onOpenChange={(open) => {
          if (!clearing) setClearOpen(open);
        }}
        title="Clear benchmark history?"
        description="All stored benchmark runs will be removed from the project folder. Current engine state, settings, voices and generation history are not affected."
        confirmLabel={clearing ? "Clearing…" : "Clear benchmarks"}
        loading={clearing}
        onConfirm={clearBenchmarks}
      />
    </div>
  );
}
