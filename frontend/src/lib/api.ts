import type {
  BenchmarkItem,
  EngineStatus,
  GenerateResponse,
  HistoryList,
  HistoryRecord,
  HistoryStats,
  ModelStatus,
  SettingsPatch,
  SettingsPayload,
  SystemSnapshot,
  Voice,
  VoiceList,
} from "@/types";

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

function formatDetail(detail: unknown): string {
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    return detail
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object") {
          const err = item as Record<string, unknown>;
          const loc = Array.isArray(err.loc) ? err.loc.filter((x) => x !== "body").join(".") : "";
          const msg = typeof err.msg === "string" ? err.msg : JSON.stringify(item);
          return loc ? `${loc}: ${msg}` : msg;
        }
        return String(item);
      })
      .join("; ");
  }
  if (detail && typeof detail === "object") return JSON.stringify(detail);
  return "Request failed";
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new ApiError("Cannot reach the Pocket TTS server. Is python web.py still running?", 0);
  }
  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`.trim();
    try {
      const data = (await response.json()) as { detail?: unknown; message?: string };
      if (data && data.detail !== undefined) message = formatDetail(data.detail);
      else if (data && data.message) message = data.message;
    } catch {
      try {
        const text = await response.text();
        if (text && text.length < 400) message = text;
      } catch {
        // keep status text
      }
    }
    throw new ApiError(message, response.status);
  }
  if (response.status === 204) return undefined as T;
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) return (await response.json()) as T;
  return (await response.text()) as unknown as T;
}

function jsonInit(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

export const api = {
  // System & engine
  getSystem: () => request<SystemSnapshot>("/api/system"),
  getEngineStatus: () => request<EngineStatus>("/api/engine/status"),
  loadEngine: () => request<EngineStatus>("/api/engine/load", { method: "POST" }),
  unloadEngine: () => request<EngineStatus>("/api/engine/unload", { method: "POST" }),
  reloadEngine: () => request<EngineStatus>("/api/engine/reload", { method: "POST" }),
  getBenchmarks: () =>
    request<{ items: BenchmarkItem[]; count: number }>("/api/engine/benchmarks"),
  runBenchmark: (voiceId?: string | null) =>
    request<{ benchmark: BenchmarkItem; items: BenchmarkItem[] }>(
      `/api/engine/benchmark${voiceId ? `?voice_id=${encodeURIComponent(voiceId)}` : ""}`,
      { method: "POST" },
    ),
  clearBenchmarks: () =>
    request<{ removed: number }>("/api/engine/benchmarks", { method: "DELETE" }),

  // Model
  getModelStatus: () => request<ModelStatus>("/api/model/status"),
  startModelDownload: () =>
    request<ModelStatus>("/api/model/download", { method: "POST" }),
  cancelModelDownload: () => request<ModelStatus>("/api/model/cancel", { method: "POST" }),
  verifyModel: () =>
    request<{ result: ModelStatus["last_verify"]; status: ModelStatus }>("/api/model/verify", {
      method: "POST",
    }),

  // Settings
  getSettings: () => request<SettingsPayload>("/api/settings"),
  patchSettings: (patch: SettingsPatch) =>
    request<SettingsPayload>("/api/settings", jsonInit("PATCH", patch)),
  resetSettings: (section = "all") =>
    request<SettingsPayload>("/api/settings/reset", jsonInit("POST", { section })),

  // Voices
  getVoices: () => request<VoiceList>("/api/voices"),
  selectVoice: (voiceId: string) =>
    request<VoiceList>(`/api/voices/${encodeURIComponent(voiceId)}/select`, { method: "POST" }),
  renameVoice: (voiceId: string, name: string) =>
    request<{ voice: Voice }>(
      `/api/voices/${encodeURIComponent(voiceId)}`,
      jsonInit("PATCH", { name }),
    ),
  deleteVoice: (voiceId: string) =>
    request<VoiceList>(`/api/voices/${encodeURIComponent(voiceId)}`, { method: "DELETE" }),
  clearVoiceCache: () =>
    request<{ removed_files: number; freed_bytes: number; message: string }>(
      "/api/voices/cache/clear",
      { method: "POST" },
    ),
  uploadVoice: async (file: File, name?: string) => {
    const form = new FormData();
    form.append("file", file);
    if (name && name.trim()) form.append("name", name.trim());
    return request<VoiceList>("/api/voices", { method: "POST", body: form });
  },
  importVoice: async (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<VoiceList>("/api/voices/import", { method: "POST", body: form });
  },

  // History
  getHistory: (params: {
    limit?: number;
    offset?: number;
    mode?: string;
    status?: string;
  } = {}) => {
    const search = new URLSearchParams();
    if (params.limit !== undefined) search.set("limit", String(params.limit));
    if (params.offset !== undefined) search.set("offset", String(params.offset));
    if (params.mode) search.set("mode", params.mode);
    if (params.status) search.set("status", params.status);
    const qs = search.toString();
    return request<HistoryList>(`/api/history${qs ? `?${qs}` : ""}`);
  },
  getHistoryRecord: (id: string) =>
    request<{ record: HistoryRecord }>(`/api/history/${encodeURIComponent(id)}`),
  deleteHistoryRecord: (id: string) =>
    request<{ deleted: string }>(`/api/history/${encodeURIComponent(id)}`, { method: "DELETE" }),
  clearHistory: () => request<{ removed: number }>("/api/history", { method: "DELETE" }),
  getHistoryPeaks: (id: string) =>
    request<{ peaks: number[]; peaks_available: boolean }>(
      `/api/history/${encodeURIComponent(id)}/peaks`,
    ),
  getHistoryStats: () => request<HistoryStats>("/api/history/stats"),

  // TTS
  generate: (payload: {
    text: string;
    voice_id?: string | null;
    mode?: string;
    request_id?: string;
  }) => request<GenerateResponse>("/api/tts/generate", jsonInit("POST", payload)),
  cancelGeneration: (requestId: string) =>
    request<{ cancelled: boolean; request_id: string }>(
      `/api/tts/cancel/${encodeURIComponent(requestId)}`,
      { method: "POST" },
    ),
};

export function voiceAudioUrl(voiceId: string, options: { original?: boolean; download?: boolean } = {}) {
  const params = new URLSearchParams();
  if (options.original) params.set("original", "true");
  if (options.download) params.set("download", "true");
  const qs = params.toString();
  return `/api/voices/${encodeURIComponent(voiceId)}/audio${qs ? `?${qs}` : ""}`;
}

export function voiceExportUrl(voiceId: string) {
  return `/api/voices/${encodeURIComponent(voiceId)}/export`;
}

export function historyAudioUrl(recordId: string, download = false) {
  return `/api/history/${encodeURIComponent(recordId)}/audio${download ? "?download=true" : ""}`;
}

export function streamWebSocketUrl() {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}/api/tts/stream`;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "Something went wrong";
}
