"""Text that crosses a process is UTF-8, said in the code at both ends (fire_engine/desktop_platform.py's text seam).

The window-tools server (fire_engine/window_mcp.py) is started by the agent app, never by Fire, and Codex and the MCP SDK
hand it a filtered environment without PYTHONUTF8. A piped Python on Windows then reads and writes its stdio in the ANSI
code page: the agent's "Ação" reached Fire as "AÃ§Ã£o", and "Á", "→" or an emoji ended the server. ``PYTHONIOENCODING=
cp1252`` gives a Python on this Mac exactly those pipes, so the round trips below are Windows' on a Western-European
system. The launcher cmd.exe reads in the console's code page, the output of Windows' own tools and a replace that
waits out a reader are the same seam's other ends.
"""

from __future__ import annotations

import ast
import json
import ntpath
import os
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path, PureWindowsPath

import pytest

from fire_engine import desktop_platform as dp
from fire_engine import window_mcp, window_tools

#: What the agent sends and what Fire answers: two letters cp1252 has (ç, ã), one whose second UTF-8 byte it lacks
#: (Á is C3 81), an arrow and an emoji it can't write at all.
TITLE = "Ação Área → 🔥"
SAID = "Pronto → Configuração 🔥"


class Engine(BaseHTTPRequestHandler):
    """Fire's door as the server reaches it (POST /api/surface): keeps what arrived, answers with SAID."""

    received: list = []

    def do_POST(self):
        Engine.received.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        data = json.dumps({"ok": True, "code": "ok", "result": {"said": SAID}}, ensure_ascii=False).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


@pytest.fixture
def engine():
    Engine.received = []
    server = ThreadingHTTPServer(("127.0.0.1", 0), Engine)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}"
    finally:
        server.shutdown()
        server.server_close()


def _rename(title: str) -> bytes:
    """The agent's side of the pipe: an MCP client writes UTF-8 JSON (here unescaped, as Node and Codex write it)."""
    lines = [{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}},
             {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "chats_panes_act", "arguments": {
                 "action": "chats.rename", "arguments": {"title": title}}}}]
    return b"".join(json.dumps(line, ensure_ascii=False).encode("utf-8") + b"\n" for line in lines)


def _as_an_agent_starts_it(argv: list[str], env: dict) -> subprocess.CompletedProcess:
    """The server as an agent app starts it: its own short environment (no PYTHONUTF8), the pipes in cp1252."""
    child = {"PATH": "/usr/bin:/bin", "PYTHONIOENCODING": "cp1252", **env}
    return subprocess.run(argv, input=_rename(TITLE), capture_output=True, timeout=30, env=child)


def _assert_round_trip(done: subprocess.CompletedProcess) -> None:
    assert done.returncode == 0, done.stderr.decode("utf-8", "replace")
    assert Engine.received[-1]["arguments"] == {"title": TITLE}  # Fire got the agent's words
    replies = [json.loads(line) for line in done.stdout.decode("utf-8").splitlines()]  # strict: valid UTF-8 or fail
    assert [reply["id"] for reply in replies] == [1, 2]
    called = replies[1]["result"]
    assert called["structuredContent"]["result"]["said"] == SAID and called["content"][0]["text"].startswith(SAID)


def test_the_server_round_trips_accents_arrows_and_emoji_however_it_is_started(engine):
    """Bare (an entry written before Fire passed the flag, or an app that drops it) and as Fire's spec() says."""
    bare = _as_an_agent_starts_it([sys.executable, str(Path(window_mcp.__file__))], {"FIRE_SURFACE_URL": engine})
    _assert_round_trip(bare)
    spec = window_mcp.spec({"FIRE_SURFACE_URL": engine})
    _assert_round_trip(_as_an_agent_starts_it([spec["command"], *spec["args"]], spec["env"]))


def test_the_launcher_round_trips_them_from_a_folder_with_an_accent(engine, tmp_path):
    """The apps' own settings start the data folder's launcher (window_tools), with the server copied beside it."""
    launcher = window_tools.install_launcher(tmp_path / "João" / "Fire", engine)
    _assert_round_trip(_as_an_agent_starts_it([str(launcher)], {}))


