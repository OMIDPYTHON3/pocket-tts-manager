import * as React from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  Archive,
  Box,
  Check,
  CheckCircle2,
  CircleAlert,
  Clock,
  Copy,
  Cpu,
  Download,
  FileCheck2,
  FolderOpen,
  HardDrive,
  Languages,
  Layers,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
  XCircle,
} from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { StatCard } from "@/components/StatCard";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/misc";
import { SimpleTooltip } from "@/components/ui/tooltip";
import { useAppState } from "@/context/AppState";
import { useToast } from "@/context/Toast";
import { api, errorMessage } from "@/lib/api";
import {
  formatBytes,
  formatDateTime,
  formatEta,
  formatRelative,
  formatSeconds,
  titleCase,
} from "@/lib/format";
import { cn } from "@/lib/utils";

function integrityPresentation(integrity: string | undefined): {
  label: string;
  variant: "success" | "warning" | "danger" | "secondary" | "info";
  description: string;
} {
  switch (integrity) {
    case "ok":
      return {
        label: "Verified",
        variant: "success",
        description: "Installed files match the pinned manifest and full SHA-256 marker.",
      };
    case "size_ok":
      return {
        label: "Size verified",
        variant: "info",
        description:
          "Installed file sizes match the manifest. Run full verification to hash every file.",
      };
    case "missing":
      return {
        label: "Not installed",
        variant: "warning",
        description: "The model files are not present yet.",
      };
    case "corrupted":
      return {
        label: "Integrity failed",
        variant: "danger",
        description: "One or more model files are missing, the wrong size, or failed verification.",
      };
    default:
      return {
        label: "Checking…",
        variant: "secondary",
        description: "Waiting for model status.",
      };
  }
}

const PHASE_LABEL: Record<string, string> = {
  idle: "Idle",
  downloading: "Downloading archive",
  verifying: "Verifying archive",
  extracting: "Extracting files",
  installing: "Installing model",
  cancelled: "Cancelled",
  error: "Failed",
  done: "Complete",
};

function downloadPhaseLabel(phase: string): string {
  return PHASE_LABEL[phase] ?? titleCase(phase);
}

