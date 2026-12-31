"""Fire keeps Orca's headless server running (fire_engine/orca_keeper.py), against a stand-in Orca CLI: no real Orca."""

from __future__ import annotations

import asyncio
import json
import os
import signal
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

from fire_engine import orca_live
from fire_engine.orca_keeper import NODE_SERVE, OrcaKeeper

pytestmark = pytest.mark.skipif(sys.platform == "win32", reason="its made-up processes are POSIX ones; Windows is in test_orca_every_system.py")

READY = {"type": "orca_server_ready", "pairing": {"available": True, "url": "orca://pair?code=standin"}}


def _app(tmp_path: Path, script: str) -> Path:
    """An Orca.app whose CLI records how it was started, then runs ``script``."""
    app = tmp_path / "Orca.app"
    cli = app / "Contents/Resources/bin/orca"
    cli.parent.mkdir(parents=True, exist_ok=True)
    cli.write_text("#!/bin/sh\n"
                   f'echo $$ > "{tmp_path}/pid"\n'
                   f'printf "%s\\n" "$@" > "{tmp_path}/args"\n'
                   f'env > "{tmp_path}/env"\n'
                   f'ps -o ppid= -p $$ > "{tmp_path}/ppid"\n'
                   f'ps -o sess= -p $$ > "{tmp_path}/sess" 2>/dev/null\n'
                   f"{script}\n")
    cli.chmod(0o755)
    binary = app / "Contents/MacOS/Orca"
    binary.parent.mkdir(parents=True, exist_ok=True)
    if not binary.exists():
        binary.symlink_to(cli)
    return app


def _ready_then_hold(tmp_path: Path) -> str:
    return f"printf '%s\\n' '{json.dumps(READY, separators=(',', ':'))}'\nexec sleep 30"


def _stop(tmp_path: Path) -> None:
    try:
        os.kill(int((tmp_path / "pid").read_text()), signal.SIGTERM)
    except (OSError, ValueError):
        pass


async def _serving(tmp_path: Path) -> tuple[asyncio.AbstractServer, Path]:
    """A runtime file whose unix socket answers every request, as an Orca serving the profile does."""
    path = Path(f"/tmp/fk-{os.getpid()}-{id(tmp_path)}.sock")
    path.unlink(missing_ok=True)

    async def answer(reader, writer):
        request = json.loads(await reader.readline())
        writer.write(json.dumps({"id": request["id"], "ok": True, "result": {}}).encode() + b"\n")
        await writer.drain()
        writer.close()

    server = await asyncio.start_unix_server(answer, path=str(path))  # in /tmp: macOS caps socket paths at 104 bytes
    runtime = tmp_path / "profile" / "orca-runtime.json"
    runtime.parent.mkdir(exist_ok=True)
    runtime.write_text(json.dumps({"authToken": "t", "transports": [{"kind": "unix", "endpoint": str(path)}]}))
    return server, runtime


def test_nothing_serving_starts_orca_serve_the_clean_way_outside_fire(tmp_path, monkeypatch):
    monkeypatch.setenv("ORCA_SECRET_FROM_A_CHAT", "inherited")
    offer = tmp_path / "pairing" / "serve.out"
    runtime = tmp_path / "profile" / "orca-runtime.json"  # no runtime file: nothing serves this profile
    keeper = OrcaKeeper(offer, app_for=lambda: _app(tmp_path, _ready_then_hold(tmp_path)), runtime_json=runtime)
    try:
        assert asyncio.run(keeper.ensure()) == "started"
        assert "orca://pair?code=standin" in offer.read_text()
        assert oct(offer.stat().st_mode & 0o777) == "0o600"
        assert not offer.with_name("serve.out.starting").exists()
        assert (tmp_path / "args").read_text().splitlines() == [
            str(NODE_SERVE), str(tmp_path / "Orca.app/Contents/Resources/app.asar.unpacked")]
        assert "ELECTRON_RUN_AS_NODE=1" in (tmp_path / "env").read_text().splitlines()
        env = dict(line.split("=", 1) for line in (tmp_path / "env").read_text().splitlines() if "=" in line)
        assert env["ORCA_SERVE_RUNTIME"] == "orcad"
        assert env["ORCA_USER_DATA_PATH"] == str(runtime.parent)  # the profile whose runtime file Fire reads
        assert env["HOME"] == str(Path.home())
        assert "ORCA_SECRET_FROM_A_CHAT" not in env  # a clean login environment, never the engine's own
        # Outside Fire's process tree: the system is its parent and it has its own session.
        assert int((tmp_path / "ppid").read_text()) == 1
        if (tmp_path / "sess").read_text().strip():
            assert int((tmp_path / "sess").read_text()) != os.getsid(0)
        assert keeper.state == "idle"
    finally:
        _stop(tmp_path)


def test_selector_refusing_node_never_launches_a_server(tmp_path):
    node = shutil.which("node")
    if not node:
        pytest.skip("the selector runs in Node")
    # The pinned bundle exposes these modules to Fire's launch script.
    modules = {
        "cli/runtime/launch-user-data-path": "exports.resolveLaunchUserDataPath = () => '/scratch';",
        "cli/runtime/serve-orcad-launch": """
            exports.resolveLocalServeRuntime = async () => ({ kind: 'electron', reason: 'preflight refused' });
            exports.serveWithOrcad = () => { throw new Error('unexpected server launch'); };
        """,
        "cli/runtime/orca-app-executable": "exports.stripElectronRunAsNode = () => {};",
        "cli/runtime/serve-speech-recognizer": "exports.findAppSpeechRecognizerDir = () => {};",
        "shared/bundled-web-client-root": "exports.findBundledWebClientRoot = () => {};",
    }
    for name, source in modules.items():
        file = tmp_path / "out" / (name + ".js")
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(source)
    result = subprocess.run([node, NODE_SERVE, tmp_path], capture_output=True, text=True, cwd=tmp_path)
    assert result.returncode == 1 and result.stderr.strip() == "[serve] preflight refused"
    assert not result.stdout


def test_the_default_profile_gets_no_profile_override(tmp_path, monkeypatch):
    from fire_engine.orca_rpc import DEFAULT_RUNTIME_JSON

    monkeypatch.delenv("FIRE_ORCA_RUNTIME", raising=False)  # the tests' own fence names one
    assert "ORCA_USER_DATA_PATH" not in OrcaKeeper(tmp_path / "o", runtime_json=DEFAULT_RUNTIME_JSON)._env()


