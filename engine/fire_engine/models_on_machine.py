"""Models on this machine: what is loaded, what it really holds in memory, how long it has been idle, and unloading it.

An overview of every local model loaded on the machine, Fire's own and anyone else's,
with a way to unload what isn't in use, and a way to learn what each model really costs and what can sit beside what.
Orca's status-bar resource manager (memory per session, the footprint figure, stop with a confirm) and Hermes's voice
lifecycle (keep-warm timer, unload after idle) are the references.

Sources, each reporting what it knows and each able to unload what it reports:

* ``fire``: this engine's own workers (``Resources.siblings``) and the engine itself
  (Kokoro lives inside it). Unload closes the worker; the next use starts it again.
* ``omlx``, ``ollama``, ``lmstudio``: model servers with an API that lists loaded models and unloads one.
* ``process``: anything else big that loads a model (by what its command line names), measured by its footprint.
  "Quit" sends it SIGTERM, behind its own confirm in the page.

Memory is the macOS *footprint* (what Activity Monitor shows), never RSS: an MLX model keeps most of its weights in
GPU-wired memory RSS doesn't count (an oMLX server showed 5.5 GB RSS for a 29 GB footprint). Elsewhere it is RSS,
said so (``bytesKind``), and while the panel is open the GPU memory a program holds (a model's weights on the card,
which RSS leaves out) is its own figure, ``gpuBytes``, from the platform layer's GPU reading
(``machine_readings.gpu``: mactop on the Mac, Windows' own counters, NVML or the Linux kernel's), or the reason there
is none here.

Idle unload covers Fire's own workers only (other apps keep their own policies): a worker idle for the set minutes is
closed, except the one the current voice uses (``Resources.chosen``), a pinned one, and one still warming.

Unload on a model oMLX is still loading: oMLX accepts an unload only once the load has finished (it answers 400 "Model
not loaded" until then, 409 "Model still loading" just after) and has no way to cancel a load. So the press is kept: the
row says "unloading after it loads", Fire watches ``/v1/models/status`` and unloads it when the load is done. An unload
that fails anyway says why on its row, in plain words (``UnloadFailed``).

The ledger (``models-seen.json`` in the state folder) keeps each model's peak footprint as measured on this machine,
so the page can set what a model really took beside the catalog's figure.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import ipaddress
import re
import shutil
import signal
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from fastapi import Request
from fastapi.responses import JSONResponse

from fire_engine.desktop_platform import download_tls_context
from fire_engine.machine_readings import gpu as read_gpu, machine, process_table, usage_of, worked_by

logger = logging.getLogger(__name__)

GB = 1024**3
#: A process this big that names a model in its command line is listed (Fire's own and the servers' always are).
PROCESS_FLOOR = 1 * GB
#: CPU seconds a process may spend between samples and still count as idle (a warm worker polls a little).
ACTIVE_CPU_S = 0.25
#: How often the idle policy samples (and the ledger learns).
POLICY_EVERY_S = 30.0
IDLE_CHOICES = (0, 5, 10, 30, 60)  # minutes; 0 = never
DEFAULT_IDLE_MINUTES = 10
HTTP_TIMEOUT_S = 0.8
#: An unload pressed while a model loads: how often Fire looks whether the load is done, and how long it keeps looking.
LOAD_POLL_S = 2.0
LOAD_WAIT_S = 30 * 60
#: Readings in a row the server may miss while Fire waits before Fire gives up (about half a minute at LOAD_POLL_S).
LOAD_MISSES = 15
#: What a source's ``unload`` returns when the server will take the unload only after the load it is doing now.
AFTER_LOAD = "after-load"

MODEL_HINT = re.compile(
    r"(mlx|torch|transformers|llama|gguf|ggml|safetensors|whisper|parakeet|nemotron|kokoro|chatterbox|voxcpm|fish|"
    r"kitten|ollama|vllm|diffusers|onnx|huggingface|tts_worker|asr|stt|lmstudio|lm studio|omlx)",
    re.IGNORECASE,
)


# ── idle timing ─────────────────────────────────────────────────────────────


class IdleClock:
    """When each process last did work, from its CPU time between samples (works for any process, any source)."""

    def __init__(self, now: Callable[[], float] = time.monotonic) -> None:
        self._now = now
        self._seen: dict[int, tuple[float, float, float]] = {}  # pid -> (cpu seconds, sampled at, last active at)

    def sample(self, pid: int, cpu: float) -> float | None:
        """Record ``pid``'s CPU time; how long it has been idle, in seconds (None on first sight: not known yet).

        Active between two samples = more than ``ACTIVE_CPU_S`` of CPU and more than 2% of a core over the gap, so a
        warm worker's small polls never add up to "busy", however often the page reads."""
        now = self._now()
        was = self._seen.get(pid)
        if was is None or cpu < was[0]:
            self._seen[pid] = (cpu, now, now)
            return None
        spent, gap = cpu - was[0], max(now - was[1], 1e-6)
        active = spent > ACTIVE_CPU_S and spent / gap > 0.02
        last_active = now if active else was[2]
        self._seen[pid] = (cpu, now, last_active)
        return now - last_active

    def forget(self, alive: set[int]) -> None:
        for pid in list(self._seen):
            if pid not in alive:
                del self._seen[pid]


