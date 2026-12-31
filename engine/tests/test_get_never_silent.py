"""Setup's Get and Connect never end in silence: an installer that stops says so, with its own words for Copy; it has
the time a slow line needs and a curl where the machine has none; a sign-in finished in the app's own window is seen;
Orca stays on offer; and an unexpected failure is a failure on the row, never "Installing." for ever."""
import asyncio
import http.server
import os
import shutil
import subprocess
import sys
import threading
from pathlib import Path

import pytest

from fire_engine import connection_setup, curl_stand_in, desktop_platform, platform_data, release_app, sign_in_link
from fire_engine import connections as lib
from fire_engine.connection_setup import ConnectionSetup
from fire_engine.homes.supervisor import Homes
from fire_engine.orca_home import OrcaHome

posix = pytest.mark.skipif(os.name == "nt", reason="runs a real shell")


def program(path, content="#!/bin/sh\nexit 0\n"):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content)
    path.chmod(0o700)
    return path


@pytest.fixture
def world(tmp_path, monkeypatch):
    """A machine with no agent app, and nothing of the real one: (setup, each app's program)."""
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(desktop_platform.platform, "machine", lambda: "x86_64")
    monkeypatch.setattr(connection_setup, "rescan", lambda: None)
    exes = {key: tmp_path / "bin" / key for key in ("claude-code", "codex", "cursor", "opencode")}
    shipped = {}
    for key, exe in exes.items():
        real = lib.SHIPPED[key]
        shipped[key] = lib.Shipped(real.id, real.name, real.agent, real.program_env,
                                   lambda exe=exe: str(exe) if exe.exists() else None, lambda: False, real.missing)
    orca = OrcaHome(None, apps=(), runtime_json=tmp_path / "none")
    monkeypatch.setattr(orca, "status", lambda: "absent")
    monkeypatch.setattr(orca, "entry", lambda: None)
    return ConnectionSetup(Homes(tmp_path, orca_home=orca, library=lib.Library(tmp_path, shipped=shipped))), exes


async def rows(setup):
    return {row["id"]: row for row in await setup.listing()}


def serves(monkeypatch, script):
    class Answer:
        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

        def read(self, size=-1):
            return script
    monkeypatch.setattr(connection_setup.urllib.request, "urlopen", lambda *_, **__: Answer())


# ── an installer that stops ──────────────────────────────────────────────────

@posix
@pytest.mark.parametrize("press", ["act", "download"])
def test_a_stopped_installer_says_so_and_copy_has_its_own_words(world, monkeypatch, press):
    """Cursor's tile (its own window here: action "install") went back to Get without a word; OpenCode's said it, and its
    Copy held nothing but the sentence."""
    setup, _ = world
    serves(monkeypatch, b"echo 'line 64: curl: command not found' >&2\nexit 127\n")

    async def check():
        if press == "act":
            setup._set("cursor", "install")
            assert (await setup.act("cursor", "install"))[0] == 200
        else:
            assert (await setup.download("cursor"))[0] == 200
        await setup.jobs["cursor"]
        row = (await rows(setup))["cursor"]
        assert (row["action"], row["reason"]) == ("retry-install", "Grok Build needs curl. Install it first")
        assert "its installer ended with 127: line 64: curl: command not found" in row["details"]
        assert row["details"].splitlines()[-1].startswith("Fire")
        await setup.close()
    asyncio.run(check())


@posix
def test_an_installer_out_of_time_says_so_and_tidies_up_after_itself(world, monkeypatch, tmp_path):
    setup, _ = world
    pieces = tmp_path / "pieces"
    serves(monkeypatch, f"mkdir {pieces}\ntrap 'rm -rf {pieces}' EXIT\nsleep 60\n".encode())
    monkeypatch.setattr(release_app, "INSTALL_S", 1)

    async def check():
        await setup.download("cursor")
        await setup.jobs["cursor"]
        row = (await rows(setup))["cursor"]
        assert (row["action"], row["reason"]) == ("retry-install", "Grok Build’s installer took too long")
        assert "its installer was stopped after 1 seconds" in row["details"]
        assert not pieces.exists()
        await setup.close()
    asyncio.run(check())


def test_an_installer_has_the_time_a_slow_line_needs(world, monkeypatch):
    """590 MB (Cursor Agent) at 10 Mbit/s is eight minutes; Fire stopped it after four."""
    setup, _ = world
    given = []

    async def command(*args, timeout=12, **_):
        given.append(timeout)
        return 0, "", ""
    monkeypatch.setattr(connection_setup, "command", command)
    serves(monkeypatch, b"exit 0\n")
    asyncio.run(connection_setup.vendor_install("cursor"))
    assert given == [release_app.INSTALL_S] and release_app.INSTALL_S >= 590 * 8 / 10


