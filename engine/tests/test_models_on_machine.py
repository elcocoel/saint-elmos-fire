"""Models on this machine (fire_engine/models_on_machine.py): every source, the idle policy, the chosen voice, the ledger.

Everything here is fake: no real process is signalled, no real server is asked, nothing on the machine is unloaded."""

from __future__ import annotations

import functools
import json
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace

import pytest

from conftest import DEV_EDITION
from fire_engine import models_on_machine as mm
from fire_engine.resources import Resources

GB = 1024**3


class FakeProc:
    def __init__(self, pid: int) -> None:
        self.pid = pid
        self.alive = True

    def poll(self):
        return None if self.alive else 0


class FakeWorker:
    def __init__(self, pid: int) -> None:
        self._process = FakeProc(pid)
        self.closed = 0

    def close(self) -> None:
        self.closed += 1
        self._process = None


class Clock:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t


class FakeServer:
    id, label = "omlx", "oMLX"
    process_hint = mm.OmlxSource.process_hint

    def __init__(self) -> None:
        self.loaded = ["coder-35b"]
        self.unloaded = []

    def rows(self):
        return [mm.Row(id=f"omlx:8011:{m}", source="omlx", name=m, bytes=30 * GB, bytesKind="reported",
                       ledgerKey=f"omlx:{m}", extra={"model": m}) for m in self.loaded], True

    def unload(self, row):
        self.unloaded.append(row.extra["model"])
        self.loaded.remove(row.extra["model"])


def make(tmp_path, *, cpu=None, table=None, servers=None):
    resources = SimpleNamespace(siblings={"fish_tts": FakeWorker(501), "whisper_pvad": FakeWorker(502)},
                                warm_status={}, chosen=set(), touched={})
    cpu = cpu if cpu is not None else {}
    sizes = {os.getpid(): 1 * GB, 501: 24 * GB, 502: 2 * GB, 900: 29 * GB, 700: 15 * GB, 710: 3 * GB}
    base_table = {501: (os.getpid(), "python tts_worker.py"), 502: (os.getpid(), "python asr_worker.py"),
                  900: (1, "omlx-server"), 700: (1, "/venv/bin/python bench.py mlx-community/model"),
                  710: (1, "/usr/bin/some-editor --big")}
    killed = []
    clock = Clock()
    models = mm.Models(resources, tmp_path, servers=servers if servers is not None else [FakeServer()],
                       table=lambda: table if table is not None else base_table,
                       usage=lambda pid: (sizes[pid], cpu.get(pid, 0.0), "footprint") if pid in sizes else None,
                       machine_facts=lambda: {"totalBytes": 128 * GB, "usedBytes": 60 * GB, "freePercent": 53.0,
                                              "pressure": "low"},
                       now=clock, kill=lambda pid, sig: killed.append(pid))
    return models, resources, clock, cpu, killed


def rows(view):
    return {r["id"]: r for r in view["models"]}


def test_every_source_listed_once(tmp_path):
    models, *_ = make(tmp_path)
    view = rows(models.snapshot())
    assert set(view) == {"fire:engine", "fire:fish_tts", "fire:whisper_pvad", "omlx:8011:coder-35b", "process:700"}
    # The server's own process is its rows, not a second "elsewhere" row; a big process naming no model isn't listed.
    assert "process:900" not in view and "process:710" not in view
    if DEV_EDITION:  # its name and size come from Fish's box, the dev edition's
        from fire_engine.voice_boxes import BY_ID
        assert view["fire:fish_tts"]["name"] == "Fish Audio Drama 3"
        assert view["fire:fish_tts"]["catalogGb"] == BY_ID["fish"].memory_gb[1]
    assert view["fire:engine"]["action"] is None
    assert view["fire:engine"]["detail"] == "always loaded"
    assert view["process:700"]["action"] == "quit" and view["process:700"]["confirm"] is True


def test_a_workers_memory_is_read_where_the_work_is_done(tmp_path, monkeypatch):
    """On Windows a virtual environment's python.exe (501) only starts the real Python (601), which holds the model."""
    from fire_engine import machine_readings

    monkeypatch.setattr(machine_readings, "_system", lambda: "windows")
    me, table = os.getpid(), {
        501: (os.getpid(), r"C:\Fire data\.venv-tts\Scripts\python.exe tools\tts_worker.py --model kitten"),
        601: (501, r"C:\Fire data\python\python.exe tools\tts_worker.py --model kitten"),
        602: (501, r"C:\Windows\System32\conhost.exe 0x4")}
    models, *_ = make(tmp_path, table=table)
    sizes = {me: GB, 501: 4 * 1024**2, 601: 6 * GB, 602: 1024**2}
    models.usage = lambda pid: (sizes[pid], 0.0, "rss") if pid in sizes else None
    view = rows(models.snapshot())
    assert view["fire:fish_tts"]["bytes"] == 6 * GB and view["fire:fish_tts"]["pid"] == 601
    assert "process:601" not in view  # not a second row under other programs, with its own Quit