# ── the ledger ──────────────────────────────────────────────────────────────


class Ledger:
    """Each model's peak memory as measured here: ``{key: {name, source, peakBytes, lastBytes, seenAt}}``."""

    def __init__(self, path: Path | None) -> None:
        self.path = path
        self.rows: dict[str, dict] = {}
        self._dirty = False
        self._written = 0.0
        if path is not None:
            try:
                self.rows = json.loads(path.read_text())
            except (OSError, ValueError):
                self.rows = {}

    def note(self, key: str, name: str, source: str, size: int | None) -> None:
        if not size:
            return
        row = self.rows.setdefault(key, {"name": name, "source": source, "peakBytes": 0})
        row.update(name=name, source=source, lastBytes=size, seenAt=int(time.time()))
        if size > row.get("peakBytes", 0):
            row["peakBytes"] = size
            self._dirty = True

    def flush(self, force: bool = False) -> None:
        if self.path is None or not (self._dirty or force) and time.monotonic() - self._written < 300:
            return
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_suffix(".tmp")
            tmp.write_text(json.dumps(self.rows, indent=1, sort_keys=True))
            tmp.replace(self.path)
            self._dirty, self._written = False, time.monotonic()
        except OSError as exc:
            logger.debug("models: ledger not written (%s)", exc)

    def peak(self, key: str) -> int | None:
        row = self.rows.get(key)
        return int(row["peakBytes"]) if row and row.get("peakBytes") else None


# ── sources ─────────────────────────────────────────────────────────────────


@dataclass
class Row:
    id: str
    source: str
    name: str
    detail: str = ""
    bytes: int | None = None
    bytesKind: str = "footprint"
    pid: int | None = None
    idleSeconds: float | None = None
    chosen: bool = False
    state: str = "loaded"
    action: str | None = "unload"
    actionLabel: str = "Unload"
    confirm: bool = False
    catalogGb: float | None = None
    gpuPercent: float | None = None
    #: GPU memory it holds (off the Mac, where RSS leaves it out), while the panel is open.
    gpuBytes: int | None = None
    peakBytes: int | None = None
    #: Unload was pressed while it loads: it unloads when the load is done.
    unloadPending: bool = False
    #: Why the last unload didn't happen, in plain words (until the next press).
    unloadError: str | None = None
    ledgerKey: str = ""
    extra: dict = field(default_factory=dict)

    def view(self, pinned: set[str]) -> dict:
        out = {k: v for k, v in self.__dict__.items() if k not in ("extra", "ledgerKey")}
        out["pinned"] = self.id in pinned
        return out


def _is_loopback(url: str) -> bool:
    """True when the URL's parsed host is this machine's loopback: the literal ``localhost`` (an optional root dot
    allowed), an IPv4 address in 127.0.0.0/8, or ``::1``. Any other name, even one ending in ``.localhost``, is not."""
    try:
        host = (urllib.parse.urlsplit(url).hostname or "").lower()
    except ValueError:
        return False
    if host in ("localhost", "localhost."):
        return True
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    return address == ipaddress.IPv6Address("::1") or (
        isinstance(address, ipaddress.IPv4Address) and address in ipaddress.ip_network("127.0.0.0/8"))


class _LoopbackBypassProxyHandler(urllib.request.ProxyHandler):
    """The usual proxy handler (current system/HTTP proxy settings) except that a loopback URL is never proxied.
    The test is made on every request the opener makes, so a redirect from a local server to a remote address is
    proxied like any other remote request. On Windows urllib reads the registry's proxy, which can't reach this
    machine's 127.0.0.1."""

    def proxy_open(self, req, proxy, type):
        if _is_loopback(req.full_url):
            return None  # let the next handler open it directly
        return super().proxy_open(req, proxy, type)


def _local_opener() -> urllib.request.OpenerDirector:
    # Built per call so the proxy settings are the ones in force now. Only this opener is affected: no proxy env
    # variable and no ``urllib.request`` global opener is touched.
    return urllib.request.build_opener(_LoopbackBypassProxyHandler())


def _http(url: str, *, method: str = "GET", body: dict | None = None, key: str | None = None,
          timeout: float = HTTP_TIMEOUT_S) -> Any:
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(url, data=data, method=method)
    request.add_header("Content-Type", "application/json")
    if key:
        request.add_header("Authorization", f"Bearer {key}")
    # A local server is dialled directly; a model server the user configured elsewhere (OLLAMA_HOST) keeps the
    # proxy settings the rest of the machine uses.
    if _is_loopback(url):
        opened = _local_opener().open(request, timeout=timeout)
    else:
        context = download_tls_context() if url.lower().startswith("https:") else None
        opened = urllib.request.urlopen(request, timeout=timeout, context=context)  # noqa: S310
    with opened as response:
        raw = response.read()
    return json.loads(raw) if raw else {}


class UnloadFailed(Exception):
    """An unload that didn't happen; its text says why in plain words, for the model's row."""


