"""Release smoke distinguishes client incompatibility from a broken payload or snapshot probe."""
import asyncio
import json
import os
from pathlib import Path
import platform
import plistlib
import shutil
import subprocess
import sys

import pytest

from fire_engine import orca_live

ROOT = Path(__file__).resolve().parents[2]
GATE = ROOT / "tools/release/check_orca_live.py"


@pytest.mark.skipif(sys.platform != "darwin", reason="the Mac payload's release gate")
@pytest.mark.parametrize("case, prefix, words", [
    ("absent", "SKIP", "isn't installed"),
    ("broken", "WARN", "Info.plist"),
    ("missing-client", "FAIL", "client files"),
    ("disabled-fuse", "WARN", "RunAsNode"),
])
def test_gate_output(tmp_path, case, prefix, words):
    app = tmp_path / "Orca.app"
    if case != "absent":
        contents = app / "Contents"
        (contents / "MacOS").mkdir(parents=True)
        (contents / "MacOS/Orca").touch()
        if case != "broken":
            (contents / "Info.plist").write_bytes(plistlib.dumps({"CFBundleShortVersionString": "9.9.9"}))
        if case != "missing-client":
            entry = contents / "Resources/app.asar.unpacked/out/shared" / "remote-runtime/remote-runtime-client.js"
            entry.parent.mkdir(parents=True)
            entry.touch()
        framework = contents / "Frameworks/Electron Framework.framework/Electron Framework"
        framework.parent.mkdir(parents=True)
        framework.write_bytes(b"dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX\x01\x01" + (b"0" if case == "disabled-fuse" else b"1"))
    run = subprocess.run([sys.executable, "-I", GATE, ROOT / "engine"],
                         env={**os.environ, orca_live.APP_ENV: str(app)}, capture_output=True, text=True)
    lines = (run.stdout + run.stderr).splitlines()
    assert run.returncode == int(prefix == "FAIL") and len(lines) == 1, lines
    assert words in lines[0]
    assert lines[0].startswith(prefix + ":")
    if prefix == "WARN":
        assert "live off, polling" in lines[0]


def test_missing_payload_sidecar_fails_even_without_orca(monkeypatch, tmp_path):
    monkeypatch.syspath_prepend(str(GATE.parent))
    import check_orca_live

    monkeypatch.setenv(orca_live.APP_ENV, str(tmp_path / "absent.app"))
    monkeypatch.setattr(orca_live, "SIDECAR", tmp_path / "missing.cjs")
    with pytest.raises(RuntimeError, match="missing the Orca sidecar"):
        check_orca_live.check(ROOT / "engine")


@pytest.mark.parametrize("snapshot", [False, True])
def test_supported_orca_requires_snapshot(tmp_path, monkeypatch, snapshot):
    monkeypatch.syspath_prepend(str(GATE.parent))
    import check_orca_live

    install = orca_live.OrcaInstall(tmp_path, tmp_path / "Orca", tmp_path, "9.9.9")
    install.binary.touch()
    entry = install.shared / "remote-runtime/remote-runtime-client.js"
    entry.parent.mkdir(parents=True)
    entry.touch()
    monkeypatch.setenv(orca_live.APP_ENV, str(install.app))
    monkeypatch.setattr(orca_live, "supported_orca", lambda apps: install)
    monkeypatch.setattr(orca_live, "fuse_problem", lambda app: None)

    monkeypatch.setattr(check_orca_live, "check_keeper_bundle", lambda install, home: None)

    async def probe(*args):
        if not snapshot:
            raise RuntimeError("sidecar exited before the scratch status snapshot")

    monkeypatch.setattr(check_orca_live, "probe", probe)
    if snapshot:
        assert check_orca_live.check(ROOT / "engine").startswith("PASS")
    else:
        with pytest.raises(RuntimeError, match="before the scratch status snapshot"):
            check_orca_live.check(ROOT / "engine")


