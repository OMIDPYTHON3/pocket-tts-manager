import * as React from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  AudioLines,
  Check,
  Cpu,
  FileAudio,
  Gauge,
  Info,
  Layers,
  Loader2,
  Mic2,
  Play,
  Radio,
  RotateCw,
  Save,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Undo2,
  Volume2,
  Zap,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { ConfirmDialog } from "@/components/States";
import { ParameterControl, SupportBadge } from "@/components/ParameterControl";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/misc";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { SimpleTooltip } from "@/components/ui/tooltip";
import { useAppState } from "@/context/AppState";
import { useToast } from "@/context/Toast";
import { errorMessage } from "@/lib/api";
import { modeLabel } from "@/lib/format";
import { cn } from "@/lib/utils";
import type {
  AudioSettings,
  GenerationMode,
  SettingsPatch,
  SettingsValues,
} from "@/types";

function cloneSettings<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function changedFields(
  draftSection: Record<string, unknown>,
  serverSection: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(draftSection)) {
    const value = draftSection[key];
    if (value !== serverSection[key] && value !== null) {
      result[key] = value;
    }
  }
  return result;
}

const MODE_OPTIONS: {
  value: GenerationMode;
  title: string;
  description: string;
  icon: LucideIcon;
}[] = [
  {
    value: "stream",
    title: "Real-time stream",
    description: "WebSocket PCM chunks play as they arrive.",
    icon: Radio,
  },
  {
    value: "auto_play",
    title: "Generate & auto play",
    description: "Save the file, then start playback automatically.",
    icon: Play,
  },
  {
    value: "generate_only",
    title: "Generate only",
    description: "Save the finished file without playing it.",
    icon: FileAudio,
  },
];

function SectionCard({
  icon: Icon,
  title,
  description,
  onRestoreDefaults,
  defaultsDisabled,
  children,
  className,
}: {
  icon: LucideIcon;
  title: string;
  description: React.ReactNode;
  onRestoreDefaults?: () => void;
  defaultsDisabled?: boolean;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("panel-strong overflow-hidden", className)}>
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/[0.06] px-5 py-4">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.035] text-violet-300">
            <Icon className="size-4" />
          </div>
          <div className="min-w-0">
            <h2 className="text-[13.5px] font-semibold text-zinc-100">{title}</h2>
            <p className="mt-0.5 max-w-xl text-[11.5px] leading-relaxed text-muted-foreground">
              {description}
            </p>
          </div>
        </div>
        {onRestoreDefaults ? (
          <SimpleTooltip content="Load this section's defaults into the draft (Save to apply)">
            <span>
              <Button
                variant="ghost"
                size="xs"
                disabled={defaultsDisabled}
                onClick={onRestoreDefaults}
              >
                <Undo2 />
                Defaults
              </Button>
            </span>
          </SimpleTooltip>
        ) : null}
      </div>
      <div className="space-y-4 p-5">{children}</div>
    </section>
  );
}