def _server_said(exc: urllib.error.HTTPError) -> str:
    """The server's own words in an error answer: OpenAI's ``{"error": {"message"}}`` (oMLX's /v1 routes),
    FastAPI's ``{"detail"}``, Ollama's ``{"error": "..."}``; empty when it gave none."""
    try:
        body = json.loads(exc.read() or b"{}")
    except (OSError, ValueError):
        return ""
    if not isinstance(body, dict):
        return ""
    error = body.get("error")
    said = error.get("message") if isinstance(error, dict) else error or body.get("detail")
    return str(said).strip() if said else ""


def _plain(label: str, exc: BaseException) -> str:
    """Why talking to a model server failed, in words for the panel (the technical reason goes to the log)."""
    if isinstance(exc, urllib.error.HTTPError):
        if exc.code in (401, 403):
            return f"{label} didn't accept Fire's key."
        said = getattr(exc, "said", None) or _server_said(exc)
        return f"{label} said: {said}" if said else f"{label} answered with error {exc.code}."
    reason = exc.reason if isinstance(exc, urllib.error.URLError) else exc
    if isinstance(reason, (TimeoutError, subprocess.TimeoutExpired)) or "timed out" in str(reason):
        return f"{label} didn't answer in time."
    if isinstance(reason, ConnectionRefusedError):
        return f"{label} isn't running."
    return f"{label} couldn't be reached ({reason})."


class OmlxSource:
    """oMLX (an MLX server for Apple Silicon): ``/v1/models/status`` lists each model with its size and last access;
    ``POST /v1/models/{id}/unload`` unloads one. Each install's settings say its port and key.

    oMLX takes an unload only once a load is done: while ``is_loading`` it answers 400 "Model not loaded" (409 "Model
    still loading" in the moment after), and nothing in its API cancels a load (oMLX 0.7.3). ``unload`` then says
    ``AFTER_LOAD`` and ``load_state`` tells the waiter when the load is over."""

    id, label = "omlx", "oMLX"
    process_hint = re.compile(r"omlx", re.IGNORECASE)

    def __init__(self, homes: list[Path] | None = None, http=_http) -> None:
        env = os.environ.get("OMLX_HOME")
        base = Path.home()
        self.homes = homes if homes is not None else [p for p in (
            Path(env) if env else None, base / ".omlx", base / ".local" / "share" / "local-ai" / "omlx") if p]
        self.http = http

    def _servers(self) -> list[tuple[int, str | None]]:
        found, seen = [], set()
        for home in self.homes:
            try:
                settings = json.loads((home / "settings.json").read_text())
            except (OSError, ValueError):
                continue
            port = (settings.get("server") or {}).get("port")
            if not isinstance(port, int) or port in seen:
                continue
            seen.add(port)
            key = (settings.get("auth") or {}).get("api_key")
            try:
                key = key or (home / "api-key").read_text().strip()
            except OSError:
                pass
            found.append((port, key or None))
        return found

    def rows(self) -> tuple[list[Row], bool]:
        rows, reachable = [], False
        for port, key in self._servers():
            try:
                status = self.http(f"http://127.0.0.1:{port}/v1/models/status", key=key)
            except (OSError, ValueError, urllib.error.URLError):
                continue
            reachable = True
            for model in status.get("models") or []:
                if not (model.get("loaded") or model.get("is_loading")):
                    continue
                last = model.get("last_access")
                rows.append(Row(
                    id=f"omlx:{port}:{model.get('id')}", source=self.id, name=str(model.get("id")),
                    detail=f"oMLX · port {port} · {model.get('model_type') or model.get('engine_type') or 'model'}",
                    bytes=model.get("actual_size") or model.get("estimated_size"), bytesKind="reported",
                    idleSeconds=max(0.0, time.time() - float(last)) if last else None,
                    state="loading" if model.get("is_loading") else "loaded",
                    ledgerKey=f"omlx:{model.get('id')}", extra={"port": port, "key": key, "model": model.get("id")},
                ))
        return rows, reachable

    def load_state(self, row: Row) -> str:
        """"loading", "loaded", or "gone" (not loaded: unloaded, a load that failed, or no longer listed), as oMLX says
        now. Raises when oMLX can't be read."""
        status = self.http(f"http://127.0.0.1:{row.extra['port']}/v1/models/status", key=row.extra.get("key"))
        model = next((m for m in status.get("models") or [] if m.get("id") == row.extra["model"]), None)
        if model is None:
            return "gone"
        return "loading" if model.get("is_loading") else "loaded" if model.get("loaded") else "gone"

    def unload(self, row: Row) -> str | None:
        """Unload it now; ``AFTER_LOAD`` when oMLX is still loading it; None too when it isn't loaded any more."""
        model = urllib.request.quote(str(row.extra["model"]), safe="")
        try:
            self.http(f"http://127.0.0.1:{row.extra['port']}/v1/models/{model}/unload", method="POST", body={},
                      key=row.extra.get("key"), timeout=30)
            return None
        except urllib.error.HTTPError as exc:
            if exc.code not in (400, 404, 409):
                raise
            exc.said = _server_said(exc)  # read once: the body can't be read again for the message
            try:
                state = self.load_state(row)
            except (OSError, ValueError):
                raise exc from None
            if state == "loading":
                return AFTER_LOAD
            if state == "gone":
                return None
            raise