def test_something_serving_is_left_alone(tmp_path):
    async def run():
        server, runtime = await _serving(tmp_path)
        try:
            keeper = OrcaKeeper(tmp_path / "serve.out", app_for=lambda: _app(tmp_path, "exit 0"), runtime_json=runtime)
            assert await keeper.ensure() == "serving"
        finally:
            server.close()

    asyncio.run(run())
    assert not (tmp_path / "args").exists()  # the CLI never ran


def test_a_failed_start_is_said_once_and_waits_for_try_again(tmp_path, caplog):
    runtime = tmp_path / "profile" / "orca-runtime.json"
    keeper = OrcaKeeper(tmp_path / "serve.out", app_for=lambda: _app(tmp_path, "exit 1"), runtime_json=runtime)

    async def run():
        assert await keeper.ensure() == "failed"
        assert keeper.state == "failed"
        (tmp_path / "args").unlink()
        assert await keeper.ensure() == "failed"  # Fire doesn't retry on its own
        assert not (tmp_path / "args").exists()
        assert await keeper.ensure(again=True) == "failed"  # Try again runs it once more
        assert (tmp_path / "args").exists()

    asyncio.run(run())
    assert sum("did not start" in r.getMessage() for r in caplog.records) == 2


def test_a_start_that_loses_the_race_to_another_orca_is_not_a_failure(tmp_path):
    async def run():
        server, runtime = await _serving(tmp_path)
        keeper = OrcaKeeper(tmp_path / "serve.out", app_for=lambda: _app(tmp_path, "exit 3"), runtime_json=runtime)
        answers = iter([False, True])
        keeper.answers = lambda: asyncio.sleep(0, next(answers))  # nothing at first; then Orca's window app has it
        try:
            assert await keeper.ensure() == "serving"
            assert keeper.state == "idle"
        finally:
            server.close()

    asyncio.run(run())


@pytest.mark.parametrize("default", [False, True])
def test_the_switch_also_keeps_the_server(monkeypatch, tmp_path, default):
    """One switch: the live connection brings the keeper with it, whichever way LIVE_DEFAULT is set; the user's own
    word ("live") wins over the default; where orcaHost says Fire only opens Orca's app, nothing is kept."""
    from voice import capabilities

    monkeypatch.setattr(capabilities, "DEFAULT_STATE_ROOT", tmp_path)
    monkeypatch.setattr(orca_live, "LIVE_DEFAULT", default)
    monkeypatch.setattr(orca_live, "orca_host_switch", lambda: None)  # the Mac: Fire keeps the headless host
    monkeypatch.delenv(orca_live.ENV, raising=False)
    monkeypatch.delenv("FIRE_ORCA_KEEP", raising=False)
    assert orca_live.keeps_server() is default  # no word yet: a fresh install, or a move from the old app
    for setting, keeps in (({"live": True}, True), ({"live": False}, False), ({"keep": False}, default),
                           ("not a setting", default)):
        (tmp_path / "orca_live.json").write_text(json.dumps(setting))
        assert orca_live.keeps_server() is keeps, setting
    (tmp_path / "orca_live.json").write_text(json.dumps({"live": True}))
    monkeypatch.setattr(orca_live, "orca_host_switch", lambda: "Fire only opens Orca's app here")
    assert not orca_live.keeps_server()  # Windows and Linux (platform_data.json orcaHost)
    monkeypatch.setattr(orca_live, "orca_host_switch", lambda: None)
    monkeypatch.setenv(orca_live.ENV, str(tmp_path / "serve.out"))  # dev, scratch and tests name their own offer
    assert not orca_live.keeps_server()
    monkeypatch.setenv("FIRE_ORCA_KEEP", "1")
    assert orca_live.keeps_server()
    monkeypatch.setenv(orca_live.ENV, "0")
    assert not orca_live.keeps_server()


def test_losing_the_server_starts_it_and_pairs_again(tmp_path):
    """The live connection drops: Fire checks, starts the server, and restarts the sidecar on the new offer."""
    async def run():
        keeper = OrcaKeeper(tmp_path / "serve.out", app_for=lambda: _app(tmp_path, _ready_then_hold(tmp_path)),
                            runtime_json=tmp_path / "none.json")
        live = OrcaLive(tmp_path / "serve.out", keeper=keeper, command=[sys.executable, "-c", "import time; time.sleep(30)"])
        stopped = []
        live._stop_proc = lambda: asyncio.sleep(0, stopped.append(True))
        live.task = asyncio.get_running_loop().create_future()  # a running supervisor
        live.on_event({"t": "frame", "key": "status", "runtimeId": "r", "result": {"type": "snapshot", "sessions": []}})
        live.on_event({"t": "down", "key": "status", "code": "remote_runtime_unavailable"})
        await live.reviving
        assert stopped == [True] and "orca://pair" in (tmp_path / "serve.out").read_text()
        (tmp_path / "args").unlink()
        keeper.answers = lambda: asyncio.sleep(0, True)  # the new server serves the profile
        live.on_event({"t": "down", "key": "status"})  # the sidecar still can't reach it: checked, left alone
        await live.reviving
        assert stopped == [True] and not (tmp_path / "args").exists()
        live.task.cancel()

    from fire_engine.orca_live import OrcaLive
    try:
        asyncio.run(run())
    finally:
        _stop(tmp_path)


