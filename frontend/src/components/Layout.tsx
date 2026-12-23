import * as React from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import {
  Activity,
  AudioLines,
  BookOpen,
  Box,
  ChevronRight,
  Cpu,
  Gauge,
  History as HistoryIcon,
  LayoutDashboard,
  MemoryStick,
  Menu,
  Mic2,
  Settings as SettingsIcon,
  Sparkles,
  X,
} from "lucide-react";
import { useAppState } from "@/context/AppState";
import { cn } from "@/lib/utils";
import { formatBytes, formatPercent } from "@/lib/format";
import { SimpleTooltip } from "@/components/ui/tooltip";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

interface NavItem {
  to: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  end?: boolean;
}

const WORKSPACE_NAV: NavItem[] = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard, end: true },
  { to: "/studio", label: "TTS Studio", icon: AudioLines },
  { to: "/voices", label: "Voice Library", icon: Mic2 },
  { to: "/history", label: "History", icon: HistoryIcon },
];

const SYSTEM_NAV: NavItem[] = [
  { to: "/model", label: "Model Manager", icon: Box },
  { to: "/performance", label: "Performance", icon: Gauge },
  { to: "/settings", label: "Settings", icon: SettingsIcon },
];

const PAGE_TITLES: Record<string, string> = {
  "/": "Dashboard",
  "/studio": "TTS Studio",
  "/voices": "Voice Library",
  "/history": "History",
  "/model": "Model Manager",
  "/performance": "Performance",
  "/settings": "Settings",
};

export function LogoMark({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        "relative flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-white/15 bg-gradient-to-br from-violet-500 via-violet-600 to-cyan-500 shadow-[0_8px_28px_-8px_rgba(139,92,246,0.8)]",
        className,
      )}
    >
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_30%_20%,rgba(255,255,255,0.45),transparent_55%)]" />
      <svg viewBox="0 0 32 32" className="relative size-5 text-white" fill="currentColor" aria-hidden="true">
        <rect x="4" y="12" width="3" height="8" rx="1.5" />
        <rect x="9" y="8" width="3" height="16" rx="1.5" />
        <rect x="14" y="4" width="3" height="24" rx="1.5" />
        <rect x="19" y="9" width="3" height="14" rx="1.5" />
        <rect x="24" y="13" width="3" height="6" rx="1.5" />
      </svg>
    </div>
  );
}

function enginePresentation(state: string | undefined): {
  label: string;
  dot: string;
  text: string;
  spinner?: boolean;
} {
  switch (state) {
    case "loaded":
      return { label: "Engine online", dot: "bg-emerald-400 shadow-[0_0_10px_2px_rgba(52,211,153,0.45)]", text: "text-emerald-300" };
    case "loading":
      return { label: "Loading model", dot: "bg-amber-400 animate-pulse", text: "text-amber-300", spinner: true };
    case "unloading":
      return { label: "Unloading", dot: "bg-amber-400 animate-pulse", text: "text-amber-300", spinner: true };
    case "error":
      return { label: "Engine error", dot: "bg-rose-400", text: "text-rose-300" };
    case "unloaded":
      return { label: "Model unloaded", dot: "bg-zinc-500", text: "text-zinc-400" };
    default:
      return { label: "Connecting…", dot: "bg-zinc-500 animate-pulse", text: "text-zinc-400" };
  }
}

