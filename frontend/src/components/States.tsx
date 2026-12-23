import * as React from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  CircleAlert,
  Loader2,
  CircleSlash,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  variant = "destructive",
  loading = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: "destructive" | "default";
  loading?: boolean;
  onConfirm: () => void | Promise<void>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <div className="mb-1 flex size-10 items-center justify-center rounded-xl border border-rose-400/20 bg-rose-500/10 text-rose-300">
            <AlertTriangle className="size-5" />
          </div>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="mt-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={loading}>
            {cancelLabel}
          </Button>
          <Button
            variant={variant === "destructive" ? "destructive" : "default"}
            loading={loading}
            onClick={() => void onConfirm()}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const STATUS_META: Record<
  string,
  { label: string; className: string; icon: React.ComponentType<{ className?: string }> }
> = {
  completed: {
    label: "Completed",
    className: "border-emerald-400/25 bg-emerald-400/10 text-emerald-300",
    icon: CheckCircle2,
  },
  cancelled: {
    label: "Cancelled",
    className: "border-amber-400/25 bg-amber-400/10 text-amber-300",
    icon: CircleSlash,
  },
  failed: {
    label: "Failed",
    className: "border-rose-400/25 bg-rose-400/10 text-rose-300",
    icon: XCircle,
  },
  running: {
    label: "Generating",
    className: "border-violet-400/25 bg-violet-400/10 text-violet-200",
    icon: Loader2,
  },
  interrupted: {
    label: "Interrupted",
    className: "border-white/10 bg-white/[0.05] text-zinc-400",
    icon: CircleAlert,
  },
  ok: {
    label: "Verified",
    className: "border-emerald-400/25 bg-emerald-400/10 text-emerald-300",
    icon: CheckCircle2,
  },
  missing: {
    label: "Not installed",
    className: "border-white/10 bg-white/[0.05] text-zinc-400",
    icon: CircleAlert,
  },
  corrupted: {
    label: "Needs attention",
    className: "border-rose-400/25 bg-rose-400/10 text-rose-300",
    icon: AlertTriangle,
  },
  size_ok: {
    label: "Size verified",
    className: "border-cyan-400/25 bg-cyan-400/10 text-cyan-300",
    icon: Check,
  },
};

export function StateBadge({
  status,
  className,
  showIcon = true,
}: {
  status: string;
  className?: string;
  showIcon?: boolean;
}) {
  const meta =
    STATUS_META[status] ?? {
      label: status.charAt(0).toUpperCase() + status.slice(1),
      className: "border-white/10 bg-white/[0.05] text-zinc-300",
      icon: CircleAlert,
    };
  const Icon = meta.icon;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-normal ${meta.className} ${className ?? ""}`}
    >
      {showIcon ? (
        <Icon className={`size-3 ${status === "running" ? "animate-spin" : ""}`} />
      ) : null}
      {meta.label}
    </span>
  );
}