def test_unload_fire_worker_closes_it(tmp_path):
    models, resources, *_ = make(tmp_path)
    models.snapshot()
    assert models.unload("fire:fish_tts")["ok"]
    assert resources.siblings["fish_tts"].closed == 1
    assert resources.warm_status["fish_tts"] == "idle"
    assert "fire:fish_tts" not in rows(models.snapshot(fresh=True))


def test_unload_server_model_and_quit_process(tmp_path):
    server = FakeServer()
    models, _r, _c, _cpu, killed = make(tmp_path, servers=[server])
    models.snapshot()
    models.unload("omlx:8011:coder-35b")
    assert server.unloaded == ["coder-35b"]
    models.unload("process:700")
    assert killed == [700]


def test_engine_itself_cannot_be_unloaded(tmp_path):
    models, *_ = make(tmp_path)
    models.snapshot()
    with pytest.raises(PermissionError):
        models.unload("fire:engine")


def test_idle_unload_spares_chosen_and_pinned(tmp_path):
    models, resources, clock, cpu, _ = make(tmp_path)
    models.snapshot(fresh=True)  # first sight
    resources.chosen = {"fish_tts"}
    clock.t += 11 * 60
    closed = models.idle_pass()
    assert closed == ["fire:whisper_pvad"]
    assert resources.siblings["fish_tts"].closed == 0  # the chosen voice never unloads
    # Server models and other processes keep their own policies.
    assert "omlx:8011:coder-35b" in rows(models.snapshot(fresh=True))


def test_idle_unload_waits_for_idle_and_respects_never(tmp_path):
    models, resources, clock, cpu, _ = make(tmp_path)
    models.snapshot(fresh=True)
    clock.t += 5 * 60
    cpu[501] = cpu[502] = 30.0  # both worked in the gap
    assert models.idle_pass() == []
    clock.t += 9 * 60
    assert models.idle_pass() == []  # idle 9 min < 10
    models.set_policy(pin="fire:fish_tts")
    clock.t += 2 * 60
    assert models.idle_pass() == ["fire:whisper_pvad"]
    assert resources.siblings["fish_tts"].closed == 0  # pinned
    models.set_policy(idle_minutes=0)
    clock.t += 60 * 60
    assert models.idle_pass() == []


def test_policy_and_pins_persist(tmp_path):
    models, *_ = make(tmp_path)
    models.set_policy(idle_minutes=30, pin="fire:fish_tts")
    again, *_ = make(tmp_path)
    assert again.idle_minutes == 30 and again.pinned == {"fire:fish_tts"}
    with pytest.raises(ValueError):
        again.set_policy(idle_minutes=7)


def test_ledger_keeps_peak(tmp_path):
    models, *_ = make(tmp_path)
    models.snapshot()
    models.ledger.flush(force=True)
    again, *_ = make(tmp_path)
    assert again.ledger.peak("fire:fish_tts") == 24 * GB


def test_idle_clock_ignores_small_polls():
    clock = Clock()
    idle = mm.IdleClock(clock)
    assert idle.sample(1, 10.0) is None  # not known yet
    for _ in range(20):  # a warm worker's polls: 0.1 s of CPU every 5 s
        clock.t += 5
        idle.sample(1, 10.0 + 0.1 * (_ + 1))
    assert idle.sample(1, 12.0) == pytest.approx(100)
    clock.t += 5
    assert idle.sample(1, 20.0) == 0.0  # real work


def test_resources_chosen_follows_the_voice():
    resources = Resources()
    resources.voice_opened(engine="fish")
    assert resources.chosen == {"fish_tts"}
    resources.sibling("whisper_pvad", lambda: FakeWorker(1))
    assert resources.chosen == {"fish_tts", "whisper_pvad"}
    resources.sibling("chatterbox_tts", lambda: FakeWorker(2))  # the chat switched voices
    assert resources.chosen == {"chatterbox_tts", "whisper_pvad"}
    resources.voice_closed()
    resources.sibling("voxcpm2_tts", lambda: FakeWorker(3))  # a preview with no voice open isn't the chosen voice
    assert resources.chosen == {"chatterbox_tts", "whisper_pvad"}
    resources.voice_opened(engine="kokoro", ears="unified_pvad")
    assert resources.chosen == {"unified_pvad"}


def test_describe_names_other_fire_engines_and_hides_home():
    home = os.path.expanduser("~")
    name, detail = mm._describe(f"{home}/App Support/rt/.venv/bin/python {home}/x/engine/tools/tts_worker.py",
                                "python -m fire_engine")
    assert name == "Fire voice model"
    assert detail == "loaded by another Fire running on this machine, not this one"
    name, detail = mm._describe(f"{home}/venvs/a/bin/python -I {home}/proj/bench2.py sov-transcribe model")
    assert name == "bench2" and home not in detail and "sov-transcribe" in detail


