import * as React from "react";
import { voiceAudioUrl } from "@/lib/api";

/**
 * Play a voice profile's reference WAV. Only one preview plays at a time.
 */
export function useVoicePreview(onError?: (message: string) => void) {
  const audioRef = React.useRef<HTMLAudioElement | null>(null);
  const [playingId, setPlayingId] = React.useState<string | null>(null);
  const onErrorRef = React.useRef(onError);
  onErrorRef.current = onError;

  const stop = React.useCallback(() => {
    const audio = audioRef.current;
    audioRef.current = null;
    if (audio) {
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.removeAttribute("src");
    }
    setPlayingId(null);
  }, []);

  const toggle = React.useCallback(
    async (voiceId: string) => {
      if (audioRef.current && playingId === voiceId) {
        stop();
        return;
      }
      stop();
      const audio = new Audio(`${voiceAudioUrl(voiceId)}?t=${Date.now()}`);
      audio.preload = "auto";
      audioRef.current = audio;
      setPlayingId(voiceId);
      audio.onended = () => {
        if (audioRef.current === audio) {
          audioRef.current = null;
          setPlayingId(null);
        }
      };
      audio.onerror = () => {
        if (audioRef.current === audio) {
          audioRef.current = null;
          setPlayingId(null);
          onErrorRef.current?.("Could not play this voice reference.");
        }
      };
      try {
        await audio.play();
      } catch {
        if (audioRef.current === audio) {
          audioRef.current = null;
          setPlayingId(null);
          onErrorRef.current?.("Playback was blocked by the browser or the audio file is unavailable.");
        }
      }
    },
    [playingId, stop],
  );

  React.useEffect(() => () => stop(), [stop]);

  return { playingId, toggle, stop };
}
