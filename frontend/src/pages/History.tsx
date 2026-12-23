import * as React from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  AlertCircle,
  AudioLines,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleSlash,
  Clock,
  Copy,
  Database,
  Download,
  FileAudio,
  Gauge,
  History as HistoryIcon,
  Play,
  RefreshCw,
  Repeat,
  Trash2,
  XCircle,
} from "lucide-react";
import { PageHeader, EmptyState } from "@/components/PageHeader";
import { StatCard } from "@/components/StatCard";
import { ConfirmDialog, StateBadge } from "@/components/States";
import { AudioPlayer } from "@/components/AudioPlayer";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select } from "@/components/ui/misc";
import { SimpleTooltip } from "@/components/ui/tooltip";
import { useToast } from "@/context/Toast";
import { api, errorMessage, historyAudioUrl } from "@/lib/api";
import {
  formatBytes,
  formatDateTime,
  formatDuration,
  formatRelative,
  formatSeconds,
  modeLabel,
  qualityLabel,
} from "@/lib/format";
import { cn } from "@/lib/utils";
import type { AudioSettings, GenerationMode, HistoryList, HistoryRecord, HistoryStats } from "@/types";

const PAGE_SIZE = 20;

const MODE_ICON: Record<string, React.ComponentType<{ className?: string }>> = {
  stream: AudioLines,
  auto_play: Play,
  generate_only: FileAudio,
};

const STATUS_ICON: Record<string, React.ComponentType<{ className?: string }>> = {
  completed: CheckCircle2,
  cancelled: CircleSlash,
  failed: XCircle,
};

function HistorySettingsChips({ settings }: { settings?: Partial<AudioSettings> }) {
  if (!settings) return null;
  const chips: string[] = [];
  if (settings.speed !== undefined) chips.push(`Speech speed ${settings.speed.toFixed(2)}×`);
  if (settings.pitch !== undefined && settings.pitch !== 1) {
    chips.push(`Pitch ${settings.pitch.toFixed(2)}×`);
  }
  if (settings.temperature !== undefined) chips.push(`Temperature ${settings.temperature}`);
  if (settings.lsd_steps !== undefined) chips.push(`LSD steps ${settings.lsd_steps}`);
  if (settings.sentence_pause_ms !== undefined) {
    chips.push(`Sentence pause ${settings.sentence_pause_ms} ms`);
  }
  if (settings.output_format) {
    chips.push(
      `${settings.output_format.toUpperCase()}${settings.sample_rate ? ` ${settings.sample_rate / 1000} kHz` : ""}${settings.channels ? ` · ${settings.channels === 1 ? "mono" : "stereo"}` : ""}`,
    );
  }
  if (settings.quality) chips.push(`${qualityLabel(settings.quality)} quality`);
  if (chips.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {chips.map((chip) => (
        <span
          key={chip}
          className="inline-flex items-center rounded-md border border-white/[0.07] bg-black/20 px-2 py-0.5 font-mono text-[10.5px] text-zinc-400"
        >
          {chip}
        </span>
      ))}
    </div>
  );
}