def test_a_failure_nobody_expected_is_still_said(world, monkeypatch):
    setup, _ = world

    async def install(key, existing=None):
        raise TypeError("'NoneType' object is not subscriptable")
    monkeypatch.setattr(connection_setup, "vendor_install", install)

    async def check():
        await setup.download("cursor")
        await setup.jobs["cursor"]
        row = (await rows(setup))["cursor"]
        assert (row["action"], row["reason"]) == ("retry-install", "Grok Build’s installer stopped")
        assert "TypeError" in row["details"]
        await setup.close()
    asyncio.run(check())


def test_an_app_installed_by_hand_after_a_failure_is_found(world, monkeypatch):
    setup, exes = world
    setup._set("cursor", "retry-install")
    assert "retry-install" in connection_setup.RECHECK_ACTIONS
    asyncio.run(setup.resume("cursor"))
    assert setup.pending["cursor"][0] == "retry-install"  # still not here: the sentence stays
    program(exes["cursor"])

    async def signed_out(*_, wait=None):
        return "sign-in", None
    monkeypatch.setattr(connection_setup, "account", signed_out)
    asyncio.run(setup.resume("cursor"))
    assert setup.pending["cursor"][0] == "sign-in"


def test_try_again_for_orca_works_where_its_offer_is_the_row_alone(world, monkeypatch):
    setup, _ = world
    runs = []

    async def install():
        runs.append("orca")
        raise RuntimeError("The installer couldn’t open.")
    monkeypatch.setattr(connection_setup, "install_orca", install)

    async def check():
        for action in ("install", "retry-install"):
            assert (await rows(setup))["orca"]["action"] == action
            assert (await setup.act("orca", action))[0] == 200
            await setup.jobs["orca"]
        assert runs == ["orca", "orca"]
        assert (await rows(setup))["orca"]["reason"] == "Orca’s installer stopped"
        await setup.close()
    asyncio.run(check())


# ── PowerShell, without its progress display ─────────────────────────────────

def test_powershell_runs_a_makers_script_without_its_progress_display():
    run = platform_data.data()["installers"]["scripts"]["win-x64"]["run"]
    assert run[-2:] == ["-Command", "{quiet-script}"]
    said = connection_setup.quiet_script("C:\\Someone's PC\\install.ps1", ["-NonInteractive"])
    assert said.startswith("$ProgressPreference = 'SilentlyContinue'; & 'C:\\Someone''s PC\\install.ps1' -NonInteractive; ")


# ── a machine without curl ───────────────────────────────────────────────────

@pytest.fixture
def server():
    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_GET(self):
            if self.path == "/moved":
                self.send_response(302)
                self.send_header("Location", "/file")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            body = b"the program" if self.path == "/file" else b"no"
            self.send_response(200 if self.path == "/file" else 404)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
    held = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=held.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{held.server_port}"
    held.shutdown()
    held.server_close()


@posix
def test_a_curl_that_is_there_is_the_one_used(tmp_path):
    program(tmp_path / "bin/curl")
    assert curl_stand_in.path(tmp_path, str(tmp_path / "bin")) == {}
    assert not (tmp_path / "programs").exists()


@posix
def test_the_stand_in_answers_the_makers_scripts_as_curl_does(tmp_path, server):
    env = {**os.environ, **curl_stand_in.path(tmp_path, str(tmp_path / "nothing"))}
    curl = shutil.which("curl", path=env["PATH"])

    def run(*args):
        done = subprocess.run([curl, *args], capture_output=True, timeout=60)
        return done.returncode, done.stdout, done.stderr.decode()
    out = tmp_path / "out"
    # Cursor's two, but for the protocol the test's server speaks; then OpenCode's.
    assert run("-fsSL", "--proto", "=http", "--proto-redir", "=http", "--max-redirs", "0", f"{server}/file", "-o", str(out)) == (0, b"", "")
    assert out.read_bytes() == b"the program"
    assert run("-fSL", "--proto", "=http", "--max-redirs", "0", "--progress-bar", f"{server}/moved", "-o", str(out))[0] == 47
    assert run("-sL", "--connect-timeout", "10", "-o", "/dev/null", "-w", "%{http_code}", f"{server}/gone") == (0, b"404", "")
    assert run("-f", "-#", "-L", "--connect-timeout", "10", f"{server}/moved") == (0, b"the program", "")
    assert run("-fsSL", f"{server}/gone") == (22, b"", "curl: (22) The requested URL returned error: 404\n")
    assert run("-s", f"{server}/moved", "-w", "%{http_code}")[1] == b"302"  # not followed without -L
    assert run("-fsSL", "--proto", "=https", f"{server}/file")[0] == 1
    assert run("-fsSL", "http://127.0.0.1:1/file")[0] == 7
    assert run("--upload-file", "x", f"{server}/file")[0] == 2  # an option it doesn't know: never a guess


