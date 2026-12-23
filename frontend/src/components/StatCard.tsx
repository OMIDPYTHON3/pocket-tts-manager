import * as React from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export function StatCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = "default",
  className,
  children,
}: {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  icon?: LucideIcon;
  tone?: "default" | "violet" | "emerald" | "amber" | "rose" | "cyan";
  className?: string;
  children?: React.ReactNode;
}) {
  const toneClass: Record<string, string> = {
    default: "text-zinc-300 bg-white/[0.05] border-white/[0.08]",
    violet: "text-violet-300 bg-violet-500/10 border-violet-400/20",
    emerald: "text-emerald-300 bg-emerald-500/10 border-emerald-400/20",
    amber: "text-amber-300 bg-amber-500/10 border-amber-400/20",
    rose: "text-rose-300 bg-rose-500/10 border-rose-400/20",
    cyan: "text-cyan-300 bg-cyan-500/10 border-cyan-400/20",
  };
  return (
    <div className={cn("panel panel-hover relative overflow-hidden p-4", className)}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] font-medium uppercase tracking-[0.11em] text-muted-foreground">{label}</p>
          <div className="mt-1.5 truncate text-[22px] font-semibold leading-none tracking-[-0.03em] text-foreground">
            {value}
          </div>
          {hint ? <div className="mt-2 text-xs leading-snug text-muted-foreground">{hint}</div> : null}
        </div>
        {Icon ? (
          <div className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg border", toneClass[tone])}>
            <Icon className="size-4" />
          </div>
        ) : null}
      </div>
      {children}
    </div>
  );
}

export function MetricRow({
  label,
  value,
  className,
}: {
  label: string;
  value: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex items-center justify-between gap-3 py-2 text-[13px]", className)}>
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right font-medium text-zinc-100">{value}</span>
    </div>
  );
}