export default function History() {
  const location = useLocation();
  const navigate = useNavigate();
  const toast = useToast();

  const [data, setData] = React.useState<HistoryList | null>(null);
  const [stats, setStats] = React.useState<HistoryStats | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const [modeFilter, setModeFilter] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState("");
  const [offset, setOffset] = React.useState(0);

  const [expandedId, setExpandedId] = React.useState<string | null>(null);
  const [details, setDetails] = React.useState<Record<string, HistoryRecord>>({});
  const [detailLoading, setDetailLoading] = React.useState<string | null>(null);
  const [detailErrors, setDetailErrors] = React.useState<Record<string, string>>({});

  const [deleteTarget, setDeleteTarget] = React.useState<HistoryRecord | null>(null);
  const [deleting, setDeleting] = React.useState(false);
  const [clearOpen, setClearOpen] = React.useState(false);
  const [clearing, setClearing] = React.useState(false);
  const requestSeq = React.useRef(0);

  // Deep link from Studio result: open a record by id.
  React.useEffect(() => {
    const state = location.state as { expandId?: string } | null;
    if (state?.expandId) setExpandedId(state.expandId);
    if (state) navigate(location.pathname, { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadHistory = React.useCallback(
    async (silent = false) => {
      const seq = ++requestSeq.current;
      if (!silent) setLoading(true);
      try {
        const [list, summary] = await Promise.all([
          api.getHistory({
            limit: PAGE_SIZE,
            offset,
            mode: modeFilter || undefined,
            status: statusFilter || undefined,
          }),
          api.getHistoryStats(),
        ]);
        if (seq !== requestSeq.current) return;
        setData(list);
        setStats(summary);
        setError(null);
      } catch (err) {
        if (seq !== requestSeq.current) return;
        if (!silent) setError(errorMessage(err));
      } finally {
        if (seq === requestSeq.current && !silent) setLoading(false);
      }
    },
    [modeFilter, offset, statusFilter],
  );

  React.useEffect(() => {
    void loadHistory(false);
  }, [loadHistory]);

  // Keep history and stats fresh while the page is visible.
  React.useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadHistory(true);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [loadHistory]);

  // Close expansion if the record disappears from the current page.
  React.useEffect(() => {
    if (!data || !expandedId) return;
    if (!data.items.some((item) => item.id === expandedId)) {
      setExpandedId(null);
    }
  }, [data, expandedId]);

  // Fetch full record (full text + settings) on expand.
  React.useEffect(() => {
    if (!expandedId) return;
    if (details[expandedId]) return;
    let cancelled = false;
    const id = expandedId;
    setDetailLoading(id);
    api
      .getHistoryRecord(id)
      .then((response) => {
        if (cancelled) return;
        setDetails((prev) => ({ ...prev, [response.record.id]: response.record }));
        setDetailErrors((prev) => {
          if (!(id in prev)) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setDetailErrors((prev) => ({ ...prev, [id]: errorMessage(err) }));
      })
      .finally(() => {
        if (!cancelled) {
          setDetailLoading((current) => (current === id ? null : current));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [expandedId, details]);

  const resetPagingAndExpand = () => {
    setExpandedId(null);
    setOffset(0);
  };

  const handleModeFilter = (value: string) => {
    setModeFilter(value);
    resetPagingAndExpand();
  };

  const handleStatusFilter = (value: string) => {
    setStatusFilter(value);
    resetPagingAndExpand();
  };

  const confirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    const target = deleteTarget;
    setDeleting(true);
    try {
      await api.deleteHistoryRecord(target.id);
      setDeleteTarget(null);
      if (expandedId === target.id) setExpandedId(null);
      setDetails((prev) => {
        const next = { ...prev };
        delete next[target.id];
        return next;
      });
      toast.success("Record deleted", `Removed ${target.id} and its audio file.`);
      if (data && data.items.length === 1 && offset > 0) {
        setOffset(Math.max(0, offset - PAGE_SIZE));
      } else {
        await loadHistory(true);
      }
    } catch (err) {
      toast.error("Could not delete record", errorMessage(err));
    } finally {
      setDeleting(false);
    }
  };

  const confirmClear = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      const result = await api.clearHistory();
      setClearOpen(false);
      setExpandedId(null);
      setDetails({});
      setDetailErrors({});
      toast.success(
        "History cleared",
        result.removed > 0
          ? `Removed ${result.removed} record${result.removed === 1 ? "" : "s"} and their audio files.`
          : "There were no records to remove.",
      );
      if (offset === 0) {
        await loadHistory(true);
      } else {
        setOffset(0);
      }
    } catch (err) {
      toast.error("Could not clear history", errorMessage(err));
    } finally {
      setClearing(false);
    }
  };

  const copyText = async (value: string) => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(value);
      toast.success("Text copied", "The prompt text is on your clipboard.");
    } catch {
      toast.error("Could not copy text", "Your browser blocked clipboard access.");
    }
  };

  const reuseRecord = (record: HistoryRecord, fullText?: string) => {
    const mode: GenerationMode =
      record.mode === "stream" || record.mode === "auto_play" || record.mode === "generate_only"
        ? record.mode
        : "generate_only";
    navigate("/studio", {
      state: {
        text: fullText || record.text_preview || "",
        voiceId: record.voice_id,
        mode,
      },
    });
  };

  const activeFilters = Boolean(modeFilter || statusFilter);
  const total = data?.total ?? 0;
  const items = data?.items ?? [];
  const rangeStart = total === 0 ? 0 : offset + 1;
  const rangeEnd = Math.min(offset + PAGE_SIZE, total);

  const statCards = (
    <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
      <StatCard
        label="Total renders"
        value={stats ? stats.records.toLocaleString() : "…"}
        hint={
          stats
            ? `${stats.completed} completed · ${stats.cancelled} cancelled · ${stats.failed} failed`
            : "Loading summary"
        }
        icon={HistoryIcon}
        tone="violet"
      />
      <StatCard
        label="Saved speech"
        value={stats ? formatDuration(stats.total_audio_seconds) : "…"}
        hint={
          stats
            ? `${stats.files} audio file${stats.files === 1 ? "" : "s"} on disk`
            : "Loading summary"
        }
        icon={Clock}
        tone="cyan"
      />
      <StatCard
        label="Output size"
        value={stats ? formatBytes(stats.total_size_bytes) : "…"}
        hint={stats?.top_voice ? `Most used voice: ${stats.top_voice}` : "No voice usage yet"}
        icon={Database}
        tone="emerald"
      />
      <StatCard
        label="Generation time"
        value={stats ? formatDuration(stats.total_generation_seconds) : "…"}
        hint={
          stats
            ? `Stream ${stats.by_mode.stream ?? 0} · Auto play ${stats.by_mode.auto_play ?? 0} · Generate only ${stats.by_mode.generate_only ?? 0}`
            : "Loading summary"
        }
        icon={Gauge}
        tone="amber"
      />
    </div>
  );

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Render archive"
        title="History"
        description="Every generation is stored locally with its prompt, voice, parameters, real metrics and audio file. Play, download, reuse or clean up past renders."
        actions={
          <>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void loadHistory(false)}
              disabled={loading}
              loading={loading && Boolean(data)}
            >
              <RefreshCw />
              Refresh
            </Button>
            <Button
              variant="destructive-outline"
              size="sm"
              onClick={() => setClearOpen(true)}
              disabled={!data || data.total === 0}
            >
              <Trash2 />
              Clear history
            </Button>
          </>
        }
      />

      {statCards}

      <section className="panel overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-white/[0.06] p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={modeFilter}
              onChange={(event) => handleModeFilter(event.target.value)}
              aria-label="Filter by generation mode"
              className="w-[170px]"
            >
              <option value="">All modes</option>
              <option value="stream">Real-time stream</option>
              <option value="auto_play">Generate &amp; auto play</option>
              <option value="generate_only">Generate only</option>
            </Select>
            <Select
              value={statusFilter}
              onChange={(event) => handleStatusFilter(event.target.value)}
              aria-label="Filter by status"
              className="w-[150px]"
            >
              <option value="">All statuses</option>
              <option value="completed">Completed</option>
              <option value="cancelled">Cancelled</option>
              <option value="failed">Failed</option>
              <option value="running">Running</option>
              <option value="interrupted">Interrupted</option>
            </Select>
            {activeFilters ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setModeFilter("");
                  setStatusFilter("");
                  resetPagingAndExpand();
                }}
              >
                Clear filters
              </Button>
            ) : null}
          </div>
          <p className="text-[11.5px] text-zinc-500">
            {data
              ? total === 0
                ? "No records"
                : `Showing ${rangeStart}–${rangeEnd} of ${total} record${total === 1 ? "" : "s"}`
              : "Loading…"}
          </p>
        </div>

        {loading && !data ? (
          <div className="space-y-3 p-4">
            {[0, 1, 2, 3].map((index) => (
              <div key={index} className="h-[74px] animate-pulse rounded-xl bg-white/[0.035]" />
            ))}
          </div>
        ) : error && !data ? (
          <div className="flex flex-col items-center justify-center gap-3 px-6 py-14 text-center">
            <div className="flex size-11 items-center justify-center rounded-xl border border-rose-400/25 bg-rose-500/10 text-rose-300">
              <AlertCircle className="size-5" />
            </div>
            <div>
              <p className="text-sm font-semibold text-zinc-200">Could not load history</p>
              <p className="mt-1 text-[12.5px] text-muted-foreground">{error}</p>
            </div>
            <Button size="sm" onClick={() => void loadHistory(false)}>
              <RefreshCw />
              Try again
            </Button>
          </div>
        ) : items.length === 0 ? (
          <div className="p-5">
            <EmptyState
              className="border-0 bg-transparent"
              icon={<HistoryIcon />}
              title={activeFilters ? "No records match these filters" : "No generations yet"}
              description={
                activeFilters
                  ? "Try a different mode or status filter to see more of your render archive."
                  : "Generations you create in the TTS Studio are saved here automatically with their audio files and metrics."
              }
              action={
                activeFilters ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setModeFilter("");
                      setStatusFilter("");
                      resetPagingAndExpand();
                    }}
                  >
                    Clear filters
                  </Button>
                ) : (
                  <Button size="sm" onClick={() => navigate("/studio")}>
                    <AudioLines />
                    Open TTS Studio
                  </Button>
                )
              }
            />
          </div>
        ) : (
          <div className="divide-y divide-white/[0.055]">
            {items.map((record) => {
              const expanded = expandedId === record.id;
              const detail = details[record.id];
              const merged: HistoryRecord = detail ? { ...detail, ...record } : record;
              const detailError = detailErrors[record.id];
              const ModeIcon = MODE_ICON[record.mode] ?? AudioLines;
              const StatusIcon = STATUS_ICON[record.status];
              const isLoadingDetail = detailLoading === record.id && !detail;
              return (
                <div key={record.id} className={cn(expanded && "bg-white/[0.018]")}>
                  <button
                    type="button"
                    onClick={() => setExpandedId(expanded ? null : record.id)}
                    aria-expanded={expanded}
                    className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition-colors hover:bg-white/[0.03] sm:px-5"
                  >
                    <div
                      className={cn(
                        "flex size-9 shrink-0 items-center justify-center rounded-xl border",
                        record.status === "completed"
                          ? "border-white/[0.08] bg-white/[0.04] text-violet-300"
                          : record.status === "failed"
                            ? "border-rose-400/20 bg-rose-500/10 text-rose-300"
                            : record.status === "cancelled"
                              ? "border-amber-400/20 bg-amber-400/[0.08] text-amber-300"
                              : "border-white/[0.08] bg-white/[0.04] text-zinc-400",
                      )}
                    >
                      <ModeIcon className="size-4" />
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="min-w-0 truncate text-[13px] font-medium text-zinc-100">
                          {record.text_preview || "Untitled generation"}
                        </p>
                        {record.partial ? <Badge variant="warning">Partial</Badge> : null}
                        {record.status === "interrupted" ? (
                          <Badge variant="secondary">Interrupted</Badge>
                        ) : null}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-zinc-500">
                        <span className="inline-flex items-center gap-1">
                          <StatusIcon className="size-3" />
                          {record.voice_name || "Voice"}
                        </span>
                        <span className="text-zinc-700">·</span>
                        <span>{modeLabel(record.mode)}</span>
                        <span className="text-zinc-700">·</span>
                        <span>{record.chars} chars</span>
                        <span className="text-zinc-700">·</span>
                        <SimpleTooltip content={formatDateTime(record.created_at)}>
                          <span>{formatRelative(record.created_at)}</span>
                        </SimpleTooltip>
                      </div>
                    </div>

                    <div className="hidden shrink-0 items-center gap-4 text-right md:flex">
                      <div>
                        <p className="font-mono text-[11.5px] text-zinc-200">
                          {formatSeconds(record.duration_seconds, 2)}
                        </p>
                        <p className="text-[10px] text-zinc-600">audio</p>
                      </div>
                      <div className="w-[68px]">
                        <p className="font-mono text-[11.5px] text-zinc-300">
                          {record.realtime_factor !== null && record.realtime_factor !== undefined
                            ? `${record.realtime_factor.toFixed(2)}×`
                            : "—"}
                        </p>
                        <p className="text-[10px] text-zinc-600">RTF</p>
                      </div>
                    </div>

                    <StateBadge status={record.status} />
                    <ChevronDown
                      className={cn(
                        "size-4 shrink-0 text-zinc-500 transition-transform duration-200",
                        expanded && "rotate-180 text-zinc-300",
                      )}
                    />
                  </button>

                  {expanded ? (
                    <div className="space-y-4 px-4 pb-5 pt-1 sm:px-5 animate-fade-in">
                      {isLoadingDetail ? (
                        <div className="space-y-3">
                          <div className="h-20 animate-pulse rounded-xl bg-white/[0.035]" />
                          <div className="h-24 animate-pulse rounded-xl bg-white/[0.035]" />
                        </div>
                      ) : (
                        <>
                          <div className="rounded-xl border border-white/[0.06] bg-black/20 p-3.5">
                            <div className="mb-2 flex items-center justify-between gap-2">
                              <p className="text-[11px] font-semibold uppercase tracking-[0.13em] text-zinc-500">
                                Prompt
                              </p>
                              <div className="flex items-center gap-1.5">
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  onClick={() => void copyText(merged.text || merged.text_preview || "")}
                                >
                                  <Copy />
                                  Copy
                                </Button>
                              </div>
                            </div>
                            <p className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-[13px] leading-relaxed text-zinc-200">
                              {merged.text || merged.text_preview || "No text recorded."}
                            </p>
                            {detailError ? (
                              <p className="mt-2 flex items-start gap-1.5 text-[11px] text-amber-300/90">
                                <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
                                Could not load full record details: {detailError}
                              </p>
                            ) : null}
                          </div>

                          {merged.error ? (
                            <div className="flex items-start gap-2 rounded-lg border border-rose-400/20 bg-rose-500/[0.07] px-3 py-2.5 text-[12.5px] text-rose-200">
                              <AlertCircle className="mt-0.5 size-4 shrink-0 text-rose-300" />
                              <span>{merged.error}</span>
                            </div>
                          ) : null}

                          {merged.has_audio ? (
                            <AudioPlayer
                              key={record.id}
                              src={historyAudioUrl(record.id)}
                              downloadUrl={historyAudioUrl(record.id, true)}
                              recordId={record.id}
                            />
                          ) : (
                            <div className="rounded-xl border border-dashed border-white/[0.1] bg-black/10 px-4 py-5 text-center text-[12.5px] leading-relaxed text-muted-foreground">
                              {record.status === "cancelled"
                                ? "No audio file was kept for this cancelled generation. Keeping partial streams can be enabled in Settings."
                                : record.status === "failed"
                                  ? "This generation failed before producing a saved audio file."
                                  : record.status === "running"
                                    ? "Audio will become available here when generation finishes."
                                    : "No saved audio file is associated with this record."}
                            </div>
                          )}

                          <div className="grid grid-cols-2 gap-x-6 gap-y-2 rounded-xl border border-white/[0.06] bg-black/10 p-3.5 text-[12px] sm:grid-cols-3">
                            <div>
                              <p className="text-[10px] uppercase tracking-wider text-zinc-500">Created</p>
                              <p className="mt-0.5 text-zinc-200">{formatDateTime(merged.created_at)}</p>
                            </div>
                            <div>
                              <p className="text-[10px] uppercase tracking-wider text-zinc-500">Voice</p>
                              <p className="mt-0.5 truncate text-zinc-200">
                                {merged.voice_name ?? "—"}
                              </p>
                            </div>
                            <div>
                              <p className="text-[10px] uppercase tracking-wider text-zinc-500">Mode</p>
                              <p className="mt-0.5 text-zinc-200">{modeLabel(merged.mode)}</p>
                            </div>
                            <div>
                              <p className="text-[10px] uppercase tracking-wider text-zinc-500">Audio duration</p>
                              <p className="mt-0.5 font-mono text-zinc-200">
                                {formatSeconds(merged.duration_seconds, 3)}
                              </p>
                            </div>
                            <div>
                              <p className="text-[10px] uppercase tracking-wider text-zinc-500">Generation time</p>
                              <p className="mt-0.5 font-mono text-zinc-200">
                                {formatSeconds(merged.generation_seconds, 3)}
                              </p>
                            </div>
                            <div>
                              <p className="text-[10px] uppercase tracking-wider text-zinc-500">First audio (TTFA)</p>
                              <p className="mt-0.5 font-mono text-zinc-200">
                                {merged.ttfa_seconds !== null && merged.ttfa_seconds !== undefined
                                  ? formatSeconds(merged.ttfa_seconds, 3)
                                  : "—"}
                              </p>
                            </div>
                            <div>
                              <p className="text-[10px] uppercase tracking-wider text-zinc-500">Realtime factor</p>
                              <p className="mt-0.5 font-mono text-zinc-200">
                                {merged.realtime_factor !== null && merged.realtime_factor !== undefined
                                  ? `${merged.realtime_factor.toFixed(2)}×`
                                  : "—"}
                              </p>
                            </div>
                            <div>
                              <p className="text-[10px] uppercase tracking-wider text-zinc-500">Output file</p>
                              <p className="mt-0.5 truncate font-mono text-zinc-200">
                                {merged.file ?? "—"}
                              </p>
                            </div>
                            <div>
                              <p className="text-[10px] uppercase tracking-wider text-zinc-500">Format · size</p>
                              <p className="mt-0.5 font-mono text-zinc-200">
                                {merged.format
                                  ? `${merged.format.toUpperCase()}${merged.sample_rate ? ` · ${merged.sample_rate / 1000} kHz` : ""}${merged.channels ? ` · ${merged.channels === 1 ? "mono" : "stereo"}` : ""}`
                                  : "—"}
                                {merged.size_bytes ? ` · ${formatBytes(merged.size_bytes)}` : ""}
                              </p>
                            </div>
                          </div>

                          <HistorySettingsChips settings={merged.settings} />

                          <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-3.5">
                            {merged.has_audio ? (
                              <a
                                href={historyAudioUrl(record.id, true)}
                                download
                                className={cn(buttonVariants({ variant: "secondary", size: "sm" }))}
                              >
                                <Download />
                                Download audio
                              </a>
                            ) : null}
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => reuseRecord(merged, merged.text)}
                            >
                              <Repeat />
                              Reuse in Studio
                            </Button>
                            <span className="flex-1" />
                            {record.status === "running" ? (
                              <SimpleTooltip content="Wait for this generation to finish before deleting">
                                <span>
                                  <Button variant="destructive-outline" size="sm" disabled>
                                    <Trash2 />
                                    Delete
                                  </Button>
                                </span>
                              </SimpleTooltip>
                            ) : (
                              <Button
                                variant="destructive-outline"
                                size="sm"
                                onClick={() => setDeleteTarget(record)}
                              >
                                <Trash2 />
                                Delete
                              </Button>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}

        {data && total > PAGE_SIZE ? (
          <div className="flex items-center justify-between gap-3 border-t border-white/[0.06] px-4 py-3 sm:px-5">
            <p className="text-[11.5px] text-zinc-500">
              Page {Math.floor(offset / PAGE_SIZE) + 1} of {Math.max(1, Math.ceil(total / PAGE_SIZE))}
            </p>
            <div className="flex items-center gap-1.5">
              <Button
                variant="secondary"
                size="sm"
                disabled={offset === 0 || loading}
                onClick={() => {
                  setExpandedId(null);
                  setOffset(Math.max(0, offset - PAGE_SIZE));
                }}
              >
                <ChevronLeft />
                Previous
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={offset + PAGE_SIZE >= total || loading}
                onClick={() => {
                  setExpandedId(null);
                  setOffset(offset + PAGE_SIZE);
                }}
              >
                Next
                <ChevronRight />
              </Button>
            </div>
          </div>
        ) : null}
      </section>

      <div className="flex items-center gap-2 text-[11px] text-zinc-600">
        <Database className="size-3.5" />
        History is persisted locally in the project folder and capped by the history limit in Settings.
      </div>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null);
        }}
        title="Delete this history record?"
        description={
          <>
            This removes the record, its prompt text and the audio file{" "}
            <span className="font-mono text-zinc-300">{deleteTarget?.file ?? "on disk"}</span> for{" "}
            <span className="font-mono text-zinc-300">{deleteTarget?.id}</span>. This cannot be undone.
          </>
        }
        confirmLabel={deleting ? "Deleting…" : "Delete record"}
        loading={deleting}
        onConfirm={confirmDelete}
      />

      <ConfirmDialog
        open={clearOpen}
        onOpenChange={(open) => {
          if (!clearing) setClearOpen(open);
        }}
        title="Clear all history?"
        description={
          <>
            Every history record, waveform cache and saved audio file will be permanently deleted.
            Voice profiles, settings and the downloaded model are not affected. Active generations may
            finish without a saved history entry if cleared while running.
          </>
        }
        confirmLabel={clearing ? "Clearing…" : "Clear everything"}
        loading={clearing}
        onConfirm={confirmClear}
      />
    </div>
  );
}