def test_app_first_then_fire_takes_over(tmp_path, monkeypatch):
    """Orca's app served the profile when Fire started, so Fire has no offer of its own: one line, polling, and Fire
    waits for Orca to change. The app quits (its socket stops taking connections; its runtime file stays behind): Fire
    starts its headless server and the sidecar pairs with that server's offer."""
    from fire_engine.orca_live import OrcaInstall, OrcaLive

    import tempfile

    monkeypatch.setattr(orca_live, "CHANGE_CHECK_S", 0.02)
    tmp_path = Path(tempfile.mkdtemp(prefix="ft-", dir="/tmp"))  # a short path, for unix sockets
    runtime, offer = tmp_path / "orca-runtime.json", tmp_path / "serve.out"
    servers, started = [], []

    def announce(runtime_id: str, sock: Path) -> None:
        runtime.write_text(json.dumps({"pid": 2, "runtimeId": runtime_id, "authToken": "t",
                                       "transports": [{"kind": "unix", "endpoint": str(sock)}]}))

    async def answer(reader, writer):  # any Orca host: answers each call
        if await reader.readline():
            writer.write(b'{"ok":true,"result":{}}\n')
            await writer.drain()
        writer.close()

    async def start():  # Fire's headless server: its own socket and runtime, and its offer
        started.append(True)
        servers.append(await asyncio.start_unix_server(answer, path=str(tmp_path / "h.sock")))
        announce("headless", tmp_path / "h.sock")
        offer.write_text('{"type":"orca_server_ready","pairing":{"url":"orca://pair?code=x"}}\n')

    sidecar = tmp_path / "sidecar"  # stands in for Orca's binary running Fire's sidecar: pairs, then stays
    sidecar.write_text("#!/bin/sh\necho '" + json.dumps({"t": "frame", "key": "status", "runtimeId": "headless",
                       "result": {"type": "snapshot", "sessions": []}}) + "'\nexec sleep 30\n")
    sidecar.chmod(0o755)
    keeper = OrcaKeeper(offer, runtime_json=runtime)
    keeper._start, keeper.wake = start, lambda: _now(True)
    live = OrcaLive(offer, install=OrcaInstall(tmp_path, sidecar, tmp_path, "test"), keeper=keeper)

    async def until(test):
        for _ in range(500):
            if test():
                return
            await asyncio.sleep(0.01)
        raise AssertionError("not in 5 s")

    async def run():
        app = await asyncio.start_unix_server(answer, path=str(tmp_path / "a.sock"))
        announce("app", tmp_path / "a.sock")
        live.start()
        try:
            await until(lambda: live.said and "no Orca pairing offer" in live.said)
            await asyncio.sleep(0.2)
            assert started == [] and live.proc is None and not live.task.done()  # waiting, nothing started
            app.close()  # the app quits
            await app.wait_closed()
            await until(lambda: live.connected)
            assert started == [True] and keeper.state == "idle"
        finally:
            await live.close()
            for server in servers:
                server.close()

    try:
        asyncio.run(run())
    finally:
        shutil.rmtree(tmp_path, ignore_errors=True)


def _slow_chats(tmp_path, monkeypatch, *, up_on_wake):
    """A keeper that starts a server whose chats come up only on its ``up_on_wake``-th listing (0: never), and a
    stand-in sidecar that reports the status stream refused until they are up, retrying at the wait Fire gives it."""
    from fire_engine import orca_live

    monkeypatch.setattr(orca_live, "CHANGE_CHECK_S", 0.05)
    up, said, wakes = tmp_path / "chats-up", tmp_path / "first-dial-ms", []
    keeper = OrcaKeeper(tmp_path / "serve.out", runtime_json=tmp_path / "orca-runtime.json")
    answers = iter([False])  # nothing serves the profile at first; the server Fire starts serves from then on
    keeper.answers = lambda: _now(next(answers, True))

    async def start():
        (tmp_path / "serve.out").write_text('{"type":"orca_server_ready","pairing":{"url":"orca://pair?code=x"}}\n')

    async def wake():  # Orca's chat listing: ok every time, but the chats come up only on the given one
        wakes.append(True)
        if len(wakes) == up_on_wake:
            up.touch()
        return True

    keeper._start, keeper.wake = start, wake
    status = json.dumps({"t": "frame", "key": "status", "runtimeId": "r", "result": {"type": "snapshot", "sessions": []}})
    refused = json.dumps({"t": "down", "key": "status", "stream": "agentSession.subscribeStatus", "code": "runtime_error"})
    sidecar = [sys.executable, "-c", f"""
import os, sys, time
open({str(said)!r}, "w").write(os.environ.get("FIRE_ORCA_FIRST_DIAL_MS", ""))
quick_until = time.monotonic() + int(os.environ.get("FIRE_ORCA_FIRST_DIAL_MS") or 0) / 1000
while not os.path.exists({str(up)!r}):
    print({refused!r}, flush=True)
    time.sleep(0.25 if time.monotonic() < quick_until else 2.0)
print({status!r}, flush=True)
time.sleep(30)
"""]
    live = orca_live.OrcaLive(tmp_path / "serve.out", keeper=keeper, command=sidecar)
    return live, keeper, wakes, said


def test_a_server_fire_just_started_is_dialled_again_in_short_steps_until_its_chats_are_up(tmp_path, monkeypatch, caplog):
    """The keeper's one listing right after the start can come too soon to bring Orca's chats up, and Orca refuses its
    status stream until they are: Fire lists them again and the sidecar asks again in short steps, so Fire is live in
    about a second, without the "not answering" line (it was 24 s in a release check)."""
    import logging

    live, keeper, wakes, said = _slow_chats(tmp_path, monkeypatch, up_on_wake=3)

    async def run():
        live.start()
        started = asyncio.get_running_loop().time()
        while not live.connected and asyncio.get_running_loop().time() - started < 10:
            await asyncio.sleep(0.02)
        took = asyncio.get_running_loop().time() - started
        await live.close()
        return took

    with caplog.at_level(logging.INFO, logger="fire_engine.orca_live"):
        took = asyncio.run(run())
    assert live.connected and took < 2.5, took
    assert len(wakes) == 3 and keeper.started_at is not None
    assert 0 < int(said.read_text()) <= orca_live.FIRST_DIAL_S * 1000  # the sidecar was given the first dial
    assert not any("not answering" in r.getMessage() for r in caplog.records)


def test_after_the_first_dial_a_refused_stream_is_today_s_retry_and_line(tmp_path, monkeypatch, caplog):
    """Chats that never come up: Fire stops listing them again when the first dial is over, says it once and falls
    back to today's checks (the keeper sees its server serving and starts nothing)."""
    import logging

    monkeypatch.setattr(orca_live, "FIRST_DIAL_S", 0.6)
    live, keeper, wakes, said = _slow_chats(tmp_path, monkeypatch, up_on_wake=0)
    revived = []
    real_revive = live.revive

    def revive(**kw):
        revived.append(asyncio.get_running_loop().time())
        return real_revive(**kw)

    live.revive = revive

    async def run():
        live.start()
        await asyncio.sleep(3.0)
        await live.close()

    with caplog.at_level(logging.INFO, logger="fire_engine.orca_live"):
        asyncio.run(run())
    lines = [r.getMessage() for r in caplog.records if "not answering" in r.getMessage()]
    assert not live.connected and len(lines) == 1, lines
    assert 1 <= len(wakes) <= 1 + 0.6 / orca_live.FIRST_DIAL_STEP_S + 1  # the start's listing, then half-second steps
    assert len(revived) >= 2  # the supervisor's own, then today's after the first dial