def test_routes(tmp_path):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    app = FastAPI()
    models, resources, *_ = make(tmp_path)
    mounted = mm.mount(app, resources, tmp_path)
    # the route's Models is replaced by the fake one
    app.state.models = models
    mounted.__dict__.update(models.__dict__)
    client = TestClient(app)
    view = client.get("/api/models").json()
    assert view["policy"]["idleMinutes"] == 10
    assert client.post("/api/models/policy", json={"idleMinutes": 7}).status_code == 400
    assert client.post("/api/models/policy", json={"idleMinutes": 30}).json()["policy"]["idleMinutes"] == 30
    gone = client.post("/api/models/unload", json={"id": "fire:nothing"})
    assert gone.status_code == 404
    assert client.post("/api/models/unload", json={"id": "fire:engine"}).status_code == 409
    done = client.post("/api/models/unload", json={"id": "fire:fish_tts"}).json()
    assert done["ok"] and "fire:fish_tts" not in {r["id"] for r in done["models"]}
    # No API key ever leaves the engine.
    assert "key" not in str(view["models"]).lower().replace("ledgerkey", "")


# ── the GPU, from the platform layer's reading (machine_readings.gpu; its readers are tested in
# test_machine_readings_contract.py): each row's and each server's share and GPU memory ──

SAMPLE = {"soc_metrics": {"gpu_freq_mhz": 1611, "gpu_power": 34.5, "dram_bw_combined_gbs": 272.1, "gpu_temp": 78.3},
          "gpu_metrics": {"active_percent": 99.0, "freq_mhz": 1611}, "thermal_state": "Nominal",
          "memory": {"swap_used": 15 * GB, "swap_total": 16 * GB},
          "processes": [{"pid": 700, "command": "python3.12", "gpu_ms_per_sec": 951.0},
                        {"pid": 501, "command": "python3.12", "gpu_ms_per_sec": 20.0},
                        {"pid": 419, "command": "WindowServer", "gpu_ms_per_sec": 4.0}]}


def test_gpu_shares_land_on_rows(tmp_path):
    from fire_engine import machine_readings

    models, *_ = make(tmp_path)
    models.gpu = lambda: {"available": True, **machine_readings.parse_mactop(SAMPLE)}
    view = models.snapshot(with_gpu=True)
    by = rows(view)
    assert by["process:700"]["gpuPercent"] == pytest.approx(95.1)
    assert by["fire:fish_tts"]["gpuPercent"] == pytest.approx(2.0)
    assert by["process:700"]["gpuBytes"] is None  # the Mac's footprint already holds it
    assert view["gpu"]["busyPercent"] == 99.0 and "processes" not in view["gpu"]
    assert [t["name"] for t in view["gpu"]["top"]] == ["bench", "tts_worker"]  # under 1% (WindowServer) isn't listed
    assert "gpu" not in models.snapshot(fresh=True)


def test_a_model_held_on_the_card_counts_and_is_listed(tmp_path):
    """Off the Mac a model's weights on the card are no part of its RSS: a program with 300 MB of RSS and 9 GB on the
    GPU is a big model process, and its row says what it holds there."""
    table = {501: (os.getpid(), "python tts_worker.py"), 502: (os.getpid(), "python asr_worker.py"),
             900: (1, "omlx-server"), 720: (1, "C:\\venv\\python.exe serve.py --model llama-3-8b.gguf")}
    models, *_ = make(tmp_path, table=table)
    usage = models.usage
    models.usage = lambda pid: (300 * 1024**2, 0.0, "rss") if pid == 720 else usage(pid)
    assert "process:720" not in rows(models.snapshot(fresh=True))  # RSS alone: under the floor
    models.gpu = lambda: {"available": True, "busyPercent": 40.0, "memoryUsedBytes": 10 * GB, "memoryTotalBytes": None,
                          "processes": {720: {"percent": 38.0, "bytes": 9 * GB}, 501: {"percent": None, "bytes": GB}}}
    view = models.snapshot(with_gpu=True)
    by = rows(view)
    assert by["process:720"]["gpuBytes"] == 9 * GB and by["process:720"]["gpuPercent"] == 38.0
    assert by["process:720"]["bytes"] == 300 * 1024**2  # memory stays the system's figure; the card's is beside it
    assert by["fire:fish_tts"]["gpuBytes"] == GB and by["fire:fish_tts"]["gpuPercent"] is None
    assert view["gpu"]["memoryUsedBytes"] == 10 * GB and view["gpu"]["top"][0]["name"] == "serve"