@pytest.mark.skipif(sys.platform != "darwin", reason="the Mac payload's release gate")
@pytest.mark.parametrize("missing", ["module", "function", "selector"])
def test_gate_names_missing_keeper_dependency(tmp_path, missing):
    from fire_engine.desktop_platform import orca_parts

    app = tmp_path / "Orca.app"
    root = orca_parts(app).unpacked
    binary = app / "Contents/MacOS/Orca"
    binary.parent.mkdir(parents=True)
    binary.symlink_to(shutil.which("node"))
    (app / "Contents/Info.plist").write_bytes(plistlib.dumps({"CFBundleShortVersionString": "9.9.9"}))
    framework = app / "Contents/Frameworks/Electron Framework.framework/Electron Framework"
    framework.parent.mkdir(parents=True)
    framework.write_bytes(b"dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX\x01\x011")
    arch = "x64" if platform.machine() == "x86_64" else platform.machine()
    selector = root / "out/main/orcad/orcad-local-serve-selection-entry.js"
    for file in (selector, root / "out/renderer/web-index.html", root / "out/renderer/.orca-web-client-files.json",
                 root / "out/shared" / "remote-runtime/remote-runtime-client.js",
                 root.parent / f"node_modules/sherpa-onnx-darwin-{arch}/sherpa-onnx.node"):
        file.parent.mkdir(parents=True, exist_ok=True)
        file.touch()
    runtime = root / "out/cli/runtime"
    runtime.mkdir(parents=True)
    (runtime / "launch-user-data-path.js").write_text("exports.resolveLaunchUserDataPath = () => {}")
    module = runtime / "serve-orcad-launch.js"
    if missing != "module":
        module.write_text("exports.resolveLocalServeRuntime = () => {}")
    if missing == "selector":
        selector.unlink()
    run = subprocess.run([sys.executable, "-I", GATE, ROOT / "engine"],
                         env={**os.environ, orca_live.APP_ENV: str(app)}, capture_output=True, text=True)
    assert run.returncode == 1 and "FAIL: Orca live check:" in run.stderr
    # The keeper names what this Orca doesn't export, not a file path: files move between Orca versions.
    assert (selector.name if missing == "selector" else "serveWithOrcad") in run.stderr
    if missing == "module":
        assert "resolveLocalServeRuntime" in run.stderr


@pytest.mark.parametrize("stream,runtime,kind,valid", [
    ("agentSession.subscribeStatus", "scratch", "frame", True),
    ("session.tabs.subscribeAll", "scratch", "frame", False),
    ("agentSession.subscribeStatus", "other", "frame", False),
    ("agentSession.subscribeStatus", "scratch", "open", False),
    ("agentSession.subscribeStatus", "scratch", "down", False),
])
def test_only_a_status_snapshot_from_our_runtime_passes(monkeypatch, stream, runtime, kind, valid):
    monkeypatch.syspath_prepend(str(GATE.parent))
    import check_orca_live

    async def feed():
        reader = asyncio.StreamReader()
        event = {"t": kind, "key": "status", "stream": stream, "runtimeId": runtime,
                 "result": {"type": "snapshot", "sessions": []}}
        reader.feed_data(json.dumps(event).encode() + b"\n")
        reader.feed_eof()
        await check_orca_live.read_status(reader, "scratch")

    if valid:
        asyncio.run(feed())
    else:
        with pytest.raises(RuntimeError, match="status"):
            asyncio.run(feed())


def test_fuse_must_be_enabled_in_every_slice(tmp_path):
    framework = tmp_path / "Contents/Frameworks/Electron Framework.framework/Electron Framework"
    framework.parent.mkdir(parents=True)
    wire = b"dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX\x01\x01"
    framework.write_bytes(wire + b"1" + wire + b"0")
    assert "RunAsNode" in orca_live.fuse_problem(tmp_path)
    framework.write_bytes(wire + b"1" + wire + b"1")
    assert orca_live.fuse_problem(tmp_path) is None


def test_gate_requires_a_new_profile_backup(monkeypatch, tmp_path):
    from fire_engine import orca_settings_apply

    monkeypatch.syspath_prepend(str(GATE.parent))
    import check_orca_live

    directory = tmp_path / "profiles" / "scratch"
    directory.mkdir(parents=True)
    (directory / "profile-state.db.backup.older.db").touch()

    async def native(app, profile, action, request):
        if action == "read":
            return {"status": "ok", "profileId": "scratch", "values": {}}
        return {"status": "ok"}  # A callable but incompatible backup export silently skipped the snapshot.

    monkeypatch.setattr(orca_settings_apply, "native", native)
    with pytest.raises(RuntimeError, match="new profile backup"):
        asyncio.run(check_orca_live.check_profile_backup(tmp_path / "Orca.app", tmp_path))