def _asked(monkeypatch, answer):
    """What the keeper asks Orca, with ``answer`` to each question."""
    from fire_engine import orca_keeper

    asked = []

    class Rpc:
        def __init__(self, _runtime):
            pass

        async def call(self, method, _params, **_):
            asked.append(method)
            if isinstance(answer, Exception):
                raise answer
            return answer

    monkeypatch.setattr(orca_keeper, "OrcaRpc", Rpc)
    return asked


LISTING, READ = "aiVault.listSessions", "agentSession.restartResumable"


def test_waking_orca_is_one_listing_of_its_chats_and_nothing_else(tmp_path, monkeypatch):
    from fire_engine.orca_rpc import OrcaUnavailable

    keeper = OrcaKeeper(tmp_path / "serve.out", runtime_json=tmp_path / "none.json")
    for answer, woke in (({"ok": True}, True), ({"ok": False}, False), (OrcaUnavailable("gone"), False)):
        asked = _asked(monkeypatch, answer)
        assert asyncio.run(keeper.wake()) is woke and asked == [LISTING]


def _refused_three_times(live, message):
    async def run():
        live.revive = lambda **_: None
        for _ in range(3):
            live.on_event({"t": "down", "key": "status", "stream": "agentSession.subscribeStatus",
                           "code": "runtime_error", "message": message})
            await asyncio.sleep(0.01)
        await live.close()

    asyncio.run(run())


@pytest.mark.parametrize("message, methods", [("Orca is stopping.", [LISTING]), (None, [LISTING]),
                                              (orca_live.HOST_ASLEEP, [LISTING, READ])])
def test_the_first_dial_asks_the_read_that_starts_the_chat_host_only_where_orca_said_it_is_asleep(
        tmp_path, monkeypatch, message, methods):
    """A new Orca with no chats: its list starts nothing (from 1.4.315), and Orca says so on the status stream."""
    asked = _asked(monkeypatch, {"ok": True})
    offer = tmp_path / "serve.out"
    live = orca_live.OrcaLive(offer, keeper=OrcaKeeper(offer, runtime_json=tmp_path / "none.json"))
    live._first_dial_left = lambda: 5.0
    _refused_three_times(live, message)
    assert asked == methods


@pytest.mark.parametrize("kept", [True, False])
def test_an_orca_already_running_with_no_chats_is_woken_once_when_it_refuses(tmp_path, monkeypatch, kept):
    """Fire started no server here, so there is no first dial: Orca's own refusal says its chat host is asleep. Also where
    Fire keeps no server of Orca's (Windows and Linux). Another failure of the stream asks nothing."""
    asked = _asked(monkeypatch, {"ok": True})
    offer = tmp_path / "serve.out"
    keeper = OrcaKeeper(offer, runtime_json=tmp_path / "none.json") if kept else None
    _refused_three_times(orca_live.OrcaLive(offer, keeper=keeper), "Orca is stopping.")
    assert asked == []
    _refused_three_times(orca_live.OrcaLive(offer, keeper=keeper), orca_live.HOST_ASLEEP)
    assert asked == [READ]


def test_failed_node_start_offers_try_again_and_open_orca_in_the_orca_row(monkeypatch, tmp_path):
    from fire_engine import orca_home
    from fire_engine.orca_home import OrcaHome

    home = OrcaHome(tmp_path, apps=(tmp_path,), runtime_json=tmp_path / "none.json")
    home._open = False  # installed, nothing serving its profile
    assert home.entry()["action"] == "open-orca"  # Fire doesn't keep the server: Orca's own window, as before
    keeper = OrcaKeeper(tmp_path / "serve.out", runtime_json=tmp_path / "none.json")
    monkeypatch.setattr(orca_live, "_hub", orca_live.OrcaLive(None, keeper=keeper))
    keeper.state = "starting"
    assert home.entry() == {**orca_home.ROW, "state": "starting", "reason": "Starting Orca…"}
    assert home.refusal() == "Starting Orca…"
    panel = asyncio.run(orca_home.GatedOrcaChat(None, home).list_tree())
    assert panel["reason"] == "Starting Orca…"
    keeper.state = "failed"
    row = home.entry()
    assert (row["state"], row["reason"]) == ("not connected", orca_home.NOT_STARTED)
    assert (row["action"], row["secondaryAction"]) == ("start-orca", "open-orca")
    keeper.state = "opening"
    assert home.entry() == {**orca_home.ROW, "state": "starting", "reason": "Opening Orca…"}
    keeper.state = "idle"
    assert home.entry()["action"] == "open-orca"


def test_a_failed_start_retries_with_backoff_while_the_row_says_starting(monkeypatch, tmp_path):
    """The app is closing and still holds the profile: the first starts fail, a later one takes it."""
    from fire_engine import orca_keeper

    waits = []

    async def wait(seconds):
        waits.append((seconds, keeper.state))

    monkeypatch.setattr(orca_keeper.asyncio, "sleep", wait)
    keeper = OrcaKeeper(tmp_path / "serve.out", runtime_json=tmp_path / "none.json")
    results = iter(["the profile is held", "the profile is held", None])
    starts = []

    async def start():
        starts.append(1)
        return next(results)

    keeper._start, keeper.wake = start, lambda: orca_keeper.asyncio.sleep(0)
    keeper.answers = lambda: _now(False)
    assert asyncio.run(keeper.keep()) == "started"
    assert len(starts) == 3 and [w for w, _ in waits if w] == list(orca_keeper.RETRY_S[:2])
    assert {state for w, state in waits if w} == {"starting"} and keeper.state == "idle"


def test_the_retries_run_out_then_wait_for_try_again(monkeypatch, tmp_path):
    from fire_engine import orca_keeper

    monkeypatch.setattr(orca_keeper, "RETRY_S", (0, 0))
    keeper = OrcaKeeper(tmp_path / "serve.out", runtime_json=tmp_path / "none.json")
    starts = []

    async def start():
        starts.append(1)
        return "orca serve stopped at start"

    keeper._start, keeper.answers = start, lambda: _now(False)

    async def run():
        assert await keeper.keep() == "failed" and len(starts) == 3 and keeper.state == "failed"
        assert await keeper.keep() == "failed" and len(starts) == 3  # said, and left for the user's Try again
        assert await keeper.keep(again=True) == "failed" and len(starts) == 6

    asyncio.run(run())