class OllamaSource:
    """Ollama: ``/api/ps`` lists loaded models; a request with ``keep_alive: 0`` unloads one."""

    id, label = "ollama", "Ollama"
    process_hint = re.compile(r"\bollama\b", re.IGNORECASE)

    def __init__(self, http=_http) -> None:
        host = os.environ.get("OLLAMA_HOST", "127.0.0.1:11434").removeprefix("http://").rstrip("/")
        self.base = f"http://{host if ':' in host else host + ':11434'}"
        self.http = http

    def rows(self) -> tuple[list[Row], bool]:
        try:
            ps = self.http(f"{self.base}/api/ps")
        except (OSError, ValueError, urllib.error.URLError):
            return [], False
        rows = []
        for model in ps.get("models") or []:
            name = str(model.get("name") or model.get("model"))
            rows.append(Row(id=f"ollama:{name}", source=self.id, name=name,
                            detail=f"Ollama · {(model.get('details') or {}).get('parameter_size') or 'model'}",
                            bytes=model.get("size_vram") or model.get("size"), bytesKind="reported",
                            ledgerKey=f"ollama:{name}", extra={"model": name}))
        return rows, True

    def unload(self, row: Row) -> None:
        self.http(f"{self.base}/api/generate", method="POST", body={"model": row.extra["model"], "keep_alive": 0},
                  timeout=30)


class LmStudioSource:
    """LM Studio: ``lms ps --json`` lists loaded models; ``lms unload <identifier>`` unloads one.

    ``lms`` starts LM Studio as a service when it isn't running, so Fire calls it only while an LM Studio process is
    already in the process table (``running``), never to find out, and for the user's own Unload press."""

    id, label = "lmstudio", "LM Studio"
    process_hint = re.compile(r"lm studio|lmstudio|\.lmstudio", re.IGNORECASE)
    #: LM Studio's app (Mac, Windows, Linux AppImage) or its headless service, in a process's command line.
    running_hint = re.compile(r"lm[ _-]?studio|\.lmstudio|llmster", re.IGNORECASE)

    def __init__(self, run=subprocess.run, lms: str | None = None, table=process_table) -> None:
        self.run = run
        self.lms = lms or shutil.which("lms") or str(Path.home() / ".lmstudio" / "bin" / "lms")
        self.table = table

    def running(self) -> bool:
        """An LM Studio process is running now, read from the process table alone (lms and its port are never asked)."""
        try:
            table = self.table()
        except Exception:
            return False
        return any(pid != os.getpid() and self.running_hint.search(cmd or "") for pid, (_pp, cmd) in table.items())

    def rows(self) -> tuple[list[Row], bool]:
        from fire_engine import preview_mode

        if not Path(self.lms).exists() or preview_mode.on():  # a read-only preview never starts LM Studio's CLI
            return [], False
        if not self.running():  # lms would start LM Studio: with none running there is nothing loaded to list
            return [], False
        try:
            out = self.run([self.lms, "ps", "--json"], capture_output=True, text=True, timeout=5).stdout
            models = json.loads(out or "[]")
        except (OSError, ValueError, subprocess.SubprocessError):
            return [], False
        rows = []
        for model in models if isinstance(models, list) else []:
            ident = str(model.get("identifier") or model.get("modelKey") or model.get("path"))
            rows.append(Row(id=f"lmstudio:{ident}", source=self.id, name=ident,
                            detail=f"LM Studio · {model.get('type') or model.get('architecture') or 'model'}",
                            bytes=model.get("sizeBytes"), bytesKind="reported",
                            ledgerKey=f"lmstudio:{model.get('modelKey') or ident}", extra={"identifier": ident}))
        return rows, True

    def unload(self, row: Row) -> None:
        done = self.run([self.lms, "unload", row.extra["identifier"]], capture_output=True, text=True, timeout=30)
        if done.returncode:  # lms printed why; without this a failed unload was reported as done
            said = " ".join(str(done.stderr or done.stdout or "").split())[:200]
            raise UnloadFailed(f"LM Studio said: {said}" if said else "LM Studio couldn't unload it.")


SERVERS = (OmlxSource, OllamaSource, LmStudioSource)


# ── Fire's own ──────────────────────────────────────────────────────────────


def _fire_label(key: str) -> tuple[str, str, float | None]:
    """(name, kind, catalog GB) for one of Fire's worker keys."""
    from fire_engine.voice_boxes import BY_ID

    if key.endswith("_tts"):
        box = key.removesuffix("_tts")
        kind = "voice"
    else:
        from fire_engine.chat_speech import EARS_OF

        stack = key
        box = EARS_OF.get(stack) or next((ears for sid, ears in EARS_OF.items() if stack.endswith(sid)), stack)
        kind = "ears"
    found = BY_ID.get(box)
    catalog = found.memory_gb[1] if found is not None and found.memory_gb else None
    return (found.label if found is not None else box), kind, catalog


def fire_workers(resources) -> dict[str, Any]:
    """{key: worker} for every worker of this engine that can hold a model (closed ones included)."""
    workers = dict(getattr(resources, "siblings", {}) or {})
    return workers


def _alive_pid(worker) -> int | None:
    process = getattr(worker, "_process", None)
    if process is None:
        return None
    try:
        return process.pid if process.poll() is None else None
    except Exception:
        return None


# ── the snapshot ────────────────────────────────────────────────────────────


