"""Real system resource monitoring (CPU, memory, thermal, disk)."""
from __future__ import annotations

import json
import logging
import os
import platform
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import psutil

from ..core.constants import VERSION
from ..core.paths import (
    BENCHMARKS_FILE,
    MODEL_DIR,
    OUTPUTS_DIR,
    ROOT,
    VOICES_DIR,
)
from ..core.platform_info import ffmpeg_path, platform_summary

log = logging.getLogger("pockettts.system")


def _iso_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _dir_size(path: Path) -> int | None:
    if not path.exists():
        return 0
    total = 0
    try:
        for dirpath, _dirnames, filenames in os.walk(path):
            for name in filenames:
                try:
                    total += os.path.getsize(os.path.join(dirpath, name))
                except OSError:
                    pass
    except OSError:
        return None
    return total


def _cpu_model() -> str | None:
    try:
        if Path("/proc/cpuinfo").is_file():
            for line in Path("/proc/cpuinfo").read_text(encoding="utf-8", errors="replace").splitlines():
                if line.lower().startswith(("model name", "hardware", "processor\t: ")) and ":" in line:
                    value = line.split(":", 1)[1].strip()
                    if value and not value.isdigit():
                        return value[:80]
        return platform.processor() or None
    except OSError:
        return None


def _current_freq_mhz() -> float | None:
    try:
        freq = psutil.cpu_freq()
        if freq and freq.current:
            return round(float(freq.current), 1)
    except Exception:
        pass
    return None


def _thermal_zones() -> list[dict[str, Any]]:
    zones: list[dict[str, Any]] = []
    seen: set[str] = set()

    def add(name: str, celsius: float) -> None:
        if -40.0 < celsius < 200.0 and name not in seen:
            seen.add(name)
            zones.append({"name": name[:40], "celsius": round(celsius, 1)})

    # psutil knows about common Linux/macOS sensor interfaces.
    try:
        sensors = psutil.sensors_temperatures(fahrenheit=False) or {}
        for chip, entries in sensors.items():
            for idx, entry in enumerate(entries):
                label = entry.label or f"{chip}-{idx}"
                current = entry.current if entry.current is not None else entry.high
                if current is not None:
                    add(label, float(current))
    except Exception:
        pass

    # Linux sysfs thermal zones (works on many ARM boards and Termux).
    thermal_root = Path("/sys/class/thermal")
    try:
        if thermal_root.is_dir():
            for zone in sorted(thermal_root.glob("thermal_zone*")):
                try:
                    raw = (zone / "temp").read_text(encoding="utf-8").strip()
                    temp = float(raw)
                    if temp > 1000:
                        temp /= 1000.0
                    zone_type = ""
                    try:
                        zone_type = (zone / "type").read_text(encoding="utf-8").strip()
                    except OSError:
                        pass
                    add(zone_type or zone.name, temp)
                except (OSError, ValueError):
                    continue
    except OSError:
        pass
    return zones[:12]


def _thermal_status(max_c: float | None) -> str:
    if max_c is None:
        return "unavailable"
    if max_c >= 75.0:
        return "critical"
    if max_c >= 60.0:
        return "hot"
    if max_c >= 45.0:
        return "warm"
    return "normal"


def _battery_info() -> dict[str, Any] | None:
    try:
        battery = psutil.sensors_battery()
        if battery is None:
            return None
        return {
            "percent": round(float(battery.percent), 1),
            "plugged": bool(battery.power_plugged),
            "secsleft": None if battery.power_plugged else (int(battery.secsleft) if battery.secsleft and battery.secsleft > 0 else None),
        }
    except Exception:
        return None


