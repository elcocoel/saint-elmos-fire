"""Setup's other apps: listed only when not on this machine, installed only by the user's Continue, then connected."""
import asyncio
import sys
import time

import pytest

from fire_engine import connection_setup
from fire_engine import connections as lib
from fire_engine.connection_setup import ConnectionSetup
from fire_engine.homes.supervisor import Homes
from fire_engine.orca_home import OrcaHome


def program(path, content="#!/bin/sh\nexit 0\n"):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content)
    path.chmod(0o700)
    return path


@pytest.fixture
def world(tmp_path, monkeypatch):
    """Claude Code and Codex shipped, neither on this machine; Orca on it."""
    monkeypatch.setattr(sys, "platform", "darwin")
    exes = {"claude-code": tmp_path / "bin/claude", "codex": tmp_path / "bin/codex"}
    shipped = {}
    for key, exe in exes.items():
        real = lib.SHIPPED[key]
        shipped[key] = lib.Shipped(real.id, real.name, real.agent, real.program_env,
                                   lambda exe=exe: str(exe) if exe.exists() else None, lambda: False, real.missing)
    orca = OrcaHome(None, apps=(), runtime_json=tmp_path / "none")
    monkeypatch.setattr(orca, "status", lambda: "closed")
    homes = Homes(tmp_path, orca_home=orca, library=lib.Library(tmp_path, shipped=shipped))
    return ConnectionSetup(homes), exes


def offered(setup):
    async def read():
        return [row["id"] for row in await setup.downloads(await setup.listing())]
    return asyncio.run(read())


def test_lists_only_apps_not_on_this_machine(world):
    setup, exes = world
    assert offered(setup) == ["claude-code", "codex"]
    program(exes["codex"])
    assert offered(setup) == ["claude-code"]


def test_lists_the_same_apps_on_linux_as_on_the_mac(world, monkeypatch):
    setup, _ = world
    on_the_mac = offered(setup)
    monkeypatch.setattr(sys, "platform", "linux")
    assert on_the_mac and offered(setup) == on_the_mac


def test_lists_orca_when_absent(world, monkeypatch):
    setup, _ = world
    monkeypatch.setattr(setup.homes.orca_home, "status", lambda: "absent")
    assert offered(setup)[0] == "orca"


def test_continue_installs_then_connects_like_a_found_app(world, monkeypatch):
    setup, exes = world
    installed = []

    async def install(key, existing=None):
        installed.append(key)
        program(exes[key], f"#!{sys.executable}\nimport json\nprint(json.dumps({{'loggedIn': False}}))\n")
    monkeypatch.setattr(connection_setup, "vendor_install", install)

    async def check():
        assert not installed  # listing installs nothing
        status, _ = await setup.download("claude-code")
        assert status == 200 and setup.pending["claude-code"][0] == "installing"
        await asyncio.gather(*setup.jobs.values())
        assert installed == ["claude-code"]
        assert "claude-code" not in [row["id"] for row in await setup.downloads(await setup.listing())]
        await setup.resume("claude-code")  # the next tick: found, so it is checked like a found app
        assert setup.pending["claude-code"][0] == "sign-in"
        assert (await setup.download("claude-code"))[0] == 409  # on this machine now: nothing installs again
        await setup.close()
    asyncio.run(check())


def test_failure_says_so_and_try_again_runs_the_installer_again(world, monkeypatch, caplog):
    setup, exes = world
    runs = []

    async def install(key, existing=None):
        runs.append(key)
        if len(runs) == 1:
            raise RuntimeError("inside words")
        program(exes[key])
    monkeypatch.setattr(connection_setup, "vendor_install", install)

    async def check():
        await setup.download("codex")
        await asyncio.gather(*setup.jobs.values())
        row = next(row for row in await setup.listing() if row["id"] == "codex")
        assert row["action"] == "retry-install" and row["reason"] == "Codex’s installer stopped"
        assert "codex: installing stopped: RuntimeError" in caplog.text  # and the log says what stopped it
        setup.tick()  # a failure waits for the user: no check re-runs it
        assert "codex" not in setup.jobs
        status, _ = await setup.act("codex", "retry-install")
        await asyncio.gather(*setup.jobs.values())
        assert status == 200 and runs == ["codex", "codex"]
        await setup.close()
    asyncio.run(check())


def test_unknown_or_hidden_apps_are_refused(world):
    setup, _ = world
    assert asyncio.run(setup.download("gemini"))[0] == 404
    assert asyncio.run(setup.download("not-an-app"))[0] == 404


