"""Connection setup uses scratch installations and vendor processes without opening an app."""
import asyncio
import json
import os
import shutil
import sys
from pathlib import Path

import pytest

from fire_engine import connections as lib
from fire_engine import desktop_platform as desktop
from fire_engine.orca_home import OrcaHome


def program(path, content=""):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content or "#!/bin/sh\nexit 0\n")
    path.chmod(0o700)
    return path


@pytest.fixture
def computer(tmp_path, monkeypatch):
    for key, name in (("HOME", "home"), ("LOCALAPPDATA", "local"), ("APPDATA", "roaming"),
                      ("XDG_CONFIG_HOME", "config"), ("XDG_DATA_HOME", "data"), ("XDG_DATA_DIRS", "system")):
        monkeypatch.setenv(key, str(tmp_path / name))
    monkeypatch.setattr(lib, "_which", lambda name: None)
    monkeypatch.setattr(desktop, "registered_app", lambda *args: None, raising=False)
    return tmp_path


@pytest.mark.parametrize("system,root,leaf", [
    ("darwin", "home/Library/Application Support/Claude", "claude.app/Contents/MacOS/claude"),
    ("win32", "local/Packages/Claude_pzs8sxrjxfjjc/LocalCache/Roaming/Claude", "claude.exe"),
    ("win32", "local/Claude-Data/claude_pzs8sxrjxfjjc", "claude.exe"),
    ("win32", "roaming/Claude", "claude.exe"),
    ("linux", "config/Claude", "claude"),
])
def test_newest_completed_code_download(computer, monkeypatch, system, root, leaf):
    monkeypatch.setattr(sys, "platform", system)
    cache = computer / root / "claude-code"
    program(cache / "2.2.9" / "abcd12345678" / leaf)
    newest = program(cache / "2.10.0" / "abcd12345678" / leaf)
    program(cache / "2.10.1" / "abcd12345678.partial" / leaf)
    program(cache.parent / "claude-code-vm" / "9.0.0" / "abcd12345678" / leaf)
    assert lib.find_claude() == str(newest)


