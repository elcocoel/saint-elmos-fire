"""A part of Windows an app doesn't start without (Goose: Microsoft's C++ runtime): said before the press, added by its own
maker's signed installer after the person's yes, and never taken for a signed-out app."""
import asyncio
import contextlib
import io

import pytest

from fire_engine.boxes.said import WrongFile
from fire_engine import connection_setup, needed, platform_data, release_app
from fire_engine import connections as lib
from fire_engine import desktop_platform as desktop
from fire_engine.connection_setup import ConnectionSetup
from fire_engine.homes import said
from fire_engine.homes.supervisor import Homes

WHAT = "Microsoft Visual C++"
CELLS = platform_data.data()["installers"]["apps"]
PART = platform_data.data()["installers"]["needs"]["visual-c++"]


@pytest.fixture
def windows(tmp_path, monkeypatch):
    """What Windows has and says, with nothing of it run: its libraries, the signature, the answer to its question."""
    world = {"has": False, "signed": True, "answer": 0, "ran": [], "got": []}
    monkeypatch.setattr(desktop, "in_the_system", lambda files: world["has"])
    monkeypatch.setattr(desktop, "signed_by", lambda file, maker: world["signed"] and maker == "Microsoft Corporation")

    def run(program, arguments, timeout):
        assert program.name == "vc_redist.x64.exe" and program.read_bytes() == b"installer"
        world["ran"].append(arguments)
        world["has"] = world["answer"] == 0
        return world["answer"]
    monkeypatch.setattr(desktop, "run_as_administrator", run)
    monkeypatch.setattr(needed.desktop, "download_tls_context", lambda: None)
    monkeypatch.setattr(release_app, "download_tls_context", lambda: None)
    monkeypatch.setattr(release_app.urllib.request, "urlopen", lambda *a, **k: contextlib.closing(io.BytesIO(b"installer")))
    monkeypatch.setattr(connection_setup, "_app_cell", lambda key, *a: CELLS[key]["platforms"]["win-x64"])
    monkeypatch.setattr(connection_setup, "_offered", lambda key: True)
    monkeypatch.setattr(connection_setup, "installs_here", lambda key: True)
    monkeypatch.setattr(connection_setup.needed, "find_programs", lambda name: [])

    async def vendor(key, existing=None):
        world["got"].append(key)
        needed.ready(CELLS[key]["platforms"]["win-x64"])
    monkeypatch.setattr(connection_setup, "vendor_install", vendor)
    world["setup"] = ConnectionSetup(Homes(tmp_path, tmp_path / "state"))
    monkeypatch.setattr(world["setup"], "_schedule", lambda: None)
    return world


def row(setup, key):
    (found,) = [row for row in setup.rows([]) if row["id"] == key]
    return found


def press(world, key, action):
    setup = world["setup"]

    async def run():
        status, _ = await setup.act(key, action)
        assert status == 200
        asked = row(setup, key)
        await setup.jobs[key]
        return asked
    return asyncio.run(run())


def test_the_tile_of_an_app_to_get_says_it_comes_along(windows):
    goose = CELLS["goose"]["platforms"]["win-x64"]
    assert connection_setup.takes(goose) == {"bytes": (goose["mb"] + PART["mb"]) * 1_000_000, "with": [WHAT]}
    windows["has"] = True
    assert connection_setup.takes(goose) == {"bytes": goose["mb"] * 1_000_000}


def test_a_file_its_maker_did_not_sign_is_never_run(windows):
    windows["signed"] = False
    with pytest.raises(WrongFile, match="could not be verified"):
        needed.bring([PART])
    assert windows["ran"] == []


@pytest.mark.parametrize("key,present,parts", [("goose", True, True), ("cursor", True, False), ("cursor", False, True)])
def test_a_program_that_is_here_says_what_it_needs_before_anything_is_asked_of_it(windows, monkeypatch, key, present, parts):
    """Grok Build starts without it; Cursor's own older program doesn't, and said "Sign in" for its crash."""
    setup, asked = windows["setup"], []
    monkeypatch.setattr(setup, "_program", lambda _: "here.exe")
    monkeypatch.setattr(connection_setup.acp_agents, "is_present", lambda spec, program: present)

    async def account(*args, **kwargs):
        asked.append(args[0])
        return "sign-in", None
    monkeypatch.setattr(connection_setup, "account", account)
    asyncio.run(setup._check(key))
    found = row(setup, key)
    if not parts:
        assert found["action"] == "sign-in"
        return
    assert (found["action"], found["reason"], found["bytes"]) == ("install", f"Needs {WHAT}", PART["mb"] * 1_000_000)
    assert "with" not in found and asked == []

    asked_first = press(windows, key, "install")
    assert (asked_first["action"], asked_first["reason"]) == ("installing", "Choose Yes when Windows asks")
    assert windows["ran"] == [PART["run"]] and windows["got"] == []  # the app itself stays as it is
    asyncio.run(setup._check(key))
    assert row(setup, key)["action"] == "sign-in" and asked


def test_a_no_is_said_with_the_way_on(windows, monkeypatch):
    setup = windows["setup"]
    monkeypatch.setattr(setup, "_program", lambda _: None)
    setup._set("goose", "install")
    windows["answer"] = None
    press(windows, "goose", "install")
    found = row(setup, "goose")
    assert (found["action"], found["reason"]) == ("retry-install", said.REFUSED.format(name="Goose", what=WHAT))
    assert found["short"] == "Choose Yes when Windows asks" and "with" not in found and "answer was no" in found["details"]


def test_an_installer_that_adds_nothing_is_no_success(windows, monkeypatch):
    setup = windows["setup"]
    monkeypatch.setattr(setup, "_program", lambda _: None)
    setup._set("goose", "install")
    windows["answer"] = 1618
    press(windows, "goose", "install")
    found = row(setup, "goose")
    assert (found["action"], found["reason"]) == ("retry-install", f"{WHAT} didn’t install.") and "1618" in found["details"]


def test_get_for_an_app_whose_window_is_here_gets_it_and_opens_no_web_page(windows, monkeypatch):
    setup = windows["setup"]
    monkeypatch.setattr(setup, "_program", lambda _: None)
    setup._set("goose", "install")
    windows["has"] = True
    assert press(windows, "goose", "install")["reason"] == "Installing…"
    assert windows["got"] == ["goose"] and windows["ran"] == []


@pytest.mark.skipif(desktop.for_system(mac=True, windows=False, linux=True), reason="Windows' own libraries")
def test_windows_own_files_are_found():
    assert desktop.in_the_system(["kernel32.dll"]) and not desktop.in_the_system(["kernel32.dll", "no-such.dll"])


def test_a_slow_look_by_itself_leaves_sign_in_as_it_stands(windows, monkeypatch):
    setup = windows["setup"]
    answers = [("sign-in", None), TimeoutError(), TimeoutError()]

    async def account(*args, **kwargs):
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer
    monkeypatch.setattr(connection_setup, "account", account)
    monkeypatch.setattr(connection_setup, "lacks", lambda key, program: [])
    monkeypatch.setattr(setup, "_program", lambda _: r"C:\somewhere\agent.cmd")
    asyncio.run(setup._check("opencode"))
    asyncio.run(setup._check("opencode"))
    assert row(setup, "opencode")["action"] == "sign-in"
    setup._set("opencode", "connecting")  # the person pressed: a program that doesn't answer is said
    asyncio.run(setup._check("opencode"))
    assert row(setup, "opencode")["action"].startswith("retry")