@posix
def test_get_works_on_a_machine_without_curl(world, monkeypatch, tmp_path, server):
    """A new Ubuntu has wget and no curl: "install.sh: line 64: curl: command not found"."""
    tools = tmp_path / "tools"
    tools.mkdir()
    for name in ("sh", "bash", "cat", "mkdir", "chmod"):
        (tools / name).symlink_to(shutil.which(name))
    serves(monkeypatch, f"set -e\ncurl -fsSL {server}/file -o {tmp_path}/came\n".encode())
    monkeypatch.setattr(connection_setup, "program_env", lambda _: {"PATH": str(tools)})
    asyncio.run(connection_setup.vendor_install("cursor"))
    assert (tmp_path / "came").read_bytes() == b"the program"


# ── a sign-in finished in the app's own window ───────────────────────────────

CODEX = """#!{python}
import json, sys
from pathlib import Path
signed = Path({signed!r})
for line in sys.stdin:
    m = json.loads(line)
    if "id" not in m: continue
    result = {{}}
    if m["method"] == "account/read":
        result = {{"account": {{"type": "chatgpt", "email": "person@example.test"}} if signed.exists() else None, "requiresOpenaiAuth": True}}
    if m["method"] == "account/login/start":
        result = {{"authUrl": "https://auth.openai.com/example", "loginId": "flow"}}
    print(json.dumps({{"id": m["id"], "result": result}}), flush=True)
"""


@posix
@pytest.mark.parametrize("again", [False, True])
def test_a_sign_in_in_the_apps_own_window_is_seen(world, monkeypatch, tmp_path, again):
    """The page Fire opened stays open and never answers; the person signs in to ChatGPT itself. Fire connects, and Try
    again then opens no second login page."""
    setup, exes = world
    signed = tmp_path / "signed"
    program(exes["codex"], CODEX.format(python=sys.executable, signed=str(signed)))
    monkeypatch.setattr(connection_setup, "signing_delay", lambda key: 60 if again else 0.05)

    async def check():
        await setup.connect("codex")
        assert setup.pending["codex"][0] == "sign-in"
        assert "url" in (await setup.act("codex", "sign-in"))[1]
        await asyncio.sleep(0.3)
        assert setup.pending["codex"][0] == "signing-in"
        signed.touch()
        if again:
            assert "url" not in (await setup.act("codex", "signing-in"))[1]
        else:
            await asyncio.wait_for(setup.jobs["codex"], 20)
        assert "codex" not in setup.pending and setup.accounts["codex"] == "person@example.test"
        await setup.close()
    asyncio.run(check())


def test_an_account_that_is_refused_though_signed_in_waits_for_its_new_sign_in(world, monkeypatch):
    """The app says somebody is signed in and its maker refuses them: only the new sign-in helps, so Fire waits for it."""
    setup, _ = world
    monkeypatch.setattr(connection_setup, "signing_delay", lambda key: 0.01)
    monkeypatch.setattr(setup, "_program", lambda key: "/bin/codex")

    async def account(*_):
        return None, "person@example.test"
    monkeypatch.setattr(connection_setup, "account", account)

    async def check():
        waiting = asyncio.create_task(setup._signing_in("codex", "/bin/codex", asyncio.sleep(60)))
        await asyncio.sleep(0.2)
        assert not waiting.done()
        waiting.cancel()
        await asyncio.gather(waiting, return_exceptions=True)
    asyncio.run(check())


# ── Orca's offer ─────────────────────────────────────────────────────────────