def _now(value):
    async def answer():
        return value
    return answer()


def _keeper_with(tmp_path, *, mine: int | None, answers, headless=False):
    """A keeper whose profile is served by Fire's own server (``mine``), by another host, or by nothing."""
    from fire_engine.orca_rpc import OrcaUnavailable

    keeper = OrcaKeeper(tmp_path / "serve.out", runtime_json=tmp_path / "orca-runtime.json")
    calls = []

    async def restart_pid():
        if mine is None:
            raise OrcaUnavailable("not Fire's")
        return mine

    async def stop(pid, *, refusal=""):
        calls.append(f"stop {pid}")

    async def serving_headless():
        return headless

    keeper._restart_pid, keeper._stop_server, keeper._serving_headless = restart_pid, stop, serving_headless
    keeper.answers = lambda: _now(next(answers))
    return keeper, calls


def test_opening_the_app_stops_fires_server_and_holds_the_profile_until_the_app_serves_it(tmp_path):
    from fire_engine import orca_keeper

    keeper, calls = _keeper_with(tmp_path, mine=4242, answers=iter([False, False, True]))

    async def launch():
        assert calls == ["stop 4242"] and keeper.state == "opening"  # the server is gone before the app opens
        calls.append("launch")

    async def run():
        orca_keeper.WATCH_S, saved = 0, orca_keeper.WATCH_S
        try:
            assert await keeper.hand_over(launch) is True
            assert await keeper.ensure() == "waiting"  # nothing starts while Fire waits for the app
            assert await keeper.settle() is True
        finally:
            orca_keeper.WATCH_S = saved

    asyncio.run(run())
    assert calls == ["stop 4242", "launch"] and keeper.state == "idle" and keeper.held_until == 0.0


def test_opening_the_app_it_already_serves_only_brings_it_forward(tmp_path):
    keeper, calls = _keeper_with(tmp_path, mine=None, answers=iter([True]))
    assert asyncio.run(keeper.hand_over(lambda: _now(calls.append("launch")))) is False
    assert calls == ["launch"] and keeper.state == "idle"


def test_a_headless_server_fire_did_not_start_is_left_alone(tmp_path):
    from fire_engine.orca_keeper import HEADLESS_ELSEWHERE
    from fire_engine.orca_rpc import OrcaUnavailable

    keeper, calls = _keeper_with(tmp_path, mine=None, answers=iter([True]), headless=True)
    with pytest.raises(OrcaUnavailable, match=HEADLESS_ELSEWHERE):
        asyncio.run(keeper.hand_over(lambda: _now(calls.append("launch"))))
    assert calls == []  # not stopped, and the app is not opened onto a profile it would refuse


def test_the_live_connection_pairs_with_the_app_then_picks_the_spot(tmp_path, monkeypatch):
    from fire_engine import orca_keeper

    monkeypatch.setattr(orca_keeper, "WATCH_S", 0)
    keeper, calls = _keeper_with(tmp_path, mine=4242, answers=iter([False, True]))
    live = orca_live.OrcaLive(tmp_path / "serve.out", keeper=keeper)
    live.reconnect = lambda: _now(calls.append("pair"))
    keeper.wake = lambda: _now(calls.append("list chats"))

    async def run():
        await live.open_app(lambda: _now(calls.append("launch")), select=lambda: _now(calls.append("select")))
        await live.opening

    asyncio.run(run())
    assert calls == ["stop 4242", "launch", "select", "list chats", "pair"]


def test_an_app_that_never_serves_gives_the_profile_back_to_the_headless_server(tmp_path, monkeypatch):
    from fire_engine import orca_keeper

    monkeypatch.setattr(orca_keeper, "HANDOVER_S", 0.0)
    keeper, calls = _keeper_with(tmp_path, mine=4242, answers=iter([False, False]))
    live = orca_live.OrcaLive(tmp_path / "serve.out", keeper=keeper)
    live.revive = lambda *, again=False: calls.append(f"revive again={again}")

    async def run():
        await live.open_app(lambda: _now(calls.append("launch")), select=lambda: _now(calls.append("select")))
        await live.opening

    asyncio.run(run())
    assert calls == ["stop 4242", "launch", "revive again=True"] and keeper.state == "idle"


@pytest.mark.parametrize("entry", ["orcad.js", "orcad-server.js"])  # Orca 1.4.327's, and 1.4.315's
def test_the_keeper_knows_a_headless_server_by_its_node_and_entry(tmp_path, entry):
    """orcad on Node (its profile path has a space, as Application Support does) is headless; anything else isn't.
    Asked of pgrep, so the answer also holds inside a sandboxed scratch world, where setuid ps can't run."""
    from fire_engine.orca_keeper import _is_headless

    folder = tmp_path / "Application Support" / "runtimes" / "bin"
    folder.mkdir(parents=True)
    (folder / "node").symlink_to("/bin/sh")
    server = subprocess.Popen([str(folder / "node"), "-c", "sleep 30; :", str(tmp_path / "Application Support" /
                               entry), "--json"])
    other = subprocess.Popen(["/bin/sh", "-c", "sleep 30; :", entry, "--json"])  # not Node
    try:
        deadline = time.monotonic() + 5
        while not asyncio.run(_is_headless(server.pid)) and time.monotonic() < deadline:
            time.sleep(0.05)
        assert asyncio.run(_is_headless(server.pid))
        assert not asyncio.run(_is_headless(other.pid))
        assert not asyncio.run(_is_headless(os.getpid()))
    finally:
        for proc in (server, other):
            proc.kill()
            proc.wait()
    assert not asyncio.run(_is_headless(server.pid))  # gone


def test_the_sidecar_dials_the_current_hosts_loopback_websocket(tmp_path):
    runtime = tmp_path / "orca-runtime.json"
    runtime.write_text(json.dumps({"transports": [{"kind": "unix", "endpoint": "/tmp/o.sock"},
                                                  {"kind": "websocket", "endpoint": "ws://127.0.0.1:6768"}]}))
    assert orca_live._loopback_endpoint(runtime) == "ws://127.0.0.1:6768"
    # An app that listens on every interface (a device from another computer paired with it) lists 0.0.0.0: Fire dials
    # the same port on loopback, as on this Mac's app (ws://0.0.0.0:6768). Any other address is never dialled.
    runtime.write_text(json.dumps({"transports": [{"kind": "websocket", "endpoint": "ws://0.0.0.0:6768"}]}))
    assert orca_live._loopback_endpoint(runtime) == "ws://127.0.0.1:6768"
    runtime.write_text(json.dumps({"transports": [{"kind": "websocket", "endpoint": "ws://192.168.1.5:6768"}]}))
    assert orca_live._loopback_endpoint(runtime) is None  # only this machine's loopback
    assert orca_live._loopback_endpoint(tmp_path / "missing.json") is None