def test_no_gpu_reading_is_said_in_one_line(tmp_path):
    models, *_ = make(tmp_path)
    models.gpu = lambda: {"available": False, "reason": "No GPU reading on this machine."}
    view = models.snapshot(with_gpu=True)
    assert view["gpu"] == {"available": False, "reason": "No GPU reading on this machine."}
    assert all(r["gpuPercent"] is None and r["gpuBytes"] is None for r in view["models"])


# ---- local model servers are dialled directly, whatever the system proxy says ---------------------------------------


class _Server:
    """A scratch HTTP server on 127.0.0.1 (a real socket). ``tag`` says who answered; ``seen`` keeps each request.
    ``/redirect-to?<url>`` answers 302 to that URL; ``/missing`` answers 404; ``delay`` slows every answer."""

    def __init__(self, tag: str, delay: float = 0.0) -> None:
        self.seen: list[dict] = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def _answer(self):
                length = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(length) if length else b""
                outer.seen.append({"method": self.command, "path": self.path, "body": body,
                                   "auth": self.headers.get("Authorization"), "type": self.headers.get("Content-Type")})
                time.sleep(delay)
                if self.path.startswith("/redirect-to?"):
                    self.send_response(302)
                    self.send_header("Location", self.path.split("?", 1)[1])
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                if self.path == "/missing":
                    self.send_response(404)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                payload = json.dumps({"by": tag, "models": []}).encode()
                self.send_response(200)
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            do_GET = do_POST = _answer

            def log_message(self, *args):
                pass

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


