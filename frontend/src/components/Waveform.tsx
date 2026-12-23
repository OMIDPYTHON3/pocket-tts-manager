import * as React from "react";
import { cn } from "@/lib/utils";

function resamplePeaks(peaks: number[], targetBars: number): number[] {
  if (peaks.length === 0) return [];
  if (peaks.length <= targetBars) return peaks;
  const result: number[] = [];
  for (let i = 0; i < targetBars; i += 1) {
    const start = Math.floor((i * peaks.length) / targetBars);
    const end = Math.max(start + 1, Math.floor(((i + 1) * peaks.length) / targetBars));
    let max = 0;
    for (let j = start; j < end && j < peaks.length; j += 1) {
      const value = Math.abs(peaks[j]);
      if (value > max) max = value;
    }
    result.push(max);
  }
  return result;
}

export function Waveform({
  peaks,
  progress,
  bars = 120,
  className,
  accentClassName = "text-violet-400",
  mutedClassName = "text-white/[0.14]",
  height = 48,
  ariaLabel,
}: {
  peaks: number[];
  progress?: number;
  bars?: number;
  className?: string;
  accentClassName?: string;
  mutedClassName?: string;
  height?: number;
  ariaLabel?: string;
}) {
  const clipId = React.useId().replace(/:/g, "");
  const data = React.useMemo(() => resamplePeaks(peaks, bars), [peaks, bars]);
  const clampedProgress = progress === undefined ? undefined : Math.max(0, Math.min(1, progress));

  if (data.length === 0) {
    return (
      <div
        className={cn("flex items-center justify-center", className)}
        style={{ height }}
        aria-label={ariaLabel ?? "No waveform data"}
        role="img"
      >
        <div className="h-px w-full bg-white/[0.1]" />
      </div>
    );
  }

  const max = Math.max(...data, 0.0001);
  const width = 100;
  const gapRatio = data.length > 80 ? 0.32 : 0.42;
  const step = width / data.length;
  const barWidth = Math.max(0.25, step * (1 - gapRatio));
  const rects = data.map((value, index) => {
    const normalized = Math.max(0.04, Math.min(1, value / max));
    const barHeight = Math.max(1.6, normalized * 34);
    return (
      <rect
        key={index}
        x={index * step + (step - barWidth) / 2}
        y={(36 - barHeight) / 2}
        width={barWidth}
        height={barHeight}
        rx={Math.min(0.55, barWidth / 2)}
      />
    );
  });

  return (
    <svg
      viewBox="0 0 100 36"
      preserveAspectRatio="none"
      className={cn("block w-full overflow-visible", className)}
      style={{ height }}
      role="img"
      aria-label={ariaLabel ?? "Audio waveform"}
    >
      {clampedProgress !== undefined && data.length > 0 ? (
        <defs>
          <clipPath id={`wave-progress-${clipId}`}>
            <rect x="0" y="0" width={clampedProgress * 100} height="36" />
          </clipPath>
        </defs>
      ) : null}
      <g className={cn("fill-current", mutedClassName)}>{rects}</g>
      {clampedProgress !== undefined ? (
        <g clipPath={`url(#wave-progress-${clipId})`} className={cn("fill-current", accentClassName)}>
          {rects}
        </g>
      ) : null}
    </svg>
  );
}