class Models:
    """The machine's models, Fire's idle policy, and the ledger; one per engine."""

    def __init__(self, resources, state_root: Path | None, *, servers=None, table=process_table, usage=usage_of,
                 machine_facts=machine, now: Callable[[], float] = time.monotonic, kill=os.kill,
                 gpu: Callable[[], dict] = read_gpu) -> None:
        self.resources = resources
        self.state_root = state_root
        self.servers = list(servers) if servers is not None else [cls() for cls in SERVERS]
        self.table = table
        self.usage = usage
        self.machine_facts = machine_facts
        self.now = now
        self.kill = kill
        self.clock = IdleClock(now)
        self.ledger = Ledger(state_root / "models-seen.json" if state_root else None)
        self.settings_path = state_root / "models-settings.json" if state_root else None
        self.idle_minutes, self.pinned = DEFAULT_IDLE_MINUTES, set()
        self._load_settings()
        self._lock = threading.Lock()
        self._last: tuple[float, dict, dict[str, Row]] | None = None
        self._last_servers = False
        self.unloaded_log: list[dict] = []
        self.gpu = gpu
        self.load_poll_s, self.load_wait_s = LOAD_POLL_S, LOAD_WAIT_S
        #: Unloads waiting for a load to finish ({row id: its waiter}) and why the last unload of a row failed.
        self._after_load: dict[str, threading.Thread] = {}
        self._unload_errors: dict[str, str] = {}
        #: Where a change made in the background is announced (mount adds the app's view changes).
        self.feeds: list = []

    # settings
    def _load_settings(self) -> None:
        if self.settings_path is None:
            return
        try:
            saved = json.loads(self.settings_path.read_text())
        except (OSError, ValueError):
            return
        if saved.get("idleMinutes") in IDLE_CHOICES:
            self.idle_minutes = int(saved["idleMinutes"])
        self.pinned = {str(p) for p in saved.get("pinned") or []}

    def _save_settings(self) -> None:
        if self.settings_path is None:
            return
        try:
            self.settings_path.parent.mkdir(parents=True, exist_ok=True)
            self.settings_path.write_text(json.dumps({"idleMinutes": self.idle_minutes, "pinned": sorted(self.pinned)}))
        except OSError as exc:
            logger.debug("models: settings not written (%s)", exc)

    def set_policy(self, *, idle_minutes: int | None = None, pin: str | None = None, unpin: str | None = None) -> None:
        with self._lock:
            if idle_minutes is not None:
                if idle_minutes not in IDLE_CHOICES:
                    raise ValueError(f"idle minutes must be one of {IDLE_CHOICES}")
                self.idle_minutes = idle_minutes
            if pin:
                self.pinned.add(pin)
            if unpin:
                self.pinned.discard(unpin)
            self._save_settings()
            self._last = None

    # reading
    def _fire_rows(self, table: dict[int, tuple[int, str]]) -> tuple[list[Row], set[int]]:
        rows, pids = [], set()
        chosen = set(getattr(self.resources, "chosen", set()) or set())
        warm = getattr(self.resources, "warm_status", {}) or {}
        touched = getattr(self.resources, "touched", {}) or {}
        me = os.getpid()
        engine_use = self.usage(me)
        pids.add(me)
        if engine_use:
            rows.append(Row(id="fire:engine", source="fire", name="Fire",
                            detail="always loaded",
                            bytes=engine_use[0], bytesKind=engine_use[2], pid=me, action=None, actionLabel="",
                            chosen=True, catalogGb=self._catalog("kokoro"), ledgerKey="fire:engine"))
        for key, worker in sorted(fire_workers(self.resources).items()):
            pid = _alive_pid(worker)
            if pid is None:
                continue
            pids.add(pid)
            pid = worked_by(pid, table)
            pids.add(pid)
            name, kind, catalog = _fire_label(key)
            use = self.usage(pid)
            idle = self.clock.sample(pid, use[1]) if use else None
            if key in touched:
                since = max(0.0, self.now() - touched[key])
                idle = since if idle is None else min(idle, since)
            status = str(warm.get(key, ""))
            rows.append(Row(id=f"fire:{key}", source="fire", name=name,
                            detail="voice" if kind == "voice" else "speech recognition",
                            bytes=use[0] if use else None, bytesKind=use[2] if use else "footprint", pid=pid,
                            idleSeconds=idle, chosen=key in chosen,
                            state="warming" if status == "warming" else "loaded", catalogGb=catalog,
                            ledgerKey=f"fire:{key}", extra={"key": key}))
        # Children of this engine that aren't a known worker (a download, a check) are Fire's too, not "elsewhere".
        for pid, (ppid, _command) in table.items():
            if ppid == me:
                pids.add(pid)
        return rows, pids

    def _catalog(self, box_id: str) -> float | None:
        from fire_engine.voice_boxes import BY_ID

        box = BY_ID.get(box_id)
        return box.memory_gb[1] if box is not None and box.memory_gb else None

    def _process_rows(self, table, claimed: set[int], server_pids: set[int], on_gpu: dict[int, int]) -> list[Row]:
        """Big processes that name a model; big counts the GPU memory it holds too (``on_gpu``, while the panel is
        open), since off the Mac a model's weights on the card are no part of its RSS."""
        rows = []
        for pid, (_ppid, command) in table.items():
            if pid in claimed or pid in server_pids or not command:
                continue
            if not MODEL_HINT.search(command):
                continue
            use = self.usage(pid)
            if not use or use[0] + on_gpu.get(pid, 0) < PROCESS_FLOOR:
                continue
            idle = self.clock.sample(pid, use[1])
            name, detail = _describe(command, table.get(_ppid, (0, ""))[1], _ppid)
            rows.append(Row(id=f"process:{pid}", source="process", name=name, detail=detail, bytes=use[0],
                            bytesKind=use[2], pid=pid, idleSeconds=idle, action="quit", actionLabel="Quit",
                            confirm=True))
        return rows

    def snapshot(self, *, fresh: bool = False, with_gpu: bool = False, servers: bool = True) -> dict:
        """The view. ``servers``: also ask the model servers (the open panel and the user's own presses); Fire's
        background passes leave them be."""
        gpu = self.gpu() if with_gpu else None
        on_gpu = {pid: held.get("bytes") or 0 for pid, held in ((gpu or {}).get("processes") or {}).items()}
        with self._lock:
            if (not fresh and self._last is not None and self.now() - self._last[0] < 2.0 and not with_gpu
                    and (self._last_servers or not servers)):
                return self._last[1]
            table = self.table()
            fire_rows, fire_pids = self._fire_rows(table)
            sources, rows = [], list(fire_rows)
            server_pids: set[int] = set()
            pids_of: dict[str, set[int]] = {}
            for server in self.servers if servers else ():
                server_rows, reachable = server.rows()
                pids = {pid for pid, (_pp, cmd) in table.items() if pid not in fire_pids and server.process_hint.search(cmd)}
                held = sum((self.usage(pid) or (0,))[0] for pid in pids)
                pids_of[server.id] = pids
                if reachable or server_rows:
                    server_pids |= pids  # the server's own rows stand for its processes
                    if server_rows and held and len(server_rows) == 1:
                        server_rows[0].extra["held"] = held
                sources.append({"id": server.id, "label": server.label, "reachable": reachable,
                                "heldBytes": held or None, "models": len(server_rows)})
                rows.extend(server_rows)
            rows.extend(self._process_rows(table, fire_pids, server_pids, on_gpu))
            self.clock.forget(set(table) | {os.getpid()})
            by_id = {}
            for row in rows:
                if row.ledgerKey:
                    self.ledger.note(row.ledgerKey, row.name, row.source, row.extra.get("held") or row.bytes)
                    row.peakBytes = self.ledger.peak(row.ledgerKey)
                row.unloadPending = row.id in self._after_load
                row.unloadError = self._unload_errors.get(row.id)
                by_id[row.id] = row
            for gone in set(self._unload_errors) - set(by_id):  # a failure is said on its row; no row, nothing to say
                self._unload_errors.pop(gone, None)
            self.ledger.flush()
            if gpu and gpu.get("processes") is not None:
                gpu = self._place_gpu(gpu, rows, sources, pids_of, table)
            view = {
                "machine": self.machine_facts(),
                "policy": {"idleMinutes": self.idle_minutes, "choices": list(IDLE_CHOICES), "scope": "fire"},
                "sources": [{"id": "fire", "label": "Fire", "reachable": True,
                             "heldBytes": sum(r.bytes or 0 for r in fire_rows) or None, "models": len(fire_rows)},
                            *sources, {"id": "process", "label": "Other programs", "reachable": True,
                                       "heldBytes": None, "models": sum(r.source == "process" for r in rows)}],
                "models": [r.view(self.pinned) for r in rows],
                "unloaded": self.unloaded_log[-8:],
                **({"gpu": gpu} if gpu is not None else {}),
                "readAt": int(time.time() * 1000),
            }
            self._last, self._last_servers = (self.now(), view, by_id), servers
            return view

    def _place_gpu(self, gpu: dict, rows: list[Row], sources: list[dict], pids_of: dict[str, set[int]], table) -> dict:
        """Each row's and each server's share of the GPU and the GPU memory it holds; the busiest programs by plain
        name. A program's share is the system's own estimate (macOS's GPU time, Windows' busiest engine, NVIDIA's or
        the kernel's per-program figures)."""
        processes: dict[int, dict] = gpu["processes"]
        for row in rows:
            held = processes.get(row.pid) if row.pid is not None else None
            if held:
                row.gpuPercent = round(held["percent"], 1) if held.get("percent") is not None else None
                row.gpuBytes = held.get("bytes")
        for source in sources:
            mine = [processes[pid] for pid in pids_of.get(source["id"], ()) if pid in processes]
            share = sum(held.get("percent") or 0.0 for held in mine)
            source["gpuPercent"] = round(share, 1) if share else None
            source["gpuBytes"] = sum(held.get("bytes") or 0 for held in mine) or None
        busiest = sorted(((held.get("percent") or 0.0, pid) for pid, held in processes.items()
                          if (held.get("percent") or 0.0) >= 1.0), reverse=True)[:4]
        top = []
        for percent, pid in busiest:
            command = table.get(pid, (0, ""))[1]
            name = _describe(command, table.get(table.get(pid, (0, ""))[0], (0, ""))[1])[0] if command else ""
            top.append({"pid": pid, "name": name or processes[pid].get("name") or f"pid {pid}",
                        "percent": round(percent, 1)})
        return {k: v for k, v in gpu.items() if k != "processes"} | {"top": top}

    # unloading
    def unload(self, row_id: str, *, reason: str = "asked") -> dict:
        found = self._last[2].get(row_id) if self._last else None
        if found is None:
            self.snapshot(fresh=True)
            found = self._last[2].get(row_id) if self._last else None
        if found is None:
            raise KeyError(row_id)
        if found.action is None:
            raise PermissionError(f"{found.name} can't be unloaded on its own.")
        if row_id in self._after_load:  # pressed again: it already unloads when its load is done
            return {"ok": True, "name": found.name, "pending": True}
        self._unload_errors.pop(row_id, None)
        if found.source == "fire":
            self._close_fire(found.extra["key"])
        elif found.source == "process":
            if found.pid in (os.getpid(), os.getppid(), 1):
                raise PermissionError("That process is Fire itself.")
            self.kill(found.pid, signal.SIGTERM)
        else:
            server = next(s for s in self.servers if s.id == found.source)
            if self._server_unload(server, found) == AFTER_LOAD:
                self._wait_then_unload(server, found)
                self._last = None
                return {"ok": True, "name": found.name, "pending": True}
        self._unloaded(found, reason)
        return {"ok": True, "name": found.name}

    def _unloaded(self, found: Row, reason: str) -> None:
        logger.info("models: %s %s (%s, %s)", "quit" if found.action == "quit" else "unloaded", found.name,
                    found.source, reason)
        self.unloaded_log.append({"id": found.id, "name": found.name, "reason": reason, "bytes": found.bytes,
                                  "at": int(time.time() * 1000)})
        self._last = None

    @staticmethod
    def _server_unload(server, found: Row) -> str | None:
        """The server's unload, its failures in plain words (the technical reason in the log)."""
        try:
            return server.unload(found)
        except UnloadFailed:
            raise
        except (OSError, ValueError, subprocess.SubprocessError) as exc:  # HTTPError and URLError are OSErrors
            logger.info("models: unload of %s failed (%s)", found.name, exc)
            raise UnloadFailed(_plain(server.label, exc)) from exc

    def _wait_then_unload(self, server, found: Row) -> None:
        logger.info("models: %s is still loading; it unloads when the load is done (%s takes an unload only then)",
                    found.name, server.label)
        waiter = threading.Thread(target=self._after_load_run, args=(server, found), name="fire-unload-after-load",
                                  daemon=True)
        self._after_load[found.id] = waiter
        waiter.start()

    def _after_load_run(self, server, found: Row) -> None:
        """Wait for the load to finish, then unload; a failure stays on the row in plain words."""
        try:
            done = self._after_load_wait(server, found)
        except UnloadFailed as exc:
            logger.info("models: %s didn't unload after its load (%s)", found.name, exc)
            self._unload_errors[found.id] = str(exc)
        except Exception:
            logger.exception("models: unloading %s after its load failed", found.name)
            self._unload_errors[found.id] = f"Couldn't unload it after it loaded. {server.label} may still hold it."
        else:
            if done:
                self._unloaded(found, "after it loaded")
        finally:
            self._after_load.pop(found.id, None)
            self._last = None
            self._announce()

    def _after_load_wait(self, server, found: Row) -> bool:
        """True once unloaded, False when there was nothing left to unload (the load failed, or it went by other
        means); UnloadFailed when it can't be."""
        deadline, misses = self.now() + self.load_wait_s, 0
        while True:
            time.sleep(self.load_poll_s)
            try:
                state = server.load_state(found)
            except (OSError, ValueError) as exc:
                misses += 1
                if misses >= LOAD_MISSES:
                    logger.info("models: %s stopped answering while %s loaded (%s)", server.label, found.name, exc)
                    raise UnloadFailed(f"{server.label} stopped answering while it loaded, so it may still be loaded.") \
                        from exc
                continue
            misses = 0
            if state == "gone":
                return False
            if state == "loaded" and self._server_unload(server, found) != AFTER_LOAD:
                return True
            if self.now() >= deadline:
                minutes = max(1, round(self.load_wait_s / 60))
                raise UnloadFailed(f"Still loading after {minutes} min, so Fire stopped waiting. Press Unload again.")

    def _announce(self) -> None:
        if not self.feeds:
            return
        try:
            view = self.snapshot(fresh=True)
        except Exception:
            logger.exception("models: the view after an unload couldn't be read")
            return
        for feed in list(self.feeds):
            feed.publish("models", value=view)

    def _close_fire(self, key: str) -> None:
        worker = fire_workers(self.resources).get(key)
        if worker is None:
            raise KeyError(key)
        worker.close()
        warm = getattr(self.resources, "warm_status", None)
        if isinstance(warm, dict):
            warm[key] = "idle"

    # the idle policy
    def idle_pass(self) -> list[str]:
        """Close each of Fire's workers idle past the set minutes, but the chosen voice's, a pinned one, a warming one.
        Only Fire's own are read: the model servers are left be."""
        view = self.snapshot(fresh=True, servers=False)
        if not self.idle_minutes:
            return []
        limit = self.idle_minutes * 60
        closed = []
        for row in view["models"]:
            if row["source"] != "fire" or row["action"] != "unload" or row["chosen"] or row["pinned"]:
                continue
            if row["state"] != "loaded" or (row["idleSeconds"] or 0) < limit:
                continue
            try:
                self.unload(row["id"], reason=f"idle {self.idle_minutes} min")
                closed.append(row["id"])
            except Exception:
                logger.exception("models: idle unload of %s failed", row["id"])
        return closed


