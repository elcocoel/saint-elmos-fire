"""Check the Mac payload's Orca client against an installed app and a disposable loopback server."""
import asyncio
from contextlib import asynccontextmanager, closing
import json
import os
from pathlib import Path
import signal
import sqlite3
import subprocess
import sys
import tempfile


@asynccontextmanager
async def child(*argv, **kwargs):
    proc = await asyncio.create_subprocess_exec(*argv, stderr=asyncio.subprocess.DEVNULL, **kwargs)
    try:
        yield proc
    finally:
        def stop(sig):
            # A server started in its own session leaves its children in that group: stop them all.
            try:
                if kwargs.get("start_new_session"):
                    os.killpg(proc.pid, sig)
                elif proc.returncode is None:
                    proc.send_signal(sig)
            except ProcessLookupError:
                pass

        stop(signal.SIGTERM)
        if proc.returncode is None:
            try:
                await asyncio.wait_for(proc.wait(), 5)
            except TimeoutError:
                stop(signal.SIGKILL)
        await proc.wait()


async def read_status(reader, runtime_id):
    async for line in reader:
        event = json.loads(line)
        if event.get("t") == "incompatible":
            raise RuntimeError("Orca client missing " + ", ".join(event["missing"]))
        if event.get("t") == "down" and event.get("key") == "status":
            raise RuntimeError(f"scratch orcad refused the status stream ({event.get('code', 'unknown')})")
        if event.get("t") == "no-offer":
            raise RuntimeError("sidecar rejected the scratch pairing offer")
        if (event.get("t") == "frame" and event.get("key") == "status"
                and event.get("stream") == "agentSession.subscribeStatus"
                and event.get("runtimeId") == runtime_id):
            result = event.get("result")
            if isinstance(result, dict) and result.get("type") == "snapshot" and isinstance(result.get("sessions"), list):
                return
            raise RuntimeError("unexpected Orca status snapshot format")
    raise RuntimeError("sidecar exited before the scratch status snapshot")


async def probe(install, sidecar, home):
    from fire_engine.desktop_platform import orca_parts
    from fire_engine.orca_keeper import NODE_SERVE
    from fire_engine.orca_rpc import OrcaRpc

    profile = home / "profile"
    profile.mkdir()
    # The installed Orca's own server, started the way Fire's keeper starts it (whatever Orca version is installed).
    env = {"HOME": str(home), "TMPDIR": str(home), "USER": home.owner(), "PATH": os.defpath,
           "ORCA_USER_DATA": str(profile), "ORCA_USER_DATA_PATH": str(profile),
           "ORCA_SERVE_RUNTIME": "orcad", "ELECTRON_RUN_AS_NODE": "1"}
    async with child(install.binary, NODE_SERVE, orca_parts(install.app).unpacked, cwd=home, env=env,
                     stdout=asyncio.subprocess.PIPE, start_new_session=True) as launcher:
        try:
            async with asyncio.timeout(90):
                async for line in launcher.stdout:
                    try:
                        ready = json.loads(line)
                    except ValueError:
                        continue
                    if ready.get("type") == "orca_server_ready":
                        break
                else:
                    raise RuntimeError("scratch orcad exited before it was ready")
        except TimeoutError:
            raise RuntimeError("scratch orcad timed out at startup") from None
        runtime = json.loads((profile / "orca-runtime.json").read_text())
        pairing = ready.get("pairing") or {}
        pid = runtime.get("pid")
        if (not isinstance(pid, int) or pid < 2 or os.getpgid(pid) != launcher.pid or not runtime.get("runtimeId")
                or ready.get("runtimeId") != runtime["runtimeId"]
                or not str(pairing.get("endpoint", "")).startswith("ws://127.0.0.1:")
                or not pairing.get("available") or not pairing.get("url")):
            raise RuntimeError("scratch orcad did not offer pairing for its own loopback runtime")
        # A brand-new profile initializes its session host lazily. Listing resumable sessions
        # opens the empty store. The status subscription itself cannot initialize it on 1.4.255.
        listing = await OrcaRpc(profile / "orca-runtime.json").call("agentSession.restartResumable")
        if not listing.get("ok"):
            raise RuntimeError("scratch orcad could not open its session store")
        offer = home / "serve.out"
        with open(offer, "x", opener=lambda p, flags: os.open(p, flags, 0o600)) as out:
            out.write(pairing["url"])
        async with child(install.binary, sidecar, install.shared, offer, cwd=home,
                         env={"HOME": str(home), "PATH": os.defpath, "ELECTRON_RUN_AS_NODE": "1"},
                         stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE) as client:
            try:
                await asyncio.wait_for(read_status(client.stdout, runtime["runtimeId"]), 20)
            except TimeoutError:
                raise RuntimeError("sidecar timed out waiting for a scratch status snapshot") from None

    # orcad released this disposable profile. Exercise the private backup export as well as loading it.
    await check_profile_backup(install.app, profile)