export function EnginePill({ compact = false }: { compact?: boolean }) {
  const { engine } = useAppState();
  const state = engine?.state;
  const meta = enginePresentation(state);
  return (
    <div
      className={cn(
        "inline-flex items-center gap-2 rounded-full border border-white/[0.08] bg-white/[0.035] px-2.5 py-1 text-[11.5px] font-medium",
        meta.text,
      )}
    >
      <span className={cn("size-1.5 rounded-full", meta.dot)} />
      {compact ? null : <span>{meta.label}</span>}
    </div>
  );
}

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const { engine, model } = useAppState();
  const state = engine?.state;
  const meta = enginePresentation(state);

  const renderLink = (item: NavItem) => {
    const Icon = item.icon;
    return (
      <NavLink
        key={item.to}
        to={item.to}
        end={item.end}
        onClick={onNavigate}
        className={({ isActive }) =>
          cn(
            "group relative flex items-center gap-3 rounded-lg px-3 py-2 text-[13px] font-medium transition-all duration-150",
            isActive
              ? "bg-white/[0.075] text-white shadow-[inset_0_1px_0_0_rgba(255,255,255,0.05)]"
              : "text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-100",
          )
        }
      >
        {({ isActive }) => (
          <>
            {isActive ? (
              <span className="absolute left-0 top-1/2 h-4 w-[2.5px] -translate-y-1/2 rounded-r-full bg-gradient-to-b from-violet-400 to-cyan-400 shadow-[0_0_10px_rgba(139,92,246,0.8)]" />
            ) : null}
            <Icon
              className={cn(
                "size-4 shrink-0 transition-colors",
                isActive ? "text-violet-300" : "text-zinc-500 group-hover:text-zinc-300",
              )}
            />
            <span>{item.label}</span>
          </>
        )}
      </NavLink>
    );
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 px-5 pb-5 pt-5">
        <LogoMark />
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="text-[14.5px] font-semibold tracking-[-0.02em] text-white">Pocket TTS</span>
            <Sparkles className="size-3 text-violet-300" />
          </div>
          <p className="text-[10px] font-medium uppercase tracking-[0.2em] text-zinc-500">Manager</p>
        </div>
      </div>

      <nav className="flex-1 space-y-6 overflow-y-auto px-3 py-2">
        <div>
          <p className="mb-2 px-3 text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-600">Workspace</p>
          <div className="space-y-0.5">{WORKSPACE_NAV.map(renderLink)}</div>
        </div>
        <div>
          <p className="mb-2 px-3 text-[10px] font-semibold uppercase tracking-[0.16em] text-zinc-600">System</p>
          <div className="space-y-0.5">{SYSTEM_NAV.map(renderLink)}</div>
        </div>
      </nav>

      <div className="p-3">
        <NavLink
          to="/model"
          onClick={onNavigate}
          className="group block rounded-xl border border-white/[0.07] bg-white/[0.025] p-3 transition-colors hover:border-white/[0.13] hover:bg-white/[0.045]"
        >
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">Runtime</span>
            <ChevronRight className="size-3 text-zinc-600 transition-transform group-hover:translate-x-0.5" />
          </div>
          <div className="mt-2 flex items-center gap-2">
            <span className={cn("size-1.5 rounded-full", meta.dot)} />
            <span className={cn("text-xs font-medium", meta.text)}>{meta.label}</span>
          </div>
          <p className="mt-1.5 truncate text-[11px] text-zinc-500">
            {model?.installed ? `${model.name} · ${model.precision.toUpperCase()}` : "Model not installed"}
          </p>
          <div className="mt-2.5 flex items-center gap-1.5">
            <Badge variant={engine?.backends?.native?.available ? "violet" : "secondary"} className="px-1.5 py-0 text-[9.5px]">
              {engine?.backends?.native?.available ? "Native C++" : "No native lib"}
            </Badge>
            <span className="text-[10px] text-zinc-600">
              {engine?.threads?.active ? `${engine.threads.active} threads` : "idle"}
            </span>
          </div>
        </NavLink>
        <div className="mt-3 flex items-center justify-between px-1 text-[10.5px] text-zinc-600">
          <span>Pocket TTS Manager</span>
          <span className="font-mono">v{engine ? "1.0.0" : "1.0.0"}</span>
        </div>
      </div>
    </div>
  );
}

