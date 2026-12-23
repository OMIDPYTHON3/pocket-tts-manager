import * as React from "react";
import { Link } from "react-router-dom";
import {
  Check,
  Download,
  FileArchive,
  FileAudio,
  HardDriveDownload,
  Mic2,
  Pencil,
  Play,
  RefreshCw,
  Sparkles,
  Square,
  Star,
  Trash2,
  Upload,
} from "lucide-react";
import { PageHeader, EmptyState } from "@/components/PageHeader";
import { ConfirmDialog } from "@/components/States";
import { StateBadge } from "@/components/States";
import { Waveform } from "@/components/Waveform";
import { Button, buttonVariants } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/misc";
import { SimpleTooltip } from "@/components/ui/tooltip";
import { useAppState } from "@/context/AppState";
import { useToast } from "@/context/Toast";
import { useVoicePreview } from "@/hooks/useVoicePreview";
import { api, errorMessage, voiceAudioUrl, voiceExportUrl } from "@/lib/api";
import { formatBytes, formatDateTime, formatSeconds } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Voice, VoiceList } from "@/types";

const ALLOWED_EXTENSIONS = [".wav", ".mp3", ".m4a", ".flac"];
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const MAX_IMPORT_BYTES = 60 * 1024 * 1024;
const NAME_MAX_LEN = 60;

function fileExtension(name: string): string {
  const index = name.lastIndexOf(".");
  return index >= 0 ? name.slice(index).toLowerCase() : "";
}

function referenceSummary(voice: Voice): string {
  const parts: string[] = [];
  if (voice.reference.duration_seconds !== undefined) {
    parts.push(formatSeconds(voice.reference.duration_seconds, 2));
  }
  if (voice.reference.sample_rate) {
    parts.push(`${(voice.reference.sample_rate / 1000).toFixed(1)} kHz`);
  }
  if (voice.reference.channels) {
    parts.push(voice.reference.channels === 1 ? "mono" : `${voice.reference.channels} ch`);
  }
  return parts.join(" · ") || "Reference audio";
}

