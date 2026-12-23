import { Badge } from "@/components/ui/badge";
import { Slider } from "@/components/ui/slider";
import { Select, Input } from "@/components/ui/misc";
import { SimpleTooltip } from "@/components/ui/tooltip";
import { Info } from "lucide-react";
import type { ParameterInfo } from "@/types";
import { cn } from "@/lib/utils";

export type ParamSupport = "native" | "post_process" | "player" | string;

export function supportMeta(support: ParamSupport): { label: string; variant: "violet" | "info" | "secondary" } {
  if (support === "native") return { label: "Native inference", variant: "violet" };
  if (support === "post_process") return { label: "Post-processing", variant: "info" };
  if (support === "player") return { label: "Player only", variant: "secondary" };
  return { label: support, variant: "secondary" };
}

export function formatParamValue(info: ParameterInfo, value: number | string): string {
  if (typeof value === "string") {
    if (info.choices && typeof info.choices[0] === "number") return value;
    return value;
  }
  if (info.step !== undefined && info.step < 1) {
    const digits = info.step < 0.05 ? 3 : 2;
    const text = value.toFixed(digits);
    if (info.unit === "x") return `${text}×`;
    if (info.unit === "ms") return `${Math.round(value)} ms`;
    return info.unit ? `${text} ${info.unit}` : text;
  }
  if (info.unit === "ms") return `${Math.round(value)} ms`;
  if (info.unit === "Hz") return `${value.toLocaleString("en-US")} Hz`;
  return info.unit ? `${value} ${info.unit}` : String(value);
}

export function SupportBadge({ support }: { support: ParamSupport }) {
  const meta = supportMeta(support);
  return (
    <Badge variant={meta.variant} className="px-1.5 py-0 text-[10px] font-medium">
      {meta.label}
    </Badge>
  );
}

export function ParameterControl({
  info,
  value,
  onChange,
  onCommit,
  disabled,
  className,
  hideSupport,
  choiceStyle = "select",
  choiceLabels,
}: {
  info: ParameterInfo;
  value: number | string;
  onChange: (value: number | string) => void;
  onCommit?: () => void;
  disabled?: boolean;
  className?: string;
  hideSupport?: boolean;
  choiceStyle?: "select" | "segmented";
  choiceLabels?: Record<string, string>;
}) {
  const isNumeric = typeof value === "number";
  return (
    <div className={cn("space-y-2", className)}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <label className="truncate text-[12.5px] font-medium text-zinc-300">{info.label}</label>
          <SimpleTooltip content={info.description}>
            <button
              type="button"
              className="rounded p-0.5 text-zinc-500 transition-colors hover:text-zinc-300"
              aria-label={`About ${info.label}`}
            >
              <Info className="size-3" />
            </button>
          </SimpleTooltip>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {!hideSupport ? <SupportBadge support={info.support} /> : null}
          {isNumeric ? (
            <span className="min-w-[54px] rounded-md border border-white/[0.07] bg-black/25 px-1.5 py-0.5 text-right font-mono text-[11px] text-zinc-100">
              {formatParamValue(info, value)}
            </span>
          ) : null}
        </div>
      </div>
      {isNumeric ? (
        <Slider
          value={[value]}
          min={info.min ?? 0}
          max={info.max ?? 1}
          step={info.step ?? 0.01}
          disabled={disabled}
          onValueChange={(next) => onChange(next[0] ?? value)}
          onValueCommit={() => onCommit?.()}
          aria-label={info.label}
        />
      ) : choiceStyle === "segmented" && info.choices ? (
        <div className="flex flex-wrap gap-1.5">
          {info.choices.map((choice) => {
            const active = String(choice) === String(value);
            return (
              <button
                key={String(choice)}
                type="button"
                disabled={disabled}
                onClick={() => onChange(choice)}
                className={cn(
                  "rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-all disabled:opacity-50",
                  active
                    ? "border-primary/50 bg-primary/15 text-violet-100 shadow-[0_0_0_1px_rgba(139,92,246,0.15)]"
                    : "border-white/[0.08] bg-white/[0.025] text-zinc-400 hover:border-white/[0.15] hover:text-zinc-200",
                )}
              >
                {choiceLabels?.[String(choice)] ?? String(choice)}
              </button>
            );
          })}
        </div>
      ) : info.choices ? (
        <Select
          value={String(value)}
          disabled={disabled}
          onChange={(event) => {
            const raw = event.target.value;
            const original = info.choices?.find((choice) => String(choice) === raw);
            onChange(original ?? raw);
          }}
          aria-label={info.label}
        >
          {info.choices.map((choice) => (
            <option key={String(choice)} value={String(choice)}>
              {choiceLabels?.[String(choice)] ?? String(choice)}
            </option>
          ))}
        </Select>
      ) : (
        <Input
          value={String(value)}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          aria-label={info.label}
        />
      )}
    </div>
  );
}