export default function ModelManager() {
  const toast = useToast();
  const {
    model,
    engine,
    refreshModel,
    refreshEngine,
    refreshSystem,
    refreshVoices,
    refreshSettings,
  } = useAppState();

  const [starting, setStarting] = React.useState(false);
  const [cancelling, setCancelling] = React.useState(false);
  const [verifying, setVerifying] = React.useState(false);
  const [refreshing, setRefreshing] = React.useState(false);
  const previousActiveRef = React.useRef(false);

  const reloadAll = async () => {
    await Promise.all([
      refreshModel(),
      refreshEngine(),
      refreshSystem(),
      refreshVoices(),
      refreshSettings(),
    ]);
  };

  // Smooth polling while a download / extraction is active.
  React.useEffect(() => {
    if (!model?.download.active) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void refreshModel();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [model?.download.active, refreshModel]);

  // Detect completion / failure transitions.
  React.useEffect(() => {
    const active = Boolean(model?.download.active);
    const wasActive = previousActiveRef.current;
    previousActiveRef.current = active;
    if (!wasActive || active) return;
    void refreshModel();
    void refreshEngine();
    void refreshSystem();
    if (model?.installed) {
      void refreshVoices();
      void refreshSettings();
      toast.success(
        "Model installed",
        `${model.name} is verified and ready${engine?.loaded ? "" : " — the engine will load it automatically"}.`,
      );
    } else if (model?.download.phase === "error" && model.download.error) {
      toast.error("Model installation failed", model.download.error);
    }
  }, [
    model?.download.active,
    model?.download.phase,
    model?.download.error,
    model?.installed,
    model?.name,
    engine?.loaded,
    refreshModel,
    refreshEngine,
    refreshSystem,
    refreshVoices,
    refreshSettings,
    toast,
  ]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await reloadAll();
    } finally {
      setRefreshing(false);
    }
  };

  const handleDownload = async () => {
    if (starting || model?.download.active) return;
    setStarting(true);
    try {
      await api.startModelDownload();
      await refreshModel();
      await refreshSystem();
      toast.success(
        "Model download started",
        model?.archive.cached
          ? "Using the cached archive — verifying and installing locally."
          : "Downloading the archive once. Progress stays visible while the server works.",
      );
    } catch (err) {
      toast.error("Could not start download", errorMessage(err));
      void refreshModel();
    } finally {
      setStarting(false);
    }
  };

  const handleCancel = async () => {
    if (cancelling) return;
    setCancelling(true);
    try {
      await api.cancelModelDownload();
      await refreshModel();
      toast.info("Cancellation requested", "The partial archive is kept so the download can resume later.");
    } catch (err) {
      toast.error("Could not cancel download", errorMessage(err));
    } finally {
      setCancelling(false);
    }
  };

  const handleVerify = async () => {
    if (verifying || model?.download.active) return;
    setVerifying(true);
    try {
      const response = await api.verifyModel();
      await refreshModel();
      if (response.result?.ok) {
        toast.success(
          "Integrity verified",
          `${response.result.checked_files} files hashed in ${formatSeconds(response.result.elapsed_seconds ?? 0, 2)} — everything matches.`,
        );
      } else {
        const result = response.result;
        toast.error(
          "Verification failed",
          result
            ? `${result.mismatched_files.length} mismatched and ${result.missing_files.length} missing file(s).`
            : "The model files did not pass verification.",
        );
      }
    } catch (err) {
      toast.error("Verification failed", errorMessage(err));
    } finally {
      setVerifying(false);
    }
  };

  const copyToClipboard = async (value: string, label: string) => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copied`);
    } catch {
      toast.error("Could not copy", "Your browser blocked clipboard access.");
    }
  };

  if (!model) {
    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Engine assets"
          title="Model Manager"
          description="Download, verify and inspect the local Pocket TTS model files."
        />
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
          {[0, 1, 2, 3].map((index) => (
            <div key={index} className="panel h-[116px] animate-pulse" />
          ))}
        </div>
        <div className="panel h-[260px] animate-pulse" />
      </div>
    );
  }

  const integrity = integrityPresentation(model.integrity);
  const download = model.download;
  const active = download.active;
  const percent = Math.max(0, Math.min(100, download.percent));
  const expectedSize = model.files.reduce((sum, file) => sum + file.expected_size_bytes, 0);
  const okFiles = model.files.filter((file) => file.ok).length;
  const totalFiles = model.files.length;
  const requiredDisk = expectedSize + (model.archive.cached ? 0 : model.archive.size_bytes);
  const lowDisk =
    model.disk_free_bytes !== null &&
    !active &&
    !model.installed &&
    model.disk_free_bytes < requiredDisk;
  const lastVerify = model.last_verify;
  const canDownload = !active && !starting && !model.installed;
  const downloadLabel = model.archive.cached
    ? "Install from cached archive"
    : download.phase === "error"
      ? "Retry download"
      : download.phase === "cancelled"
        ? "Resume download"
        : "Download model";

  const stateValue = active
    ? downloadPhaseLabel(download.phase)
    : model.installed
      ? "Installed"
      : "Not installed";

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Engine assets"
        title="Model Manager"
        description="The Pocket TTS English FP32 model pack powers local inference. Download it once, verify every file and inspect what is installed."
        actions={
          <>
            <SimpleTooltip content="Refresh model, engine and disk status">
              <Button variant="ghost" size="icon" onClick={() => void handleRefresh()} disabled={refreshing} aria-label="Refresh model status">
                <RefreshCw className={cn(refreshing && "animate-spin")} />
              </Button>
            </SimpleTooltip>
            {active ? (
              <Button variant="destructive-outline" size="sm" loading={cancelling} disabled={cancelling} onClick={() => void handleCancel()}>
                <X />
                Cancel download
              </Button>
            ) : null}
            {model.installed ? (
              <Button variant="secondary" size="sm" loading={verifying} disabled={verifying || active} onClick={() => void handleVerify()}>
                <ShieldCheck />
                {verifying ? "Verifying files…" : "Verify integrity"}
              </Button>
            ) : (
              <Button size="sm" loading={starting} disabled={!canDownload} onClick={() => void handleDownload()}>
                <Download />
                {starting ? "Starting…" : downloadLabel}
              </Button>
            )}
          </>
        }
      />

      {/* Hero */}
      <section className="panel-strong relative overflow-hidden">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(700px_220px_at_10%_0%,rgba(139,92,246,0.16),transparent_70%),radial-gradient(500px_200px_at_95%_10%,rgba(34,211,238,0.08),transparent_70%)]" />
        <div className="relative p-5 sm:p-6">
          <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
            <div className="flex min-w-0 items-start gap-4">
              <div className="flex size-12 shrink-0 items-center justify-center rounded-2xl border border-violet-400/25 bg-gradient-to-br from-violet-500/20 to-cyan-500/10 text-violet-200 shadow-[0_16px_40px_-20px_rgba(139,92,246,0.9)]">
                <Box className="size-6" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-[20px] font-semibold tracking-[-0.025em] text-white">
                    {model.name}
                  </h2>
                  <Badge variant={integrity.variant}>{integrity.label}</Badge>
                  <Badge variant="secondary">{model.precision.toUpperCase()}</Badge>
                </div>
                <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-muted-foreground">
                  {model.architecture}. {integrity.description}
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11.5px] text-zinc-500">
                  <span className="inline-flex items-center gap-1.5">
                    <Languages className="size-3.5 text-zinc-500" />
                    {model.language}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <FolderOpen className="size-3.5 text-zinc-500" />
                    <span className="font-mono">{model.model_dir}</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Layers className="size-3.5 text-zinc-500" />
                    {model.files.length} model files
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Cpu className="size-3.5 text-zinc-500" />
                    Engine:{" "}
                    <span className={engine?.loaded ? "text-emerald-300" : "text-zinc-400"}>
                      {engine?.loaded ? "loaded" : titleCase(engine?.state ?? "unknown")}
                    </span>
                  </span>
                </div>
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2 lg:flex-col lg:items-stretch">
              {active ? (
                <Button variant="destructive-outline" onClick={() => void handleCancel()} loading={cancelling} disabled={cancelling}>
                  <X />
                  {cancelling ? "Cancelling…" : "Cancel download"}
                </Button>
              ) : model.installed ? (
                <Button variant="secondary" onClick={() => void handleVerify()} loading={verifying} disabled={verifying}>
                  <ShieldCheck />
                  {verifying ? "Hashing files…" : "Verify integrity"}
                </Button>
              ) : (
                <Button onClick={() => void handleDownload()} loading={starting} disabled={!canDownload}>
                  <Download />
                  {starting ? "Starting…" : downloadLabel}
                </Button>
              )}
              {model.installed ? (
                <Link
                  to="/studio"
                  className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-white/[0.08] bg-white/[0.04] px-3.5 text-sm font-medium text-zinc-200 transition-colors hover:bg-white/[0.08]"
                >
                  <Sparkles className="size-4 text-violet-300" />
                  Open Studio
                </Link>
              ) : (
                <p className="max-w-[230px] text-center text-[10.5px] leading-relaxed text-zinc-500 lg:text-left">
                  {model.archive.cached
                    ? "The archive is already cached, so installation works fully offline."
                    : "Requires a one-time download. Inference is fully offline after installation."}
                </p>
              )}
            </div>
          </div>

          {active ? (
            <div className="mt-5 rounded-xl border border-violet-400/20 bg-violet-500/[0.06] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Loader2 className="size-3.5 animate-spin text-violet-300" />
                  <span className="text-[12.5px] font-medium text-violet-100">
                    {downloadPhaseLabel(download.phase)}
                  </span>
                  {download.message ? (
                    <span className="text-[11.5px] text-violet-200/70">— {download.message}</span>
                  ) : null}
                </div>
                <span className="font-mono text-[12px] text-violet-200">{percent.toFixed(1)}%</span>
              </div>
              <Progress value={percent} className="mt-3" />
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded-lg border border-white/[0.06] bg-black/20 px-3 py-2">
                  <p className="text-[9.5px] uppercase tracking-wider text-zinc-500">Downloaded</p>
                  <p className="mt-0.5 font-mono text-[11.5px] text-zinc-200">
                    {formatBytes(download.downloaded_bytes)}
                    <span className="text-zinc-500"> / {formatBytes(download.total_bytes)}</span>
                  </p>
                </div>
                <div className="rounded-lg border border-white/[0.06] bg-black/20 px-3 py-2">
                  <p className="text-[9.5px] uppercase tracking-wider text-zinc-500">Speed</p>
                  <p className="mt-0.5 font-mono text-[11.5px] text-zinc-200">
                    {download.speed_bps > 0 ? `${formatBytes(download.speed_bps)}/s` : "—"}
                  </p>
                </div>
                <div className="rounded-lg border border-white/[0.06] bg-black/20 px-3 py-2">
                  <p className="text-[9.5px] uppercase tracking-wider text-zinc-500">ETA</p>
                  <p className="mt-0.5 font-mono text-[11.5px] text-zinc-200">
                    {formatEta(download.eta_seconds)}
                  </p>
                </div>
                <div className="rounded-lg border border-white/[0.06] bg-black/20 px-3 py-2">
                  <p className="text-[9.5px] uppercase tracking-wider text-zinc-500">Phase</p>
                  <p className="mt-0.5 truncate text-[11.5px] text-zinc-200">
                    {downloadPhaseLabel(download.phase)}
                  </p>
                </div>
              </div>
              <p className="mt-2.5 text-[11px] text-violet-200/60">
                You can leave this page — the server completes the download, checksum verification and
                extraction in the background. Cancelling keeps the partial archive for resume.
              </p>
            </div>
          ) : null}

          {!active && download.error ? (
            <div className="mt-5 flex items-start gap-2.5 rounded-xl border border-rose-400/25 bg-rose-500/[0.08] px-4 py-3 text-[12.5px] text-rose-200">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-rose-300" />
              <div>
                <p className="font-semibold text-rose-100">Installation failed</p>
                <p className="mt-0.5 leading-relaxed text-rose-200/80">{download.error}</p>
              </div>
            </div>
          ) : null}

          {!active && !download.error && download.phase === "cancelled" ? (
            <div className="mt-5 flex items-start gap-2.5 rounded-xl border border-amber-400/20 bg-amber-400/[0.06] px-4 py-3 text-[12.5px] text-amber-200">
              <CircleAlert className="mt-0.5 size-4 shrink-0 text-amber-300" />
              <span>
                {download.message || "Download cancelled."} The partial archive is kept and will be
                resumed when you start again.
              </span>
            </div>
          ) : null}

          {!active && model.installed && model.integrity === "size_ok" ? (
            <div className="mt-5 flex flex-col gap-2 rounded-xl border border-cyan-400/20 bg-cyan-400/[0.055] px-4 py-3 text-[12.5px] text-cyan-100 sm:flex-row sm:items-center sm:justify-between">
              <span className="flex items-start gap-2">
                <ShieldCheck className="mt-0.5 size-4 shrink-0 text-cyan-300" />
                File sizes match the manifest. Run full verification to hash every file with SHA-256
                and mark the installation verified.
              </span>
              <Button variant="secondary" size="sm" onClick={() => void handleVerify()} disabled={verifying}>
                {verifying ? "Verifying…" : "Run verification"}
              </Button>
            </div>
          ) : null}

          {model.installed && model.integrity === "corrupted" ? (
            <div className="mt-5 flex items-start gap-2.5 rounded-xl border border-rose-400/25 bg-rose-500/[0.08] px-4 py-3 text-[12.5px] text-rose-200">
              <XCircle className="mt-0.5 size-4 shrink-0 text-rose-300" />
              <div>
                <p className="font-semibold text-rose-100">Installed files failed verification</p>
                <p className="mt-0.5 leading-relaxed text-rose-200/80">
                  Remove <span className="font-mono">{model.model_dir}</span> from the project folder
                  and run the download again to reinstall a clean copy.
                </p>
              </div>
            </div>
          ) : null}

          {lastVerify ? (
            <div
              className={cn(
                "mt-4 rounded-xl border px-4 py-3 text-[12px]",
                lastVerify.ok
                  ? "border-emerald-400/20 bg-emerald-400/[0.055] text-emerald-100"
                  : "border-rose-400/25 bg-rose-500/[0.07] text-rose-200",
              )}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-2 font-medium">
                  {lastVerify.ok ? (
                    <CheckCircle2 className="size-4 text-emerald-300" />
                  ) : (
                    <AlertTriangle className="size-4 text-rose-300" />
                  )}
                  {lastVerify.ok ? "Full SHA-256 verification passed" : "Full SHA-256 verification failed"}
                </span>
                <span className="font-mono text-[10.5px] opacity-70">
                  {lastVerify.checked_files} files · {formatSeconds(lastVerify.elapsed_seconds ?? 0, 2)} ·{" "}
                  {formatDateTime(lastVerify.verified_at)}
                </span>
              </div>
              {!lastVerify.ok ? (
                <div className="mt-2 space-y-1 text-[11.5px] text-rose-200/80">
                  {lastVerify.missing_files.length > 0 ? (
                    <p>Missing: {lastVerify.missing_files.join(", ")}</p>
                  ) : null}
                  {lastVerify.mismatched_files.length > 0 ? (
                    <p>Mismatched hashes: {lastVerify.mismatched_files.join(", ")}</p>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </section>

      {/* Stat cards */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Model state"
          value={stateValue}
          hint={integrity.description}
          icon={Box}
          tone={model.installed && integrity.variant === "success" ? "emerald" : active ? "violet" : lowDisk ? "amber" : "default"}
        />
        <StatCard
          label="Installed size"
          value={model.installed ? formatBytes(model.size_bytes) : "—"}
          hint={`${okFiles} / ${totalFiles} files present · expected ${formatBytes(expectedSize)}`}
          icon={HardDrive}
          tone="violet"
        />
        <StatCard
          label="Free disk space"
          value={formatBytes(model.disk_free_bytes)}
          hint={
            lowDisk
              ? `Insufficient for installation — about ${formatBytes(requiredDisk)} needed`
              : `About ${formatBytes(requiredDisk)} needed for install + cache`
          }
          icon={FolderOpen}
          tone={lowDisk ? "rose" : "cyan"}
        />
        <StatCard
          label="Archive cache"
          value={model.archive.cached ? "Cached" : model.archive.partial_bytes > 0 ? "Partial" : "Not cached"}
          hint={
            model.archive.cached
              ? `${model.archive.name} · ${formatBytes(model.archive.size_bytes)} ready to install`
              : model.archive.partial_bytes > 0
                ? `${formatBytes(model.archive.partial_bytes)} of ${formatBytes(model.archive.size_bytes)} downloaded`
                : `${model.archive.name} · ${formatBytes(model.archive.size_bytes)} to download`
          }
          icon={Archive}
          tone={model.archive.cached ? "emerald" : "amber"}
        />
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_370px]">
        {/* Files */}
        <section className="panel overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.06] px-5 py-4">
            <div className="flex items-center gap-2">
              <FileCheck2 className="size-4 text-violet-300" />
              <div>
                <h2 className="text-[14px] font-semibold text-zinc-100">Model files</h2>
                <p className="mt-0.5 text-[11.5px] text-muted-foreground">
                  Size check is instant; full verification hashes each file with SHA-256.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Badge variant={okFiles === totalFiles && totalFiles > 0 ? "success" : active ? "secondary" : "warning"}>
                {okFiles} / {totalFiles} present
              </Badge>
            </div>
          </div>
          <div className="border-b border-white/[0.06] px-5 py-3">
            <Progress
              value={totalFiles > 0 ? (okFiles / totalFiles) * 100 : 0}
              className="h-1"
              indicatorClassName={okFiles === totalFiles ? "from-emerald-500 to-cyan-400" : undefined}
            />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500">
              <span>
                {model.missing_files.length > 0
                  ? `${model.missing_files.length} missing file(s)`
                  : "No files missing"}
                {model.mismatched_files.length > 0
                  ? ` · ${model.mismatched_files.length} size mismatch(es)`
                  : ""}
              </span>
              <span className="font-mono">expected total {formatBytes(expectedSize)}</span>
            </div>
          </div>
          <div className="max-h-[520px] overflow-y-auto">
            <table className="w-full text-left text-[12px]">
              <thead className="sticky top-0 z-10 bg-[#0c0e15]/95 text-[10px] uppercase tracking-[0.1em] text-zinc-500 backdrop-blur">
                <tr>
                  <th className="px-5 py-2.5 font-medium">File</th>
                  <th className="px-3 py-2.5 text-right font-medium">Actual</th>
                  <th className="px-3 py-2.5 text-right font-medium">Expected</th>
                  <th className="px-5 py-2.5 text-right font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {model.files.map((file) => (
                  <tr key={file.path} className="transition-colors hover:bg-white/[0.025]">
                    <td className="max-w-0 px-5 py-2.5">
                      <div className="flex items-center gap-2">
                        <span
                          className={cn(
                            "size-1.5 shrink-0 rounded-full",
                            file.ok ? "bg-emerald-400" : file.size_bytes === null ? "bg-zinc-600" : "bg-amber-400",
                          )}
                        />
                        <span className="truncate font-mono text-[11.5px] text-zinc-200" title={file.path}>
                          {file.path}
                        </span>
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-[11px] text-zinc-300">
                      {formatBytes(file.size_bytes)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono text-[11px] text-zinc-500">
                      {formatBytes(file.expected_size_bytes)}
                    </td>
                    <td className="whitespace-nowrap px-5 py-2.5 text-right">
                      {file.ok ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-300">
                          <Check className="size-3" />
                          OK
                        </span>
                      ) : file.size_bytes === null ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-500">
                          <CircleAlert className="size-3" />
                          Missing
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-300">
                          <AlertTriangle className="size-3" />
                          Wrong size
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Sidebar */}
        <aside className="min-w-0 space-y-5">
          <section className="panel p-5">
            <div className="flex items-center gap-2">
              <Archive className="size-4 text-amber-300" />
              <h2 className="text-[13.5px] font-semibold text-zinc-100">Archive</h2>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              The model pack is downloaded once from Hugging Face, verified against its pinned size
              and SHA-256 checksum, then extracted into the project folder.
            </p>
            <dl className="mt-4 space-y-2.5 text-[11.5px]">
              <div className="flex items-start justify-between gap-3">
                <dt className="text-zinc-500">File</dt>
                <dd className="truncate text-right font-mono text-zinc-200">{model.archive.name}</dd>
              </div>
              <div className="flex items-start justify-between gap-3">
                <dt className="text-zinc-500">Size</dt>
                <dd className="font-mono text-zinc-200">{formatBytes(model.archive.size_bytes)}</dd>
              </div>
              <div className="flex items-start justify-between gap-3">
                <dt className="text-zinc-500">Cached</dt>
                <dd>
                  {model.archive.cached ? (
                    <Badge variant="success">Yes — offline install ready</Badge>
                  ) : model.archive.partial_bytes > 0 ? (
                    <Badge variant="warning">
                      Partial · {formatBytes(model.archive.partial_bytes)}
                    </Badge>
                  ) : (
                    <Badge variant="secondary">No</Badge>
                  )}
                </dd>
              </div>
              <div>
                <dt className="mb-1 flex items-center justify-between text-zinc-500">
                  <span>Source URL</span>
                  <button
                    type="button"
                    onClick={() => void copyToClipboard(model.archive.url, "Source URL")}
                    className="inline-flex items-center gap-1 text-[10.5px] text-violet-300 hover:text-violet-200"
                  >
                    <Copy className="size-3" />
                    Copy
                  </button>
                </dt>
                <dd className="break-all rounded-lg border border-white/[0.06] bg-black/20 px-2.5 py-2 font-mono text-[10.5px] leading-relaxed text-zinc-400">
                  {model.archive.url}
                </dd>
              </div>
              <div>
                <dt className="mb-1 flex items-center justify-between text-zinc-500">
                  <span>Pinned SHA-256</span>
                  <button
                    type="button"
                    onClick={() => void copyToClipboard(model.archive.sha256, "SHA-256")}
                    className="inline-flex items-center gap-1 text-[10.5px] text-violet-300 hover:text-violet-200"
                  >
                    <Copy className="size-3" />
                    Copy
                  </button>
                </dt>
                <dd className="break-all rounded-lg border border-white/[0.06] bg-black/20 px-2.5 py-2 font-mono text-[10.5px] leading-relaxed text-zinc-400">
                  {model.archive.sha256}
                </dd>
              </div>
            </dl>
            <div className="mt-4 flex items-start gap-2 rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
              <HardDrive className="mt-0.5 size-3.5 shrink-0 text-zinc-500" />
              <span>
                Needs about <span className="text-zinc-300">{formatBytes(requiredDisk)}</span> of free
                disk space. Current free space:{" "}
                <span className={lowDisk ? "text-rose-300" : "text-zinc-300"}>
                  {formatBytes(model.disk_free_bytes)}
                </span>
                .
              </span>
            </div>
          </section>

          <section className="panel p-5">
            <div className="flex items-center gap-2">
              <Sparkles className="size-4 text-violet-300" />
              <h2 className="text-[13.5px] font-semibold text-zinc-100">Model details</h2>
            </div>
            <dl className="mt-4 space-y-2.5 text-[11.5px]">
              <div className="flex items-center justify-between gap-3">
                <dt className="text-zinc-500">Model id</dt>
                <dd className="font-mono text-zinc-200">{model.id}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-zinc-500">Language</dt>
                <dd className="text-zinc-200">{model.language}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-zinc-500">Precision</dt>
                <dd className="text-zinc-200">{model.precision.toUpperCase()}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-zinc-500">Architecture</dt>
                <dd className="max-w-[210px] text-right text-zinc-200">{model.architecture}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-zinc-500">Installed</dt>
                <dd className="text-zinc-200">
                  {model.installed_at ? formatDateTime(model.installed_at) : "—"}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-zinc-500">Last verified</dt>
                <dd className="text-zinc-200">
                  {model.verified_at ? formatRelative(model.verified_at) : "Not yet"}
                </dd>
              </div>
            </dl>
            <div className="mt-4 border-t border-white/[0.06] pt-3.5">
              <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.13em] text-zinc-500">
                Required components
              </p>
              <div className="flex flex-wrap gap-1.5">
                {model.required_components.map((component) => (
                  <span
                    key={component}
                    className="inline-flex items-center gap-1 rounded-md border border-white/[0.07] bg-black/20 px-2 py-0.5 font-mono text-[10.5px] text-zinc-300"
                  >
                    <Check className="size-2.5 text-emerald-400" />
                    {component}
                  </span>
                ))}
              </div>
            </div>
          </section>

          <section className="panel p-5">
            <div className="flex items-center gap-2">
              <Sparkles className="size-4 text-cyan-300" />
              <h2 className="text-[13.5px] font-semibold text-zinc-100">Voices in this pack</h2>
            </div>
            {model.voices.length > 0 ? (
              <ul className="mt-3 space-y-2">
                {model.voices.map((voice) => (
                  <li
                    key={`${voice.id}-${voice.file}`}
                    className="flex items-center justify-between gap-3 rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-[12px] font-medium text-zinc-200">{voice.name}</p>
                      <p className="truncate font-mono text-[10px] text-zinc-500">{voice.id}</p>
                    </div>
                    <Link
                      to="/voices"
                      className="shrink-0 text-[10.5px] font-medium text-violet-300 hover:text-violet-200"
                    >
                      Voice Library
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-[11.5px] leading-relaxed text-muted-foreground">
                {model.installed
                  ? "No bundled voice metadata is listed in this model pack's manifest."
                  : "Bundled voices appear here once the model is installed."}
              </p>
            )}
            <div className="mt-4 flex items-start gap-2 rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
              <Clock className="mt-0.5 size-3.5 shrink-0 text-zinc-500" />
              <span>
                The bundled voice profile is created automatically at startup and is conditioned
                locally by the engine — no audio ever leaves this machine.
              </span>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
