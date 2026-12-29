"""One launch boundary for every app. Headless, even when run on the target system."""
import ast
import asyncio
import os
from pathlib import Path
import sys

import pytest

from fire_engine import desktop_platform as desktop, open_in_apps, platform_data


def test_desktops_all_have_an_activation_method():
    assert set(platform_data.data()["activation"]) == set(desktop.PLATFORM_KEYS)
    for platform in desktop.PLATFORM_KEYS:
        expected = {"mac": "open", "win": "AllowSetForegroundWindow", "linux": "XDG_ACTIVATION_TOKEN"}
        assert platform_data.cell(("activation",), platform)["method"] == expected[platform.split("-")[0]]


def test_only_the_shared_opener_runs_desktop_launchers():
    """Catch direct OS openers (also in new bridges) and bypasses of the handoff within the platform layer."""
    engine = Path(__file__).resolve().parents[1]
    forbidden = {"open_outside", "_open_on_mac", "_elevate", "launch_outside", "startfile", "ShellExecuteW", "ShellExecuteExW",
                 "ShellExecute", "webbrowser", "CREATE_NEW_CONSOLE"}
    commands = {"open", "/usr/bin/open", "xdg-open", "explorer.exe", "gio", "gtk-launch", "xdg-terminal-exec", "gnome-software"}
    allowed = {
        "open_in_front", "_open_on_mac", "launch_outside", "file_command", "open_command", "open_app",
        "open_terminal", "opens_files", "link_opener", "run_as_administrator",
    }
    for root in ("fire_engine", "connections"):
        for path in (engine / root).rglob("*.py"):
            tree = ast.parse(path.read_bytes())
            for node in ast.walk(tree):
                for child in ast.iter_child_nodes(node):
                    child.scope = node.name if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) else getattr(node, "scope", "")
                scope = getattr(node, "scope", "")
                here = path == engine / "fire_engine/desktop_platform.py"
                if isinstance(node, (ast.Name, ast.Attribute, ast.alias)):
                    name = getattr(node, "id", None) or getattr(node, "attr", None) or node.name
                    if name in forbidden:
                        permitted = {"startfile": "launch_outside", "ShellExecuteExW": "_elevate"}
                        assert here and scope == permitted.get(name, "open_in_front"), (path, node.lineno, name)
                if isinstance(node, ast.Constant) and isinstance(node.value, str):
                    if node.value in commands - {"open"}:
                        if path.name == "connection_setup.py" and scope == "_gnome_software_update":
                            continue  # identifies the owner, vendor_install hands it to open_in_front
                        if path.name == "update_routes.py" and node.value == "/usr/bin/open":
                            continue  # Fire restarts itself
                        if path.name == "sign_in_link.py" and node.value == "xdg-open":
                            continue  # catches a vendor's browser link
                        assert here and scope in allowed, (path, node.lineno, node.value)
                if isinstance(node, ast.Call) and node.args:
                    first = node.args[0]
                    if isinstance(first, (ast.List, ast.Tuple)) and first.elts:
                        first = first.elts[0]
                    if isinstance(first, ast.Constant) and first.value in commands:
                        fn = getattr(node.func, "attr", None) or getattr(node.func, "id", None)
                        if fn in {"Popen", "run", "call", "create_subprocess_exec", "command", "check_call", "check_output"}:
                            assert here and scope in {"open_in_front", "_open_on_mac"}, (path, node.lineno)


@pytest.mark.parametrize("system", ["win32", "linux", "darwin"])
def test_open_and_repeat_take_one_handoff_each(monkeypatch, tmp_path, system):
    calls = []

    async def record(*args, **kw):
        calls.append((args, kw))
        return 0

    app = tmp_path / "Agent"
    app.touch()
    monkeypatch.setattr(sys, "platform", system)
    monkeypatch.setattr(desktop, "open_in_front", record)
    monkeypatch.setattr(desktop, "desktop_entry", lambda name: None)
    for _ in range(3):
        for name in ("hermes", "goose", "opencode"):
            asyncio.run(desktop.open_app(name, app, by_path=True))
        asyncio.run(desktop.open_link("https://example.invalid/login"))
        asyncio.run(desktop.open_link("vendor://page"))
        asyncio.run(desktop.open_link(tmp_path / "installer"))
        asyncio.run(desktop.open_with_system(str(app)))
        asyncio.run(open_in_apps.launch_command(["editor", str(app)]))
    assert len(calls) == 24 and calls[:8] == calls[8:16] == calls[16:]


def test_activation_belongs_to_one_launch(monkeypatch, tmp_path):
    seen = []

    def sent(line, **kwargs):
        assert line.startswith("foreground: ")
        ticket = line.split()[1]
        assert len(ticket) == 32
        (tmp_path / ticket).write_text(f"token-{len(seen)}")

    async def launch(*args, **kwargs):
        seen.append(kwargs["env"]["XDG_ACTIVATION_TOKEN"])
        return 0

    monkeypatch.setattr(desktop, "_activation", tmp_path)
    monkeypatch.setattr(desktop, "print", sent, raising=False)
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(desktop, "open_outside", launch)
    monkeypatch.delenv("XDG_ACTIVATION_TOKEN", raising=False)
    for _ in range(3):
        asyncio.run(desktop.open_link("vendor://page"))
    assert seen == ["token-0", "token-1", "token-2"]
    assert "XDG_ACTIVATION_TOKEN" not in os.environ and not list(tmp_path.iterdir())


def test_opening_from_a_bridge_uses_the_same_token(monkeypatch, tmp_path):
    from fire_engine import acp_dialect
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(desktop, "_activation", tmp_path)
    monkeypatch.setattr(desktop, "_foreground", lambda: "focused-window")
    grant = asyncio.run(desktop.activation_for_bridge(object()))
    assert grant == {"activationToken": "focused-window"}
    # A bridge has no broker of its own.
    monkeypatch.setattr(desktop, "_activation", None)
    launched = []

    async def record(*argv, **options):
        launched.append((argv, options["env"]["XDG_ACTIVATION_TOKEN"]))
        return 0

    monkeypatch.setattr(desktop, "open_outside", record)
    monkeypatch.setattr(desktop.shutil, "which", lambda name, path=None: "/fake/terminal")
    question = acp_dialect.link_question({"url": "http://localhost:12345/login"})
    answer = {"answer": {"state": "submitted", "value": {"kind": "selected", "value": "accept"}}}
    asyncio.run(question.reply({"response": "accept", "answers": answer, **grant}, desktop.open_link))
    asyncio.run(desktop.open_terminal(["agent"], env={}, cwd=tmp_path, run=None, exports={},
                                      token=grant["activationToken"]))
    assert launched == [(("xdg-open", question.link), "focused-window"), (("/fake/terminal", "agent"), "focused-window")]


def test_desktop_update_also_hands_off(monkeypatch):
    from fire_engine import connection_setup as setup
    seen = []

    async def record(*args, **kw):
        seen.append((args, kw["kind"], kw["run"]))
        return 0, "", ""

    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(desktop, "open_in_front", record)
    monkeypatch.setattr(desktop, "registered_app", lambda name: None)
    monkeypatch.setattr(setup.shutil, "which", lambda name: "/usr/bin/" + name)
    asyncio.run(setup.vendor_install("codex", "/usr/bin/codex"))
    assert seen == [(("gnome-software", "--mode=updates"), "manager", setup.command)]


def test_system_opener_preserves_the_scheme(monkeypatch):
    launched = []
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(desktop, "launch_outside", launched.append)
    assert asyncio.run(desktop.open_with_system("vendor://page/id")) == 0
    assert launched == ["vendor://page/id"]
