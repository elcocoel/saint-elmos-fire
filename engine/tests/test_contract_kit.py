"""The Python host kit and the engine's contract client (Fire contract): safety, the handshake, serverSeq,
snapshots and replay, the registry. Every bridge built on the kit gets these for free; the check proves them
from outside."""

from __future__ import annotations

import json
import os
import stat
import sys
from pathlib import Path

import pytest
from websockets.exceptions import InvalidStatus

from contract_support import (
    CHECK_CHAT, CHECK_SESSION, PACKAGE, client_for, completed_turns, registry, run, served, short_dir, turn_started,
)
from fire_engine.homes.client import HomeClient, HomeRpcError
from saint_elmo_kit.negotiate import InvalidVersion, negotiate


# ── version negotiation: AHP's own cases, for a host that speaks the 1.x line ──

CASES = json.loads((PACKAGE / "ahp-1.1.0" / "test-cases" / "version-negotiation.json").read_text())


@pytest.mark.parametrize("case", CASES, ids=lambda c: ",".join(map(repr, c["offered"]))[:40] or "empty")
def test_negotiation_follows_ahp(case):
    if case.get("invalid"):
        with pytest.raises(InvalidVersion):
            negotiate(case["offered"])
        return
    expected = case["expected"] if (case["expected"] or "").startswith("1.") else None
    assert negotiate(case["offered"]) == expected
    assert negotiate(case["offered"], ("1.0.0", "0.9.0")) == case["expected"]  # AHP's own baselines give AHP's answer


# ── safety ────────────────────────────────────────────────────────────────────


def _refused(url: str, token: str, **headers) -> int:
    async def scenario():
        client = HomeClient(url, token, extra_headers=headers)
        try:
            await client.connect()
        except InvalidStatus as exc:
            return exc.response.status_code
        finally:
            await client.close()
        return 101

    return scenario()


@pytest.mark.parametrize("tcp", [False, True], ids=["unix", "tcp"])
def test_no_token_a_wrong_token_or_a_browser_origin_is_refused(tcp):
    async def scenario():
        async with served(tcp=tcp) as (_host, _home, url, token):
            if tcp:
                assert url.startswith("ws://127.0.0.1:")
            return (await _refused(url, ""), await _refused(url, "0" * 64),
                    await _refused(url, token, Origin="http://evil.example"), await _refused(url, token))

    assert run(scenario()) == (401, 401, 403, 101)


def test_the_client_only_goes_to_a_unix_socket_or_127_0_0_1():
    for url in ("ws://0.0.0.0:9000", "ws://localhost:9000", "wss://127.0.0.1:9000", "http://127.0.0.1:1"):
        with pytest.raises(ValueError):
            HomeClient(url, "t")


NO_UNIX_SERVER = pytest.mark.skipif(sys.platform == "win32", reason="asyncio has no unix servers on Windows")


@pytest.mark.parametrize("tcp", [pytest.param(False, marks=NO_UNIX_SERVER), True], ids=["unix", "tcp"])
def test_a_configured_proxy_never_carries_the_home_connection(tcp, monkeypatch):
    # Nothing listens on the discard port: a client that dialled the proxy would be refused.
    for name in ("NO_PROXY", "no_proxy"):
        monkeypatch.delenv(name, raising=False)
    for name in ("HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"):
        monkeypatch.setenv(name, "http://127.0.0.1:9")

    async def scenario():
        async with served(tcp=tcp) as (_host, _home, url, token):
            client = await client_for(url, token)
            try:
                return client.initialized is not None
            finally:
                await client.close()

    assert run(scenario())


def test_ping_before_initialize_and_nothing_else():
    async def scenario():
        async with served() as (_host, _home, url, token):
            client = HomeClient(url, token)
            await client._open()
            pong = await client.request("ping", {"channel": "ahp-root://"})
            with pytest.raises(HomeRpcError) as early:
                await client.request("listSessions", {"channel": "ahp-root://"})
            await client.close()
            return pong, early.value.code

    assert run(scenario()) == ({}, -32600)