def test_every_python_fire_hands_to_another_app_runs_in_utf8_mode(tmp_path):
    """A flag travels where the environment doesn't: in the args each app is given, and in the launcher."""
    spec = window_mcp.spec({"FIRE_SURFACE_URL": "http://127.0.0.1:1"})
    assert spec["command"] == os.path.abspath(sys.executable)
    assert spec["args"] == ["-X", "utf8", str(Path(window_mcp.__file__).resolve())]
    assert dp.python_argv("helper.py", "go") == [os.path.abspath(sys.executable), "-X", "utf8", "helper.py", "go"]
    launcher = window_tools.install_launcher(tmp_path, "http://127.0.0.1:1")
    assert " -X utf8 " in launcher.read_text(encoding="utf-8")


WINDOWS_ROOT = PureWindowsPath(r"C:\Users\João\AppData\Local\Fire")


def _as_cmd_reads(text: str, launcher: PureWindowsPath) -> tuple[dict, list[str]]:
    """The launcher as cmd.exe runs it, for what this file uses: each line decoded in the console's code page (850 in
    Portugal), %~dp0 the launcher's own folder (Unicode, from how it was started), %%~fI a full normalized path,
    %NAME% a variable set above, "%%" one percent sign. Returns the variables set and the command line's words."""
    assert text.isascii(), [line for line in text.splitlines() if not line.isascii()]
    env: dict[str, str] = {}

    def expand(value: str) -> str:
        value = value.replace("%~dp0", str(launcher.parent) + "\\")
        for name, set_to in env.items():
            value = value.replace(f"%{name}%", set_to)
        return value.replace("%%", "%")

    lines = text.encode("ascii").decode("cp850").split("\r\n")
    assert lines[0] == "@echo off" and lines[-1] == ""
    for line in lines[1:-2]:
        if line.startswith("for %%I in "):
            inside, name = line.removeprefix('for %%I in ("').split('") do set "')
            env[name.split("=")[0]] = ntpath.normpath(expand(inside))
        else:
            name, value = line.removeprefix('set "').removesuffix('"').split("=", 1)
            env[name] = expand(value)
    command = lines[-2]
    assert command.endswith(" %*")
    return env, [expand(word) for word in command.removesuffix(" %*").strip('"').split('" "')]


def test_the_windows_launcher_is_ascii_and_names_the_accented_folder_at_run_time(monkeypatch):
    """cmd.exe reads a batch file in the console's code page (OEM, or 65001 where a terminal ran chcp), so text
    outside ASCII names another folder. The data folder's paths come from the launcher's own place instead."""
    monkeypatch.setattr(os, "name", "nt")
    launcher = WINDOWS_ROOT / "bin" / "fire-window-mcp.cmd"
    python = WINDOWS_ROOT / "rt" / "environments" / "0.2.9" / ".venv" / "Scripts" / "python.exe"
    script = WINDOWS_ROOT / "bin" / "window_mcp.pyc"
    prefs = WINDOWS_ROOT / "state" / "mcp_preferences.json"
    address = "http://127.0.0.1:8848/x?a=1&b=100%"
    text = dp.launcher_script([("FIRE_SURFACE_URL", address), ("FIRE_DIR", WINDOWS_ROOT), ("FIRE_MCP_PREFERENCES", prefs)],
                              dp.python_argv(script, python=python), "comment", root=WINDOWS_ROOT, at=launcher)
    env, argv = _as_cmd_reads(text, launcher)
    assert env["FIRE_SURFACE_URL"] == address and env["FIRE_DIR"] == str(WINDOWS_ROOT)
    assert env["FIRE_MCP_PREFERENCES"] == str(prefs)
    assert argv == [str(python), "-X", "utf8", str(script)]


def test_a_windows_launcher_without_a_root_writes_its_values_as_they_are(monkeypatch):
    monkeypatch.setattr(os, "name", "nt")
    text = dp.launcher_script([("A", "x"), ("B", "")], ["C:\\py\\python.exe", "C:\\s.py"], "comment")
    assert text == '@echo off\r\nset "A=x"\r\nset "B="\r\n"C:\\py\\python.exe" "C:\\s.py" %*\r\n'


