export type GenerationMode = "stream" | "auto_play" | "generate_only";
export type OutputFormat = "wav" | "flac" | "mp3" | "ogg";
export type QualityLevel = "standard" | "high" | "maximum";

export interface AudioSettings {
  speed: number;
  pitch: number;
  temperature: number;
  lsd_steps: number;
  sentence_pause_ms: number;
  max_text_tokens: number;
  sample_rate: number;
  output_format: OutputFormat;
  channels: 1 | 2;
  quality: QualityLevel;
  stream_buffer_ms: number;
}

export interface GenerationSettings {
  mode: GenerationMode;
  voice_id: string | null;
}

export interface PerformanceSettings {
  threads: number;
}

export interface AppBehaviorSettings {
  auto_load_model_on_start: boolean;
  keep_partial_stream: boolean;
  history_limit: number;
}

export interface SettingsValues {
  audio: AudioSettings;
  generation: GenerationSettings;
  performance: PerformanceSettings;
  app: AppBehaviorSettings;
}

export interface ParameterInfo {
  label: string;
  group: string;
  kind: "float" | "int" | "choice" | string;
  min?: number;
  max?: number;
  step?: number;
  choices?: (string | number)[];
  default: string | number;
  unit: string;
  support: "native" | "post_process" | string;
  description: string;
}

export interface SettingsPayload {
  settings: SettingsValues;
  selected_voice_id: string | null;
  defaults: SettingsValues;
  parameter_info: Record<string, ParameterInfo>;
  options: {
    sample_rates: number[];
    output_formats: OutputFormat[];
    quality_levels: QualityLevel[];
    generation_modes: GenerationMode[];
    channels: number[];
    history_limit_min: number;
    history_limit_max: number;
  };
  sections: string[];
  requires_reload: string[];
  runtime_synced?: boolean;
}

export interface SettingsPatch {
  audio?: Partial<AudioSettings>;
  generation?: Partial<GenerationSettings>;
  performance?: Partial<PerformanceSettings>;
  app?: Partial<AppBehaviorSettings>;
}

export interface ReferenceInfo {
  file?: string;
  format?: string;
  codec?: string;
  sample_rate?: number;
  channels?: number;
  duration_seconds?: number;
  size_bytes?: number;
}

export interface OriginalInfo extends ReferenceInfo {
  filename?: string;
}

export interface Voice {
  id: string;
  name: string;
  created_at: string | null;
  updated_at: string | null;
  bundled: boolean;
  reference: ReferenceInfo;
  original: OriginalInfo | null;
  peaks: number[];
}

export interface HistoryRecord {
  id: string;
  created_at: string;
  finished_at: string | null;
  mode: GenerationMode;
  status: "running" | "completed" | "cancelled" | "failed" | "interrupted" | string;
  text_preview?: string;
  text?: string;
  chars: number;
  voice_id: string | null;
  voice_name: string | null;
  settings?: Partial<AudioSettings>;
  duration_seconds: number;
  generation_seconds: number;
  ttfa_seconds: number | null;
  playback_start_seconds: number | null;
  realtime_factor: number | null;
  sample_rate: number | null;
  channels: number | null;
  format: string | null;
  size_bytes: number | null;
  file: string | null;
  peaks_available: boolean;
  partial: boolean;
  error: string | null;
  has_audio: boolean;
}

export interface HistoryList {
  items: HistoryRecord[];
  total: number;
  limit: number;
  offset: number;
}

export interface HistoryStats {
  records: number;
  completed: number;
  cancelled: number;
  failed: number;
  files: number;
  total_audio_seconds: number;
  total_size_bytes: number;
  total_generation_seconds: number;
  by_mode: Record<string, number>;
  top_voice: string | null;
}

export interface ActiveGeneration {
  job_id: string;
  kind: string;
  mode: string;
  phase: string;
  voice_id: string | null;
  voice_name: string | null;
  chars: number;
  started_at: string;
  elapsed_seconds: number;
  ttfa_seconds: number | null;
  chunks: number;
  generated_audio_seconds: number;
}

export interface GenerationMetrics {
  job_id: string;
  kind: string;
  mode: string;
  status: string;
  error: string | null;
  started_at: string;
  finished_at: string;
  generation_seconds: number;
  audio_seconds: number;
  ttfa_seconds: number | null;
  chunks: number;
  samples: number;
  realtime_factor: number | null;
  voice_id: string | null;
  voice_name: string | null;
  threads: number | null;
}

export interface LoadInfo {
  load_seconds: number;
  rss_before_bytes: number;
  rss_after_bytes: number;
  rss_delta_bytes: number;
  details?: Record<string, unknown>;
  threads: number;
  temperature: number;
  lsd_steps: number;
  sentence_pause_ms: number;
  max_text_tokens: number;
}