export default function Settings() {
  const toast = useToast();
  const {
    settings,
    voices,
    engine,
    saveSettings,
    resetSettings,
    refreshSettings,
    refreshEngine,
    reloadModel,
  } = useAppState();

  const [draft, setDraft] = React.useState<SettingsValues | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [resetting, setResetting] = React.useState(false);
  const [reloading, setReloading] = React.useState(false);
  const [resetOpen, setResetOpen] = React.useState(false);
  const initialisedRef = React.useRef(false);

  // Initialise the editable draft from the first settings payload. Later
  // server updates (after our own save/reset) are applied explicitly.
  React.useEffect(() => {
    if (!settings || initialisedRef.current) return;
    initialisedRef.current = true;
    setDraft(cloneSettings(settings.settings));
  }, [settings]);

  const patchSection = React.useCallback(
    <K extends keyof SettingsValues>(section: K, patch: Partial<SettingsValues[K]>) => {
      setDraft((prev) => {
        if (!prev) return prev;
        return { ...prev, [section]: { ...prev[section], ...patch } } as SettingsValues;
      });
    },
    [],
  );

  const server = settings?.settings ?? null;

  const patch = React.useMemo<SettingsPatch>(() => {
    if (!draft || !server) return {};
    const result: SettingsPatch = {};
    const audio = changedFields(
      draft.audio as unknown as Record<string, unknown>,
      server.audio as unknown as Record<string, unknown>,
    );
    if (Object.keys(audio).length > 0) result.audio = audio as Partial<AudioSettings>;
    const generation = changedFields(
      draft.generation as unknown as Record<string, unknown>,
      server.generation as unknown as Record<string, unknown>,
    );
    if (Object.keys(generation).length > 0) {
      result.generation = generation as SettingsPatch["generation"];
    }
    const performance = changedFields(
      draft.performance as unknown as Record<string, unknown>,
      server.performance as unknown as Record<string, unknown>,
    );
    if (Object.keys(performance).length > 0) {
      result.performance = performance as SettingsPatch["performance"];
    }
    const app = changedFields(
      draft.app as unknown as Record<string, unknown>,
      server.app as unknown as Record<string, unknown>,
    );
    if (Object.keys(app).length > 0) result.app = app as SettingsPatch["app"];
    return result;
  }, [draft, server]);

  const changedCount = React.useMemo(() => {
    let count = 0;
    for (const section of Object.values(patch)) {
      count += Object.keys(section ?? {}).length;
    }
    return count;
  }, [patch]);

  const hasChanges = changedCount > 0;
  const engineReloadRequired = Boolean(engine?.loaded && engine.threads.reload_required);

  const handleDiscard = () => {
    if (!settings || saving) return;
    setDraft(cloneSettings(settings.settings));
    toast.info("Changes discarded", "The draft matches the saved settings again.");
  };

  const handleSave = async () => {
    if (!hasChanges || saving || !settings) return;
    const touchedThreads = patch.performance?.threads !== undefined;
    const touchedNative = Boolean(
      patch.audio &&
        ["temperature", "lsd_steps", "sentence_pause_ms", "max_text_tokens"].some(
          (key) => key in (patch.audio ?? {}),
        ),
    );
    setSaving(true);
    try {
      const saved = await saveSettings(patch);
      setDraft(cloneSettings(saved.settings));
      toast.success(
        "Settings saved",
        touchedThreads
          ? engine?.loaded
            ? "Thread count changed — reload the engine to apply it."
            : "Thread count will be used the next time the model loads."
          : touchedNative && engine?.loaded
            ? "Native inference settings synced to the loaded engine."
            : "New generations will use the updated settings.",
      );
      void refreshEngine();
      void refreshSettings();
    } catch (err) {
      toast.error("Could not save settings", errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleResetAll = async () => {
    if (resetting) return;
    setResetting(true);
    try {
      const next = await resetSettings("all");
      setDraft(cloneSettings(next.settings));
      initialisedRef.current = true;
      setResetOpen(false);
      toast.success(
        "Settings reset",
        "Every section is back to its default values. The default voice was validated automatically.",
      );
      void refreshEngine();
      void refreshSettings();
    } catch (err) {
      toast.error("Could not reset settings", errorMessage(err));
    } finally {
      setResetting(false);
    }
  };

  const handleReloadEngine = async () => {
    if (reloading) return;
    setReloading(true);
    try {
      await reloadModel();
      toast.success("Engine reloaded", "The model is running with the saved thread count.");
      void refreshSettings();
    } catch (err) {
      toast.error("Could not reload engine", errorMessage(err));
    } finally {
      setReloading(false);
    }
  };

  const restoreSection = (section: keyof SettingsValues) => {
    if (!settings || !draft) return;
    const defaults = settings.defaults;
    if (section === "generation") {
      // A valid voice is always required; keep the current selection and only
      // restore the default generation mode.
      patchSection("generation", { mode: defaults.generation.mode });
    } else if (section === "audio") {
      setDraft({ ...draft, audio: cloneSettings(defaults.audio) });
    } else if (section === "performance") {
      setDraft({ ...draft, performance: cloneSettings(defaults.performance) });
    } else if (section === "app") {
      setDraft({ ...draft, app: cloneSettings(defaults.app) });
    }
    toast.info("Defaults loaded", "Review the draft and save to apply.");
  };

  const audioAtDefaults = React.useMemo(() => {
    if (!draft || !settings) return true;
    return (
      JSON.stringify(draft.audio) === JSON.stringify(settings.defaults.audio)
    );
  }, [draft, settings]);

  const performanceAtDefaults = React.useMemo(() => {
    if (!draft || !settings) return true;
    return (
      JSON.stringify(draft.performance) === JSON.stringify(settings.defaults.performance)
    );
  }, [draft, settings]);

  const appAtDefaults = React.useMemo(() => {
    if (!draft || !settings) return true;
    return JSON.stringify(draft.app) === JSON.stringify(settings.defaults.app);
  }, [draft, settings]);

  const generationModeAtDefault = Boolean(
    draft && settings && draft.generation.mode === settings.defaults.generation.mode,
  );

  if (!settings || !draft) {
    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Preferences"
          title="Settings"
          description="Control synthesis rendering, native inference, streaming playback, output encoding, generation defaults and application behaviour."
        />
        <div className="panel h-20 animate-pulse" />
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
          {[0, 1, 2, 3].map((index) => (
            <div key={index} className="panel h-[260px] animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  const info = settings.parameter_info;
  const options = settings.options;
  const nativeKeys: (keyof AudioSettings)[] = [
    "temperature",
    "lsd_steps",
    "sentence_pause_ms",
    "max_text_tokens",
  ];
  const numericFormatKeys: (keyof AudioSettings)[] = ["sample_rate", "channels"];
  const voiceOptions = voices;
  const currentVoiceId = draft.generation.voice_id ?? "";
  const voiceMissing = currentVoiceId !== "" && !voices.some((voice) => voice.id === currentVoiceId);
  const sampleRateLabels: Record<string, string> = {};
  for (const choice of info.sample_rate?.choices ?? options.sample_rates) {
    const value = Number(choice);
    sampleRateLabels[String(choice)] = `${(value / 1000).toFixed(value % 1000 === 0 ? 0 : 1)} kHz`;
  }

  const handleAudioParam = (key: keyof AudioSettings, value: number | string) => {
    let next: number | string = value;
    if (key === "output_format" || key === "quality") {
      next = String(value);
    } else if (numericFormatKeys.includes(key) || key === "lsd_steps" || key === "sentence_pause_ms" || key === "max_text_tokens" || key === "stream_buffer_ms") {
      next = Math.round(Number(value));
    } else {
      next = Number(value);
    }
    patchSection("audio", { [key]: next } as Partial<AudioSettings>);
  };

  const renderAudioControl = (
    key: keyof AudioSettings,
    opts: {
      segmented?: boolean;
      labels?: Record<string, string>;
      valueAsString?: boolean;
      className?: string;
    } = {},
  ) => {
    const meta = info[key];
    if (!meta) return null;
    const rawValue = draft.audio[key];
    const value = opts.valueAsString ? String(rawValue) : rawValue;
    return (
      <ParameterControl
        key={key}
        info={meta}
        value={value}
        className={opts.className}
        choiceStyle={opts.segmented ? "segmented" : "select"}
        choiceLabels={opts.labels}
        onChange={(next) => handleAudioParam(key, next)}
      />
    );
  };

  return (
    <div className={cn("space-y-6", hasChanges && "pb-20")}>
      <PageHeader
        eyebrow="Preferences"
        title="Settings"
        description="Control synthesis rendering, native inference, streaming playback, output encoding, generation defaults and application behaviour. Everything is stored locally."
        actions={
          <>
            <Button
              variant="ghost"
              size="sm"
              disabled={!hasChanges || saving}
              onClick={handleDiscard}
            >
              <Undo2 />
              Discard
            </Button>
            <Button
              size="sm"
              loading={saving}
              disabled={!hasChanges || saving}
              onClick={() => void handleSave()}
            >
              <Save />
              {saving ? "Saving…" : hasChanges ? `Save ${changedCount} change${changedCount === 1 ? "" : "s"}` : "Saved"}
            </Button>
          </>
        }
      />

      {/* Overview / legend */}
      <section className="panel p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="flex items-start gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-white/[0.08] bg-white/[0.035] text-violet-300">
              <Settings2 className="size-4" />
            </div>
            <div>
              <h2 className="text-[13.5px] font-semibold text-zinc-100">How each setting is applied</h2>
              <p className="mt-1 max-w-2xl text-[12px] leading-relaxed text-muted-foreground">
                Changes are saved together when you press Save. Native inference parameters are
                pushed to a loaded engine immediately; post-processing shapes the saved file; the
                streaming buffer only affects browser playback.
              </p>
            </div>
          </div>
          <div
            className={cn(
              "flex shrink-0 items-center gap-2 self-start rounded-lg border px-3 py-2 text-[11.5px]",
              hasChanges
                ? "border-amber-400/25 bg-amber-400/[0.07] text-amber-200"
                : "border-emerald-400/20 bg-emerald-400/[0.05] text-emerald-200",
            )}
          >
            {hasChanges ? (
              <>
                <AlertTriangle className="size-3.5 text-amber-300" />
                {changedCount} unsaved change{changedCount === 1 ? "" : "s"}
              </>
            ) : (
              <>
                <Check className="size-3.5 text-emerald-300" />
                All changes saved
              </>
            )}
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 border-t border-white/[0.06] pt-4 md:grid-cols-3">
          <div className="rounded-lg border border-white/[0.06] bg-black/15 p-3">
            <SupportBadge support="native" />
            <p className="mt-2 text-[11.5px] leading-relaxed text-muted-foreground">
              Handled inside the model run. Saving syncs these values to the loaded engine and they
              apply to the next generation.
            </p>
          </div>
          <div className="rounded-lg border border-white/[0.06] bg-black/15 p-3">
            <SupportBadge support="post_process" />
            <p className="mt-2 text-[11.5px] leading-relaxed text-muted-foreground">
              Applied after synthesis. Speech speed and pitch shape the audio itself; format,
              sample rate, channels and quality encode the saved file.
            </p>
          </div>
          <div className="rounded-lg border border-white/[0.06] bg-black/15 p-3">
            <SupportBadge support="player" />
            <p className="mt-2 text-[11.5px] leading-relaxed text-muted-foreground">
              Browser playback only. The streaming buffer does not change the generated audio or
              the saved file.
            </p>
          </div>
        </div>
      </section>

      {engineReloadRequired ? (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-400/25 bg-amber-400/[0.07] px-4 py-3.5 text-[12.5px] text-amber-100 animate-fade-up">
          <div className="flex items-start gap-2.5">
            <RotateCw className="mt-0.5 size-4 shrink-0 text-amber-300" />
            <div>
              <p className="font-semibold text-amber-100">Reload required for CPU threads</p>
              <p className="mt-0.5 text-amber-200/75">
                The loaded engine is using {engine?.threads.active ?? "—"} thread
                {engine?.threads.active === 1 ? "" : "s"}, but settings specify{" "}
                {engine?.threads.configured ?? "—"}. Reload the model to apply the new thread count.
                {hasChanges ? " Unsaved draft changes are kept." : ""}
              </p>
            </div>
          </div>
          <Button
            variant="secondary"
            size="sm"
            loading={reloading}
            disabled={reloading || Boolean(engine?.active_generation)}
            onClick={() => void handleReloadEngine()}
          >
            <RotateCw />
            {reloading ? "Reloading…" : "Reload engine"}
          </Button>
        </section>
      ) : null}

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        {/* Rendering */}
        <SectionCard
          icon={SlidersHorizontal}
          title="Speech rendering"
          description="Sonic time-stretch and pitch-shift baked into the generated speech. These are independent from the audio player's playback speed."
          onRestoreDefaults={() => restoreSection("audio")}
          defaultsDisabled={audioAtDefaults}
        >
          {renderAudioControl("speed")}
          {renderAudioControl("pitch")}
          <div className="rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
            <Info className="mr-1.5 inline size-3.5 -translate-y-px text-zinc-500" />
            Post-processing runs after synthesis and before the audio is saved. The model always
            renders at its native pace; 1.00 leaves speech unchanged.
          </div>
        </SectionCard>

        {/* Native inference */}
        <SectionCard
          icon={Sparkles}
          title="Native inference"
          description="Parameters passed directly to the Pocket TTS model during generation. Saving updates a loaded engine without a reload."
          onRestoreDefaults={() => restoreSection("audio")}
          defaultsDisabled={audioAtDefaults}
        >
          {nativeKeys.map((key) => renderAudioControl(key))}
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
            <Zap className="size-3.5 shrink-0 text-violet-300" />
            {engine?.loaded ? (
              <span>
                Engine is loaded — saved values are sent to the running model immediately.
              </span>
            ) : (
              <span>Engine is not loaded — saved values apply when the model next loads.</span>
            )}
          </div>
        </SectionCard>

        {/* Streaming */}
        <SectionCard
          icon={Volume2}
          title="Streaming playback"
          description="Controls the browser's live audio player during WebSocket streaming. This is a player-side pre-buffer, not a model parameter."
          onRestoreDefaults={() => restoreSection("audio")}
          defaultsDisabled={audioAtDefaults}
        >
          {info.stream_buffer_ms
            ? renderAudioControl("stream_buffer_ms", {})
            : null}
          <div className="rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
            Higher values reduce the chance of underruns on slow devices, at the cost of waiting
            longer before the first sound. Streaming audio is always 24 kHz mono float32 PCM; the
            output format below applies to saved files only.
          </div>
        </SectionCard>

        {/* Output encoding */}
        <SectionCard
          icon={FileAudio}
          title="Output file"
          description="Format, sample rate, channel layout and quality for saved audio files. Streaming playback always uses raw 24 kHz mono PCM."
          onRestoreDefaults={() => restoreSection("audio")}
          defaultsDisabled={audioAtDefaults}
        >
          {renderAudioControl("output_format", {
            segmented: true,
            labels: { wav: "WAV", flac: "FLAC", mp3: "MP3", ogg: "OGG" },
          })}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {renderAudioControl("sample_rate", {
              valueAsString: true,
              labels: sampleRateLabels,
            })}
            {renderAudioControl("channels", {
              valueAsString: true,
              labels: { "1": "Mono", "2": "Stereo" },
            })}
          </div>
          {renderAudioControl("quality", {
            segmented: true,
            labels: { standard: "Standard", high: "High", maximum: "Maximum" },
          })}
          <div className="rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
            <Layers className="mr-1.5 inline size-3.5 -translate-y-px text-zinc-500" />
            24 kHz mono WAV with Standard quality is written without FFmpeg re-encoding. Other
            combinations are converted with FFmpeg.
          </div>
        </SectionCard>

        {/* Generation defaults */}
        <SectionCard
          icon={AudioLines}
          title="Generation defaults"
          description="Default delivery mode and voice used by new TTS Studio sessions and API calls that omit a voice."
          onRestoreDefaults={() => restoreSection("generation")}
          defaultsDisabled={generationModeAtDefault}
        >
          <div>
            <p className="mb-2 text-[12.5px] font-medium text-zinc-300">Default mode</p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {MODE_OPTIONS.map((option) => {
                const Icon = option.icon;
                const active = draft.generation.mode === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      patchSection("generation", { mode: option.value as GenerationMode })
                    }
                    className={cn(
                      "rounded-xl border p-3 text-left transition-all",
                      active
                        ? "border-primary/50 bg-primary/[0.11] shadow-[0_0_0_1px_rgba(139,92,246,0.12)]"
                        : "border-white/[0.075] bg-white/[0.02] hover:border-white/[0.15] hover:bg-white/[0.04]",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <Icon
                        className={cn(
                          "size-4",
                          active ? "text-violet-200" : "text-zinc-400",
                        )}
                      />
                      <span
                        className={cn(
                          "flex size-4 items-center justify-center rounded-full border",
                          active
                            ? "border-primary bg-primary text-white"
                            : "border-white/[0.16]",
                        )}
                        aria-hidden="true"
                      >
                        {active ? <Check className="size-2.5" /> : null}
                      </span>
                    </div>
                    <p
                      className={cn(
                        "mt-2 text-[12px] font-semibold",
                        active ? "text-white" : "text-zinc-200",
                      )}
                    >
                      {option.title}
                    </p>
                    <p className="mt-0.5 text-[10.5px] leading-relaxed text-muted-foreground">
                      {option.description}
                    </p>
                  </button>
                );
              })}
            </div>
            <p className="mt-2 text-[11px] text-zinc-500">
              Current saved mode: <span className="text-zinc-300">{modeLabel(server?.generation.mode ?? "")}</span>.
              Mode changes made in the Studio are also saved here.
            </p>
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <label
                htmlFor="default-voice"
                className="text-[12.5px] font-medium text-zinc-300"
              >
                Default voice
              </label>
              <Link
                to="/voices"
                className="inline-flex items-center gap-1 text-[11px] font-medium text-violet-300 hover:text-violet-200"
              >
                <Mic2 className="size-3" />
                Manage voices
              </Link>
            </div>
            {voiceOptions.length === 0 ? (
              <div className="rounded-lg border border-dashed border-white/[0.1] px-3 py-3 text-[12px] text-muted-foreground">
                No voice profiles available. Upload a recording in the Voice Library before
                generating speech.
              </div>
            ) : (
              <Select
                id="default-voice"
                value={currentVoiceId}
                onChange={(event) =>
                  patchSection("generation", { voice_id: event.target.value })
                }
                wrapperClassName="w-full"
              >
                {voiceMissing ? (
                  <option value={currentVoiceId}>{currentVoiceId} (current selection)</option>
                ) : null}
                {voiceOptions.map((voice) => (
                  <option key={voice.id} value={voice.id}>
                    {voice.name}
                    {voice.bundled ? " (bundled)" : ""}
                  </option>
                ))}
              </Select>
            )}
            <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
              Selecting a voice here is applied to the Studio when you save. The selected voice is
              used whenever a request does not specify one.
            </p>
          </div>
        </SectionCard>

        {/* Performance */}
        <SectionCard
          icon={Cpu}
          title="Performance"
          description="CPU thread count for the ONNX inference runtime. Changing this while the model is loaded requires an engine reload."
          onRestoreDefaults={() => restoreSection("performance")}
          defaultsDisabled={performanceAtDefaults}
        >
          <div>
            <div className="flex items-center justify-between gap-2">
              <label className="text-[12.5px] font-medium text-zinc-300">
                Inference CPU threads
              </label>
              <span className="rounded-md border border-white/[0.07] bg-black/25 px-2 py-0.5 font-mono text-[11px] text-zinc-100">
                {draft.performance.threads} / 16
              </span>
            </div>
            <div className="mt-3">
              <Slider
                value={[draft.performance.threads]}
                min={1}
                max={16}
                step={1}
                onValueChange={(next) =>
                  patchSection("performance", { threads: Math.round(next[0] ?? 1) })
                }
                aria-label="Inference CPU threads"
              />
              <div className="mt-1.5 flex justify-between font-mono text-[10px] text-zinc-600">
                <span>1</span>
                <span>8</span>
                <span>16</span>
              </div>
            </div>
          </div>
          <div className="rounded-lg border border-white/[0.06] bg-black/15 px-3 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
            <Gauge className="mr-1.5 inline size-3.5 -translate-y-px text-zinc-500" />
            {engine?.loaded
              ? engine.threads.reload_required
                ? `Engine is running with ${engine.threads.active ?? "—"} thread${engine.threads.active === 1 ? "" : "s"}. Reload from Performance or using the banner above after saving.`
                : `Engine is loaded with ${engine.threads.active ?? engine.threads.configured} thread${(engine.threads.active ?? engine.threads.configured) === 1 ? "" : "s"}.`
              : "The engine is not loaded; the saved thread count is applied the next time the model loads."}
          </div>
        </SectionCard>

        {/* App behaviour */}
        <SectionCard
          icon={Loader2}
          title="Application behaviour"
          description="Startup loading, partial stream retention and how many history records are kept on disk."
          onRestoreDefaults={() => restoreSection("app")}
          defaultsDisabled={appAtDefaults}
        >
          <div className="flex items-start justify-between gap-4 rounded-lg border border-white/[0.06] bg-black/15 px-3.5 py-3">
            <div className="min-w-0">
              <label
                htmlFor="auto-load-switch"
                className="text-[12.5px] font-medium text-zinc-200"
              >
                Load model on server start
              </label>
              <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                Loads the model automatically when <code className="font-mono text-zinc-400">python web.py</code>{" "}
                starts. Applied on the next server start.
              </p>
            </div>
            <Switch
              id="auto-load-switch"
              checked={draft.app.auto_load_model_on_start}
              onCheckedChange={(checked) =>
                patchSection("app", { auto_load_model_on_start: checked })
              }
            />
          </div>

          <div className="flex items-start justify-between gap-4 rounded-lg border border-white/[0.06] bg-black/15 px-3.5 py-3">
            <div className="min-w-0">
              <label
                htmlFor="keep-partial-switch"
                className="text-[12.5px] font-medium text-zinc-200"
              >
                Keep partial audio when cancelled
              </label>
              <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                When a streaming or file generation is cancelled or interrupted, keep the audio
                produced so far instead of discarding it. Applies to the next generation.
              </p>
            </div>
            <Switch
              id="keep-partial-switch"
              checked={draft.app.keep_partial_stream}
              onCheckedChange={(checked) =>
                patchSection("app", { keep_partial_stream: checked })
              }
            />
          </div>

          <div>
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="history-limit"
                className="text-[12.5px] font-medium text-zinc-300"
              >
                History limit
              </label>
              <span className="rounded-md border border-white/[0.07] bg-black/25 px-2 py-0.5 font-mono text-[11px] text-zinc-100">
                {draft.app.history_limit} records
              </span>
            </div>
            <div className="mt-3">
              <Slider
                id="history-limit"
                value={[draft.app.history_limit]}
                min={options.history_limit_min}
                max={options.history_limit_max}
                step={10}
                onValueChange={(next) =>
                  patchSection("app", {
                    history_limit: Math.max(
                      options.history_limit_min,
                      Math.min(options.history_limit_max, Math.round(next[0] ?? options.history_limit_min)),
                    ),
                  })
                }
                aria-label="History limit"
              />
              <div className="mt-1.5 flex justify-between font-mono text-[10px] text-zinc-600">
                <span>{options.history_limit_min}</span>
                <span>~{(options.history_limit_min + options.history_limit_max) / 2}</span>
                <span>{options.history_limit_max}</span>
              </div>
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
              Oldest records and their audio files are pruned after a new generation exceeds this
              limit. Lowering the limit does not delete existing records until the next generation
              completes; use History to remove records immediately.
            </p>
          </div>
        </SectionCard>

        {/* Danger zone */}
        <SectionCard
          icon={Trash2}
          title="Danger zone"
          description="Restore every setting to its factory default. Voice profiles, history, model files and cached media are left untouched."
          className="border-rose-400/15 xl:col-span-2"
        >
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-rose-400/20 bg-rose-500/10 text-rose-300">
                <AlertTriangle className="size-4" />
              </div>
              <div>
                <p className="text-[13px] font-semibold text-zinc-100">Reset all settings to defaults</p>
                <p className="mt-0.5 max-w-2xl text-[11.5px] leading-relaxed text-muted-foreground">
                  Restores speech rendering, native inference, streaming buffer, output encoding,
                  generation mode, CPU threads and application behaviour. The default voice is
                  validated against the Voice Library. If the model is loaded and the thread count
                  changes, reload the engine to apply it.
                </p>
              </div>
            </div>
            <Button
              variant="destructive-outline"
              size="sm"
              className="shrink-0"
              onClick={() => setResetOpen(true)}
            >
              <Trash2 />
              Reset all settings
            </Button>
          </div>
        </SectionCard>
      </div>

      {hasChanges ? (
        <div className="fixed bottom-4 left-1/2 z-40 flex w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 items-center justify-between gap-3 rounded-xl border border-white/[0.12] bg-[#10121b]/95 px-4 py-3 shadow-[0_24px_60px_-18px_rgba(0,0,0,0.9)] backdrop-blur-xl animate-fade-up">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-amber-400/25 bg-amber-400/10 text-amber-300">
              <AlertTriangle className="size-3.5" />
            </span>
            <p className="truncate text-[12px] text-zinc-300">
              <span className="font-semibold text-zinc-100">
                {changedCount} unsaved change{changedCount === 1 ? "" : "s"}
              </span>{" "}
              in settings
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button variant="ghost" size="sm" disabled={saving} onClick={handleDiscard}>
              Discard
            </Button>
            <Button size="sm" loading={saving} disabled={saving} onClick={() => void handleSave()}>
              <Save />
              Save changes
            </Button>
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        open={resetOpen}
        onOpenChange={(open) => {
          if (!resetting) setResetOpen(open);
        }}
        title="Reset all settings?"
        description={
          <>
            Every setting returns to its default value, including output format, speech speed,
            native inference parameters, CPU threads and history limit. Voice profiles, generation
            history, model files and the downloaded archive are not deleted. This can be undone by
            saving your own values again.
          </>
        }
        confirmLabel={resetting ? "Resetting…" : "Reset everything"}
        loading={resetting}
        onConfirm={handleResetAll}
      />
    </div>
  );
}