def test_unsupported_and_invalid_versions():
    async def scenario():
        async with served() as (_host, _home, url, token):
            out = []
            for versions in (("2.0.0",), ("1.0",)):
                client = HomeClient(url, token)
                try:
                    await client.connect(versions=versions)
                except HomeRpcError as exc:
                    out.append((exc.code, exc.data))
                await client.close()
            return out

    assert run(scenario()) == [(-32005, {"supportedVersions": ["1.1.0"]}), (-32602, None)]


def test_the_handshake_carries_the_profile_in_full_mode_only():
    async def scenario():
        found = {}
        for mode in ("full", "ahp"):
            async with served(mode) as (_host, _home, url, token):
                client = await client_for(url, token)
                found[mode] = (client.initialized["protocolVersion"], client.profile,
                               [s["resource"] for s in client.initialized["snapshots"]])
                await client.close()
        return found

    found = run(scenario())
    assert found["full"][0] == "1.1.0" and found["full"][1]["profile"] == "saint-elmo/1.0"
    assert "git" in found["full"][1]["notOffered"] and "git" not in found["full"][1]["capabilities"]
    assert found["ahp"][1] is None
    assert found["full"][2] == found["ahp"][2] == ["ahp-root://"]


# ── state: serverSeq, snapshots, replay ───────────────────────────────────────


def test_a_reduced_mirror_equals_a_fresh_snapshot_and_serverseq_rises():
    async def scenario():
        async with served() as (_host, _home, url, token):
            client = await client_for(url, token)
            await client.subscribe(CHECK_SESSION)
            await client.subscribe(CHECK_CHAT)
            await client.dispatch(CHECK_CHAT, turn_started("t1", "please list the files"))
            await client.wait_for(lambda c: len(completed_turns(c)) == 1)
            fresh = await client_for(url, token)
            snapshots = {ch: await fresh.subscribe(ch) for ch in (CHECK_CHAT, CHECK_SESSION, "ahp-root://")}
            seqs = [e["serverSeq"] for e in client.envelopes]
            await fresh.close()
            await client.close()
            return client.states, snapshots, seqs, client.seq_errors

    mirrored, fresh, seqs, errors = run(scenario())
    for channel, state in fresh.items():
        assert mirrored[channel] == state, channel
    assert errors == [] and seqs == sorted(seqs) and len(set(seqs)) == len(seqs)


def test_what_happens_while_a_channel_is_being_subscribed_is_in_the_mirror():
    """The bridge sends on as soon as it has answered: on a busy machine that arrives before the snapshot is taken up."""
    async def scenario():
        async with served() as (host, _home, url, token):
            client = await client_for(url, token)
            ask = client.request

            async def slow(method, params=None, **kwargs):
                answer = await ask(method, params, **kwargs)
                host.emit(CHECK_CHAT, turn_started("t1", "Hello"))
                host.emit(CHECK_CHAT, {"type": "chat/turnComplete", "turnId": "t1", "duration": 1})
                await client.wait_for(lambda c: len(c.envelopes) == 2)
                return answer

            client.request = slow
            await client.subscribe(CHECK_CHAT)
            await client.close()
            return client.states[CHECK_CHAT], host.states[CHECK_CHAT]

    mirrored, there = run(scenario())
    assert [turn["id"] for turn in mirrored["turns"]] == ["t1"] and mirrored == there


def test_unknown_channels_are_not_found():
    async def scenario():
        async with served() as (_host, _home, url, token):
            client = await client_for(url, token)
            with pytest.raises(HomeRpcError) as missing:
                await client.subscribe("ahp-chat:/nope")
            await client.close()
            return missing.value.code

    assert run(scenario()) == -32008


@pytest.mark.parametrize("limit,kind", [(None, "replay"), (3, "snapshot")])
def test_reconnect_replays_or_sends_fresh_snapshots(limit, kind):
    async def scenario():
        async with served(replay_limit=limit) as (_host, _home, url, token):
            client = await client_for(url, token)
            await client.subscribe(CHECK_CHAT)
            watcher = await client_for(url, token)
            await watcher.subscribe(CHECK_CHAT)
            await client._drop()  # the engine's side dropped; the turn goes on without it
            await watcher.dispatch(CHECK_CHAT, turn_started("t1", "hello"))
            await watcher.wait_for(lambda c: len(completed_turns(c)) == 1)
            result = await client.reconnect()
            await client.close()
            await watcher.close()
            return result["type"], client.states[CHECK_CHAT] == watcher.states[CHECK_CHAT], client.seq_errors

    assert run(scenario()) == (kind, True, [])