def test_orca_stays_on_offer_while_another_app_comes(world, monkeypatch):
    """Where setup's list of apps to get holds it back; where the list has it, it stays there."""
    setup, exes = world
    monkeypatch.setattr(connection_setup, "_offered", lambda key: key != "orca")

    async def check():
        assert (await rows(setup))["orca"]["action"] == "install"
        setup._set("cursor", "installing")
        assert (await rows(setup))["orca"]["action"] == "install"
        setup.pending.clear()
        program(exes["cursor"])
        assert {"orca", "cursor"} <= set(await rows(setup))
    asyncio.run(check())


def test_orca_is_no_new_offer_where_an_app_was_already_here(world):
    setup, exes = world
    program(exes["cursor"])
    assert "orca" not in asyncio.run(rows(setup))


def test_windows_on_arm_gets_what_fire_itself_is_there(monkeypatch):
    """Fire's x64 build runs there, and so do the x64 Orca and Goose; Fire looked for a win-arm64 file and stopped."""
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(desktop_platform.platform, "machine", lambda: "ARM64")
    monkeypatch.setattr("sysconfig.get_platform", lambda: "win-amd64")
    cells = platform_data.data()["installers"]["apps"]
    for key in ("orca", "goose"):
        assert connection_setup._app_cell(key) == cells[key]["platforms"]["win-x64"]
        assert connection_setup.installs_here(key) and connection_setup._offered(key)
    monkeypatch.setattr(connection_setup, "_app_cell", lambda *_: None)
    with pytest.raises(RuntimeError, match="no installer here"):
        connection_setup._orca_asset(None, None, None)


# ── the page a program opens to sign in ──────────────────────────────────────

SIGN_IN_PAGE = "https://example.invalid/sign-in?code=true&state=a%20b'c"


def signs_in_with(exe, login):
    return program(exe, '#!/bin/sh\nif [ "$2" = status ]; then echo \'{"loggedIn": false}\'; exit 1; fi\n' + login)


@posix
def test_a_programs_own_sign_in_page_goes_to_the_window_that_was_pressed(world, monkeypatch, tmp_path):
    """Linux leaves a browser that is already open behind Fire when the program opens its page itself."""
    setup, exes = world
    opened = tmp_path / "opened"
    system = program(tmp_path / "system" / "xdg-open", f'#!/bin/sh\necho "$1" >> {opened}\n')
    signs_in_with(exes["claude-code"], f'xdg-open "{SIGN_IN_PAGE}"\nxdg-open mailto:nobody\nexec sleep 30\n')
    monkeypatch.setattr(desktop_platform, "link_opener", lambda: str(system))

    async def scenario():
        await setup._check("claude-code")
        assert setup.pending["claude-code"][0] == "sign-in"
        try:
            status, body = await setup.act("claude-code", "sign-in")
            assert (status, body["url"]) == (200, SIGN_IN_PAGE)
            assert setup.pending["claude-code"][0] == "signing-in" and "claude-code" in setup.jobs
            for _ in range(100):  # what is no web page still goes to the system
                if opened.exists():
                    break
                await asyncio.sleep(0.05)
            assert opened.read_text().split() == ["mailto:nobody"]
        finally:
            await setup.close()
    asyncio.run(scenario())


@posix
@pytest.mark.parametrize("login,wait", [("exit 1\n", 60), (f'sleep 0.5\nxdg-open "{SIGN_IN_PAGE}"\nexec sleep 30\n', 0.1)])
def test_a_page_that_never_or_later_comes_holds_nobody_up(world, monkeypatch, tmp_path, login, wait):
    setup, exes = world
    late = []

    async def open_url(url):
        late.append(url)
    signs_in_with(exes["claude-code"], login)
    monkeypatch.setattr(desktop_platform, "link_opener", lambda: "/bin/false")
    monkeypatch.setattr(connection_setup, "open_url", open_url)
    monkeypatch.setattr(sign_in_link, "WAIT_S", wait)

    async def scenario():
        await setup._check("claude-code")
        try:
            async with asyncio.timeout(20):
                status, body = await setup.act("claude-code", "sign-in")
                assert status == 200 and "url" not in body
                while wait < 1 and not late:
                    await asyncio.sleep(0.05)
        finally:
            await setup.close()
    asyncio.run(scenario())
    assert late == ([SIGN_IN_PAGE] if wait < 1 else [])


def test_only_linux_needs_the_window_to_open_a_link(monkeypatch):
    monkeypatch.setattr(desktop_platform.shutil, "which", lambda name: f"/usr/bin/{name}")
    for system, opener in (("linux", "/usr/bin/xdg-open"), ("darwin", None), ("win32", None)):
        monkeypatch.setattr(sys, "platform", system)
        assert desktop_platform.link_opener() == opener
