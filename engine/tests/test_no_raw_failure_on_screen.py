"""No failure reaches the window as the exception wrote it, in the whole engine.

An exception's own words ("[Errno 28] No space left on device", "HTTP 503", a path) belong in the log. What a person reads
comes from ``fire_engine/boxes/said.py``: ``said(err)`` for a download, ``why(err, "<plain sentence>")`` for anything else,
which keeps an app's own readable sentence. This reads the code: an ``except`` of a broad kind (Exception, OSError,
RuntimeError, TimeoutError and the like) that puts ``str(exc)`` or ``{exc}`` into anything but a log line or a new
exception fails here, unless it is named below with who reads it."""
from __future__ import annotations

import ast
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[1] / "fire_engine"
#: Kinds whose words are nobody's: the system's, a library's, any. Fire's own exceptions are written for their reader.
BROAD = {"Exception", "BaseException", "OSError", "RuntimeError", "TimeoutError", "ConnectionError", "URLError", "SubprocessError",
         "CalledProcessError", "HTTPException"}
LOG = {"debug", "info", "warning", "error", "exception", "critical", "log", "print"}
#: "file: function" -> who reads it. Not the person, or a person who wrote the file it names.
ALLOWED = {
    "acp_home.py: start_untrusted": "plain_error takes the app's sentence out",
    "acp_home.py: prompt": "only looked into for the app's own name for it",
    "boxes/checks.py: run": "the self-check's answer to runner.py, which says CHECK",
    "boxes/libraries.py: work": "the log; Voice ID says its own line",
    "boxes/runner.py: Downloads._run": "the log's words; the row shows said(err)",
    "chatterbox.py": "a model's status, of which the window shows whether it is warm",
    "connection_setup.py: run": "the row's words for Copy, or an installer's own sentence from homes/said.py",
    "connection_setup.py: _check": "own_reason lets through only a line a person can read",
    "curl_stand_in.py": "an app's installer, which called it as curl",
    "doors.py": "ASGI's own startup message, to the server",
    "homes/supervisor.py": "_show writes it to the log; the window has homes/said.py's words",
    "layout_routes.py": "the layout file its author wrote, and the line that doesn't read",
    "theme_routes.py": "the theme file its author wrote, and the line that doesn't read",
    "resources.py": "a model's status, of which the window shows whether it is warm",
    "voice_engines.py": "a model's status, of which the window shows whether it is warm",
    "shortcut_preferences.py": "the shortcuts file its author wrote, and what doesn't read",
    "orca_live.py": "say() writes to the log",
    "orca_bot_settings.py": "only looked into, never shown",
    "stacks/newest_asr.py": "only compared, never shown",
    "window_mcp.py": "an agent's tool answer, not the window",
    "browser_mcp.py": "an agent's tool answer, not the window",
}


def _names(node: ast.AST | None) -> set[str]:
    return {n.id if isinstance(n, ast.Name) else n.attr for n in ast.walk(node) if isinstance(n, (ast.Name, ast.Attribute))} \
        if node is not None else set(BROAD)


class _Raw(ast.NodeVisitor):
    def __init__(self, name: str) -> None:
        self.name, self.found = name, []

    def visit_Raise(self, node):  # its reader is whoever catches it
        return

    def visit_Call(self, node):
        called = node.func.attr if isinstance(node.func, ast.Attribute) else getattr(node.func, "id", "")
        if called in LOG and isinstance(node.func, ast.Attribute) or called == "print":
            return
        if called in ("str", "repr") and node.args and isinstance(node.args[0], ast.Name) and node.args[0].id == self.name:
            self.found.append(node.lineno)
            return
        self.generic_visit(node)

    def visit_FormattedValue(self, node):
        if isinstance(node.value, ast.Name) and node.value.id == self.name:
            self.found.append(node.lineno)


def raw_failures(source: str) -> list[tuple[str, int]]:
    """(the function, the line) of every raw exception that goes somewhere other than the log."""
    out: list[tuple[str, int]] = []

    def walk(node: ast.AST, where: str) -> None:
        for child in ast.iter_child_nodes(node):
            inner = where
            if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                inner = f"{where}.{child.name}" if where else child.name
            if isinstance(child, ast.ExceptHandler) and child.name and _names(child.type) & BROAD:
                raw = _Raw(child.name)
                for line in child.body:
                    raw.visit(line)
                out.extend((where, line) for line in raw.found)
            walk(child, inner)
    walk(ast.parse(source), "")
    return out


def _allowed(file: str, function: str) -> bool:
    return file in ALLOWED or any(f"{file}: {part}" in ALLOWED for part in (function, function.rsplit(".", 1)[-1]))


def test_no_raw_exception_goes_to_the_window():
    found = [f"{file}:{line} ({where})" for path in sorted(ENGINE.rglob("*.py"))
             for file in [path.relative_to(ENGINE).as_posix()]
             for where, line in raw_failures(path.read_text(encoding="utf-8")) if not _allowed(file, where)]
    assert not found, ("an exception's own words go to the window; say it with why(err, \"<plain sentence>\") from "
                       "fire_engine/boxes/said.py, or name who reads it in ALLOWED:\n" + "\n".join(found))


def test_it_sees_a_raw_one_and_lets_the_plain_ones_by():
    code = """
def route():
    try:
        save()
    except OSError as exc:
        {line}
"""
    for line in ('return {"error": str(exc)}', 'return f"It failed: {exc}"', "self.error = str(exc) or 'x'"):
        assert raw_failures(code.format(line=line)), line
    for line in ('logger.warning("it failed: %s", str(exc))', "raise Mine(str(exc)) from exc", 'return {"error": why(exc, "Try again.")}'):
        assert not raw_failures(code.format(line=line)), line