def test_a_tools_output_is_read_in_the_code_page_it_wrote(monkeypatch):
    """UTF-8 (Node, Python in UTF-8 mode, PowerShell told so), else the console's code page that cmd, reg.exe and
    Windows PowerShell write when nobody told them (850 in Portugal); a byte that is neither stays visible as �."""
    assert dp.tool_text("C:\\Users\\João → ok".encode()) == "C:\\Users\\João → ok"
    assert dp.tool_text(b"\xef\xbb\xbfC:\\Users\\Jo\xc3\xa3o") == "C:\\Users\\João"  # PowerShell's UTF-8 preamble
    monkeypatch.setattr(dp, "_console_encoding", lambda: "cp850")
    assert dp.tool_text("'claude' não é reconhecido".encode("cp850")) == "'claude' não é reconhecido"
    monkeypatch.setattr(dp, "_console_encoding", lambda: "ascii")
    assert dp.tool_text(b"Jo\xc6o") == "Jo\ufffdo"


def test_a_replace_waits_out_a_reader_that_holds_the_target(monkeypatch, tmp_path):
    """Windows refuses to replace a file another process opened without FILE_SHARE_DELETE (Python's own open, an
    antivirus or the indexer looking at a new file), until it closes it: the replace waits that out, briefly."""
    source, target = tmp_path / "new", tmp_path / "settings.json"
    source.write_text("new")
    target.write_text("old")
    real, calls = os.replace, []

    def held(a, b):
        calls.append(a)
        if len(calls) < 3:
            error = PermissionError(13, "The process cannot access the file because it is being used by another process")
            error.winerror = 32
            raise error
        real(a, b)

    monkeypatch.setattr(os, "replace", held)
    dp.replace(source, target)
    assert len(calls) == 3 and target.read_text() == "new"
    denied = PermissionError(13, "Permission denied")  # no winerror: a real refusal, raised at once
    monkeypatch.setattr(os, "replace", lambda a, b: (_ for _ in ()).throw(denied))
    with pytest.raises(PermissionError):
        dp.replace(source, target)


#: The Python files another app starts, outside Fire's process tree, so with that app's environment.
STARTED_BY_OTHER_APPS = (Path(window_mcp.__file__),)


@pytest.mark.parametrize("path", STARTED_BY_OTHER_APPS, ids=lambda p: p.name)
def test_a_server_another_app_starts_says_utf8_in_its_code(path):
    """Its pipes as bytes (never text-mode sys.stdin or sys.stdout), and every file it reads with its encoding named."""
    tree = ast.parse(path.read_text(encoding="utf-8"))
    found = []
    for node in ast.walk(tree):
        if (isinstance(node, ast.Attribute) and isinstance(node.value, ast.Attribute)
                and isinstance(node.value.value, ast.Name) and node.value.value.id == "sys"
                and node.value.attr in ("stdin", "stdout") and node.attr != "buffer"):
            found.append(f"{path.name}:{node.lineno} sys.{node.value.attr}.{node.attr}")
        elif (isinstance(node, ast.For) and isinstance(node.iter, ast.Attribute)
              and isinstance(node.iter.value, ast.Name) and node.iter.value.id == "sys"):
            found.append(f"{path.name}:{node.lineno} for ... in sys.{node.iter.attr}")
        elif (isinstance(node, ast.Call) and isinstance(node.func, (ast.Attribute, ast.Name))
              and (node.func.attr if isinstance(node.func, ast.Attribute) else node.func.id) in ("read_text", "open")
              and not any(keyword.arg == "encoding" for keyword in node.keywords)
              and not (isinstance(node.func, ast.Name) and len(node.args) > 1 and "b" in str(getattr(node.args[1], "value", "")))):
            found.append(f"{path.name}:{node.lineno} {ast.unparse(node.func)}() without encoding=")
    assert not found, found
