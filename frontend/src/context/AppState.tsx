import * as React from "react";
import { api, errorMessage } from "@/lib/api";
import type {
  EngineStatus,
  ModelStatus,
  SettingsPatch,
  SettingsPayload,
  SystemSnapshot,
  Voice,
  VoiceList,
} from "@/types";

interface AppStateValue {
  engine: EngineStatus | null;
  system: SystemSnapshot | null;
  model: ModelStatus | null;
  voices: Voice[];
  selectedVoiceId: string | null;
  settings: SettingsPayload | null;
  loading: boolean;
  connected: boolean;
  initialError: string | null;
  refreshEngine: () => Promise<EngineStatus | null>;
  refreshSystem: () => Promise<SystemSnapshot | null>;
  refreshModel: () => Promise<ModelStatus | null>;
  refreshVoices: () => Promise<VoiceList | null>;
  refreshSettings: () => Promise<SettingsPayload | null>;
  refreshAll: () => Promise<void>;
  loadModel: () => Promise<EngineStatus>;
  unloadModel: () => Promise<EngineStatus>;
  reloadModel: () => Promise<EngineStatus>;
  selectVoice: (voiceId: string) => Promise<VoiceList>;
  saveSettings: (patch: SettingsPatch) => Promise<SettingsPayload>;
  resetSettings: (section?: string) => Promise<SettingsPayload>;
}

const AppStateContext = React.createContext<AppStateValue | null>(null);

export function AppStateProvider({ children }: { children: React.ReactNode }) {
  const [engine, setEngine] = React.useState<EngineStatus | null>(null);
  const [system, setSystem] = React.useState<SystemSnapshot | null>(null);
  const [model, setModel] = React.useState<ModelStatus | null>(null);
  const [voices, setVoices] = React.useState<Voice[]>([]);
  const [selectedVoiceId, setSelectedVoiceId] = React.useState<string | null>(null);
  const [settings, setSettings] = React.useState<SettingsPayload | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [connected, setConnected] = React.useState(true);
  const [initialError, setInitialError] = React.useState<string | null>(null);
  const mounted = React.useRef(true);
  const ticking = React.useRef(false);

  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refreshEngine = React.useCallback(async () => {
    try {
      const data = await api.getEngineStatus();
      if (mounted.current) {
        setEngine(data);
        setConnected(true);
      }
      return data;
    } catch {
      if (mounted.current) setConnected(false);
      return null;
    }
  }, []);

  const refreshSystem = React.useCallback(async () => {
    try {
      const data = await api.getSystem();
      if (mounted.current) setSystem(data);
      return data;
    } catch {
      return null;
    }
  }, []);

  const refreshModel = React.useCallback(async () => {
    try {
      const data = await api.getModelStatus();
      if (mounted.current) setModel(data);
      return data;
    } catch {
      return null;
    }
  }, []);

  const refreshVoices = React.useCallback(async () => {
    try {
      const data = await api.getVoices();
      if (mounted.current) {
        setVoices(data.items);
        setSelectedVoiceId(data.selected_voice_id);
      }
      return data;
    } catch {
      return null;
    }
  }, []);

  const refreshSettings = React.useCallback(async () => {
    try {
      const data = await api.getSettings();
      if (mounted.current) {
        setSettings(data);
        if (data.selected_voice_id !== undefined) {
          setSelectedVoiceId(data.selected_voice_id);
        }
      }
      return data;
    } catch {
      return null;
    }
  }, []);

  const refreshAll = React.useCallback(async () => {
    const results = await Promise.allSettled([
      refreshEngine(),
      refreshSystem(),
      refreshModel(),
      refreshVoices(),
      refreshSettings(),
    ]);
    const failures = results.filter((r) => r.status === "rejected");
    if (mounted.current) {
      setLoading(false);
      if (failures.length === results.length) {
        setInitialError("Could not reach the Pocket TTS backend API.");
      } else {
        setInitialError(null);
      }
    }
  }, [refreshEngine, refreshSystem, refreshModel, refreshVoices, refreshSettings]);

  React.useEffect(() => {
    void refreshAll();
    const tick = async () => {
      if (document.hidden || ticking.current) return;
      ticking.current = true;
      try {
        await Promise.allSettled([refreshEngine(), refreshSystem(), refreshModel()]);
      } finally {
        ticking.current = false;
      }
    };
    const interval = window.setInterval(tick, 2000);
    const onVisible = () => {
      if (!document.hidden) void tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refreshAll, refreshEngine, refreshSystem, refreshModel]);

  const loadModel = React.useCallback(async () => {
    const data = await api.loadEngine();
    if (mounted.current) setEngine(data);
    void refreshEngine();
    void refreshSystem();
    return data;
  }, [refreshEngine, refreshSystem]);

  const unloadModel = React.useCallback(async () => {
    const data = await api.unloadEngine();
    if (mounted.current) setEngine(data);
    void refreshEngine();
    void refreshSystem();
    return data;
  }, [refreshEngine, refreshSystem]);

  const reloadModel = React.useCallback(async () => {
    const data = await api.reloadEngine();
    if (mounted.current) setEngine(data);
    void refreshEngine();
    void refreshSystem();
    return data;
  }, [refreshEngine, refreshSystem]);

  const selectVoice = React.useCallback(async (voiceId: string) => {
    const data = await api.selectVoice(voiceId);
    if (mounted.current) {
      setVoices(data.items);
      setSelectedVoiceId(data.selected_voice_id ?? voiceId);
      setSettings((prev) =>
        prev
          ? {
              ...prev,
              selected_voice_id: data.selected_voice_id ?? voiceId,
              settings: {
                ...prev.settings,
                generation: { ...prev.settings.generation, voice_id: data.selected_voice_id ?? voiceId },
              },
            }
          : prev,
      );
    }
    return data;
  }, []);

  const saveSettings = React.useCallback(async (patch: SettingsPatch) => {
    const data = await api.patchSettings(patch);
    if (mounted.current) {
      setSettings(data);
      setSelectedVoiceId(data.selected_voice_id);
    }
    return data;
  }, []);

  const resetSettings = React.useCallback(async (section = "all") => {
    const data = await api.resetSettings(section);
    if (mounted.current) {
      setSettings(data);
      setSelectedVoiceId(data.selected_voice_id);
    }
    return data;
  }, []);

  const value = React.useMemo<AppStateValue>(
    () => ({
      engine,
      system,
      model,
      voices,
      selectedVoiceId,
      settings,
      loading,
      connected,
      initialError,
      refreshEngine,
      refreshSystem,
      refreshModel,
      refreshVoices,
      refreshSettings,
      refreshAll,
      loadModel,
      unloadModel,
      reloadModel,
      selectVoice,
      saveSettings,
      resetSettings,
    }),
    [
      engine,
      system,
      model,
      voices,
      selectedVoiceId,
      settings,
      loading,
      connected,
      initialError,
      refreshEngine,
      refreshSystem,
      refreshModel,
      refreshVoices,
      refreshSettings,
      refreshAll,
      loadModel,
      unloadModel,
      reloadModel,
      selectVoice,
      saveSettings,
      resetSettings,
    ],
  );

  return <AppStateContext.Provider value={value}>{children}</AppStateContext.Provider>;
}

export function useAppState(): AppStateValue {
  const context = React.useContext(AppStateContext);
  if (!context) throw new Error("useAppState must be used within AppStateProvider");
  return context;
}

export { errorMessage };