export function Layout() {
  const location = useLocation();
  const { engine, system, connected } = useAppState();
  const [mobileOpen, setMobileOpen] = React.useState(false);

  React.useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  React.useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mobileOpen]);

  const title = PAGE_TITLES[location.pathname] ?? "Pocket TTS Manager";

  return (
    <div className="flex min-h-screen w-full">
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-[248px] border-r border-white/[0.065] bg-[#0a0b10]/80 backdrop-blur-2xl lg:block">
        <SidebarContent />
      </aside>

      {/* Mobile sidebar */}
      {mobileOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            aria-label="Close navigation"
            className="absolute inset-0 bg-black/70 backdrop-blur-sm animate-fade-in"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="absolute inset-y-0 left-0 w-[272px] max-w-[85vw] border-r border-white/[0.09] bg-[#0a0b10] shadow-2xl animate-fade-in">
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              className="absolute right-3 top-4 z-10 rounded-lg p-1.5 text-zinc-400 hover:bg-white/[0.07] hover:text-white"
              aria-label="Close navigation"
            >
              <X className="size-4" />
            </button>
            <SidebarContent onNavigate={() => setMobileOpen(false)} />
          </aside>
        </div>
      ) : null}

      <div className="flex min-h-screen min-w-0 flex-1 flex-col lg:pl-[248px]">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-white/[0.06] bg-[#08090d]/72 px-4 backdrop-blur-2xl sm:px-6">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            className="rounded-lg p-2 text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-white lg:hidden"
            aria-label="Open navigation"
          >
            <Menu className="size-[18px]" />
          </button>
          <div className="flex min-w-0 items-center gap-2">
            <span className="hidden text-[12px] text-zinc-600 sm:inline">Pocket TTS</span>
            <ChevronRight className="hidden size-3 text-zinc-700 sm:inline" />
            <span className="truncate text-[13px] font-medium text-zinc-200">{title}</span>
          </div>

          <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
            {!connected ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-400/25 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-300">
                <span className="size-1.5 animate-pulse rounded-full bg-rose-400" />
                Reconnecting
              </span>
            ) : null}
            <SimpleTooltip content="Open offline API documentation">
              <a
                href="/docs"
                target="_blank"
                rel="noreferrer"
                className="hidden items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11.5px] font-medium text-zinc-400 transition-colors hover:bg-white/[0.05] hover:text-zinc-100 sm:inline-flex"
              >
                <BookOpen className="size-3.5" />
                API docs
              </a>
            </SimpleTooltip>
            {system ? (
              <>
                <SimpleTooltip content={`CPU load · ${system.cpu.count_logical} logical cores`}>
                  <div className="hidden items-center gap-1.5 rounded-full border border-white/[0.07] bg-white/[0.03] px-2.5 py-1 font-mono text-[11px] text-zinc-400 md:inline-flex">
                    <Cpu className="size-3 text-cyan-300/80" />
                    {formatPercent(system.cpu.percent)}
                  </div>
                </SimpleTooltip>
                <SimpleTooltip
                  content={`System memory · ${formatBytes(system.memory.used_bytes)} of ${formatBytes(system.memory.total_bytes)} used`}
                >
                  <div className="hidden items-center gap-1.5 rounded-full border border-white/[0.07] bg-white/[0.03] px-2.5 py-1 font-mono text-[11px] text-zinc-400 md:inline-flex">
                    <MemoryStick className="size-3 text-violet-300/80" />
                    {formatBytes(system.memory.used_bytes)}
                  </div>
                </SimpleTooltip>
              </>
            ) : null}
            <SimpleTooltip content="Inference engine state">
              <NavLink to="/model" className="transition-opacity hover:opacity-85">
                <EnginePill />
              </NavLink>
            </SimpleTooltip>
          </div>
        </header>

        <main key={location.pathname} className="mx-auto w-full max-w-[1480px] flex-1 px-4 py-6 animate-fade-up sm:px-6 lg:px-8 lg:py-7">
          <Outlet />
        </main>

        <footer className="hidden items-center justify-between px-8 pb-5 pt-2 text-[10.5px] text-zinc-600 lg:flex">
          <span className="inline-flex items-center gap-1.5">
            <Activity className="size-3" />
            Local & offline · {engine?.backends?.label || "Native runtime"}
          </span>
          <span>
            {system?.platform ? `${system.platform.os} ${system.platform.arch} · Python ${system.platform.python_version}` : ""}
          </span>
        </footer>
      </div>
    </div>
  );
}

export function NotFound() {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center text-center">
      <div className="mb-5 flex size-14 items-center justify-center rounded-2xl border border-white/[0.08] bg-white/[0.04] text-violet-300">
        <AudioLines className="size-6" />
      </div>
      <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-violet-300/80">404</p>
      <h1 className="mt-2 text-2xl font-semibold tracking-[-0.03em]">Page not found</h1>
      <p className="mt-2 max-w-sm text-sm text-muted-foreground">
        The studio page you were looking for does not exist. Return to the dashboard to continue.
      </p>
      <Button className="mt-6" onClick={() => (window.location.href = "/")}>
        Back to dashboard
      </Button>
    </div>
  );
}