def test_a_rejected_action_changes_nothing_and_says_why():
    async def scenario():
        async with served() as (_host, _home, url, token):
            client = await client_for(url, token)
            before = await client.subscribe(CHECK_CHAT)
            seq = await client.dispatch(CHECK_CHAT, {"type": "chat/configChanged", "config": {"colour": "red"}})
            await client.wait_for(lambda c: c.echo_of(seq))
            echo = client.echo_of(seq)
            await client.close()
            return before == client.states[CHECK_CHAT], echo

    unchanged, echo = run(scenario())
    assert unchanged and len(echo) == 1 and "colour" in echo[0]["rejectionReason"]


# ── the registry ──────────────────────────────────────────────────────────────


def test_the_live_file_is_owner_only_and_a_stale_one_is_cleared(monkeypatch):
    homes = short_dir() / "homes"
    monkeypatch.setenv("SAINT_ELMO_HOMES", str(homes))
    assert registry.homes_dir() == homes
    token = registry.new_token()
    path = registry.write_live(homes, "fixture", url="ws+unix:/x.sock", token=token)
    assert stat.S_IMODE(path.stat().st_mode) == 0o600 and stat.S_IMODE(homes.stat().st_mode) == 0o700
    assert registry.private_problems(homes, folder=True) == [] and registry.private_problems(path, folder=False) == []
    os.chmod(path, 0o644)
    assert registry.private_problems(path, folder=False)
    stale = json.loads(path.read_text())
    stale["pid"] = 999_999
    path.write_text(json.dumps(stale))
    assert registry.clear_stale_live(homes, "fixture") and not path.exists()
    assert len(token) == 64 and token != registry.new_token()
    import shutil
    shutil.rmtree(homes.parent, ignore_errors=True)


def test_a_long_registry_path_gets_a_short_socket_folder():
    long_homes = Path("/tmp") / ("x" * 120) / "homes"
    sock = registry.socket_path_for(long_homes, "fixture")
    assert len(str(sock).encode()) <= registry.UNIX_PATH_MAX
    assert stat.S_IMODE(sock.parent.stat().st_mode) == 0o700
    sock.parent.rmdir()


def test_the_token_is_never_in_a_repr():
    async def scenario():
        async with served() as (host, _home, url, token):
            client = HomeClient(url, token)
            return token not in repr(host) and token not in repr(client)

    assert run(scenario())


def test_the_fixture_home_runs_as_a_bridge_process_and_cleans_up():
    """What a recipe does: start the bridge, find its live file, connect, stop it. The token never reaches its log."""
    import signal
    import subprocess
    import sys
    import time

    base = short_dir()
    homes, folder, log = base / "homes", base / "check", base / "bridge.log"
    folder.mkdir()
    with open(log, "w") as out:
        proc = subprocess.Popen([sys.executable, "-m", "saint_elmo_kit.fixture_home", "--homes", str(homes),
                                 "--folder", str(folder)], cwd=str(Path(__file__).resolve().parents[1]),
                                stdout=out, stderr=subprocess.STDOUT)
    try:
        live_file = registry.live_path(homes, "fixture")
        deadline = time.monotonic() + 20
        while not live_file.exists() and time.monotonic() < deadline and proc.poll() is None:
            time.sleep(0.05)
        live = json.loads(live_file.read_text())
        assert registry.private_problems(homes, folder=True) == [] and registry.private_problems(live_file, folder=False) == []
        assert live["pid"] == proc.pid and live["url"].startswith("ws+unix:/")

        async def scenario():
            client = await client_for(live["url"], live["token"])
            sessions = await client.request("listSessions", {"channel": "ahp-root://"})
            await client.close()
            return len(sessions["items"])

        assert run(scenario()) == 3  # the check chat, an older chat, and one in the app's own window (read-only)
    finally:
        proc.send_signal(signal.SIGTERM)
        proc.wait(timeout=10)
    assert not registry.live_path(homes, "fixture").exists()
    assert live["token"] not in log.read_text()
    import shutil
    shutil.rmtree(base, ignore_errors=True)