@pytest.fixture
def servers(monkeypatch):
    """Make scratch servers; the process proxy settings start clean and urlopen's cached opener starts unbuilt."""
    made = []
    for name in ("NO_PROXY", "no_proxy", "ALL_PROXY", "all_proxy", "HTTPS_PROXY", "https_proxy"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(urllib.request, "_opener", None)

    def make(tag, delay=0.0):
        made.append(_Server(tag, delay))
        return made[-1]

    yield make
    for server in made:
        server.close()


def _proxy_via(monkeypatch, proxy):
    """Point the process proxy settings at the fake proxy, as the Windows registry does for urllib."""
    for name in ("HTTP_PROXY", "http_proxy"):
        monkeypatch.setenv(name, f"http://127.0.0.1:{proxy.port}")


def test_plain_urlopen_sends_a_loopback_call_to_the_proxy(servers, monkeypatch):
    """The shipped behavior, as a control: the proxy answers, the model server is never asked."""
    model, proxy = servers("model"), servers("proxy")
    _proxy_via(monkeypatch, proxy)
    with urllib.request.urlopen(f"http://127.0.0.1:{model.port}/v1/models/status", timeout=2) as response:
        assert json.loads(response.read())["by"] == "proxy"
    assert model.seen == [] and len(proxy.seen) == 1


def test_a_loopback_call_is_direct_and_changes_nothing_global(servers, monkeypatch):
    model, proxy = servers("model"), servers("proxy")
    _proxy_via(monkeypatch, proxy)
    env_before = dict(os.environ)
    assert mm._http(f"http://localhost:{model.port}/api/generate", method="POST", body={"model": "m", "keep_alive": 0},
                    key="k1") == {"by": "model", "models": []}
    seen = model.seen[0]
    assert (seen["method"], seen["path"], seen["auth"], seen["type"]) == (
        "POST", "/api/generate", "Bearer k1", "application/json")
    assert json.loads(seen["body"]) == {"model": "m", "keep_alive": 0}
    assert proxy.seen == []
    assert urllib.request._opener is None and dict(os.environ) == env_before


def test_a_redirect_to_a_remote_address_is_proxied(servers, monkeypatch):
    """Only the local hop is exempt: the redirect target is judged on its own, and a remote one uses the proxy."""
    model, proxy = servers("model"), servers("proxy")
    _proxy_via(monkeypatch, proxy)
    assert mm._http(f"http://127.0.0.1:{model.port}/redirect-to?http://elsewhere.invalid:8080/api/ps")["by"] == "proxy"
    assert model.seen[0]["path"].startswith("/redirect-to?")
    assert proxy.seen[0]["path"] == "http://elsewhere.invalid:8080/api/ps"


def test_a_redirect_between_local_addresses_stays_direct(servers, monkeypatch):
    model, other, proxy = servers("model"), servers("other"), servers("proxy")
    _proxy_via(monkeypatch, proxy)
    assert mm._http(f"http://127.0.0.1:{model.port}/redirect-to?http://localhost:{other.port}/x")["by"] == "other"
    assert proxy.seen == []


def test_errors_and_timeouts_are_the_same_exceptions(servers):
    model, slow, dead = servers("model"), servers("slow", delay=1.0), servers("dead")
    with pytest.raises(urllib.error.HTTPError) as err:
        mm._http(f"http://127.0.0.1:{model.port}/missing")
    assert err.value.code == 404
    with pytest.raises(OSError):  # a timeout is an OSError (TimeoutError or URLError), as before
        mm._http(f"http://127.0.0.1:{slow.port}/", timeout=0.2)
    port = dead.port
    dead.close()
    with pytest.raises(urllib.error.URLError):  # nothing listening: refused
        mm._http(f"http://127.0.0.1:{port}/", timeout=1)


def test_a_configured_remote_model_server_keeps_the_proxy(servers, monkeypatch):
    """OLLAMA_HOST naming another machine goes through the proxy settings. The name never resolves, so only the local
    fake proxy can answer: no external traffic."""
    proxy = servers("proxy")
    _proxy_via(monkeypatch, proxy)
    monkeypatch.setenv("OLLAMA_HOST", "gpu-box.invalid:11434")
    source = mm.OllamaSource()
    assert source.base == "http://gpu-box.invalid:11434"
    assert mm._http(f"{source.base}/api/ps")["by"] == "proxy"
    assert proxy.seen[0]["path"] == "http://gpu-box.invalid:11434/api/ps"


def test_ollama_host_on_loopback_is_direct(servers, monkeypatch):
    model, proxy = servers("model"), servers("proxy")
    _proxy_via(monkeypatch, proxy)
    monkeypatch.setenv("OLLAMA_HOST", f"127.0.0.1:{model.port}")
    assert mm.OllamaSource().rows() == ([], True)
    assert proxy.seen == [] and model.seen[0]["path"] == "/api/ps"


@pytest.mark.parametrize("url, local", [
    ("http://127.0.0.1:11434/", True),
    ("http://127.255.0.9/", True),
    ("http://localhost:11434/", True),
    ("http://LOCALHOST./", True),
    ("http://[::1]:11434/", True),
    ("http://api.localhost/", False),            # only the literal name, not the .localhost zone
    ("http://localhost.evil.example/", False),
    ("http://127.0.0.1.evil.example/", False),
    ("http://127.0.0.1@evil.example/", False),   # userinfo: the host is evil.example
    ("http://192.168.1.20:11434/", False),
    ("http://0.0.0.0:11434/", False),
    ("http://[::ffff:127.0.0.1]/", False),
    ("not a url", False),
    ("http://[bad/", False),
])
def test_loopback_is_the_parsed_hostname_only(url, local):
    assert mm._is_loopback(url) is local


# ---- Unload while oMLX loads: a fake oMLX that answers like the real one (oMLX 0.7.3's server.py and engine_pool.py) --


class FakeOmlx:
    """A scratch oMLX on 127.0.0.1 (a real socket): ``/v1/models/status`` with ``loaded`` and ``is_loading`` per model,
    and ``POST /v1/models/{id}/unload`` answering as oMLX does: 400 "Model not loaded" while a load runs (its engine is
    not set yet), 409 "Model still loading" in the moment the engine is set but the load not marked done, 200 once
    loaded, 404 for a model it doesn't know; errors in OpenAI's shape, the key checked. ``unload_fails`` makes the
    unload of a loaded model answer 500 with that message."""

    KEY = "omlx-test-key"

    def __init__(self, models: dict[str, str]) -> None:
        self.models = dict(models)  # id -> "loading" | "settling" | "loaded" | "idle"
        self.unloads: list[tuple[int, str]] = []  # (status answered, the model's state then)
        self.status_reads = 0
        self.unload_fails: str | None = None
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def _send(self, code: int, payload: dict) -> None:
                body = json.dumps(payload).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def _error(self, code: int, message: str) -> None:
                kind = {401: "authentication_error", 404: "not_found_error"}.get(code, "server_error" if code >= 500
                                                                                  else "invalid_request_error")
                self._send(code, {"error": {"message": message, "type": kind, "param": None, "code": None}})

            def _answer(self) -> None:
                length = int(self.headers.get("Content-Length") or 0)
                if length:
                    self.rfile.read(length)
                if self.headers.get("Authorization") != f"Bearer {FakeOmlx.KEY}":
                    return self._error(401, "Invalid API key")
                if self.command == "GET" and self.path == "/v1/models/status":
                    outer.status_reads += 1
                    return self._send(200, {"model_count": len(outer.models), "models": [
                        {"id": mid, "loaded": state in ("settling", "loaded"),
                         "is_loading": state in ("loading", "settling"), "estimated_size": 106 * GB,
                         "actual_size": 106 * GB if state == "loaded" else None, "engine_type": "batched",
                         "model_type": "llm", "last_access": None} for mid, state in outer.models.items()]})
                if self.command == "POST" and self.path.startswith("/v1/models/") and self.path.endswith("/unload"):
                    mid = urllib.parse.unquote(self.path[len("/v1/models/"):-len("/unload")])
                    state = outer.models.get(mid)
                    if state is None:
                        outer.unloads.append((404, "unknown"))
                        return self._error(404, f"Model not found: {mid}")
                    if state in ("loading", "idle"):
                        outer.unloads.append((400, state))
                        return self._error(400, f"Model not loaded: {mid}")
                    if state == "settling":
                        outer.unloads.append((409, state))
                        return self._error(409, f"Model still loading: {mid}")
                    if outer.unload_fails:
                        outer.unloads.append((500, state))
                        return self._error(500, outer.unload_fails)
                    outer.unloads.append((200, state))
                    outer.models[mid] = "idle"
                    return self._send(200, {"status": "ok", "model_id": mid})
                self._error(404, "Not Found")

            do_GET = do_POST = _answer

            def log_message(self, *args):
                pass

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()

    def home(self, folder):
        """An oMLX settings folder that names this server's port and key, as an install's does."""
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "settings.json").write_text(json.dumps({"server": {"port": self.port},
                                                          "auth": {"api_key": FakeOmlx.KEY}}))
        return folder

    def close(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()


@pytest.fixture
def omlx(tmp_path):
    made = []

    def start(models):
        made.append(FakeOmlx(models))
        return made[-1]

    yield start
    for server in made:
        server.close()


BIG = "Qwen3.5-397B-A17B-4bit"


def omlx_models(tmp_path, fake):
    source = mm.OmlxSource(homes=[fake.home(tmp_path / "omlx-home")])
    models, *_ = make(tmp_path, servers=[source], table={})
    source.http = functools.partial(mm._http, timeout=60)  # a busy computer's fake may answer late; it is there all the same
    models.load_poll_s = 0.01
    models.gpu = lambda: {}  # the open panel's GPU reading stays off this machine's GPU
    return models


def wait_for(check, seconds=60.0):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if check():
            return True
        time.sleep(0.01)
    return check()


class Feed:
    def __init__(self):
        self.published = []

    def publish(self, topic, door=None, *, value=None):
        self.published.append((topic, value))


def test_unload_while_loading_unloads_once_the_load_is_done(tmp_path, omlx):
    """Unload pressed twice on a 106 GB model oMLX was loading; oMLX answered 400 "Model not loaded" and the
    model stayed. Now the press is kept and the model really ends up unloaded."""
    fake = omlx({BIG: "loading"})
    models = omlx_models(tmp_path, fake)
    feed = Feed()
    models.feeds.append(feed)
    row_id = f"omlx:{fake.port}:{BIG}"
    assert rows(models.snapshot())[row_id]["state"] == "loading"

    assert models.unload(row_id) == {"ok": True, "name": BIG, "pending": True}
    assert fake.unloads == [(400, "loading")]  # what the real oMLX answered
    row = rows(models.snapshot(fresh=True))[row_id]
    assert row["unloadPending"] is True and row["state"] == "loading" and row["unloadError"] is None
    # The second press asks oMLX nothing more: the first is already kept.
    assert models.unload(row_id)["pending"] is True
    assert fake.unloads == [(400, "loading")]
    reads = fake.status_reads
    assert wait_for(lambda: fake.status_reads > reads + 2)  # Fire watches the load, and asks nothing else meanwhile
    fake.models[BIG] = "settling"  # loaded, but the load not marked done yet: still loading
    assert wait_for(lambda: fake.status_reads > reads + 6)
    assert fake.unloads == [(400, "loading")]

    fake.models[BIG] = "loaded"  # the load is done
    assert wait_for(lambda: row_id not in rows(models.snapshot(fresh=True)))
    assert fake.models[BIG] == "idle"
    assert fake.unloads == [(400, "loading"), (200, "loaded")]
    assert wait_for(lambda: row_id not in models._after_load)  # oMLX has it done before Fire writes it down
    assert models.unloaded_log[-1]["name"] == BIG and models.unloaded_log[-1]["reason"] == "after it loaded"
    # The strip hears it without asking.
    assert wait_for(lambda: feed.published and row_id not in {r["id"] for r in feed.published[-1][1]["models"]})


def test_a_press_in_the_moment_after_the_load_is_kept_too(tmp_path, omlx):
    fake = omlx({BIG: "settling"})
    models = omlx_models(tmp_path, fake)
    row_id = f"omlx:{fake.port}:{BIG}"
    models.snapshot()
    assert models.unload(row_id)["pending"] is True
    assert fake.unloads == [(409, "settling")]
    fake.models[BIG] = "loaded"
    assert wait_for(lambda: fake.models[BIG] == "idle")
    assert fake.unloads == [(409, "settling"), (200, "loaded")]


def test_a_load_that_fails_leaves_nothing_to_unload(tmp_path, omlx):
    fake = omlx({BIG: "loading"})
    models = omlx_models(tmp_path, fake)
    row_id = f"omlx:{fake.port}:{BIG}"
    models.snapshot()
    assert models.unload(row_id)["pending"] is True
    fake.models[BIG] = "idle"  # oMLX gave up the load (not enough memory, say)
    assert wait_for(lambda: row_id not in models._after_load)
    assert fake.unloads == [(400, "loading")]
    assert row_id not in rows(models.snapshot(fresh=True)) and models.unloaded_log == []


def test_an_unload_that_fails_after_the_load_says_why_on_its_row(tmp_path, omlx):
    fake = omlx({BIG: "loading"})
    fake.unload_fails = "Failed to unload: Metal device busy"
    models = omlx_models(tmp_path, fake)
    row_id = f"omlx:{fake.port}:{BIG}"
    models.snapshot()
    models.unload(row_id)
    fake.models[BIG] = "loaded"
    assert wait_for(lambda: row_id not in models._after_load)
    row = rows(models.snapshot(fresh=True))[row_id]
    assert row["unloadPending"] is False and row["state"] == "loaded"
    assert row["unloadError"] == "oMLX said: Failed to unload: Metal device busy"
    # The next press starts over: the reason goes, and this time it unloads.
    fake.unload_fails = None
    assert models.unload(row_id) == {"ok": True, "name": BIG}
    assert row_id not in rows(models.snapshot(fresh=True))


def test_a_load_that_never_ends_or_a_server_that_goes_quiet_is_said_plainly(tmp_path, omlx):
    fake = omlx({BIG: "loading"})
    models = omlx_models(tmp_path, fake)
    models.now, models.load_wait_s = time.monotonic, 0.05  # a real clock for the deadline
    row_id = f"omlx:{fake.port}:{BIG}"
    models.snapshot()
    models.unload(row_id)
    assert wait_for(lambda: row_id not in models._after_load)
    assert rows(models.snapshot(fresh=True))[row_id]["unloadError"] == (
        "Still loading after 1 min, so Fire stopped waiting. Press Unload again.")

    models.load_wait_s = 60
    models.unload(row_id)
    assert rows(models.snapshot(fresh=True))[row_id]["unloadError"] is None  # a new press clears the old reason
    fake.close()  # oMLX quits while it loads
    assert wait_for(lambda: row_id not in models._after_load)
    assert models._unload_errors[row_id] == "oMLX stopped answering while it loaded, so it may still be loaded."


def test_a_refused_unload_says_why_in_plain_words(tmp_path, omlx):
    fake = omlx({BIG: "loaded"})
    models = omlx_models(tmp_path, fake)
    row_id = f"omlx:{fake.port}:{BIG}"
    models.snapshot()
    fake.unload_fails = "Failed to unload: Metal device busy"
    with pytest.raises(mm.UnloadFailed, match=r"^oMLX said: Failed to unload: Metal device busy$"):
        models.unload(row_id)
    fake.close()
    with pytest.raises(mm.UnloadFailed, match=r"^oMLX isn't running\.$"):
        models.unload(row_id)


def test_the_route_keeps_the_press_and_says_a_failure_plainly(tmp_path, omlx):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    fake = omlx({BIG: "loading", "coder-35b": "loaded"})
    models = omlx_models(tmp_path, fake)
    app = FastAPI()
    mm.mount(app, None, tmp_path, models=models)
    client = TestClient(app)
    row_id = f"omlx:{fake.port}:{BIG}"
    client.get("/api/models")
    done = client.post("/api/models/unload", json={"id": row_id})
    assert done.status_code == 200
    body = done.json()
    assert body["ok"] and body["pending"]
    assert {r["id"]: r for r in body["models"]}[row_id]["unloadPending"] is True
    fake.unload_fails = "Failed to unload: Metal device busy"
    refused = client.post("/api/models/unload", json={"id": f"omlx:{fake.port}:coder-35b"})
    assert refused.status_code == 502
    assert refused.json() == {"ok": False, "error": "oMLX said: Failed to unload: Metal device busy"}
    fake.unload_fails = None
    fake.models[BIG] = "loaded"
    assert wait_for(lambda: row_id not in {r["id"] for r in client.get("/api/models?gpu=1").json()["models"]})


def test_ollama_and_lm_studio_failures_are_said_plainly(tmp_path):
    """Ollama has no gap to close: its own scheduler waits for a load and then unloads (v0.24.0 expireRunner), so only
    its errors are put in words. LM Studio's lms lists no loading models; a failed ``lms unload`` was reported done."""
    class Done:
        def __init__(self, code, err=""):
            self.returncode, self.stderr, self.stdout = code, err, ""

    calls = []
    source = mm.LmStudioSource(run=lambda args, **kw: calls.append(args) or Done(1, "Error: LM Studio is not running\n"),
                               lms="/fake/lms")
    row = mm.Row(id="lmstudio:qwen", source="lmstudio", name="qwen", extra={"identifier": "qwen"})
    with pytest.raises(mm.UnloadFailed, match=r"^LM Studio said: Error: LM Studio is not running$"):
        source.unload(row)
    assert calls == [["/fake/lms", "unload", "qwen"]]
    assert mm.LmStudioSource(run=lambda args, **kw: Done(0), lms="/fake/lms").unload(row) is None

    def ollama_http(url, **kw):
        raise urllib.error.URLError(TimeoutError("timed out"))

    ollama = mm.OllamaSource(http=ollama_http)
    models, *_ = make(tmp_path, servers=[ollama], table={})
    models._last = (0.0, {}, {"ollama:llama3": mm.Row(id="ollama:llama3", source="ollama", name="llama3",
                                                       extra={"model": "llama3"})})
    with pytest.raises(mm.UnloadFailed, match=r"^Ollama didn't answer in time\.$"):
        models.unload("ollama:llama3")


# ── Fire never starts LM Studio ─────────────────────────────────────────────


class CountingServer(FakeServer):
    def __init__(self) -> None:
        super().__init__()
        self.asked = 0

    def rows(self):
        self.asked += 1
        return super().rows()


class Changes:
    has_readers = True

    def __init__(self) -> None:
        self.published = []

    def publish(self, topic, door=None, *, value=None):
        self.published.append(topic)


def lm_studio(tmp_path, table):
    """The real LM Studio source with its CLI on disk and every call to it written down."""
    lms = tmp_path / "lms"
    lms.write_text("")
    calls = []

    class Done:
        returncode, stdout, stderr = 0, "[]", ""

    source = mm.LmStudioSource(run=lambda args, **kw: calls.append(list(args)) or Done(), lms=str(lms),
                               table=lambda: table)
    return source, calls


def full_cycle(tmp_path, models):
    """Everything that reads the models while the engine runs: the policy loop (idle pass and the view it sends the
    open pages), the strip's read, the open panel's read and a press that isn't a server's."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    import asyncio

    async def loop_once():
        task = asyncio.create_task(mm.policy_loop(models, every=0.01, changes=Changes(), unload=True))
        await asyncio.sleep(0.1)
        task.cancel()

    asyncio.run(loop_once())
    app = FastAPI()
    mm.mount(app, None, tmp_path, models=models)
    client = TestClient(app)
    client.get("/api/models")
    client.get("/api/models?gpu=1")
    client.post("/api/models/policy", json={"idleMinutes": 30})
    client.post("/api/models/unload", json={"id": "fire:fish_tts"})


def test_with_lm_studio_not_running_a_full_poll_cycle_never_calls_lms(tmp_path):
    """lms starts LM Studio as a service when it isn't running: with no LM Studio process, Fire never calls it."""
    table = {501: (os.getpid(), "python tts_worker.py"), 502: (os.getpid(), "python asr_worker.py")}
    source, calls = lm_studio(tmp_path, table)
    models, *_ = make(tmp_path, servers=[source], table=table)
    models.gpu = lambda: {}
    full_cycle(tmp_path, models)
    assert calls == []
    assert source.rows() == ([], False)
    assert calls == []


def test_with_lm_studio_running_the_open_panel_lists_its_models(tmp_path):
    for command in ("/Applications/LM Studio.app/Contents/MacOS/LM Studio", "C:\\Program Files\\LM Studio\\LM Studio.exe",
                    "/home/u/Apps/LM-Studio-0.3.31-x64.AppImage", "/home/u/.lmstudio/llmster/llmster"):
        table = {501: (os.getpid(), "python tts_worker.py"), 800: (1, command)}
        source, calls = lm_studio(tmp_path, table)
        assert source.running(), command
        models, *_ = make(tmp_path, servers=[source], table=table)
        models.gpu = lambda: {}
        models.idle_pass()
        models.snapshot(servers=False)
        assert calls == []  # Fire's background passes leave it be, running or not
        models.snapshot(fresh=True, with_gpu=True)
        assert calls == [[source.lms, "ps", "--json"]]


def test_model_servers_are_asked_only_while_the_panel_is_open(tmp_path):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    server = CountingServer()
    models, *_ = make(tmp_path, servers=[server])
    models.gpu = lambda: {}
    models.idle_pass()
    app = FastAPI()
    mm.mount(app, None, tmp_path, models=models)
    client = TestClient(app)
    assert "omlx:8011:coder-35b" not in rows(client.get("/api/models").json())
    assert server.asked == 0
    assert "omlx:8011:coder-35b" in rows(client.get("/api/models?gpu=1").json())
    assert server.asked == 1
    done = client.post("/api/models/unload", json={"id": "omlx:8011:coder-35b"}).json()  # the user's own press
    assert done["ok"] and server.unloaded == ["coder-35b"]