class SystemMonitor:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._started_at = time.time()
        self._process = psutil.Process(os.getpid())
        self._cpu_percent = 0.0
        self._per_core: list[float] = []
        self._process_cpu = 0.0
        self._memory: dict[str, Any] = {}
        self._thermal: list[dict[str, Any]] = []
        self._thermal_sampled = 0.0
        self._battery: dict[str, Any] | None = None
        self._disk_cache: tuple[float, dict[str, Any]] = (0.0, {})
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        self._interval = 1.0

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        # Prime psutil's CPU counters before starting the sampler.
        try:
            psutil.cpu_percent(interval=None)
            psutil.cpu_percent(interval=None, percpu=True)
            self._process.cpu_percent(interval=None)
        except Exception:
            pass
        self._sample(force_thermal=True)
        self._stop.clear()
        self._thread = threading.Thread(target=self._run, name="system-monitor", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=2.0)

    def _run(self) -> None:
        while not self._stop.wait(self._interval):
            try:
                self._sample(force_thermal=False)
            except Exception:  # pragma: no cover - defensive
                log.exception("System monitor sample failed")

    def _sample(self, force_thermal: bool = False) -> None:
        try:
            cpu = float(psutil.cpu_percent(interval=None))
            per_core = [float(v) for v in psutil.cpu_percent(interval=None, percpu=True)]
            proc_cpu = float(self._process.cpu_percent(interval=None))
            vm = psutil.virtual_memory()
            sm = psutil.swap_memory()
        except Exception:
            return
        now = time.monotonic()
        thermal: list[dict[str, Any]] | None = None
        if force_thermal or not self._thermal_sampled or now - self._thermal_sampled >= 3.0:
            thermal = _thermal_zones()
            battery = _battery_info()
            self._thermal_sampled = now
        else:
            battery = self._battery
        with self._lock:
            self._cpu_percent = cpu
            self._per_core = per_core
            self._process_cpu = proc_cpu
            self._memory = {
                "total_bytes": int(vm.total),
                "used_bytes": int(vm.total - vm.available),
                "available_bytes": int(vm.available),
                "percent": round(float(vm.percent), 1),
                "swap_total_bytes": int(sm.total),
                "swap_used_bytes": int(sm.used),
            }
            if thermal is not None:
                self._thermal = thermal
                self._battery = battery

    def _disk_info(self) -> dict[str, Any]:
        now = time.monotonic()
        cached_at, cached = self._disk_cache
        if cached and now - cached_at < 10.0:
            return cached
        try:
            usage = psutil.disk_usage(str(ROOT))
            free = int(usage.free)
            total = int(usage.total)
        except Exception:
            free = None
            total = None
        info = {
            "free_bytes": free,
            "total_bytes": total,
            "project_bytes": _dir_size(ROOT),
            "models_bytes": _dir_size(MODEL_DIR),
            "voices_bytes": _dir_size(VOICES_DIR),
            "outputs_bytes": _dir_size(OUTPUTS_DIR),
        }
        self._disk_cache = (now, info)
        return info

    def snapshot(self) -> dict[str, Any]:
        with self._lock:
            cpu = self._cpu_percent
            per_core = list(self._per_core)
            proc_cpu = self._process_cpu
            memory = dict(self._memory)
            thermal = list(self._thermal)
            battery = dict(self._battery) if self._battery else None
        process: dict[str, Any] = {}
        try:
            with self._process.oneshot():
                mi = self._process.memory_info()
                process = {
                    "pid": self._process.pid,
                    "rss_bytes": int(mi.rss),
                    "vms_bytes": int(getattr(mi, "vms", 0)),
                    "cpu_percent": round(proc_cpu, 1),
                    "threads": self._process.num_threads(),
                    "uptime_seconds": round(time.time() - self._process.create_time(), 1),
                    "python_version": platform.python_version(),
                }
        except Exception:
            pass
        max_c = max((z["celsius"] for z in thermal), default=None)
        max_zone = max(thermal, key=lambda z: z["celsius"])["name"] if thermal else None
        thermal_info = {
            "available": bool(thermal),
            "max_celsius": max_c,
            "max_zone": max_zone,
            "status": _thermal_status(max_c),
            "zones": thermal,
            "note": (
                None
                if thermal
                else "No readable thermal sensors were exposed by the operating system."
            ),
        }
        try:
            load_avg = list(os.getloadavg())
        except (OSError, AttributeError):
            load_avg = None
        count_logical = psutil.cpu_count(logical=True) or os.cpu_count() or 1
        count_physical = psutil.cpu_count(logical=False)
        return {
            "timestamp": _iso_now(),
            "uptime_seconds": round(time.time() - self._started_at, 1),
            "cpu": {
                "percent": round(cpu, 1),
                "per_core_percent": [round(v, 1) for v in per_core],
                "count_logical": count_logical,
                "count_physical": count_physical,
                "load_avg": [round(v, 2) for v in load_avg] if load_avg else None,
                "frequency_mhz": _current_freq_mhz(),
                "model": _cpu_model(),
            },
            "memory": memory,
            "process": process,
            "thermal": thermal_info,
            "battery": battery,
            "disk": self._disk_info(),
            "platform": platform_summary(),
            "tools": {
                "ffmpeg_available": bool(ffmpeg_path()),
                "ffprobe_available": bool(ffmpeg_path()),
            },
            "app_version": VERSION,
        }


# ---------------------------------------------------------------------------
# Benchmarks (stored in config/benchmarks.json)
# ---------------------------------------------------------------------------

class BenchmarkStore:
    def __init__(self, path: Path = BENCHMARKS_FILE) -> None:
        self._path = path
        self._lock = threading.Lock()
        self._items: list[dict[str, Any]] = self._load()

    def _load(self) -> list[dict[str, Any]]:
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
            if isinstance(data, list):
                return [item for item in data if isinstance(item, dict)][:100]
        except (OSError, ValueError):
            pass
        return []

    def _save(self) -> None:
        self._path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self._path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(self._items, indent=2) + "\n", encoding="utf-8")
        tmp.replace(self._path)

    def add(self, item: dict[str, Any]) -> None:
        with self._lock:
            self._items.insert(0, item)
            self._items = self._items[:100]
            self._save()

    def list(self) -> list[dict[str, Any]]:
        with self._lock:
            return list(self._items)

    def clear(self) -> None:
        with self._lock:
            self._items = []
            self._save()


MONITOR = SystemMonitor()
BENCHMARKS = BenchmarkStore()