def test_legacy_linux_version_only(computer, monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux")
    path = program(computer / "config/Claude/claude-code/2.1.100/claude")
    assert lib.find_claude() == str(path)


@pytest.mark.parametrize("system,relative", [
    ("darwin", "Renamed.app/Contents/Resources/codex-cli/bin/agent"),
    ("win32", "Store/app/resources/codex.exe"),
    ("linux", "chatgpt/resources/codex"),
])
def test_codex_registered_desktop(computer, monkeypatch, system, relative):
    monkeypatch.setattr(sys, "platform", system)
    path = program(computer / relative)
    root = computer / relative.split("/")[0]
    if system == "darwin":
        (root / "Contents/Resources/codex-cli/codex-package.json").write_text(json.dumps({"entrypoint": "bin/agent"}))
    monkeypatch.setattr(desktop, "registered_app", lambda app: root if system != "linux" else root / "chatgpt", raising=False)
    assert lib.find_codex() == str(path)


@pytest.mark.parametrize("system", ["win32", "linux", "darwin"])
def test_registered_orca_never_opened(computer, monkeypatch, system):
    monkeypatch.setattr(sys, "platform", system)
    target = program(computer / "Registered-Orca")
    monkeypatch.setattr(desktop, "registered_app", lambda app: target, raising=False)
    home = OrcaHome(None, runtime_json=computer / "absent", env={})
    asyncio.run(home.refresh(force=True))
    assert (home.entry() or {}).get("action") == "open-orca"


def test_stale_orca_socket_is_not_connected(computer):
    async def check():
        async def deny(reader, writer):
            await reader.readline()
            writer.write(b'{"ok":false}\n')
            await writer.drain()
            writer.close()
        import tempfile
        with tempfile.TemporaryDirectory(dir="/tmp") as short:
            sock = str(Path(short) / "o.sock")
            server = await asyncio.start_unix_server(deny, sock)
            async with server:
                meta = computer / "orca-runtime.json"
                meta.write_text(json.dumps({"authToken":"test", "transports":[{"kind":"unix","endpoint":sock}]}))
                home = OrcaHome(None, runtime_json=meta, apps=())
                await home.refresh(force=True)
                assert home.status() == "closed"
    asyncio.run(check())


def test_claude_download_then_sign_in_resumes_same_connection(tmp_path, monkeypatch):
    from fire_engine.homes.supervisor import Homes
    from fire_engine.connection_setup import ConnectionSetup
    marker = tmp_path / "signed-in"
    exe = tmp_path / "bin/claude"
    real = lib.SHIPPED["claude-code"]
    app = lib.Shipped(real.id, real.name, real.agent, real.program_env, lambda: str(exe) if exe.exists() else None,
                      lambda: True, real.missing)
    homes = Homes(tmp_path, library=lib.Library(tmp_path, shipped={real.id: app}))
    setup = ConnectionSetup(homes)
    opened = []
    async def record_launch(url):
        opened.append(url)
    monkeypatch.setattr("fire_engine.connection_setup.open_url", record_launch)
    async def check():
        assert setup.rows(homes.listing())[1]["action"] == "open-code"
        assert not opened
        _, response = await setup.act(real.id, "open-code")
        assert response["ok"] and "url" not in response
        assert opened == ["claude://code/new"] and setup.pending[real.id][0] == "waiting-code"
        assert not exe.exists()
        program(exe, f"#!{sys.executable}\nimport json,sys,pathlib\nf=pathlib.Path({str(marker)!r})\n"
                     "if sys.argv[1:]==['auth','login']: f.touch()\n"
                     "print(json.dumps({'loggedIn':f.exists(),'email':'tester@example.test'}))\n")
        await setup.resume(real.id)
        assert setup.rows(homes.listing())[1]["action"] == "sign-in"
        assert not marker.exists() and not (tmp_path / "homes/claude-code.json").exists()
        await setup.act(real.id, "sign-in")
        await asyncio.wait_for(asyncio.gather(*setup.jobs.values()), 4)
        await setup.resume(real.id)
        assert (tmp_path / "homes/claude-code.json").is_file()
        assert setup.accounts[real.id] == "tester@example.test"
        await setup.close()
    asyncio.run(check())


def test_installer_is_only_started_by_its_own_action(tmp_path, monkeypatch):
    from fire_engine.homes.supervisor import Homes
    from fire_engine.connection_setup import ConnectionSetup
    homes = Homes(tmp_path, orca_home=OrcaHome(None, apps=(), runtime_json=tmp_path / "none"), library=lib.Library(tmp_path, shipped={}))
    setup = ConnectionSetup(homes)
    calls = []
    async def installer():
        calls.append("Orca")
    monkeypatch.setattr("fire_engine.connection_setup.install_orca", installer, raising=False)
    async def check():
        assert setup.rows(homes.listing())[0]["action"] == "install"
        assert (await setup.connect("orca"))[1].get("url") is None
        status, body = await setup.act("orca", "install")
        await asyncio.gather(*setup.jobs.values())
        assert status == 200 and calls == ["Orca"]
        assert (await setup.act("orca", "install"))[0] == 409
        await setup.close()
    asyncio.run(check())


@pytest.mark.parametrize("error,action", [
    ("HTTP 403 organization policy", "access"), ("HTTP 429 quota exhausted", "quota"),
    ("network unreachable", "retry"), ("unknown command: auth", "update"),
])
def test_vendor_blockers_keep_their_recovery(error, action):
    from fire_engine.connection_setup import blocker
    assert blocker(error) == action


@pytest.mark.parametrize("name", ["claude", "codex", "opencode", "hermes", "cursor-agent"])
def test_gui_finds_login_shell_cli_and_matching_node(tmp_path, monkeypatch, name):
    private = tmp_path / "my node/bin"
    cli = program(private / name)
    node = program(private / "node")
    shell = program(tmp_path / "shell", f'#!/bin/sh\n[ "$1" = "-lic" ] || exit 2\n'
                    f'export PATH="{private}:/usr/bin:/bin"\necho startup-noise\neval "$2"\n')
    monkeypatch.setattr(lib, "PLACES", [])
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("SHELL", str(shell))
    monkeypatch.setenv("PATH", "")
    assert lib._which(name) == str(cli)
    assert Path(shutil.which("node", path=lib.program_env(str(cli))["PATH"])) == node


def test_codex_vendor_login_completes_on_the_same_process_and_keeps_home(tmp_path):
    from fire_engine.connection_setup import ConnectionSetup
    from fire_engine.homes.supervisor import Homes
    stamp, log = tmp_path / "auth", tmp_path / "methods"
    exe = program(tmp_path / "codex", f"""#!{sys.executable}
import json,sys,os
from pathlib import Path
stamp=Path({str(stamp)!r})
for line in sys.stdin:
 m=json.loads(line)
 if "id" not in m: continue
 method=m["method"]
 with open({str(log)!r}, "a") as out: print(method, os.getpid(),file=out)
 account={{'type':'chatgpt','email':'person@example.test'}} if stamp.exists() else None
 result={{"account":account,"requiresOpenaiAuth":True}} if method=="account/read" else {{}}
 if method=="account/login/start": result={{"authUrl":"https://auth.openai.com/example","loginId":"flow"}}
 print(json.dumps({{"id":m["id"],"result":result}}),flush=True)
 if method=="account/login/start":
  stamp.touch()
  print(json.dumps({{"method":"account/login/completed","params":{{"loginId":"flow","success":True}}}}),flush=True)
""")
    real = lib.SHIPPED["codex"]
    app = lib.Shipped(real.id, real.name, real.agent, real.program_env, lambda: str(exe), lambda: True, real.missing)
    library = lib.Library(tmp_path, shipped={"codex":app})
    setup = ConnectionSetup(Homes(tmp_path, library=library))
    async def check():
        await setup.connect("codex")
        assert setup.pending["codex"][0] == "sign-in" and not stamp.exists()
        status, body = await setup.act("codex", "sign-in")
        assert status == 200 and body["url"].startswith("https://auth.openai.com/")
        await asyncio.wait_for(asyncio.gather(*setup.jobs.values()), 6)
        assert library._entry("codex")["recipe"]["env"]["CODEX_CLI"] == str(exe)
        assert setup.accounts["codex"] == "person@example.test" and not setup.pending
        assert [line.split()[0] for line in log.read_text().splitlines()] == [
            "initialize", "account/read", "initialize", "account/login/start", "initialize", "account/read"]
        await setup.close()
    asyncio.run(check())


def test_install_rescan_and_code_tab_beat_later_standalone_cli(computer, monkeypatch):
    """The tester launched from Finder, used the Code tab, then installed a standalone CLI."""
    monkeypatch.undo()
    monkeypatch.setenv("HOME", str(computer))
    monkeypatch.setenv("PATH", "")
    shell = program(computer / "profile-shell", '#!/bin/sh\nexport PATH="$HOME/installer-bin:/usr/bin:/bin"\neval "$2"\n')
    monkeypatch.setenv("SHELL", str(shell))
    monkeypatch.setattr(lib, "PLACES", [])
    monkeypatch.setattr(sys, "platform", "darwin")
    lib.rescan()
    assert lib.find_claude() is None
    cli = program(computer / "installer-bin/claude")
    lib.rescan()
    assert lib.find_claude() == str(cli)
    cache = computer / "Library/Application Support/Claude/claude-code"
    older = program(cache / "2.1.99/aaaa99999999/claude.app/Contents/MacOS/claude")
    newest = program(cache / "2.1.328/c141a31688d6/claude.app/Contents/MacOS/claude")
    lib.rescan()
    assert lib.find_claude() == str(newest) and older.exists() and cli.exists()


def test_registered_appimage_under_an_xdg_data_directory(computer, monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux")
    exe = program(computer / "Moved Desktop/Orca.AppImage")
    entry = computer / "system/applications/appimagekit-digest-Orca.desktop"
    entry.parent.mkdir(parents=True)
    entry.write_text(f'[Desktop Entry]\nType=Application\nName=Orca\nX-AppImage-Name=Orca\nExec="{exe}" %U\n')
    assert desktop._registered_app("orca", "linux", 0) == exe


def test_windows_staged_codex_and_legacy_mac_codex(computer, monkeypatch):
    monkeypatch.setattr(sys, "platform", "win32")
    staged = program(computer / "local/OpenAI/Codex/bin/5663/codex.exe")
    assert lib.find_codex() == str(staged)
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(lib, "APP_DIRS", (computer,))
    old = program(computer / "Codex.app/Contents/Resources/codex")
    assert lib.find_codex() == str(old)


def test_windows_reads_user_and_machine_path(monkeypatch, tmp_path):
    import types
    from contextlib import nullcontext
    keys = []
    def open_key(hive, name):
        keys.append(hive)
        return nullcontext(hive)
    registry = types.SimpleNamespace(HKEY_CURRENT_USER="user", HKEY_LOCAL_MACHINE="system", OpenKey=open_key,
                                    QueryValueEx=lambda hive, field: (str(tmp_path / hive) + ";" + str(tmp_path / "extra"), 1))
    monkeypatch.setitem(sys.modules, "winreg", registry)
    paths = desktop.windows_path()
    assert keys == ["user", "system"] and str(tmp_path / "user") in paths and str(tmp_path / "system") in paths


@pytest.mark.parametrize("system,machine,manager,asset", [
    ("darwin","arm64",None,"orca-macos-arm64.dmg"), ("darwin","x86_64",None,"orca-macos-x64.dmg"),
    ("win32","AMD64",None,"orca-windows-setup.exe"), ("linux","aarch64","deb","orca-ide_1.2.3_arm64.deb"),
    ("linux","x86_64","rpm","orca-ide-1.2.3.x86_64.rpm"), ("linux","x86_64",None,"orca-linux.AppImage"),
])
def test_installer_matches_official_release_asset(system, machine, manager, asset):
    import re
    from fire_engine.connection_setup import _orca_asset
    assert re.fullmatch(_orca_asset(system, machine, manager), asset)


def test_reconnect_checks_the_account_in_the_registered_profile(tmp_path):
    from fire_engine.connection_setup import ConnectionSetup
    from fire_engine.homes.supervisor import Homes
    exe = program(tmp_path / "claude", f"""#!{sys.executable}
import json,os
print(json.dumps({{"loggedIn":os.environ.get("CLAUDE_CONFIG_DIR")=="saved-work-profile","orgName":"Work"}}))
""")
    real = lib.SHIPPED["claude-code"]
    library = lib.Library(tmp_path, shipped={real.id:lib.Shipped(real.id,real.name,real.agent,real.program_env,
                                                                 lambda: str(exe),lambda: True,real.missing)})
    library.connect(real.id)
    entry = library._entry(real.id)
    entry["recipe"]["env"]["CLAUDE_CONFIG_DIR"] = "saved-work-profile"
    entry["setup"] = {"chat":"kept"}
    library._write(real.id,entry)
    setup = ConnectionSetup(Homes(tmp_path,library=library))
    asyncio.run(setup.resume(real.id))
    assert setup.accounts.get(real.id) == "Work" and library._entry(real.id) == entry


def test_first_actual_vendor_denial_reaches_the_setup_row():
    from fire_engine.homes.supervisor import HomeLink
    errors = []
    link = HomeLink("claude-code", {"url":"ws://127.0.0.1:1","token":"fixture"}, on_error=errors.append)
    link._heard({"method":"action", "params":{"action":{"type":"chat/error","part":{
        "kind":"error","error":{"errorType":"403","message":"Account policy denies this model"}}}}})
    assert errors and "403" in errors[0] and "policy" in errors[0]


@pytest.mark.parametrize("ended,over", [
    ({"kind": "markdown", "id": "p", "content": "Heard you."}, True),
    (None, False),  # a notice in the chat (Codex's "this chat is gone") carries nothing the app wrote
])
@pytest.mark.parametrize("words", ["429 You have hit your usage limit.", "401 Not logged in", "403 Account policy denies this model"])
def test_what_stood_between_the_person_and_an_answer_is_over_when_the_app_answers(tmp_path, words, ended, over):
    """The step (View access, Sign in …) an app's refusal put on its row goes with the next answer, in any of its chats."""
    from fire_engine.connection_setup import ConnectionSetup
    from fire_engine.homes.supervisor import Home, HomeLink, Homes

    key = "claude-code"
    library = lib.Library(tmp_path, shipped={key: lib.SHIPPED[key]})
    library.connect(key)
    homes = Homes(tmp_path, library=library)
    homes.homes[key] = Home(key, entry=library._entry(key), state="connected")
    link = HomeLink(key, {"url": "ws://127.0.0.1:1", "token": "fixture"},
                    on_error=lambda text: homes.note_error(key, text), on_answer=lambda: homes.note_answer(key))
    setup = ConnectionSetup(homes)
    row = lambda: {"id": key, "name": "Claude Code", "state": "connected", "reason": "", **(
        {"lastError": homes.homes[key].last_error} if homes.homes[key].last_error else {})}
    said_action = lambda: setup.rows([row()])[0].get("action")
    code, _, message = words.partition(" ")
    link._heard({"method": "action", "params": {"channel": "ahp-chat:/a", "action": {
        "type": "chat/error", "turnId": "1", "part": {"kind": "error", "error": {"errorType": code, "message": message}}}}})
    asked = said_action()
    assert asked in ("quota", "sign-in", "access")

    changes = []
    homes.on_change = lambda: changes.append(1)
    link.client.states["ahp-chat:/b"] = {"turns": [{"id": "2", "state": "complete", "responseParts": [ended] if ended else []}]}
    link._heard({"method": "action", "params": {"channel": "ahp-chat:/b", "action": {
        "type": "chat/turnComplete", "turnId": "2", "duration": 5}}})
    assert said_action() == (None if over else asked)
    assert bool(changes) is over  # the rail is told


def test_an_answer_keeps_the_last_error_that_was_no_step(tmp_path):
    from fire_engine.homes.supervisor import Home, Homes

    homes = Homes(tmp_path)
    homes.homes["echo"] = Home("echo", state="connected")
    homes.note_error("echo", "the outline came back empty")
    homes.note_answer("echo")
    assert homes.homes["echo"].last_error["text"] == "the outline came back empty"


def test_claude_code_connects_by_its_account_status_with_no_message(tmp_path):
    from fire_engine.connection_setup import ConnectionSetup
    from fire_engine.homes.supervisor import Homes

    exe = program(tmp_path / "claude", f"""#!{sys.executable}
import json, sys
if sys.argv[1:] == ["auth", "status"]:
    print(json.dumps({{"loggedIn": True}}))
    sys.exit(0)
open({str(tmp_path / "sent")!r}, "a").write(" ".join(sys.argv[1:]))
sys.exit(1)
""")
    real = lib.SHIPPED["claude-code"]
    app = lib.Shipped(real.id, real.name, real.agent, real.program_env, lambda: str(exe), lambda: True, real.missing)
    library = lib.Library(tmp_path, shipped={real.id: app})
    setup = ConnectionSetup(Homes(tmp_path, library=library))

    asyncio.run(setup.connect(real.id))

    assert library._entry(real.id) is not None and real.id not in setup.pending
    assert not (tmp_path / "sent").exists(), "its account status is the whole check"


@pytest.mark.parametrize("key", ["claude-code", "copilot", "cursor", "gemini", "hermes", "opencode"])
def test_no_app_is_sent_a_message_to_check_its_sign_in(tmp_path, monkeypatch, key):
    """Each app's own check, against a stand-in that answers every message it gets and writes it down."""
    from fire_engine.connection_setup import account

    name = {"claude-code": "claude"}.get(key, key)
    exe = program(tmp_path / "bin" / name, f"#!{sys.executable}\n" + (Path(__file__).parent / "fake_apps/any_agent.py").read_text())
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    for used in ("fire_engine.connection_setup.fire_folder", "fire_engine.acp_client.fire_folder"):
        monkeypatch.setattr(used, lambda: tmp_path)
    assert asyncio.run(account(key, str(exe)))[0] is None
    calls = [json.loads(line) for line in (tmp_path / "apps.log").read_text().splitlines()]
    assert calls and not [row for row in calls if row["what"] == "message"]


def test_setup_names_claude_oauth_as_a_claude_account(monkeypatch):
    from fire_engine.connection_setup import account

    async def auth_status(*args, **kwargs):
        return 0, '{"loggedIn":true,"authMethod":"oauth_token"}', ""

    monkeypatch.setattr("fire_engine.connection_setup.command", auth_status)
    assert asyncio.run(account("claude-code", "claude")) == (None, "Claude account")


def test_cancelled_vendor_sign_in_keeps_a_retry_and_writes_no_home(tmp_path):
    from fire_engine.connection_setup import ConnectionSetup
    from fire_engine.homes.supervisor import Homes
    exe = program(tmp_path / "claude", '#!/bin/sh\n[ "$2" = login ] && exit 1\necho \'{"loggedIn":false}\'\n')
    real = lib.SHIPPED["claude-code"]
    library = lib.Library(tmp_path, shipped={real.id:lib.Shipped(real.id,real.name,real.agent,real.program_env,
                                                                 lambda: str(exe),lambda: True,real.missing)})
    setup = ConnectionSetup(Homes(tmp_path,library=library))
    async def check():
        await setup.connect(real.id)
        await setup.act(real.id, "sign-in")
        await asyncio.wait_for(asyncio.gather(*setup.jobs.values()), 2)
        assert setup.pending[real.id][0] == "sign-in" and library._entry(real.id) is None
        await setup.close()
    asyncio.run(check())


def test_a_sign_in_that_waits_can_be_started_again(tmp_path):
    """The page was closed: Try again ends the sign-in that waits and opens a new one, and that one connects the app."""
    from fire_engine.connection_setup import ConnectionSetup
    from fire_engine.homes.supervisor import Homes

    tries = tmp_path / "tries"
    exe = program(tmp_path / "claude", f"""#!/bin/sh
if [ "$2" = login ]; then
  echo $$ >> "{tries}"
  [ "$(wc -l < "{tries}")" -gt 1 ] && {{ touch "{tmp_path}/in"; exit 0; }}
  exec sleep 60
fi
[ -e "{tmp_path}/in" ] && echo '{{"loggedIn":true}}' || echo '{{"loggedIn":false}}'
""")
    real = lib.SHIPPED["claude-code"]
    library = lib.Library(tmp_path, shipped={real.id: lib.Shipped(real.id, real.name, real.agent, real.program_env,
                                                                  lambda: str(exe), lambda: True, real.missing)})
    setup = ConnectionSetup(Homes(tmp_path, library=library))

    async def check():
        await setup.connect(real.id)
        assert (await setup.act(real.id, "signing-in"))[0] == 409, "no sign-in waits"
        assert (await setup.act(real.id, "sign-in"))[0] == 200
        assert setup.pending[real.id] == ("signing-in", "Finish signing in")
        assert (await setup.act(real.id, "sign-in"))[0] == 409, "one is open"
        for _ in range(100):
            if tries.exists() and tries.read_text().strip():
                break
            await asyncio.sleep(0.05)
        first, waiting = int(tries.read_text()), setup.jobs[real.id]
        assert (await setup.act(real.id, "signing-in"))[0] == 200
        assert waiting.cancelled() and setup.jobs[real.id] is not waiting
        with pytest.raises(ProcessLookupError):
            os.kill(first, 0)
        await asyncio.wait_for(asyncio.gather(*setup.jobs.values()), 6)
        assert len(tries.read_text().split()) == 2 and library._entry(real.id) is not None and real.id not in setup.pending
        await setup.close()
    asyncio.run(check())


def test_side_effect_route_requires_the_app_button(tmp_path, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from fire_engine.homes.routes import Runtime
    monkeypatch.setenv("FIRE_LIBRARY","off")
    home = OrcaHome(None, apps=(), runtime_json=tmp_path / "none")
    runtime = Runtime(tmp_path,tmp_path / "state",address="http://127.0.0.1:8848",orca_home=home)
    app = FastAPI()
    runtime.module().mount(app)
    client = TestClient(app)
    path = "/api/homes/orca/action/install"
    assert client.post(path).status_code == 403
    assert client.post(path, headers={"Origin":"https://example.invalid","X-Fire-Action":"1"}).status_code == 403
    agent = {"Authorization": "Bearer fixture", "X-Fire-Action": "1"}
    for path in ("connect", "disconnect", "action/retry"):
        assert client.post(f"/api/homes/claude-code/{path}", headers=agent).status_code == 403
    assert client.post("/api/homes/orca/action/start-orca", headers=agent).status_code == 403
    assert client.post("/api/homes/orca/action/start-orca", headers={"X-Fire-Action": "1"}).status_code == 409  # no failed keeper offers this step
    assert not runtime.setup.jobs and not runtime.setup.pending


def test_login_shell_banner_is_never_used_as_a_program(tmp_path, monkeypatch):
    unrelated = program(tmp_path / "banner")
    shell = program(tmp_path / "shell", f'#!/bin/sh\necho "{unrelated}"\nexport PATH="/usr/bin:/bin"\neval "$2"\n')
    monkeypatch.setattr(lib,"PLACES",[])
    monkeypatch.setenv("HOME",str(tmp_path))
    monkeypatch.setenv("SHELL",str(shell))
    monkeypatch.setenv("PATH","")
    assert lib._which("claude") is None


@pytest.mark.parametrize("system,launcher", [("darwin", "/usr/bin/open"), ("win32", None), ("linux", "xdg-open")])
@pytest.mark.parametrize("refused", [False, True])
def test_engine_opens_claude_code_from_its_button(computer, monkeypatch, system, launcher, refused):
    from fire_engine import connection_setup
    from fire_engine.homes.supervisor import Homes

    real = lib.SHIPPED["claude-code"]
    app = lib.Shipped(real.id, real.name, real.agent, real.program_env, lambda: None, lambda: True, real.missing)
    setup = connection_setup.ConnectionSetup(Homes(computer, library=lib.Library(computer, shipped={real.id: app})))
    opened = []
    async def open_on_mac(*args):
        opened.append(("/usr/bin/open", *args))
        return int(refused)
    async def open_outside(*argv, **kwargs):
        opened.append(argv)
        return int(refused)
    def launch_outside(url):
        opened.append((url,))
        if refused:
            raise OSError("No registered handler")
    monkeypatch.setattr(connection_setup.desktop, "_open_on_mac", open_on_mac)
    monkeypatch.setattr(connection_setup.desktop, "open_outside", open_outside)
    monkeypatch.setattr(connection_setup.desktop, "launch_outside", launch_outside)
    monkeypatch.setattr(connection_setup.needed, "here", lambda _need: {})  # what other apps need of a machine is not asked of this one
    async def check():
        monkeypatch.setattr(sys, "platform", system)
        await setup.connect(real.id)
        assert not opened
        status, reply = await setup.act(real.id, "open-code")
        assert status == 200 and reply["ok"] and "url" not in reply
        assert opened == [(launcher, "claude://code/new") if launcher else ("claude://code/new",)]
        assert setup.pending[real.id][0] == ("open-claude" if refused else "waiting-code")
        assert not setup.links
    asyncio.run(check())