def test_apply_stops_writes_starts_and_warms_once(tmp_path, monkeypatch):
    keeper = OrcaKeeper(tmp_path / "offer", runtime_json=tmp_path / "orca-runtime.json")
    events = []

    async def step(name, result=None):
        assert keeper.lock.locked()
        events.append(name)
        return result

    monkeypatch.setattr(keeper, "_restart_pid", lambda: step("identify", 123))
    monkeypatch.setattr(keeper, "_stop_server", lambda pid: step(f"stop {pid}"))
    monkeypatch.setattr(keeper, "_start", lambda *, use_app=False: step(f"start node={not use_app}"))
    monkeypatch.setattr(keeper, "wake", lambda: step("list chats", True))
    asyncio.run(keeper.restart_for_settings(lambda: step("write")))
    assert events == ["identify", "stop 123", "write", "start node=True", "list chats"]
    assert keeper.state == "idle"


def test_apply_restores_service_after_a_refused_write(tmp_path, monkeypatch):
    from fire_engine.orca_rpc import OrcaUnavailable

    keeper = OrcaKeeper(tmp_path / "offer", runtime_json=tmp_path / "orca-runtime.json")
    events = []

    async def write():
        raise OrcaUnavailable("Orca settings changed.")

    async def start(*, use_app=False):
        events.append(use_app)

    monkeypatch.setattr(keeper, "_restart_pid", lambda: asyncio.sleep(0, 123))
    monkeypatch.setattr(keeper, "_stop_server", lambda pid: asyncio.sleep(0))
    monkeypatch.setattr(keeper, "_start", start)
    monkeypatch.setattr(keeper, "wake", lambda: asyncio.sleep(0, True))
    with pytest.raises(OrcaUnavailable, match="Orca settings changed"):
        asyncio.run(keeper.restart_for_settings(write))
    assert events == [False]
    assert keeper.state == "idle"


# ── Orca's app opened outside Fire (the Dock, Finder, Spotlight) ────────────────────────────────────────────────────
# A profile folder whose lock, runtime file and Fire's offer say Fire's own headless server keeps it, and a process table
# Fire reads instead of the machine's: no Orca runs and nothing opens. The app's process, where one has to be ended, is a
# child `sleep` of this test.