FIRE_WORKERS = {"tts_worker": "Fire voice model",
                "asr_worker": "Fire speech recognition", "asr_check_worker": "Fire speech recognition check"}


def _listening_port(pid: int) -> int | None:
    """The TCP port ``pid`` listens on (a Fire engine's page), or None."""
    try:
        out = subprocess.run(["lsof", "-a", "-p", str(pid), "-iTCP", "-sTCP:LISTEN", "-P", "-n", "-Fn"],
                             capture_output=True, text=True, timeout=3).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    found = re.search(r"^n.*:(\d+)$", out, re.M)
    return int(found.group(1)) if found else None


def _describe(command: str, parent: str = "", parent_pid: int | None = None) -> tuple[str, str]:
    """A short name and a detail line for a process, from its command line (the home folder shown as ~)."""
    text = command.replace(str(Path.home()), "~")
    script = re.search(r"(\S[^\n]*?/)?([\w.-]+)\.(py|js)\b", text)
    module = re.search(r"\s-m\s+([\w.]+)", text)
    app = re.search(r"/([^/]+)\.app/", text)
    exe = Path(text.split()[0]).name if text.split() else text
    name = (script.group(2) if script else None) or (module.group(1) if module else None) or (app.group(1) if app else exe)
    if script and script.group(2) in FIRE_WORKERS and ("fire_engine" in parent or "Fire" in text):
        # A worker of a Fire that isn't the one showing this list (two run at once: the installed app and a test copy,
        # say). Only that Fire can unload it cleanly; here it can only be quit.
        port = _listening_port(parent_pid) if parent_pid else None
        where = f"the Fire on port {port}" if port else "another Fire running on this machine"
        return FIRE_WORKERS[script.group(2)], f"loaded by {where}, not this one"
    where = script.group(1).rstrip("/").split(" ")[-1] if script and script.group(1) else ""
    tail = text[script.end():] if script else ""
    args = " ".join(a for a in tail.split() if not a.startswith(("/", "-", "~")))[:60]
    return name, " · ".join(x for x in (where, args) if x)