export interface EngineStatus {
  state: "unloaded" | "loading" | "loaded" | "unloading" | "error" | string;
  loaded: boolean;
  loading: boolean;
  error: string | null;
  backends: {
    active: string | null;
    label: string;
    native: { available: boolean; library: string | null };
    python: { available: boolean; onnxruntime: Record<string, unknown> };
    preference: string;
  };
  runtime: {
    backend?: string;
    label?: string;
    runtime?: string;
    library?: string;
    streaming?: string;
    providers?: string[];
  };
  threads: {
    configured: number;
    active: number | null;
    reload_required: boolean;
  };
  loaded_at: string | null;
  load_seconds: number | null;
  load_info: LoadInfo | null;
  model_memory: {
    load_rss_delta_bytes: number;
    process_rss_bytes: number;
    note: string;
  } | null;
  rss_after_unload_bytes: number | null;
  parameters: {
    temperature: number;
    lsd_steps: number;
    sentence_pause_ms: number;
    max_text_tokens: number;
  };
  active_generation: ActiveGeneration | null;
  last_generation: GenerationMetrics | null;
  recent_generations: GenerationMetrics[];
}

export interface ModelFileStatus {
  path: string;
  size_bytes: number | null;
  expected_size_bytes: number;
  ok: boolean;
}

export interface ModelDownloadState {
  active: boolean;
  phase: string;
  downloaded_bytes: number;
  total_bytes: number;
  percent: number;
  speed_bps: number;
  eta_seconds: number | null;
  error: string | null;
  message: string | null;
  started_at: string | null;
}

export interface VerifyResult {
  ok: boolean;
  missing_files: string[];
  mismatched_files: string[];
  checked_files: number;
  elapsed_seconds: number | null;
  verified_at: string;
}

export interface ModelStatus {
  id: string;
  name: string;
  language: string;
  precision: string;
  architecture: string;
  installed: boolean;
  integrity: string;
  missing_files: string[];
  mismatched_files: string[];
  files: ModelFileStatus[];
  size_bytes: number | null;
  archive: {
    name: string;
    url: string;
    size_bytes: number;
    sha256: string;
    cached: boolean;
    partial_bytes: number;
  };
  disk_free_bytes: number | null;
  model_dir: string;
  required_components: string[];
  manifest: Record<string, unknown> | null;
  voices: { id: string; name: string; file: string }[];
  installed_at: string | null;
  verified_at: string | null;
  download: ModelDownloadState;
  last_verify: VerifyResult | null;
  last_install: Record<string, unknown> | null;
}

export interface ThermalZone {
  name: string;
  celsius: number;
}

export interface SystemSnapshot {
  timestamp: string;
  uptime_seconds: number;
  cpu: {
    percent: number;
    per_core_percent: number[];
    count_logical: number;
    count_physical: number | null;
    load_avg: number[] | null;
    frequency_mhz: number | null;
    model: string | null;
  };
  memory: {
    total_bytes: number;
    used_bytes: number;
    available_bytes: number;
    percent: number;
    swap_total_bytes: number;
    swap_used_bytes: number;
  };
  process: {
    pid: number;
    rss_bytes: number;
    vms_bytes: number;
    cpu_percent: number;
    threads: number;
    uptime_seconds: number;
    python_version: string;
  };
  thermal: {
    available: boolean;
    max_celsius: number | null;
    max_zone: string | null;
    status: string;
    zones: ThermalZone[];
    note: string | null;
  };
  battery: { percent: number; plugged: boolean; secsleft: number | null } | null;
  disk: {
    free_bytes: number | null;
    total_bytes: number | null;
    project_bytes: number | null;
    models_bytes: number | null;
    voices_bytes: number | null;
    outputs_bytes: number | null;
  };
  platform: {
    os: string;
    os_release: string;
    arch: string;
    platform_tag: string;
    python_version: string;
    python_executable_is_venv: boolean;
    cpu_count: number;
  };
  tools: { ffmpeg_available: boolean; ffprobe_available: boolean };
  app_version: string;
}

export interface BenchmarkItem {
  id: string;
  created_at: string;
  threads: number;
  backend: string | null;
  ttfa_seconds: number | null;
  generation_seconds: number;
  audio_seconds: number;
  realtime_factor: number | null;
  temperature: number;
  lsd_steps: number;
  text: string;
  voice_name: string;
}

export interface GenerateResponse {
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
  file: string | null;
  partial: boolean;
  has_audio: boolean;
  url?: string | null;
  download_url?: string | null;
  record?: HistoryRecord;
}

export interface StreamStartedEvent {
  type: "started";
  record_id: string;
  voice: { id: string; name: string };
  mode: "stream";
  sample_rate: number;
  channels: number;
  sample_format: string;
  audio: AudioSettings;
}

export interface StreamChunkEvent {
  type: "chunk";
  samples: number;
  duration_seconds: number;
  generated_seconds: number;
}

export interface StreamCompleteEvent {
  type: "complete";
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
  file: string | null;
  partial: boolean;
  has_audio: boolean;
  url: string | null;
  download_url: string | null;
  record: HistoryRecord;
}

export interface StreamErrorEvent {
  type: "error";
  message: string;
}

export interface VoiceList {
  items: Voice[];
  count: number;
  selected_voice_id: string | null;
  voice?: Voice;
}