def test_download_route_requires_setup_continue(tmp_path, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from fire_engine.homes.routes import Runtime
    monkeypatch.setenv("FIRE_LIBRARY", "off")
    runtime = Runtime(tmp_path, tmp_path / "state", address="http://127.0.0.1:8848",
                      orca_home=OrcaHome(None, apps=(), runtime_json=tmp_path / "none"))
    app = FastAPI()
    runtime.module().mount(app)
    client = TestClient(app)
    assert client.post("/api/homes/codex/download").status_code == 403
    assert client.post("/api/homes/codex/download", headers={"Origin": "https://example.invalid",
                                                             "X-Fire-Action": "1"}).status_code == 403
    assert "downloads" in client.get("/api/homes").json()
    assert not runtime.setup.jobs and not runtime.setup.pending


def test_installer_script_is_fetched_with_a_plain_client_name(tmp_path, monkeypatch):
    """claude.ai and chatgpt.com refuse Python's default client (403); the script then runs with no terminal."""
    monkeypatch.setattr(sys, "platform", "darwin")
    seen, ran = [], []

    class Answer:
        def __enter__(self):
            return self
        def __exit__(self, *exc):
            return False
        def read(self, size):
            return b"exit 0\n"

    def urlopen(request, timeout, context):
        seen.append((request.full_url, request.get_header("User-agent")))
        return Answer()

    async def command(*args, **kwargs):
        ran.append(kwargs)
        return 0, "", ""
    monkeypatch.setattr(connection_setup.urllib.request, "urlopen", urlopen)
    monkeypatch.setattr(connection_setup, "command", command)
    asyncio.run(connection_setup.vendor_install("claude-code"))
    asyncio.run(connection_setup.vendor_install("opencode"))
    assert seen == [("https://claude.ai/install.sh", "Fire"), ("https://opencode.ai/install", "Fire")]
    assert all(kwargs["detached"] and kwargs["env"] == {"NON_INTERACTIVE": "1"} for kwargs in ran)


# ── Windows: page two offers what Fire installs on Windows (Orca's setup, Claude Code's, Codex's and Cursor's
# PowerShell scripts), with the same Continue; nothing without an installer route there, each with its size on Windows. ──

def stub(key, exe, here=lambda: False):
    real = lib.SHIPPED[key]
    return lib.Shipped(real.id, real.name, real.agent, real.program_env,
                       lambda: str(exe) if exe.exists() else None, here, real.missing)


@pytest.fixture
def windows(tmp_path, monkeypatch):
    """A fresh Windows PC in a scratch folder: no agent app, no Orca, nothing connected. Discovery's own lookups
    (PATH from the registry, registered apps) answer nothing; each app's program is a scratch path."""
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.delenv("FIRE_ACP_TRY", raising=False)
    for name in ("LOCALAPPDATA", "APPDATA"):
        (tmp_path / name).mkdir()
        monkeypatch.setenv(name, str(tmp_path / name))
    monkeypatch.setattr(connection_setup.desktop, "windows_path", lambda: [])
    monkeypatch.setattr(connection_setup.desktop, "registered_app", lambda name: None)
    monkeypatch.setattr(connection_setup, "rescan", lambda: None)
    monkeypatch.setattr(connection_setup.needed, "here", lambda need: {})  # test_needed.py has it
    exes = {key: tmp_path / "bin" / f"{key}.exe" for key in ("claude-code", "codex", "cursor", "opencode")}
    here = {key: False for key in exes}
    shipped = {key: stub(key, exe, lambda key=key: here[key]) for key, exe in exes.items()}
    orca = OrcaHome(None, apps=(), runtime_json=tmp_path / "none")
    monkeypatch.setattr(orca, "status", lambda: "absent")
    async def refresh(force=False):
        return None
    monkeypatch.setattr(orca, "refresh", refresh)
    return tmp_path, shipped, exes, here, orca


def inert_installers(monkeypatch):
    """Every installer Fire could start, replaced by a record of the call: nothing downloads, nothing runs."""
    calls = []

    async def vendor(key, existing=None):
        calls.append(("vendor", key))

    async def orca():
        calls.append(("orca", "orca"))
    monkeypatch.setattr(connection_setup, "vendor_install", vendor)
    monkeypatch.setattr(connection_setup, "install_orca", orca)
    return calls


def windows_setup(windows):
    tmp_path, shipped, _, _, orca = windows
    return ConnectionSetup(Homes(tmp_path, orca_home=orca, library=lib.Library(tmp_path, shipped=shipped)))


@pytest.mark.usefixtures("pretended_system_has_its_chip")
def test_windows_offers_what_fire_installs_there_with_its_own_sizes(windows):
    setup = windows_setup(windows)
    rows = asyncio.run(setup.downloads(asyncio.run(setup.listing())))
    assert [row["id"] for row in rows] == ["orca", "claude-code", "codex", "cursor", "opencode"]
    cells = connection_setup.platform_data.data()["installers"]["apps"]
    assert {row["id"]: row["bytes"] for row in rows} == {row["id"]: cells[row["id"]]["platforms"]["win-x64"]["mb"] * 1_000_000 for row in rows}
    assert {row["id"]: row["what"] for row in rows} == {"orca": "Desktop app", "claude-code": "Command line",
                                                         "codex": "Command line", "cursor": "Command line", "opencode": "Command line"}


@pytest.mark.usefixtures("pretended_system_has_its_chip")
def test_windows_offers_only_apps_not_on_this_machine(windows):
    _, _, exes, here, orca = windows
    setup = windows_setup(windows)
    program(exes["codex"])            # its program found
    here["claude-code"] = True        # its desktop app found
    orca.status = lambda: "closed"    # Orca installed
    assert offered(setup) == ["cursor", "opencode"]
    program(exes["cursor"])
    program(exes["opencode"])
    assert offered(setup) == []


def test_windows_keeps_hidden_agents_hidden(windows, monkeypatch):
    calls = inert_installers(monkeypatch)
    hidden = {"cursor"}
    monkeypatch.setattr(connection_setup.acp_agents, "hidden", lambda key: key in hidden)
    setup = windows_setup(windows)
    assert "cursor" not in offered(setup)
    assert asyncio.run(setup.download("cursor"))[0] == 404
    assert asyncio.run(setup.download("gemini"))[0] == 404
    assert not calls and not setup.jobs


def test_windows_refuses_an_app_with_no_installer_there_in_words(windows, monkeypatch):
    calls = inert_installers(monkeypatch)
    monkeypatch.setattr(connection_setup, "installs_here", lambda key: key != "opencode")  # as a system with no installer for it
    setup = windows_setup(windows)
    assert asyncio.run(setup.download("opencode")) == (409, {"error": "Setup can’t install this app on this computer."})
    assert not calls and not setup.jobs and not setup.pending


@pytest.mark.usefixtures("pretended_system_has_its_chip")
def test_windows_refuses_an_app_already_there(windows, monkeypatch):
    calls = inert_installers(monkeypatch)
    _, _, exes, _, _ = windows
    program(exes["codex"])
    setup = windows_setup(windows)
    assert asyncio.run(setup.download("codex")) == (409, {"error": "The app is already on this machine."})
    assert not calls and not setup.jobs


def windows_client(windows, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from fire_engine.homes import routes
    from fire_engine.homes.routes import Runtime
    tmp_path, shipped, _, _, orca = windows
    monkeypatch.setattr(routes, "bridge_suggestions", lambda rows: [])
    runtime = Runtime(tmp_path, tmp_path / "state", address="http://127.0.0.1:8848", orca_home=orca)
    runtime.homes.library.shipped = dict(shipped)
    app = FastAPI()
    runtime.module().mount(app)
    return runtime, TestClient(app)


ACTION = {"X-Fire-Action": "1"}


@pytest.mark.usefixtures("pretended_system_has_its_chip")
def test_windows_fresh_listing_and_continue_through_the_routes(windows, monkeypatch):
    """GET /api/homes on a fresh Windows PC lists the four; only the user's Continue (the action header) starts an
    installer, one per app, and the app then shows as installing."""
    calls = inert_installers(monkeypatch)
    monkeypatch.setattr(connection_setup, "installs_here", lambda key: key != "opencode")  # as a system with no installer for it
    runtime, client = windows_client(windows, monkeypatch)
    body = client.get("/api/homes").json()
    assert [row["id"] for row in body["downloads"]] == ["orca", "claude-code", "codex", "cursor"]
    assert [row["id"] for row in body["homes"]] == ["orca"]  # the separate Orca row, as before
    assert not calls and not runtime.setup.jobs  # listing starts nothing

    assert client.post("/api/homes/codex/download").status_code == 403  # no Continue, no install
    assert client.post("/api/homes/codex/download", headers={**ACTION, "Origin": "https://example.invalid"}).status_code == 403
    assert client.post("/api/homes/codex/download", headers={**ACTION, "Authorization": "Bearer x"}).status_code == 403
    assert not calls and not runtime.setup.jobs

    for key in ("codex", "claude-code", "cursor", "orca"):
        answer = client.post(f"/api/homes/{key}/download", headers=ACTION)
        assert answer.status_code == 200 and answer.json()["id"] == key
    for _ in range(200):  # the jobs run on the app's own loop
        if len(calls) == 4:
            break
        time.sleep(0.01)
    assert sorted(calls) == [("orca", "orca"), ("vendor", "claude-code"), ("vendor", "codex"), ("vendor", "cursor")]
    rows = {row["id"]: row for row in client.get("/api/homes").json()["homes"]}
    assert {rows[key]["action"] for key in ("codex", "claude-code", "cursor", "orca")} == {"installing"}
    assert client.get("/api/homes").json()["downloads"] == []  # under way: not offered again

    refused = client.post("/api/homes/opencode/download", headers=ACTION)
    assert refused.status_code == 409 and refused.json() == {"error": "Setup can’t install this app on this computer."}
    assert client.post("/api/homes/gemini/download", headers=ACTION).status_code == 404


@pytest.mark.usefixtures("pretended_system_has_its_chip")
def test_windows_vendor_installer_is_the_vendors_powershell_script(tmp_path, monkeypatch):
    """What Continue runs on Windows: the vendor's own .ps1, fetched with a plain client name, run by PowerShell from
    that file with no profile and no window; RemoteSigned only for this process and only when no scope set a policy."""
    monkeypatch.setattr(sys, "platform", "win32")
    seen, ran = [], []

    class Answer:
        def __enter__(self):
            return self
        def __exit__(self, *exc):
            return False
        def read(self, size):
            return b"exit 0\n"

    def urlopen(request, timeout, context):
        seen.append(request.full_url)
        return Answer()

    async def command(*args, **kwargs):
        ran.append((args, kwargs))
        return 0, "", ""
    policies = iter([True, False, False])

    async def unset():
        return next(policies)
    monkeypatch.setattr(connection_setup.desktop, "download_tls_context", lambda: None)  # test_download_tls.py has it
    monkeypatch.setattr(connection_setup.urllib.request, "urlopen", urlopen)
    monkeypatch.setattr(connection_setup, "command", command)
    monkeypatch.setattr(connection_setup, "policy_unset", unset)
    for key in ("claude-code", "codex", "cursor"):
        asyncio.run(connection_setup.vendor_install(key))
    assert seen == ["https://claude.ai/install.ps1", "https://chatgpt.com/codex/install.ps1",
                    "https://x.ai/cli/unified/install.ps1"]
    argv = [args for args, _ in ran]
    assert argv[0][:4] == ("powershell.exe", "-NoProfile", "-ExecutionPolicy", "RemoteSigned")
    assert all(args[-2] == "-Command" and args[-1].startswith("$ProgressPreference = 'SilentlyContinue'; & '")
               and "install.ps1'; if (-not $?)" in args[-1] for args in argv)
    assert all("-ExecutionPolicy" not in args for args in argv[1:])  # a chosen policy is never overridden
    assert all(kwargs["detached"] and kwargs["env"] == {"NON_INTERACTIVE": "1"} for _, kwargs in ran)
    with pytest.raises(RuntimeError, match="no installer here"):
        asyncio.run(connection_setup.vendor_install("gemini"))


def test_mac_still_offers_every_app_with_its_measured_size(world):
    setup, _ = world
    rows = asyncio.run(setup.downloads(asyncio.run(setup.listing())))
    assert [(row["id"], row.get("bytes")) for row in rows] == [("claude-code", 370_000_000), ("codex", 450_000_000)]


def test_linux_offers_orca_and_an_app_held_back_says_so_when_asked(world, monkeypatch):
    setup, _ = world
    calls = inert_installers(monkeypatch)
    monkeypatch.setattr(setup.homes.orca_home, "status", lambda: "absent")
    monkeypatch.setattr(sys, "platform", "linux")
    assert {"orca", "codex"} <= set(offered(setup))
    monkeypatch.setattr(connection_setup, "_offered", lambda key: key != "orca")
    assert "orca" not in offered(setup) and "codex" in offered(setup)
    assert asyncio.run(setup.download("orca")) == (409, {"error": "Setup can’t install this app on this computer."})
    assert not calls and not setup.jobs
def test_setup_advances_without_a_page_read(world, monkeypatch):
    setup, _ = world

    async def check():
        finished = asyncio.Event()

        async def resume(key):
            assert key == "codex"
            setup.pending.pop(key)
            finished.set()

        monkeypatch.setattr(setup, "resume", resume)
        monkeypatch.setattr(connection_setup, "recheck_delay", lambda *_: 0.01)
        setup.start()
        try:
            setup._set("codex", "sign-in")
            await asyncio.wait_for(finished.wait(), timeout=2)
            assert setup.pending == {}
        finally:
            await setup.close()

    asyncio.run(check())