async def check_profile_backup(app, profile):
    from fire_engine.orca_settings_apply import native

    key = "nativeChatTurnDiffSummary"
    before = await native(app, profile, "read", {"keys": [key]})
    directory = profile / "profiles" / before["profileId"]
    pattern = "profile-state.db.backup.*.db"
    previous = set(directory.glob(pattern))
    result = await native(app, profile, "apply", {
        "keys": [key], "profileId": before["profileId"], "expected": before["values"],
        "changes": {key: not before["values"].get(key)},
    })
    created = set(directory.glob(pattern)) - previous
    if result["status"] != "ok" or len(created) != 1:
        raise RuntimeError("Orca settings writer did not publish one new profile backup")
    with closing(sqlite3.connect(created.pop().as_uri() + "?mode=ro", uri=True)) as backup:
        payload, = backup.execute("SELECT payload FROM profile_state_documents WHERE domain='settings'").fetchone()
        values = json.loads(payload)
        previous_setting = {key: values[key]} if key in values else {}
        if previous_setting != before["values"]:
            raise RuntimeError("Orca profile backup did not preserve the previous setting")


def check_keeper_bundle(install, home):
    from fire_engine.desktop_platform import orca_parts
    from fire_engine.orca_keeper import NODE_SERVE
    from fire_engine.orca_settings_apply import WRITER

    root = orca_parts(install.app).unpacked
    # The selector is a child entry point. The web client and the speech engine are asked of Orca's own
    # finders by the keeper's --check-bundle below (1.4.282 replaced sherpa-onnx with another engine).
    for file in (root / "out/main/orcad/orcad-local-serve-selection-entry.js",):
        if not file.is_file():
            raise RuntimeError(f"Orca {install.version} is missing keeper bundle file {file.relative_to(root)}")
    # Orca for Windows ships no speech engine.
    without = ["--without-speech-engine"] if sys.platform == "win32" else []
    run = subprocess.run([install.binary, NODE_SERVE, root, "--check-bundle", *without],
                         cwd=home, env={"HOME": str(home), "PATH": os.defpath, "ELECTRON_RUN_AS_NODE": "1"},
                         capture_output=True, text=True, timeout=20)
    if run.returncode:
        raise RuntimeError(f"Orca {install.version} keeper bundle check failed: {run.stderr.strip()}")
    run = subprocess.run([install.binary, WRITER, root.parent, home, "--check-bundle"],
                         cwd=home, env={"HOME": str(home), "PATH": os.defpath, "ELECTRON_RUN_AS_NODE": "1"},
                         capture_output=True, text=True, timeout=20)
    if run.returncode:
        raise RuntimeError(f"Orca {install.version} profile writer bundle check failed: {run.stderr.strip()}")


def check(engine):
    sys.path.insert(0, str(engine.resolve()))
    from fire_engine import orca_live
    from fire_engine.orca_keeper import NODE_SERVE
    from fire_engine.orca_settings_apply import WRITER

    for entry in (NODE_SERVE, WRITER):
        if not entry.is_file():
            raise RuntimeError(f"release payload is missing {entry.name}")
    apps = orca_live.installed_apps()
    if not orca_live.SIDECAR.is_file():
        raise RuntimeError("release payload is missing the Orca sidecar")
    if not any(os.path.lexists(app) for app in apps):
        return "SKIP: Orca isn't installed; live connection off"
    install = orca_live.supported_orca(apps)
    if isinstance(install, str):
        return f"WARN: {install}; live off, polling"
    fuse = orca_live.fuse_problem(install.app)
    if fuse:
        return f"WARN: Orca {install.version}: {fuse}; live off, polling"
    problem = install.client_problem()
    if problem:
        raise RuntimeError(problem)
    # Short path for macOS Unix sockets. Only this newly created home gets a pairing offer.
    with tempfile.TemporaryDirectory(prefix="orca-smoke-", dir="/tmp") as home:
        check_keeper_bundle(install, Path(home))
        asyncio.run(probe(install, orca_live.SIDECAR, Path(home)))
    return (f"PASS: Orca {install.version}, RunAsNode enabled, keeper bundle checked, "
            "scratch status snapshot received, pre-write backup verified")


if __name__ == "__main__":
    try:
        print(check(Path(sys.argv[1])))
    except Exception as exc:
        sys.exit("FAIL: Orca live check: " + " ".join(str(exc).splitlines()))
