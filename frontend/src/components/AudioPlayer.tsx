import * as React from "react";
import {
  AlertCircle,
  Download,
  Pause,
  Play,
  Volume2,
  VolumeX,
} from "lucide-react";
import { api } from "@/lib/api";
import { formatClock } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Waveform } from "@/components/Waveform";
import { buttonVariants } from "@/components/ui/button";
import { Select } from "@/components/ui/misc";
import { SimpleTooltip } from "@/components/ui/tooltip";

const RATES = [0.75, 1, 1.25, 1.5, 2];

export function AudioPlayer({
  src,
  downloadUrl,
  peaks,
  recordId,
  autoPlay = false,
  className,
  onEnded,
}: {
  src: string;
  downloadUrl?: string | null;
  peaks?: number[];
  recordId?: string;
  autoPlay?: boolean;
  className?: string;
  onEnded?: () => void;
}) {
  const audioRef = React.useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = React.useState(false);
  const [duration, setDuration] = React.useState(0);
  const [currentTime, setCurrentTime] = React.useState(0);
  const [volume, setVolume] = React.useState(1);
  const [muted, setMuted] = React.useState(false);
  const [rate, setRate] = React.useState(1);
  const [error, setError] = React.useState<string | null>(null);
  const [remotePeaks, setRemotePeaks] = React.useState<number[]>([]);
  const playedOnce = React.useRef(false);

  const displayPeaks = peaks && peaks.length > 0 ? peaks : remotePeaks;

  React.useEffect(() => {
    if (peaks && peaks.length > 0) {
      setRemotePeaks([]);
      return;
    }
    if (!recordId) return;
    let cancelled = false;
    api
      .getHistoryPeaks(recordId)
      .then((data) => {
        if (!cancelled) setRemotePeaks(data.peaks || []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [recordId, peaks]);

  React.useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    playedOnce.current = false;
    setPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setError(null);
    audio.playbackRate = rate;
    audio.load();
    if (!autoPlay) return;
    let cancelled = false;
    const tryPlay = () => {
      if (cancelled || playedOnce.current) return;
      playedOnce.current = true;
      audio
        .play()
        .then(() => {
          if (!cancelled) setPlaying(true);
        })
        .catch(() => {
          if (!cancelled) {
            setPlaying(false);
            setError("Playback was blocked by the browser. Press play to start.");
          }
        });
    };
    if (audio.readyState >= 2) tryPlay();
    else audio.addEventListener("canplay", tryPlay, { once: true });
    return () => {
      cancelled = true;
      audio.removeEventListener("canplay", tryPlay);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, autoPlay]);

  React.useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.playbackRate = rate;
  }, [rate]);

  React.useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = volume;
    audio.muted = muted;
  }, [volume, muted]);

  const toggle = () => {
    const audio = audioRef.current;
    if (!audio) return;
    setError(null);
    if (audio.paused) {
      playedOnce.current = true;
      audio
        .play()
        .then(() => setPlaying(true))
        .catch(() => setError("Playback could not start. Click play again or check the audio file."));
    } else {
      audio.pause();
      setPlaying(false);
    }
  };

  const seekToFraction = (fraction: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const total = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration;
    if (!total) return;
    const next = Math.max(0, Math.min(total, fraction * total));
    audio.currentTime = next;
    setCurrentTime(next);
  };

  const progress = duration > 0 ? currentTime / duration : 0;

  return (
    <div className={cn("rounded-xl border border-white/[0.07] bg-black/20 p-3.5", className)}>
      <audio
        ref={audioRef}
        src={src}
        preload={autoPlay ? "auto" : "metadata"}
        onLoadedMetadata={(event) => {
          const value = event.currentTarget.duration;
          if (Number.isFinite(value)) setDuration(value);
        }}
        onDurationChange={(event) => {
          const value = event.currentTarget.duration;
          if (Number.isFinite(value) && value > 0) setDuration(value);
        }}
        onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setCurrentTime(0);
          onEnded?.();
        }}
        onError={() => {
          setPlaying(false);
          setError("This audio file could not be loaded.");
        }}
      />
      <div
        role="slider"
        tabIndex={0}
        aria-label="Seek audio"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(currentTime)}
        className="group cursor-pointer rounded-md px-0.5 py-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          if (box.width > 0) seekToFraction((event.clientX - box.left) / box.width);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowRight") {
            event.preventDefault();
            seekToFraction(progress + 0.02);
          } else if (event.key === "ArrowLeft") {
            event.preventDefault();
            seekToFraction(progress - 0.02);
          } else if (event.key === "Home") {
            event.preventDefault();
            seekToFraction(0);
          } else if (event.key === "End") {
            event.preventDefault();
            seekToFraction(1);
          } else if (event.key === " " || event.key === "Enter") {
            event.preventDefault();
            toggle();
          }
        }}
      >
        <Waveform
          peaks={displayPeaks}
          progress={progress}
          bars={130}
          height={46}
          accentClassName="text-violet-400 transition-none"
          mutedClassName="text-white/[0.13]"
          ariaLabel="Audio waveform"
        />
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          onClick={toggle}
          className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-white shadow-[0_8px_24px_-8px_rgba(139,92,246,0.9)] transition-transform hover:scale-105 hover:bg-[hsl(258_90%_71%)] active:scale-95"
          aria-label={playing ? "Pause audio" : "Play audio"}
        >
          {playing ? <Pause className="size-4" /> : <Play className="ml-0.5 size-4 fill-current" />}
        </button>
        <div className="flex items-center gap-1 font-mono text-[11px] tabular-nums text-muted-foreground">
          <span className="text-zinc-200">{formatClock(currentTime)}</span>
          <span className="text-zinc-600">/</span>
          <span>{formatClock(duration)}</span>
        </div>
        <div className="ml-auto flex items-center gap-1.5">
          <SimpleTooltip content="Mute / unmute">
            <button
              type="button"
              onClick={() => setMuted((value) => !value)}
              className="flex size-7 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-white/[0.07] hover:text-zinc-100"
              aria-label={muted ? "Unmute" : "Mute"}
            >
              {muted || volume === 0 ? <VolumeX className="size-3.5" /> : <Volume2 className="size-3.5" />}
            </button>
          </SimpleTooltip>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={muted ? 0 : volume}
            onChange={(event) => {
              const next = Number(event.target.value);
              setVolume(next);
              if (next > 0) setMuted(false);
            }}
            className="hidden h-1 w-16 cursor-pointer accent-violet-400 sm:block"
            aria-label="Volume"
          />
          <SimpleTooltip content="Playback speed (player only — does not alter the saved file)">
            <Select
              value={String(rate)}
              onChange={(event) => setRate(Number(event.target.value))}
              className="h-7 w-[68px] px-2 pr-6 text-[11px]"
              aria-label="Playback speed"
            >
              {RATES.map((value) => (
                <option key={value} value={value}>
                  {value}×
                </option>
              ))}
            </Select>
          </SimpleTooltip>
          {downloadUrl ? (
            <SimpleTooltip content="Download audio file">
              <a
                href={downloadUrl}
                download
                className={cn(buttonVariants({ variant: "secondary", size: "icon-sm" }))}
                aria-label="Download audio file"
              >
                <Download />
              </a>
            </SimpleTooltip>
          ) : null}
        </div>
      </div>
      {error ? (
        <div className="mt-2.5 flex items-center gap-1.5 text-[11.5px] text-rose-300">
          <AlertCircle className="size-3.5 shrink-0" />
          {error}
        </div>
      ) : null}
    </div>
  );
}