export default function Voices() {
  const toast = useToast();
  const {
    voices,
    selectedVoiceId,
    loading,
    refreshVoices,
    refreshSettings,
    selectVoice,
  } = useAppState();
  const preview = useVoicePreview((message) => toast.error("Voice preview", message));

  const [uploadOpen, setUploadOpen] = React.useState(false);
  const [importOpen, setImportOpen] = React.useState(false);
  const [renameTarget, setRenameTarget] = React.useState<Voice | null>(null);
  const [deleteTarget, setDeleteTarget] = React.useState<Voice | null>(null);
  const [clearOpen, setClearOpen] = React.useState(false);

  const [uploadFile, setUploadFile] = React.useState<File | null>(null);
  const [uploadName, setUploadName] = React.useState("");
  const [uploadError, setUploadError] = React.useState<string | null>(null);
  const [uploading, setUploading] = React.useState(false);
  const [dragging, setDragging] = React.useState(false);
  const uploadInputRef = React.useRef<HTMLInputElement | null>(null);

  const [importFile, setImportFile] = React.useState<File | null>(null);
  const [importError, setImportError] = React.useState<string | null>(null);
  const [importing, setImporting] = React.useState(false);
  const importInputRef = React.useRef<HTMLInputElement | null>(null);

  const [renameValue, setRenameValue] = React.useState("");
  const [renaming, setRenaming] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const [clearing, setClearing] = React.useState(false);
  const [selectingId, setSelectingId] = React.useState<string | null>(null);

  // Stop preview if the playing voice no longer exists (deleted/refreshed).
  React.useEffect(() => {
    if (preview.playingId && !voices.some((voice) => voice.id === preview.playingId)) {
      preview.stop();
    }
  }, [voices, preview]);

  const applyVoiceList = (data: VoiceList | null) => {
    if (!data) return;
    void refreshVoices();
    void refreshSettings();
  };

  // -------------------------------------------------------------------------
  // Upload
  // -------------------------------------------------------------------------
  const chooseUploadFile = (file: File | null) => {
    setUploadError(null);
    if (!file) {
      setUploadFile(null);
      return;
    }
    const ext = fileExtension(file.name);
    if (!ALLOWED_EXTENSIONS.includes(ext)) {
      setUploadError("Unsupported format. Choose a WAV, MP3, M4A or FLAC recording.");
      return;
    }
    if (file.size === 0) {
      setUploadError("The selected file is empty.");
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setUploadError(
        `File is too large (${formatBytes(file.size)}). The maximum upload size is ${formatBytes(MAX_UPLOAD_BYTES)}.`,
      );
      return;
    }
    setUploadFile(file);
    if (!uploadName.trim()) {
      setUploadName(file.name.replace(/\.[^.]+$/, "").slice(0, NAME_MAX_LEN));
    }
  };

  const closeUpload = (open: boolean) => {
    setUploadOpen(open);
    if (!open) {
      setUploadFile(null);
      setUploadName("");
      setUploadError(null);
      setDragging(false);
      if (uploadInputRef.current) uploadInputRef.current.value = "";
    }
  };

  const submitUpload = async () => {
    if (!uploadFile || uploading) return;
    setUploadError(null);
    if (uploadName.trim().length > NAME_MAX_LEN) {
      setUploadError(`Voice name must be at most ${NAME_MAX_LEN} characters.`);
      return;
    }
    setUploading(true);
    try {
      const data = await api.uploadVoice(uploadFile, uploadName.trim() || undefined);
      applyVoiceList(data);
      const created = data.voice;
      toast.success(
        "Voice profile created",
        created
          ? `“${created.name}” is ready to use in the Studio.`
          : "The recording was converted to a 24 kHz reference.",
      );
      closeUpload(false);
    } catch (err) {
      setUploadError(errorMessage(err));
    } finally {
      setUploading(false);
    }
  };

  // -------------------------------------------------------------------------
  // Import
  // -------------------------------------------------------------------------
  const chooseImportFile = (file: File | null) => {
    setImportError(null);
    if (!file) {
      setImportFile(null);
      return;
    }
    if (fileExtension(file.name) !== ".zip") {
      setImportError("Select a .zip voice profile archive exported from this app.");
      return;
    }
    if (file.size > MAX_IMPORT_BYTES) {
      setImportError(
        `Archive is too large (${formatBytes(file.size)}). The maximum is ${formatBytes(MAX_IMPORT_BYTES)}.`,
      );
      return;
    }
    setImportFile(file);
  };

  const closeImport = (open: boolean) => {
    setImportOpen(open);
    if (!open) {
      setImportFile(null);
      setImportError(null);
      if (importInputRef.current) importInputRef.current.value = "";
    }
  };

  const submitImport = async () => {
    if (!importFile || importing) return;
    setImportError(null);
    setImporting(true);
    try {
      const data = await api.importVoice(importFile);
      applyVoiceList(data);
      toast.success(
        "Voice profile imported",
        data.voice ? `“${data.voice.name}” was added to the library.` : undefined,
      );
      closeImport(false);
    } catch (err) {
      setImportError(errorMessage(err));
    } finally {
      setImporting(false);
    }
  };

  // -------------------------------------------------------------------------
  // Select / rename / delete / cache
  // -------------------------------------------------------------------------
  const handleSelect = async (voice: Voice) => {
    if (voice.id === selectedVoiceId || selectingId) return;
    setSelectingId(voice.id);
    try {
      await selectVoice(voice.id);
      toast.success("Default voice updated", `“${voice.name}” will be used for new generations.`);
    } catch (err) {
      toast.error("Could not select voice", errorMessage(err));
    } finally {
      setSelectingId(null);
    }
  };

  const openRename = (voice: Voice) => {
    setRenameTarget(voice);
    setRenameValue(voice.name);
  };

  const submitRename = async () => {
    if (!renameTarget || renaming) return;
    const name = renameValue.trim();
    if (!name) {
      toast.error("Name required", "Enter a name for this voice profile.");
      return;
    }
    if (name.length > NAME_MAX_LEN) {
      toast.error("Name too long", `Use at most ${NAME_MAX_LEN} characters.`);
      return;
    }
    if (name === renameTarget.name) {
      setRenameTarget(null);
      return;
    }
    setRenaming(true);
    try {
      await api.renameVoice(renameTarget.id, name);
      await refreshVoices();
      toast.success("Voice renamed", `Now called “${name}”.`);
      setRenameTarget(null);
    } catch (err) {
      toast.error("Could not rename voice", errorMessage(err));
    } finally {
      setRenaming(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    const target = deleteTarget;
    setDeleting(true);
    try {
      if (preview.playingId === target.id) preview.stop();
      await api.deleteVoice(target.id);
      await refreshVoices();
      await refreshSettings();
      toast.success("Voice deleted", `“${target.name}” and its files were removed.`);
      setDeleteTarget(null);
    } catch (err) {
      toast.error("Could not delete voice", errorMessage(err));
    } finally {
      setDeleting(false);
    }
  };

  const confirmClearCache = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      const result = await api.clearVoiceCache();
      toast.success(
        result.message,
        result.removed_files > 0
          ? `${result.removed_files} cached file${result.removed_files === 1 ? "" : "s"} removed (${formatBytes(result.freed_bytes)}).`
          : "There were no cached conditioning files to remove.",
      );
      setClearOpen(false);
      void refreshVoices();
    } catch (err) {
      toast.error("Could not clear voice cache", errorMessage(err));
    } finally {
      setClearing(false);
    }
  };

  const selectedVoice = voices.find((voice) => voice.id === selectedVoiceId) ?? null;
  const customCount = voices.filter((voice) => !voice.bundled).length;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Voice profiles"
        title="Voice Library"
        description="Upload reference recordings and manage reusable voice profiles. Every upload is converted to a canonical 24 kHz mono WAV and conditioned locally by the engine."
        actions={
          <>
            <SimpleTooltip content="Delete cached conditioning tensors; they rebuild on next use">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setClearOpen(true)}
                disabled={clearing}
              >
                <RefreshCw />
                Clear cache
              </Button>
            </SimpleTooltip>
            <Button variant="secondary" size="sm" onClick={() => setImportOpen(true)}>
              <FileArchive />
              Import ZIP
            </Button>
            <Button size="sm" onClick={() => setUploadOpen(true)}>
              <Upload />
              Upload voice
            </Button>
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-2 text-[12px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.07] bg-white/[0.03] px-2.5 py-1">
          <Mic2 className="size-3 text-violet-300" />
          {voices.length} profile{voices.length === 1 ? "" : "s"}
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.07] bg-white/[0.03] px-2.5 py-1">
          <Sparkles className="size-3 text-cyan-300" />
          {customCount} custom
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.07] bg-white/[0.03] px-2.5 py-1">
          <Star className="size-3 text-amber-300" />
          Default: {selectedVoice?.name ?? "none"}
        </span>
        <Link
          to="/studio"
          className="ml-auto inline-flex items-center gap-1 text-[11.5px] font-medium text-violet-300 hover:text-violet-200"
        >
          Open TTS Studio →
        </Link>
      </div>

      {loading && voices.length === 0 ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 2xl:grid-cols-3">
          {[0, 1, 2].map((index) => (
            <div key={index} className="panel h-[260px] animate-pulse" />
          ))}
        </div>
      ) : voices.length === 0 ? (
        <EmptyState
          icon={<Mic2 />}
          title="No voice profiles yet"
          description="Upload a clean 0.5–30 second recording of a single speaker. WAV, MP3, M4A and FLAC are supported."
          action={
            <Button onClick={() => setUploadOpen(true)}>
              <Upload />
              Upload your first voice
            </Button>
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 2xl:grid-cols-3">
          {voices.map((voice) => {
            const isSelected = voice.id === selectedVoiceId;
            const isPlaying = preview.playingId === voice.id;
            return (
              <article
                key={voice.id}
                className={cn(
                  "panel panel-hover flex flex-col overflow-hidden p-5",
                  isSelected &&
                    "border-primary/35 bg-[linear-gradient(180deg,rgba(139,92,246,0.085),rgba(15,17,24,0.82)_45%)]",
                )}
              >
                <div className="flex items-start gap-3">
                  <div
                    className={cn(
                      "flex size-10 shrink-0 items-center justify-center rounded-xl border",
                      isSelected
                        ? "border-violet-400/30 bg-violet-500/15 text-violet-200"
                        : "border-white/[0.08] bg-white/[0.035] text-zinc-400",
                    )}
                  >
                    <Mic2 className="size-[18px]" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h3 className="truncate text-[14.5px] font-semibold tracking-[-0.01em] text-white">
                        {voice.name}
                      </h3>
                      {isSelected ? (
                        <Badge variant="success" className="gap-1">
                          <Check className="size-3" />
                          Default
                        </Badge>
                      ) : null}
                      {voice.bundled ? <Badge variant="violet">Bundled</Badge> : null}
                    </div>
                    <p className="mt-0.5 truncate text-[11.5px] text-muted-foreground">
                      {referenceSummary(voice)}
                    </p>
                  </div>
                  <SimpleTooltip content={isPlaying ? "Stop preview" : "Play reference recording"}>
                    <Button
                      variant={isPlaying ? "default" : "secondary"}
                      size="icon"
                      disabled={loading}
                      onClick={() => void preview.toggle(voice.id)}
                      aria-label={isPlaying ? `Stop previewing ${voice.name}` : `Preview ${voice.name}`}
                      className={cn("shrink-0 rounded-full", isPlaying && "ring-2 ring-violet-300/40")}
                    >
                      {isPlaying ? (
                        <Square className="size-3.5 fill-current" />
                      ) : (
                        <Play className="ml-0.5 size-4 fill-current" />
                      )}
                    </Button>
                  </SimpleTooltip>
                </div>

                <div className="mt-4 rounded-lg border border-white/[0.06] bg-black/20 px-2.5 py-2.5">
                  <Waveform
                    peaks={voice.peaks}
                    progress={isPlaying ? 0.4 + (Date.now() % 1000) / 2500 : 1}
                    bars={96}
                    height={44}
                    accentClassName={isPlaying ? "text-cyan-300" : "text-violet-400/85"}
                    mutedClassName="text-white/[0.08]"
                    ariaLabel={`${voice.name} reference waveform`}
                  />
                  {isPlaying ? (
                    <p className="mt-1.5 flex items-center gap-1.5 text-[10.5px] text-cyan-300/90">
                      <span className="flex items-end gap-[2px]" aria-hidden="true">
                        <span className="h-2 w-[2px] animate-pulse rounded-full bg-cyan-300" />
                        <span className="h-3 w-[2px] animate-pulse rounded-full bg-cyan-300 animation-delay-75" />
                        <span className="h-1.5 w-[2px] animate-pulse rounded-full bg-cyan-300 animation-delay-150" />
                      </span>
                      Playing reference audio
                    </p>
                  ) : null}
                </div>

                <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11.5px]">
                  <div className="flex items-center justify-between gap-2 text-muted-foreground">
                    <span>Format</span>
                    <span className="font-mono text-zinc-300">
                      {(voice.reference.format || "WAV").toUpperCase()}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-muted-foreground">
                    <span>Reference size</span>
                    <span className="font-mono text-zinc-300">
                      {formatBytes(voice.reference.size_bytes ?? null)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-muted-foreground">
                    <span>Added</span>
                    <span className="text-zinc-300">{formatDateTime(voice.created_at ?? null)}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-muted-foreground">
                    <span>Original</span>
                    <span className="truncate text-zinc-300">
                      {voice.original?.filename ? voice.original.filename : "Reference only"}
                    </span>
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-1.5 border-t border-white/[0.06] pt-3.5">
                  {isSelected ? (
                    <span className="inline-flex h-8 items-center gap-1.5 rounded-md border border-emerald-400/20 bg-emerald-400/[0.08] px-2.5 text-[12px] font-medium text-emerald-300">
                      <Check className="size-3.5" />
                      Default voice
                    </span>
                  ) : (
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={selectingId === voice.id}
                      disabled={selectingId !== null}
                      onClick={() => void handleSelect(voice)}
                    >
                      <Star />
                      Set default
                    </Button>
                  )}
                  <span className="flex-1" />
                  <SimpleTooltip content="Rename voice profile">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => openRename(voice)}
                      aria-label={`Rename ${voice.name}`}
                    >
                      <Pencil />
                    </Button>
                  </SimpleTooltip>
                  <SimpleTooltip content="Download reference WAV (24 kHz mono)">
                    <a
                      href={voiceAudioUrl(voice.id, { download: true })}
                      download
                      className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }))}
                      aria-label={`Download ${voice.name} reference WAV`}
                    >
                      <Download />
                    </a>
                  </SimpleTooltip>
                  {voice.original ? (
                    <SimpleTooltip content="Download preserved original upload">
                      <a
                        href={voiceAudioUrl(voice.id, { original: true, download: true })}
                        download
                        className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }))}
                        aria-label={`Download ${voice.name} original upload`}
                      >
                        <FileAudio />
                      </a>
                    </SimpleTooltip>
                  ) : null}
                  <SimpleTooltip content="Export profile as portable ZIP">
                    <a
                      href={voiceExportUrl(voice.id)}
                      download
                      className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }))}
                      aria-label={`Export ${voice.name} as ZIP`}
                    >
                      <HardDriveDownload />
                    </a>
                  </SimpleTooltip>
                  {voice.bundled ? (
                    <SimpleTooltip content="Bundled profile — upload your own voice to customize the library">
                      <span>
                        <Button variant="ghost" size="icon-sm" disabled aria-label="Bundled voices cannot be deleted">
                          <Trash2 />
                        </Button>
                      </span>
                    </SimpleTooltip>
                  ) : (
                    <SimpleTooltip content="Delete voice profile">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="text-rose-300/80 hover:bg-rose-500/10 hover:text-rose-200"
                        onClick={() => setDeleteTarget(voice)}
                        aria-label={`Delete ${voice.name}`}
                      >
                        <Trash2 />
                      </Button>
                    </SimpleTooltip>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      <div className="panel flex flex-col gap-2 p-4 text-[11.5px] leading-relaxed text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
        <p className="flex items-start gap-2">
          <FileAudio className="mt-0.5 size-3.5 shrink-0 text-zinc-500" />
          Reference profiles stay inside the project folder. Use clean recordings with one speaker and
          minimal background noise; canonical references are converted to 24 kHz mono 16-bit WAV.
        </p>
        <div className="flex shrink-0 items-center gap-3">
          <StateBadge status="ok" />
          <span>Conversion handled by FFmpeg</span>
        </div>
      </div>

      {/* Upload dialog */}
      <Dialog open={uploadOpen} onOpenChange={closeUpload}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Upload voice recording</DialogTitle>
            <DialogDescription>
              Add a single-speaker reference recording. It is converted to a canonical 24 kHz mono
              WAV for the engine, and the original file is preserved.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                const file = event.dataTransfer.files?.[0] ?? null;
                chooseUploadFile(file);
              }}
              className={cn(
                "rounded-xl border border-dashed p-5 text-center transition-colors",
                dragging
                  ? "border-primary/60 bg-primary/[0.08]"
                  : "border-white/[0.12] bg-black/15 hover:border-white/[0.2]",
              )}
            >
              <input
                ref={uploadInputRef}
                type="file"
                accept={ALLOWED_EXTENSIONS.join(",")}
                className="hidden"
                onChange={(event) => chooseUploadFile(event.target.files?.[0] ?? null)}
              />
              <div className="mx-auto mb-2.5 flex size-10 items-center justify-center rounded-xl border border-white/[0.08] bg-white/[0.04] text-violet-300">
                <Upload className="size-4" />
              </div>
              {uploadFile ? (
                <>
                  <p className="truncate text-[13px] font-medium text-zinc-100">{uploadFile.name}</p>
                  <p className="mt-1 text-[11.5px] text-muted-foreground">
                    {formatBytes(uploadFile.size)} ·{" "}
                    {fileExtension(uploadFile.name).replace(".", "").toUpperCase() || "audio"}
                  </p>
                  <Button
                    variant="ghost"
                    size="xs"
                    className="mt-2"
                    onClick={() => {
                      setUploadFile(null);
                      setUploadError(null);
                      if (uploadInputRef.current) uploadInputRef.current.value = "";
                    }}
                  >
                    Choose another file
                  </Button>
                </>
              ) : (
                <>
                  <p className="text-[13px] text-zinc-200">
                    Drag a recording here, or{" "}
                    <button
                      type="button"
                      onClick={() => uploadInputRef.current?.click()}
                      className="font-medium text-violet-300 underline-offset-4 hover:underline"
                    >
                      browse files
                    </button>
                  </p>
                  <p className="mt-1.5 text-[11.5px] text-muted-foreground">
                    WAV, MP3, M4A or FLAC · 0.5–30 seconds · up to {formatBytes(MAX_UPLOAD_BYTES)}
                  </p>
                </>
              )}
            </div>

            <div>
              <label htmlFor="voice-name" className="mb-1.5 block text-[12.5px] font-medium text-zinc-300">
                Display name <span className="text-zinc-500">(optional)</span>
              </label>
              <Input
                id="voice-name"
                value={uploadName}
                maxLength={NAME_MAX_LEN}
                placeholder="e.g. Studio Narrator"
                onChange={(event) => setUploadName(event.target.value)}
                disabled={uploading}
              />
              <p className="mt-1 text-[10.5px] text-muted-foreground">
                Leave empty to derive a name from the filename. Up to {NAME_MAX_LEN} characters.
              </p>
            </div>

            {uploadError ? (
              <div className="rounded-lg border border-rose-400/25 bg-rose-500/[0.08] px-3 py-2.5 text-[12px] leading-relaxed text-rose-200">
                {uploadError}
              </div>
            ) : null}
          </div>

          <DialogFooter>
            <Button variant="ghost" onClick={() => closeUpload(false)} disabled={uploading}>
              Cancel
            </Button>
            <Button onClick={() => void submitUpload()} loading={uploading} disabled={!uploadFile}>
              <Upload />
              {uploading ? "Processing recording…" : "Create voice profile"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Import dialog */}
      <Dialog open={importOpen} onOpenChange={closeImport}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Import voice profile</DialogTitle>
            <DialogDescription>
              Restore a voice profile from a ZIP archive created by this application's Export action.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="rounded-xl border border-dashed border-white/[0.12] bg-black/15 p-5 text-center">
              <input
                ref={importInputRef}
                type="file"
                accept=".zip,application/zip"
                className="hidden"
                onChange={(event) => chooseImportFile(event.target.files?.[0] ?? null)}
              />
              <div className="mx-auto mb-2.5 flex size-10 items-center justify-center rounded-xl border border-white/[0.08] bg-white/[0.04] text-cyan-300">
                <FileArchive className="size-4" />
              </div>
              {importFile ? (
                <>
                  <p className="truncate text-[13px] font-medium text-zinc-100">{importFile.name}</p>
                  <p className="mt-1 text-[11.5px] text-muted-foreground">
                    {formatBytes(importFile.size)}
                  </p>
                  <Button
                    variant="ghost"
                    size="xs"
                    className="mt-2"
                    onClick={() => {
                      setImportFile(null);
                      setImportError(null);
                      if (importInputRef.current) importInputRef.current.value = "";
                    }}
                  >
                    Choose another archive
                  </Button>
                </>
              ) : (
                <>
                  <p className="text-[13px] text-zinc-200">
                    <button
                      type="button"
                      onClick={() => importInputRef.current?.click()}
                      className="font-medium text-violet-300 underline-offset-4 hover:underline"
                    >
                      Select a .zip archive
                    </button>{" "}
                    exported from a voice profile
                  </p>
                  <p className="mt-1.5 text-[11.5px] text-muted-foreground">
                    Up to {formatBytes(MAX_IMPORT_BYTES)} · validated before importing
                  </p>
                </>
              )}
            </div>
            {importError ? (
              <div className="rounded-lg border border-rose-400/25 bg-rose-500/[0.08] px-3 py-2.5 text-[12px] leading-relaxed text-rose-200">
                {importError}
              </div>
            ) : null}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => closeImport(false)} disabled={importing}>
              Cancel
            </Button>
            <Button onClick={() => void submitImport()} loading={importing} disabled={!importFile}>
              <FileArchive />
              {importing ? "Importing…" : "Import profile"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Rename dialog */}
      <Dialog
        open={Boolean(renameTarget)}
        onOpenChange={(open) => {
          if (!open && !renaming) setRenameTarget(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Rename voice</DialogTitle>
            <DialogDescription>
              Update the display name for “{renameTarget?.name}”. The profile id and audio stay the same.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void submitRename();
            }}
            className="space-y-4"
          >
            <div>
              <label htmlFor="rename-voice" className="mb-1.5 block text-[12.5px] font-medium text-zinc-300">
                Voice name
              </label>
              <Input
                id="rename-voice"
                value={renameValue}
                maxLength={NAME_MAX_LEN}
                autoFocus
                disabled={renaming}
                onChange={(event) => setRenameValue(event.target.value)}
              />
              <p className="mt-1 text-right font-mono text-[10.5px] text-zinc-500">
                {renameValue.trim().length}/{NAME_MAX_LEN}
              </p>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setRenameTarget(null)}
                disabled={renaming}
              >
                Cancel
              </Button>
              <Button type="submit" loading={renaming} disabled={!renameValue.trim()}>
                <Check />
                Save name
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete dialog */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTarget(null);
        }}
        title="Delete voice profile?"
        description={
          <>
            <strong className="font-medium text-zinc-200">“{deleteTarget?.name}”</strong> will be
            removed from the Voice Library together with its reference WAV, preserved original and
            cached conditioning files. This cannot be undone. If it is the default voice, another
            profile is selected automatically.
          </>
        }
        confirmLabel={deleting ? "Deleting…" : "Delete voice"}
        loading={deleting}
        onConfirm={confirmDelete}
      />

      {/* Clear cache dialog */}
      <ConfirmDialog
        open={clearOpen}
        onOpenChange={(open) => {
          if (!clearing) setClearOpen(open);
        }}
        title="Clear voice conditioning cache?"
        description="Cached conditioning tensors (embedding and KV files) will be deleted. Voice profiles and recordings are kept, and the cache is rebuilt automatically the next time a voice is used."
        confirmLabel={clearing ? "Clearing…" : "Clear cache"}
        variant="default"
        loading={clearing}
        onConfirm={confirmClearCache}
      />
    </div>
  );
}