def _iso(epoch: float) -> str:
    from datetime import datetime, timezone

    return datetime.fromtimestamp(epoch, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class _OutsideWorld:
    def __init__(self, tmp_path: Path, monkeypatch, *, acquired: float | None = None) -> None:
        from fire_engine import orca_keeper

        self.profile = tmp_path / "orca"
        self.profile.mkdir()
        self.runtime = self.profile / "orca-runtime.json"
        self.server = os.getpid()  # stands in for Fire's server: a process that is alive
        self.acquired = time.time() - 60 if acquired is None else acquired
        self.runtime.write_text(json.dumps({"pid": self.server, "runtimeId": "fire-runtime"}))
        self.lock({"pid": self.server, "role": "orcad", "acquiredAt": _iso(self.acquired)})
        self.offer = tmp_path / "pairing" / "serve.out"
        self.offer.parent.mkdir()
        self.offer.write_text(json.dumps({"type": "orca_server_ready", "runtimeId": "fire-runtime"}) + "\n")
        monkeypatch.setattr(orca_keeper, "DEFAULT_RUNTIME_JSON", self.runtime)  # Fire keeps the user's own profile
        monkeypatch.delenv("FIRE_ORCA_RUNTIME", raising=False)
        monkeypatch.setattr(orca_keeper, "APP_STEP_S", 0.01)
        self.table: dict[int, tuple[float, tuple]] = {}  # pid -> (start, (executable, args, env))
        self.children: dict[int, subprocess.Popen] = {}
        self.reads = 0

        def processes_named(name):
            self.reads += 1
            alive = {pid for pid, child in self.children.items() if child.poll() is not None}
            return {pid: started for pid, (started, _) in self.table.items() if pid not in alive} if name == "Orca" else {}

        monkeypatch.setattr(orca_keeper, "processes_named", processes_named)
        monkeypatch.setattr(orca_keeper, "process_command", lambda pid: self.table.get(pid, (0, None))[1])
        self.keeper = orca_keeper.OrcaKeeper(self.offer, runtime_json=self.runtime)
        self.calls: list[str] = []

        async def restart_pid():
            from fire_engine.orca_rpc import OrcaUnavailable

            if "stop 4242" in self.calls:
                raise OrcaUnavailable("not Fire's")
            return 4242

        async def stop(pid, *, refusal=""):
            self.calls.append(f"stop {pid}")
            self.lock(None)  # Orca's bounded stop releases the profile lock
            self.on_stop()

        self.on_stop = lambda: None
        self.keeper._restart_pid, self.keeper._stop_server = restart_pid, stop

    def lock(self, record: dict | None) -> None:
        path = self.profile / "orcad.lock"
        path.unlink(missing_ok=True)
        if record is not None:
            path.write_text(json.dumps(record))

    def process(self, args: list[str], env: dict | None = None, *, started: float | None = None,
                app: str = "/Applications/Orca.app", ignores_term: bool = False) -> int:
        """A process in the table, named Orca; a desktop one (no arguments) is a real child Fire may end: `sleep`, or
        one that ignores SIGTERM, as Electron does while its error box is up."""
        if args:
            pid = max(self.table, default=90000) + 1
        else:
            if ignores_term:
                child = subprocess.Popen([sys.executable, "-c", "import signal, time; signal.signal(signal.SIGTERM, "
                                          "signal.SIG_IGN); print(flush=True); time.sleep(30)"], stdout=subprocess.PIPE)
                child.stdout.readline()  # its handler is set
            else:
                child = subprocess.Popen(["/bin/sleep", "30"])
            self.children[child.pid] = child
            pid = child.pid
        self.table[pid] = (time.time() - 3.0 if started is None else started,  # it started a moment ago
                           (f"{app}/Contents/MacOS/Orca", [f"{app}/Contents/MacOS/Orca", *args], env or {}))
        return pid

    def singleton(self, pid: int, *, age: float) -> None:
        link = self.profile / "SingletonLock"
        link.unlink(missing_ok=True)
        link.symlink_to(f"this-mac.local-{pid}")
        made = time.time() - age
        os.utime(link, (made, made), follow_symlinks=False)

    def close(self) -> None:
        for child in self.children.values():
            if child.poll() is None:
                child.kill()
            child.wait()


@pytest.fixture
def outside(tmp_path, monkeypatch):
    world = _OutsideWorld(tmp_path, monkeypatch)
    yield world
    world.close()


def test_fire_sees_orcas_app_started_outside_fire_and_nothing_else(outside):
    from fire_engine.orca_keeper import AppLaunch

    assert outside.keeper.default_profile()
    outside.process(["/fire/orca_live_sidecar.cjs", "/x/shared", "/x/serve.out"], {"ELECTRON_RUN_AS_NODE": "1"})
    outside.process(["--serve", "--serve-port", "6000", "--user-data-dir=/p/browser-sidecar-profile"])
    outside.process(["/fire/orca_node_serve.cjs", "/x/app.asar.unpacked"], {"ELECTRON_RUN_AS_NODE": "1"})
    outside.process([], {"ELECTRON_RUN_AS_NODE": "1"})  # Orca as Node with no script: not the app
    outside.process([], started=outside.acquired - 5)  # an app that was closing as Fire's server took the profile
    pid = outside.process([])
    app = outside.keeper.app_started()
    assert app == AppLaunch(pid, outside.table[pid][0], Path("/Applications/Orca.app"))
    assert outside.keeper.app_started() is None  # each process is looked at once


def test_fire_looks_only_while_its_own_server_keeps_the_users_profile(outside, tmp_path):
    from fire_engine.orca_keeper import OrcaKeeper

    outside.process([])
    keeper = outside.keeper
    for not_fires in ({"pid": 1234, "role": "desktop"}, {"pid": outside.server, "role": "desktop"}):
        outside.lock({**not_fires, "acquiredAt": _iso(outside.acquired)})  # Orca's app holds the profile
        assert keeper.app_started() is None
    outside.lock({"pid": outside.server, "role": "orcad", "acquiredAt": _iso(outside.acquired)})
    outside.offer.write_text(json.dumps({"type": "orca_server_ready", "runtimeId": "another"}) + "\n")
    assert keeper.app_started() is None  # a headless server Fire didn't start
    outside.offer.write_text(json.dumps({"type": "orca_server_ready", "runtimeId": "fire-runtime"}) + "\n")
    keeper.state = "opening"  # Fire is opening the app itself
    assert keeper.app_started() is None
    keeper.state = "idle"
    assert outside.reads == 0  # the process table is not read while Fire's server doesn't keep the profile
    assert keeper.app_started() is not None and outside.reads == 1
    assert not OrcaKeeper(outside.offer, runtime_json=tmp_path / "scratch" / "orca-runtime.json").default_profile()


def test_an_app_that_wins_the_race_gets_the_profile_and_the_live_connection_pairs_with_it(outside):
    pid = outside.process([])
    app = outside.keeper.app_started()
    events = outside.calls

    def app_takes_the_profile():
        outside.lock({"pid": pid, "role": "desktop", "acquiredAt": _iso(time.time())})

    outside.on_stop = app_takes_the_profile
    live = orca_live.OrcaLive(outside.offer, keeper=outside.keeper, open_bundle=lambda b: _now(events.append("open")))
    live.reconnect = lambda: _now(events.append("pair"))
    outside.keeper.wake = lambda: _now(events.append("list chats"))
    outside.keeper.answers = lambda: _now(True)

    asyncio.run(live._app_opened_outside(app))
    assert events == ["stop 4242", "list chats", "pair"]  # nothing ended, nothing opened: the app is opening
    assert outside.children[pid].poll() is None and outside.keeper.state == "idle"


def test_an_app_that_refused_is_ended_and_fire_opens_the_app_itself(outside, monkeypatch):
    from fire_engine import orca_keeper

    pid = outside.process([])
    app = outside.keeper.app_started()
    outside.singleton(pid, age=2.0)  # it tried the profile lock while Fire's server held it
    events = outside.calls
    held = []

    async def open_bundle(bundle):
        assert outside.children[pid].poll() is not None  # the refused instance is gone before the app opens
        events.append(f"open {bundle}")

    async def answers():
        return "open /Applications/Orca.app" in events

    async def run():
        live = orca_live.OrcaLive(outside.offer, keeper=outside.keeper, open_bundle=open_bundle)
        live.reconnect = lambda: _now(events.append("pair"))
        outside.keeper.wake = lambda: _now(events.append("list chats"))
        outside.keeper.answers = answers
        outcome = asyncio.create_task(outside.keeper.yield_to_app(app))
        await asyncio.sleep(0)
        held.append(await outside.keeper.ensure())  # no start while the app opens
        assert await outcome == "refused"
        held_after = await outside.keeper.hand_over(lambda: open_bundle(app.app))
        await live._settle(held_after)

    monkeypatch.setattr(orca_keeper, "WATCH_S", 0)
    asyncio.run(run())
    assert held == ["waiting"]
    assert outside.children[pid].returncode == -signal.SIGTERM  # that instance, and only it
    assert events == ["stop 4242", "open /Applications/Orca.app", "list chats", "pair"]


def test_the_live_connection_ends_a_refused_app_and_opens_orca_through_the_hand_over(outside, monkeypatch):
    from fire_engine import orca_keeper

    monkeypatch.setattr(orca_keeper, "WATCH_S", 0)
    pid = outside.process([])
    app = outside.keeper.app_started()
    outside.singleton(pid, age=2.0)
    events = outside.calls
    live = orca_live.OrcaLive(outside.offer, keeper=outside.keeper,
                              open_bundle=lambda b: _now(events.append(f"open {b.name}")))
    live.reconnect = lambda: _now(events.append("pair"))
    outside.keeper.wake = lambda: _now(events.append("list chats"))
    outside.keeper.answers = lambda: _now(any(e.startswith("open") for e in events))
    asyncio.run(live._app_opened_outside(app))
    assert events == ["stop 4242", "open Orca.app", "list chats", "pair"]
    assert outside.children[pid].returncode == -signal.SIGTERM and outside.keeper.state == "idle"


def test_a_single_instance_lock_younger_than_the_attempt_is_no_proof(outside):
    """The app makes its single-instance link, then tries the profile lock: Fire waits TRIED_S, and the app that
    takes the profile meanwhile won; nothing is ended."""
    pid = outside.process([])
    app = outside.keeper.app_started()

    def app_links_then_takes_the_profile_after_fire_stops():
        outside.singleton(pid, age=0.0)
        asyncio.get_running_loop().call_later(
            0.3, outside.lock, {"pid": pid, "role": "desktop", "acquiredAt": _iso(time.time())})

    outside.on_stop = app_links_then_takes_the_profile_after_fire_stops
    assert asyncio.run(outside.keeper.yield_to_app(app)) == "won"
    assert outside.children[pid].poll() is None


def test_an_app_closed_by_the_user_is_opened_again_and_one_never_proven_is_left_alone(outside, monkeypatch):
    from fire_engine import orca_keeper

    pid = outside.process([])
    app = outside.keeper.app_started()
    outside.on_stop = lambda: outside.children[pid].terminate()  # the user closed its error box: it quits
    assert asyncio.run(outside.keeper.yield_to_app(app)) == "gone"

    monkeypatch.setattr(orca_keeper, "HANDOVER_S", 0.2)
    outside.calls.clear()
    outside.lock({"pid": outside.server, "role": "orcad", "acquiredAt": _iso(outside.acquired)})
    outside.keeper.state, outside.keeper.held_until = "idle", 0.0
    outside.on_stop = lambda: None
    pid = outside.process([])
    app = outside.keeper.app_started()
    assert asyncio.run(outside.keeper.yield_to_app(app)) == "lost"  # no single-instance link: no proof, no signal
    assert outside.children[pid].poll() is None


def test_nothing_happens_when_the_profiles_host_is_not_fires_own_server(outside):
    from fire_engine.orca_keeper import AppLaunch
    from fire_engine.orca_rpc import OrcaUnavailable

    pid = outside.process([])
    app = AppLaunch(pid, outside.table[pid][0], Path("/Applications/Orca.app"))

    async def not_fires():
        raise OrcaUnavailable("not Fire's")

    outside.keeper._restart_pid = not_fires  # the runtime file's host isn't the server Fire started
    assert asyncio.run(outside.keeper.yield_to_app(app)) is None
    outside.lock({"pid": 77, "role": "desktop", "acquiredAt": _iso(time.time())})
    assert asyncio.run(outside.keeper.yield_to_app(app)) is None
    assert outside.calls == [] and outside.keeper.state == "idle" and outside.keeper.held_until == 0.0
    assert outside.children[pid].poll() is None


def test_the_watch_runs_only_for_the_users_profile_and_where_fire_may_open_apps(outside, tmp_path, monkeypatch):
    from fire_engine import orca_keeper

    async def idle():
        await asyncio.sleep(3600)

    async def run(keeper) -> bool:
        live = orca_live.OrcaLive(outside.offer, keeper=keeper)
        live._supervise = idle
        live.start()
        watching = live.watching is not None
        await live.close()
        return watching

    monkeypatch.delenv("FIRE_NO_OPEN", raising=False)
    assert asyncio.run(run(outside.keeper))
    assert not asyncio.run(run(orca_keeper.OrcaKeeper(outside.offer, runtime_json=tmp_path / "x" / "orca-runtime.json")))
    monkeypatch.setenv("FIRE_NO_OPEN", "1")
    assert not asyncio.run(run(outside.keeper))


def test_the_watch_finds_the_app_and_hands_the_profile_over(outside, monkeypatch):
    from fire_engine import orca_keeper

    monkeypatch.setattr(orca_live, "APP_WATCH_S", 0.01)
    monkeypatch.setattr(orca_keeper, "WATCH_S", 0)
    monkeypatch.delenv("FIRE_NO_OPEN", raising=False)
    events = outside.calls

    async def idle():
        await asyncio.sleep(3600)

    async def run():
        live = orca_live.OrcaLive(outside.offer, keeper=outside.keeper,
                                  open_bundle=lambda b: _now(events.append("open")))
        live._supervise = idle
        live.reconnect = lambda: _now(events.append("pair"))
        outside.keeper.wake = lambda: _now(events.append("list chats"))
        outside.keeper.answers = lambda: _now("open" in events)
        live.start()
        await asyncio.sleep(0.05)
        assert events == []  # nothing has started
        pid = outside.process([])
        outside.singleton(pid, age=2.0)
        for _ in range(200):
            if "pair" in events:
                break
            await asyncio.sleep(0.01)
        await live.close()
        return pid

    pid = asyncio.run(run())
    assert events == ["stop 4242", "open", "list chats", "pair"]
    assert outside.children[pid].returncode == -signal.SIGTERM


def test_fire_stops_its_server_the_clean_way_when_orcas_installer_begins(outside, monkeypatch):
    """Orca's installer on Windows ends every program that runs from Orca's folder; a server ended that way can't go on
    with its chats."""
    from fire_engine import orca_keeper

    monkeypatch.setattr(orca_live, "APP_WATCH_S", 0.01)
    monkeypatch.setattr(orca_keeper, "WATCH_S", 0)
    monkeypatch.delenv("FIRE_NO_OPEN", raising=False)
    installing = []
    monkeypatch.setattr(orca_live, "orca_installing", lambda: bool(installing))

    async def idle():
        await asyncio.sleep(3600)

    async def run():
        live = orca_live.OrcaLive(outside.offer, keeper=outside.keeper)
        live._supervise = idle
        live.start()
        await asyncio.sleep(0.05)
        assert outside.calls == []
        installing.append(True)
        for _ in range(100):
            if outside.calls:
                break
            await asyncio.sleep(0.01)
        await asyncio.sleep(0.05)
        await live.close()

    asyncio.run(run())
    assert outside.calls == ["stop 4242"]  # once


def test_a_refused_app_that_ignores_sigterm_is_killed_after_a_short_wait(outside):
    from fire_engine.orca_keeper import END_S

    pid = outside.process([], ignores_term=True)
    app = outside.keeper.app_started()
    outside.singleton(pid, age=2.0)
    started = time.monotonic()
    assert asyncio.run(outside.keeper.yield_to_app(app)) == "refused"
    assert outside.children[pid].returncode == -signal.SIGKILL
    assert END_S[0] <= time.monotonic() - started < END_S[0] + 1.0