# ── mounting ────────────────────────────────────────────────────────────────


def mount(app, resources, state_root: Callable[[], Path] | Path | None, *, models=None) -> Models:
    root = state_root() if callable(state_root) else state_root
    models = models or Models(resources, Path(root) if root else None)
    app.state.models = models

    changes = getattr(app.state, "view_changes", None)
    if changes is not None and changes not in models.feeds:
        models.feeds.append(changes)  # an unload that waited for a load is announced when it is done

    async def run(fn, *args, **kwargs):
        return await asyncio.get_running_loop().run_in_executor(None, lambda: fn(*args, **kwargs))

    @app.get("/api/models")
    async def models_view(gpu: int = 0):
        """Every model loaded on this machine (Fire's, the model servers', big model processes) and the machine;
        ``?gpu=1`` (the open panel) adds the GPU and the model servers, read only while asked (machine_readings.gpu)."""
        return await run(models.snapshot, with_gpu=bool(gpu), servers=bool(gpu))

    @app.post("/api/models/unload")
    async def models_unload(request: Request):
        body = await request.json()
        try:
            done = await run(models.unload, str(body.get("id") or ""))
        except KeyError:
            return JSONResponse({"ok": False, "error": "That model isn't loaded any more."}, status_code=404)
        except PermissionError as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=409)
        except UnloadFailed as exc:  # a model server refused or didn't answer: why, in plain words
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=502)
        except Exception as exc:  # the process is gone
            logger.info("models: unload failed (%s)", exc)
            return JSONResponse({"ok": False, "error": f"Couldn't unload it: {exc}"}, status_code=502)
        view = await run(models.snapshot, fresh=True)
        if changes is not None:
            changes.publish("models", value=view)
        return {**done, **view}

    @app.post("/api/models/policy")
    async def models_policy(request: Request):
        body = await request.json()
        try:
            await run(models.set_policy, idle_minutes=body.get("idleMinutes"), pin=body.get("pin"), unpin=body.get("unpin"))
        except ValueError as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)
        view = await run(models.snapshot, fresh=True)
        if changes is not None:
            changes.publish("models", value=view)
        return view

    return models


async def policy_loop(models: Models, every: float = POLICY_EVERY_S, *, changes=None, unload=True) -> None:
    """The idle policy, every ``every`` seconds, for the engine's life."""
    loop = asyncio.get_running_loop()
    while True:
        await asyncio.sleep(every)
        try:
            if unload:
                await loop.run_in_executor(None, models.idle_pass)
            if changes is not None and changes.has_readers:
                view = await asyncio.to_thread(models.snapshot, fresh=not unload, servers=False)
                changes.publish("models", value=view)
        except Exception:
            logger.exception("models: idle pass failed")
