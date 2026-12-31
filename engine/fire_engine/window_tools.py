"""Fire's window tools in each agent app's own settings, by default, so every chat that app runs has them, whoever
starts it (Orca, a terminal, the app's own window).

Connecting an app is the user's yes to that app, and to no other: an app counts as connected when Fire connects it
(its entry in ``homes/``). Orca connected, or found on this machine, says nothing about the apps it can run. Then Fire
adds its window as an MCP server (fire_engine/window_mcp.py) to the app's own settings, through the app's own command
where it has one:

- Claude Code: ``claude mcp add --scope user`` (``~/.claude.json``), and an allow rule for exactly the two tools in
  ``~/.claude/settings.json`` (``permissions.allow``, Claude Code's documented settings; it has no command for rules);
- Codex: ``codex mcp add`` (``~/.codex/config.toml``);
- OpenCode: ``opencode mcp add`` (its global ``opencode.json`` or ``opencode.jsonc``), version 2 with ``--global``;
- Hermes: ``hermes mcp add`` (``mcp_servers`` in ``~/.hermes/config.yaml``), its "enable all tools?" answered yes;
- Gemini CLI: ``gemini mcp add --scope user --trust`` (``~/.gemini/settings.json``);
- GitHub Copilot CLI: ``copilot mcp add`` (``~/.copilot/mcp-config.json``);
- Pi: its own MCP command handler (``runMcpCommand``, the extension's ``pi mcp add``), in its agent folder;
- Goose: its ``extensions`` in ``config.yaml``, as text: its own ``add`` writes the whole file anew, without the user's
  comments;
- Grok Build: ``~/.cursor/mcp.json``, as text. It reads that file beside its own config.toml, and so does cursor-agent, the
  program it was before: one entry serves both, and an entry from when Fire called the app Cursor stays the one it is.

When the app is disconnected Fire takes out exactly what it added: each app's own ``mcp remove`` (OpenCode, Goose and Grok Build: its
entry comes out of the file) and the two allow rules. What Fire added is kept in
``<data folder>/window-tools.json``. Fire used to add its tools to every app on this machine once Orca was connected:
an app that has them that way (its record has no ``by``) keeps them, listed under ``throughOrca``, until Orca is
disconnected or the app gets a connection of its own. It heals itself: at every start, whenever a connection changes and after an app
updates (its program changes on disk), every entry is looked at again and a missing one is put back. An entry under
Fire's name that starts exactly the old app's launcher (``bin/fire-window-mcp`` in the old app's data folder, named
Mini-Elmo; ``old_launcher``) is Fire's own from before: Fire adopts it, taken out and added again through the app's own
commands with its own launcher, and the log names the app. Any other entry under Fire's name was changed by the user:
it is left alone and the log says so. Each app's own folder variables
(CLAUDE_CONFIG_DIR, CODEX_HOME, XDG_CONFIG_HOME, HERMES_HOME, GEMINI_CLI_HOME, COPILOT_HOME, PI_CODING_AGENT_DIR, GOOSE_PATH_ROOT) are
honoured, as the app itself honours them.

Only the app's own engine does this (the shell sets ``FIRE_SHELL_VERSION``), with its data folder inside the user's
home: a test engine never writes a user's app settings. ``FIRE_WINDOW_TOOLS`` (``on``/``off``) overrides it, and
``FIRE_SETTINGS_FENCE`` names a folder outside which nothing is written at all (scratch runs and tests).

The apps all start one stable launcher in the data folder (``bin/fire-window-mcp``), which this engine writes each
time it starts: the payload's Python moves on every update, and the agent token is read from the data folder on
every call, so an entry never goes stale. With Fire closed, the tools answer that Fire isn't running.

When an app doesn't take the entry, the log has its reason and ``answer`` the plain sentence setup shows. A chat Fire
starts has the tools all the same: its bridge hands them over (fire_engine/window_mcp.py).
"""

from __future__ import annotations

import asyncio
import difflib
import hashlib
import json
import logging
import os
import shutil
import stat
import subprocess
import tempfile
import threading
from pathlib import Path

from fire_engine import desktop_platform, window_mcp

logger = logging.getLogger(__name__)

NAME = window_mcp.NAME
RULES = tuple(f"mcp__{NAME}__{tool}" for tool in window_mcp.TOOLS)
TIMEOUT_S = 90.0
LEDGER = "window-tools.json"
ENABLED_ENV = "FIRE_WINDOW_TOOLS"
FENCE_ENV = "FIRE_SETTINGS_FENCE"
#: How often the loop looks at the connections (cheap: a folder listing and Orca's switch), and at the programs.
LOOK_S = 3.0
PROGRAMS_S = 60.0

OURS, ABSENT, CHANGED = "ours", "absent", "changed"


class WindowToolsError(RuntimeError):
    """The app's own command said no, or its settings can't be read safely: the words say which."""


# ── the launcher ──────────────────────────────────────────────────────────────────────────────────────────────────


def launcher_path(root: Path) -> Path:
    return Path(root) / "bin" / desktop_platform.launcher_name("fire-window-mcp")


#: The old app's data folder's name, the same on every system (its first shells).
OLD_APP = "Mini-Elmo"


def old_launcher(env: dict) -> Path | None:
    """The launcher the old app's entries start, where its shells kept its data folder on this system: the Mac in
    Application Support, Windows in LOCALAPPDATA, Linux in XDG_DATA_HOME (else ``~/.local/share``). None when the
    folder can't be named here (Windows without LOCALAPPDATA)."""
    home = _home(env)
    base = desktop_platform.for_system(
        mac=lambda: home / "Library" / "Application Support",
        windows=lambda: Path(env["LOCALAPPDATA"]) if (env.get("LOCALAPPDATA") or "").strip() else None,
        linux=lambda: _folder(env, "XDG_DATA_HOME", home / ".local" / "share"))()
    return launcher_path(base / OLD_APP) if base is not None else None


def install_launcher(root: Path, address: str, preferences: Path | None = None) -> Path:
    """The data folder's launcher, written fresh: this engine's Python, a copy of the server beside it, Fire's door."""
    folder = Path(root) / "bin"
    folder.mkdir(parents=True, exist_ok=True)
    # The server copied as it is: source in a checkout, compiled bytes in a release (its payload ships no .py).
    source = Path(window_mcp.__file__)
    script = folder / ("window_mcp" + source.suffix)
    for stale in (folder / "window_mcp.py", folder / "window_mcp.pyc"):
        if stale != script:
            stale.unlink(missing_ok=True)
    temp = script.with_name(script.name + ".tmp")
    temp.write_bytes(source.read_bytes())
    desktop_platform.replace(temp, script)
    target = launcher_path(root)
    prefs = str(preferences) if preferences else ""
    # The data folder's paths written from the launcher's own place (root), so a Windows launcher reads the same in
    # any code page; the server in UTF-8 mode (python_argv), as no app passes it Fire's environment.
    body = desktop_platform.launcher_script(
        [(window_mcp.URL_ENV, address), (window_mcp.DIR_ENV, root), (window_mcp.MCP_PREFS_ENV, prefs)],
        desktop_platform.python_argv(script), "Fire's window as MCP tools (Fire writes this file each time it starts).",
        root=root, at=target)
    _write(target, body)
    desktop_platform.make_executable(target)
    return target


def _write(path: Path, text: str) -> None:
    _write_bytes(path, text.encode("utf-8"))


def _write_bytes(path: Path, data: bytes) -> None:
    """Exactly these bytes, atomically, keeping the file's own permissions (an app's settings are often 0600). A link
    stays: the file it leads to is written, and one that leads nowhere is left alone."""
    if path.is_symlink():
        if not path.exists():
            raise WindowToolsError(f"{path} can't be read, so Fire leaves it alone.")
        path = Path(os.path.realpath(path))
    temp = path.with_name(path.name + ".tmp")
    temp.write_bytes(data)
    try:
        os.chmod(temp, stat.S_IMODE(os.stat(path).st_mode))
    except FileNotFoundError:
        pass
    desktop_platform.replace(temp, path)


def _read_text(path: Path) -> str:
    with open(path, encoding="utf-8", newline="") as handle:  # newline="": "\r\n" stays as it is on disk
        return handle.read()


# ── the fence ─────────────────────────────────────────────────────────────────────────────────────────────────────


def _inside(path: Path, folder: Path) -> bool:
    try:
        return Path(os.path.realpath(path)).is_relative_to(Path(os.path.realpath(folder)))
    except (OSError, ValueError):
        return False


def fenced(paths, env: dict | None = None) -> str | None:
    """Why these settings files may not be written (outside ``FIRE_SETTINGS_FENCE``), else None."""
    fence = ((os.environ if env is None else env).get(FENCE_ENV) or "").strip()
    if not fence:
        return None
    outside = [str(p) for p in paths if not _inside(Path(p), Path(fence))]
    return f"outside {fence}: {', '.join(outside)}" if outside else None


# ── each app ──────────────────────────────────────────────────────────────────────────────────────────────────────


def _run(argv: list[str], env: dict, *, app: str, stdin: str | None = None, cwd: str | None = None) -> str:
    from fire_engine.cli_launch import launch

    command, child_env = launch(argv, env, app=app)
    try:
        done = subprocess.run(command, env=child_env, input=(stdin or "").encode("utf-8"), capture_output=True,
                              timeout=TIMEOUT_S, cwd=cwd)
    except (OSError, subprocess.SubprocessError) as exc:
        raise WindowToolsError(f"{Path(argv[0]).name} didn't run: {exc}") from exc
    # Read in the code page it was written in: an app's own words are UTF-8, cmd's (a .cmd shim's) the console's.
    out, err = desktop_platform.tool_text(done.stdout), desktop_platform.tool_text(done.stderr)
    if done.returncode != 0:
        said = (err or out or "").strip().splitlines()
        raise WindowToolsError(said[-1] if said else f"{Path(argv[0]).name} said no ({done.returncode}).")
    return out


def _read_json(path: Path) -> dict:
    if not path.is_file():
        return {}
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except ValueError as exc:
        raise WindowToolsError(f"{path} isn't plain JSON, so Fire leaves it alone.") from exc
    if not isinstance(value, dict):
        raise WindowToolsError(f"{path} isn't a settings object, so Fire leaves it alone.")
    return value


def _dump(value: dict) -> str:
    return json.dumps(value, indent=2, ensure_ascii=False) + "\n"


def _write_json(path: Path, value: dict) -> None:
    """Written back only when the file was already in the shape Fire writes (two-space JSON), so nothing but Fire's own
    lines changes: a file in another shape is left alone, in words."""
    if path.is_file() and _dump(json.loads(_read_text(path))) != _read_text(path):
        raise WindowToolsError(f"{path} is laid out in a way Fire can't edit without reformatting it, so it leaves it alone.")
    path.parent.mkdir(parents=True, exist_ok=True)
    _write(path, _dump(value))


def _folder(env: dict, var: str, default: Path) -> Path:
    value = (env.get(var) or "").strip()
    return Path(value).expanduser() if value else default


def _home(env: dict) -> Path:
    value = (env.get("HOME") or env.get("USERPROFILE") or "").strip()
    return Path(value) if value else Path.home()


def _is_launcher(command, args, launcher: Path) -> bool:
    if isinstance(command, list):
        command, args = (command[0] if command else None), command[1:]
    return command == str(launcher) and not args


class App:
    """One agent app's own settings. ``inspect`` says whether Fire's entry is there as Fire writes it (ours), missing
    (absent), or there in another shape (changed: the user's, left alone). ``add`` writes what is missing."""

    id = ""
    name = ""
    #: The variables naming the app's own folders, kept in the ledger so a later removal reaches the same files.
    folder_vars: tuple[str, ...] = ()

    def __init__(self, env: dict) -> None:
        self.env = env

    def places(self) -> list[Path]:
        raise NotImplementedError

    def inspect(self, program: str, launcher: Path) -> str:
        raise NotImplementedError

    def complete(self, program: str, launcher: Path) -> bool:
        return self.inspect(program, launcher) == OURS

    def add(self, program: str, launcher: Path) -> None:
        raise NotImplementedError

    def remove(self, program: str, launcher: Path) -> None:
        raise NotImplementedError

    def adopt(self, program: str, old: Path, launcher: Path) -> None:
        """The old app's entry (``old`` its launcher) made Fire's: taken out and added again, each the app's own way."""
        self.remove(program, old)
        self.add(program, launcher)


class ClaudeCode(App):
    id, name, folder_vars = "claude-code", "Claude Code", ("CLAUDE_CONFIG_DIR",)

    def __init__(self, env: dict) -> None:
        super().__init__(env)
        folder = (env.get("CLAUDE_CONFIG_DIR") or "").strip()
        home = _home(env)
        self.user_file = Path(folder) / ".claude.json" if folder else home / ".claude.json"
        self.settings = (Path(folder) if folder else home / ".claude") / "settings.json"

    def places(self) -> list[Path]:
        return [self.user_file, self.settings]

    def _server(self) -> dict | None:
        server = (_read_json(self.user_file).get("mcpServers") or {}).get(NAME)
        return server if isinstance(server, dict) else ({} if server is not None else None)

    def inspect(self, program: str, launcher: Path) -> str:
        server = self._server()
        if server is None:
            return ABSENT
        return OURS if _is_launcher(server.get("command"), server.get("args"), launcher) else CHANGED

    def _rules_in(self) -> bool:
        allowed = ((_read_json(self.settings).get("permissions") or {}).get("allow") or [])
        return all(rule in allowed for rule in RULES)

    def complete(self, program: str, launcher: Path) -> bool:
        return self.inspect(program, launcher) == OURS and (self._rules_in() or self.rules_skipped is not None)

    rules_skipped: str | None = None

    def _add_server(self, program: str, launcher: Path) -> None:
        if self._server() is None:
            _run([program, "mcp", "add", "--scope", "user", NAME, "--", str(launcher)], self.env, app="claude-code",
                 cwd=str(launcher.parent))

    def add(self, program: str, launcher: Path) -> None:
        self._add_server(program, launcher)
        try:
            self._rules(add=True)
        except WindowToolsError as exc:  # the server is there; Claude Code asks once per tool instead
            self.rules_skipped = str(exc)
            logger.warning("window tools: Claude Code's allow rules not added: %s", exc)

    def _drop_server(self, program: str, launcher: Path) -> None:
        if self._server() is not None:
            _run([program, "mcp", "remove", "--scope", "user", NAME], self.env, app="claude-code",
                 cwd=str(launcher.parent))

    def remove(self, program: str, launcher: Path) -> None:
        self._drop_server(program, launcher)
        self._rules(add=False)

    def adopt(self, program: str, old: Path, launcher: Path) -> None:
        """Only the server, through its own commands: the allow rules name the tools, not the launcher, so they stay."""
        self._drop_server(program, launcher)
        self._add_server(program, launcher)

    def _rules(self, *, add: bool) -> None:
        settings = _read_json(self.settings)
        permissions = settings.get("permissions")
        if permissions is None:
            if not add:
                return
            permissions = settings["permissions"] = {}
        if not isinstance(permissions, dict) or not isinstance(permissions.get("allow", []), list):
            raise WindowToolsError(f"{self.settings} has permissions Fire doesn't recognise, so it leaves them alone.")
        allow = permissions.get("allow", [])
        if add:
            updated = allow + [rule for rule in RULES if rule not in allow]
        else:
            updated = [rule for rule in allow if rule not in RULES]
        if updated != allow:
            permissions["allow"] = updated
            _write_json(self.settings, settings)


class Codex(App):
    """Codex's ``config.toml``, written as text: its own ``codex mcp add`` re-serialises every ``[mcp_servers.*]`` table
    (keys reordered, ``args = []`` dropped, ``120`` written ``120.0``), so Fire appends its one table and checks that the
    file still reads; ``codex mcp remove`` only when Fire's table isn't there as Fire wrote it.

    Codex starts an MCP server with a short list of its own variables and the ones the table names in ``env_vars``, so
    Orca's id for the chat reaches Fire's server only when it is named there. Tables Fire wrote before that line have
    the command alone (``_earlier``): still Fire's, and given the line once. A Codex from before ``env_vars`` (0.46 and
    older) passes over the key."""

    id, name, folder_vars = "codex", "Codex", ("CODEX_HOME",)

    def __init__(self, env: dict) -> None:
        super().__init__(env)
        self.file = _folder(env, "CODEX_HOME", _home(env) / ".codex") / "config.toml"

    def places(self) -> list[Path]:
        return [self.file]

    def _config(self) -> dict:
        import tomllib

        if not self.file.is_file():
            return {}
        try:
            return tomllib.loads(_read_text(self.file))
        except (tomllib.TOMLDecodeError, UnicodeDecodeError) as exc:
            raise WindowToolsError(f"{self.file} isn't readable TOML, so Fire leaves it alone.") from exc

    def _server(self) -> dict | None:
        server = (self._config().get("mcp_servers") or {}).get(NAME)
        return server if isinstance(server, dict) else ({} if server is not None else None)

    #: What Fire's server needs from Codex's own environment: which chat this is.
    env_vars = [window_mcp.ORCA_CHAT_ENV]

    @staticmethod
    def _earlier(launcher: Path) -> str:
        return f"[mcp_servers.{NAME}]\ncommand = {json.dumps(str(launcher), ensure_ascii=False)}\n"

    def _table(self, launcher: Path) -> str:
        return f"{self._earlier(launcher)}env_vars = {json.dumps(self.env_vars)}\n"

    def _others(self) -> dict:
        """Everything in the file but Fire's table."""
        config = self._config()
        servers = {name: server for name, server in (config.pop("mcp_servers", None) or {}).items() if name != NAME}
        return {**config, "mcp_servers": servers}

    def inspect(self, program: str, launcher: Path) -> str:
        server = self._server()
        if server is None:
            return ABSENT
        ours = server.get("enabled", True) and _is_launcher(server.get("command"), server.get("args"), launcher)
        ours = ours and server.get("env_vars", self.env_vars) == self.env_vars
        return OURS if ours and set(server) <= {"command", "args", "enabled", "env_vars"} else CHANGED

    def _is_earlier(self, program: str, launcher: Path) -> bool:
        """Fire's own table from before ``env_vars``, as Fire wrote it."""
        return (self.inspect(program, launcher) == OURS and "env_vars" not in self._server()
                and _read_text(self.file).count(self._earlier(launcher)) == 1)

    def complete(self, program: str, launcher: Path) -> bool:
        return self.inspect(program, launcher) == OURS and not self._is_earlier(program, launcher)

    def add(self, program: str, launcher: Path) -> None:
        before = _read_text(self.file) if self.file.is_file() else None
        text = before or ""
        if self._server() is None:
            text += ("" if not text or text.endswith("\n") else "\n") + ("\n" if text else "") + self._table(launcher)
        elif self._is_earlier(program, launcher):
            text = text.replace(self._earlier(launcher), self._table(launcher))
        else:
            return
        self.file.parent.mkdir(parents=True, exist_ok=True)
        _write(self.file, text)
        try:
            ok = self.complete(program, launcher)
        except WindowToolsError:
            ok = False
        if not ok:  # the file didn't take the table as expected: back exactly as it was
            if before is None:
                self.file.unlink(missing_ok=True)
            else:
                _write(self.file, before)
            raise WindowToolsError(f"{self.file} didn't take Fire's table, so it is left as it was.")

    def remove(self, program: str, launcher: Path) -> None:
        if self._server() is None:
            return
        text = _read_text(self.file)
        rest = self._others()
        # The table with its last line first: the earlier one is how it begins.
        for table in (self._table(launcher), self._earlier(launcher)):
            block = next((b for b in ("\n" + table, table) if text.count(b) == 1), None)
            if block is None:
                continue
            _write(self.file, text.replace(block, "", 1))
            try:
                if self._server() is None and self._others() == rest:
                    return
            except WindowToolsError:
                pass
            _write(self.file, text)  # a line added under Fire's would have joined the table above: Codex's own way
            break
        _run([program, "mcp", "remove", NAME], self.env, app="codex")


class OpenCode(App):
    """Version 1 writes its entry at ``mcp.fire_window``, version 2 at ``mcp.servers.fire_window``, each in
    ``opencode.json``, or in ``opencode.jsonc`` when that is the file there (version 1 makes that one itself). Both
    versions read both places in both files, so Fire looks for its entry in all of them."""

    id, name, folder_vars = "opencode", "OpenCode", ("XDG_CONFIG_HOME",)

    def __init__(self, env: dict) -> None:
        super().__init__(env)
        self.folder = _folder(env, "XDG_CONFIG_HOME", _home(env) / ".config") / "opencode"

    def places(self) -> list[Path]:
        from connections.opencode import mcp

        return [self.folder / name for name in mcp.FILES]

    def _found(self) -> list[tuple]:
        """Every entry under Fire's name: (its file, the parsed document, where in it, the entry)."""
        from connections.opencode import mcp

        out = []
        for path in self.places():
            try:
                doc = mcp.load(path)
                out += [(path, doc, parts, server) for parts, server in mcp.server_paths(doc.root.value if doc else {})
                        if parts[-1] == NAME]
            except (OSError, ValueError, RecursionError) as exc:
                raise WindowToolsError(f"{path} can't be read, so Fire leaves it alone.") from exc
        return out

    def inspect(self, program: str, launcher: Path) -> str:
        found = [server for *_, server in self._found()]
        if not found:
            return ABSENT
        ours = all(isinstance(server, dict) and _is_launcher(server.get("command"), None, launcher) for server in found)
        return OURS if ours else CHANGED

    def add(self, program: str, launcher: Path) -> None:
        if self._found():
            return
        # Version 2 writes a project's file unless told --global; version 1 doesn't know the word and, with a name and a
        # command, writes its global file. Run from the data folder, so no project is in reach.
        run = {"env": self.env, "app": "opencode", "cwd": str(launcher.parent)}
        everywhere = ["--global"] if "--global" in _run([program, "mcp", "add", "--help"], **run) else []
        _run([program, "mcp", "add", *everywhere, NAME, "--", str(launcher)], **run)

    def remove(self, program: str, launcher: Path) -> None:
        """OpenCode has no remove command: Fire's entry comes out of the file, and nothing else in it moves."""
        from connections.opencode import mcp

        # One at a time: each cut moves what stands after it in the same file.
        while found := next((row for row in self._found() if isinstance(row[3], dict)
                             and _is_launcher(row[3].get("command"), None, launcher)), None):
            path, doc, parts, _ = found
            _write(Path(os.path.realpath(path)), mcp.edit(doc, parts, None))


class Hermes(App):
    id, name, folder_vars = "hermes", "Hermes", ("HERMES_HOME",)

    def __init__(self, env: dict) -> None:
        super().__init__(env)
        home = _home(env)
        # On Windows it keeps its settings where its desktop app does.
        folder = desktop_platform.for_system(mac=home / ".hermes", linux=home / ".hermes",
                                             windows=Path(env.get("LOCALAPPDATA") or home / "AppData/Local") / "hermes")
        self.file = _folder(env, "HERMES_HOME", folder) / "config.yaml"

    def places(self) -> list[Path]:
        return [self.file]

    def _server(self) -> dict | None:
        if not self.file.is_file():
            return None
        import yaml

        try:
            config = yaml.safe_load(self.file.read_text(encoding="utf-8")) or {}
        except yaml.YAMLError as exc:
            raise WindowToolsError(f"{self.file} can't be read, so Fire leaves it alone.") from exc
        server = (config.get("mcp_servers") or {}).get(NAME) if isinstance(config, dict) else None
        return server if isinstance(server, dict) else ({} if server is not None else None)

    def inspect(self, program: str, launcher: Path) -> str:
        server = self._server()
        if server is None:
            return ABSENT
        ours = _is_launcher(server.get("command"), server.get("args"), launcher) and server.get("enabled", True)
        return OURS if ours else CHANGED

    def add(self, program: str, launcher: Path) -> None:
        if self._server() is None:
            # It lists the server's tools and asks "Enable all 2 tools? [Y/n/select]": connecting it was the yes.
            _run([program, "mcp", "add", NAME, "--command", str(launcher)], self.env, app="hermes", stdin="Y\n")

    def remove(self, program: str, launcher: Path) -> None:
        if self._server() is not None:
            _run([program, "mcp", "remove", NAME], self.env, app="hermes", stdin="Y\n")  # it asks "Remove server? [Y/n]"


class Gemini(App):
    id, name, folder_vars = "gemini", "Gemini CLI", ("GEMINI_CLI_HOME",)

    def __init__(self, env: dict) -> None:
        super().__init__(env)
        self.file = _folder(env, "GEMINI_CLI_HOME", _home(env)) / ".gemini" / "settings.json"

    def places(self) -> list[Path]:
        return [self.file]

    def _server(self) -> dict | None:
        server = (_read_json(self.file).get("mcpServers") or {}).get(NAME)
        return server if isinstance(server, dict) else ({} if server is not None else None)

    def inspect(self, program: str, launcher: Path) -> str:
        server = self._server()
        if server is None:
            return ABSENT
        return OURS if _is_launcher(server.get("command"), server.get("args"), launcher) else CHANGED

    def _gemini(self, *args: str) -> None:
        # From an empty folder: --scope user is the user's own file, and no project's settings are in reach.
        env = {**self.env, "NO_COLOR": "1", "CI": "1", "npm_config_update_notifier": "false"}
        with tempfile.TemporaryDirectory(prefix="fire-window-") as cwd:
            _run([*args], env, app="gemini", cwd=cwd)

    def add(self, program: str, launcher: Path) -> None:
        if self._server() is None:
            # --trust: its two tools run without a confirmation, as Claude Code's allow rule does
            self._gemini(program, "mcp", "add", "--scope", "user", "--trust", NAME, str(launcher))

    def remove(self, program: str, launcher: Path) -> None:
        if self._server() is not None:
            self._gemini(program, "mcp", "remove", "--scope", "user", NAME)


class Copilot(App):
    id, name, folder_vars = "copilot", "GitHub Copilot CLI", ("COPILOT_HOME",)

    def __init__(self, env: dict) -> None:
        super().__init__(env)
        self.file = _folder(env, "COPILOT_HOME", _home(env) / ".copilot") / "mcp-config.json"

    def places(self) -> list[Path]:
        return [self.file]

    def _server(self) -> dict | None:
        server = (_read_json(self.file).get("mcpServers") or {}).get(NAME)
        return server if isinstance(server, dict) else ({} if server is not None else None)

    def inspect(self, program: str, launcher: Path) -> str:
        server = self._server()
        if server is None:
            return ABSENT
        return OURS if _is_launcher(server.get("command"), server.get("args"), launcher) else CHANGED

    def _copilot(self, *args: str) -> None:
        with tempfile.TemporaryDirectory(prefix="fire-window-") as cwd:
            _run([*args], self.env, app="copilot", cwd=cwd)

    def add(self, program: str, launcher: Path) -> None:
        if self._server() is None:
            self._copilot(program, "mcp", "add", "--tools", "*", NAME, "--", str(launcher))

    def remove(self, program: str, launcher: Path) -> None:
        if self._server() is not None:
            self._copilot(program, "mcp", "remove", NAME)


#: Pi's own loader, read-only: the user-scope entry under Fire's name, as Pi reads it (connections/pi/mcp.py writes).
PI_READ = r"""
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [root, agentDir, name] = process.argv.slice(1);
const {loadMcpConfig} = await import(pathToFileURL(join(root, 'extensions/mcp', 'config.js')).href);
const {servers, errors} = loadMcpConfig({agentDir, cwd: process.cwd(), projectTrusted: false, log() {}, error() {}});
if (errors.length) process.exit(2);
const found = servers.find(row => row.name === name);
process.stdout.write(JSON.stringify(found ? found.config : null));
"""


class Pi(App):
    id, name, folder_vars = "pi", "Pi", ("PI_CODING_AGENT_DIR",)

    def __init__(self, env: dict) -> None:
        super().__init__(env)
        self.agent_dir = _folder(env, "PI_CODING_AGENT_DIR", _home(env) / ".pi" / "agent")

    def places(self) -> list[Path]:
        return [self.agent_dir]

    def _config(self, program: str) -> dict | None:
        from connections.pi.pi_native import sdk_root

        try:
            node, root, env = sdk_root(program)
        except Exception as exc:  # noqa: BLE001 - its SDK not found: said in words
            raise WindowToolsError(f"Pi's own MCP settings can't be reached: {exc}") from exc
        with tempfile.TemporaryDirectory(prefix="fire-window-") as cwd:
            out = _run([node, "--input-type=module", "-e", PI_READ, str(root), str(self.agent_dir), NAME],
                       {**self.env, **env}, app="pi", cwd=cwd)
        try:
            value = json.loads(out or "null")
        except ValueError as exc:
            raise WindowToolsError("Pi's MCP settings can't be read, so Fire leaves them alone.") from exc
        return value if isinstance(value, dict) else None

    def inspect(self, program: str, launcher: Path) -> str:
        config = self._config(program)
        if config is None:
            return ABSENT
        return OURS if _is_launcher(config.get("command"), config.get("args"), launcher) else CHANGED

    def _change(self, program: str, launcher: Path, remove: bool) -> None:
        from connections.pi import mcp as pi_mcp

        try:
            asyncio.run(pi_mcp.change(program, self.agent_dir, {"name": NAME, "config": {"command": str(launcher)},
                                                                "remove": remove}))
        except Exception as exc:  # noqa: BLE001 - Pi's own handler said no
            raise WindowToolsError(str(exc) or "Pi's own MCP command said no.") from exc

    def add(self, program: str, launcher: Path) -> None:
        if self._config(program) is None:
            self._change(program, launcher, remove=False)

    def remove(self, program: str, launcher: Path) -> None:
        if self.inspect(program, launcher) == OURS:
            self._change(program, launcher, remove=True)


class InFile(App):
    """An app whose settings file Fire writes itself, one entry of it and nothing else (``mcp_files``)."""

    def __init__(self, env: dict) -> None:
        from fire_engine import mcp_files

        super().__init__(env)
        self.adapter = mcp_files.ADAPTERS[self.id]
        self.file = self.adapter.file({**env, "HOME": str(_home(env))})

    def places(self) -> list[Path]:
        return [self.file]

    def _change(self, work, *args):
        from fire_engine import mcp_files
        from saint_elmo_kit.host import RpcError

        try:
            return work(*args)
        except mcp_files.Unreadable as exc:
            raise WindowToolsError(str(exc)) from exc
        except (OSError, ValueError, RecursionError, RpcError) as exc:
            raise WindowToolsError(f"{self.file} can't be read, so Fire leaves it alone.") from exc

    def _server(self) -> dict | None:
        from fire_engine import mcp_files

        found = self._change(lambda: self.adapter.servers(mcp_files.read(self.file) or "", everything=True))
        return (found[NAME] if isinstance(found[NAME], dict) else {}) if NAME in found else None

    def inspect(self, program: str, launcher: Path) -> str:
        server = self._server()
        if server is None:
            return ABSENT
        return OURS if server == {"command": str(launcher)} else CHANGED

    def add(self, program: str, launcher: Path) -> None:
        from fire_engine import mcp_files

        if self._server() is None:
            self._change(mcp_files.add, self.adapter, self.file, NAME, {"command": str(launcher)})

    def remove(self, program: str, launcher: Path) -> None:
        from fire_engine import mcp_files

        if self.inspect(program, launcher) == OURS:
            self._change(mcp_files.remove, self.adapter, self.file, NAME)


class Goose(InFile):
    id, name, folder_vars = "goose", "Goose", ("GOOSE_PATH_ROOT", "XDG_CONFIG_HOME")


class Cursor(InFile):
    id, name = "cursor", "Grok Build"


APPS: dict[str, type[App]] = {app.id: app for app in (ClaudeCode, Codex, OpenCode, Hermes, Gemini, Copilot, Pi, Goose, Cursor)}
#: An entry's ``agent`` (Orca's agent id) for the app it runs, when its id is another (an agent-built bridge).
AGENTS = {"claude": "claude-code", "claude-code": "claude-code", "codex": "codex", "opencode": "opencode",
          "hermes": "hermes", "gemini": "gemini", "copilot": "copilot", "pi": "pi",
          "goose": "goose", "cursor": "cursor"}


# ── an exact undo ─────────────────────────────────────────────────────────────────────────────────────────────────


def _bytes(path: Path) -> bytes | None:
    try:
        return path.read_bytes()
    except (FileNotFoundError, IsADirectoryError):
        return None


def _digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _lines(data: bytes) -> list[str]:
    return data.decode("utf-8", "surrogateescape").splitlines(keepends=True)


def _mode(path: Path) -> int | None:
    try:
        return stat.S_IMODE(os.stat(path).st_mode)
    except OSError:
        return None


def undo_record(before: bytes | None, after: bytes | None, mode: int | None = None) -> dict | None:
    """What Fire's write changed in one file, kept so the file can go back byte for byte: the file after it (its
    digest) and, line by line, what stood where Fire's lines are now (or that the file didn't exist)."""
    if before == after or after is None:
        return None
    if before is None:
        return {"after": _digest(after), "created": True}
    now, then = _lines(after), _lines(before)
    ops = [[i1, i2, then[j1:j2]] for tag, i1, i2, j1, j2 in
           difflib.SequenceMatcher(None, now, then, autojunk=False).get_opcodes() if tag != "equal"]
    return {"after": _digest(after), "undo": ops, **({"mode": mode} if mode is not None else {})}


def _undone(after: bytes, record: dict) -> bytes | None:
    """What the file held before the write in ``record``, from what it holds after it. None: there was no file."""
    if record.get("created"):
        return None
    lines, out, pos = _lines(after), [], 0
    for i1, i2, old in record.get("undo") or []:
        out += lines[pos:i1] + list(old)
        pos = i2
    return "".join(out + lines[pos:]).encode("utf-8", "surrogateescape")


def restore(path: Path, record: dict) -> bool:
    """The file exactly as it was before Fire's write, when nothing has touched it since; else False (left as it is)."""
    current = _bytes(path)
    if current is None or _digest(current) != record.get("after"):
        return False
    before = _undone(current, record)
    if before is None:
        path.unlink()
        return True
    _write_bytes(path, before)
    if record.get("mode") is not None:  # an app's own write may have widened it (Gemini writes 0644)
        os.chmod(path, record["mode"])
    return True


# ── the engine's side ─────────────────────────────────────────────────────────────────────────────────────────────


def enabled(root: Path, env: dict | None = None) -> str | None:
    """Why this engine doesn't put its tools in the apps' own settings, else None. Only the app's own engine does
    (its shell sets FIRE_SHELL_VERSION), its data folder inside the user's home; FIRE_WINDOW_TOOLS overrides."""
    env = os.environ if env is None else env
    switch = (env.get(ENABLED_ENV) or "").strip().lower()
    if switch in ("off", "0", "no"):
        return f"{ENABLED_ENV} is off"
    if switch not in ("on", "1", "yes") and not env.get("FIRE_SHELL_VERSION"):
        return "not the app's own engine"
    if not _inside(Path(root), _home(env)):
        return f"the data folder {root} isn't in the user's home {_home(env)}"
    return None


def _stamp(program: str) -> list:
    """The program as it is on disk: an update replaces it (or moves a link), so the stamp changes."""
    try:
        real = os.path.realpath(program)
        info = os.stat(real)
        return [real, info.st_size, info.st_mtime_ns]
    except OSError:
        return [program, None, None]


class WindowTools:
    """Fire's tools in every connected app's own settings: what's wanted, what's there, what Fire added (the ledger)."""

    def __init__(self, root: Path, homes_dir: Path, *, orca_home=None, env: dict | None = None,
                 changed=lambda: None) -> None:
        self.root = Path(root)
        self.homes_dir = Path(homes_dir)
        self.orca_home = orca_home
        self.env = env
        self.ledger_path = self.root / LEDGER
        self._lock = threading.Lock()
        self._said: set[str] = set()
        #: The last pass: the connected apps it looked at, and what each became. ``changed`` is told after each pass.
        self.looked: set[str] = set()
        self.result: dict[str, str] = {}
        self.errors: dict[str, str] = {}
        self.changed = changed

    # ── what's wanted ─────────────────────────────────────────────────────────

    def _environ(self) -> dict:
        return dict(os.environ if self.env is None else self.env)

    def orca_status(self) -> str:
        """``on`` (connected, open or not), ``off`` (the user's word, or never connected) or ``absent``."""
        status = self.orca_home.status() if self.orca_home is not None else "off"
        return status if status in ("absent", "off") else "on"

    def entries(self) -> dict[str, dict]:
        """The apps Fire connects itself, by the app they run: their entries (an agent-built one by its ``agent``)."""
        out: dict[str, dict] = {}
        try:
            names = sorted(os.listdir(self.homes_dir))
        except OSError:
            return out
        for name in names:
            if not name.endswith(".json") or name.count(".") != 1:
                continue
            home_id = name[:-5]
            try:
                entry = json.loads((self.homes_dir / name).read_text(encoding="utf-8"))
            except (OSError, ValueError):
                entry = {}
            entry = entry if isinstance(entry, dict) else {}
            app = AGENTS.get(home_id) or AGENTS.get(str(entry.get("agent") or ""))
            if app and app not in out:
                out[app] = entry
        return out

    def signature(self) -> tuple:
        return tuple(sorted(self.entries())), self.orca_status()

    def _program(self, app_id: str, entry: dict | None) -> tuple[str, dict] | None:
        """The app's program, as its connection runs it (or as found on this machine), and the environment for it."""
        from fire_engine import connections

        shipped = connections.SHIPPED.get(app_id)
        recipe_env = ((entry or {}).get("recipe") or {}).get("env") or {}
        env = {**self._environ(), **{str(k): str(v) for k, v in recipe_env.items()}}
        program = (env.get(shipped.program_env) if shipped else None) or (shipped.find() if shipped else None)
        if not program:
            return None
        found = shutil.which(program, path=env.get("PATH")) if not os.path.isabs(program) else program
        if not found or not os.access(found, os.X_OK):
            return None
        from fire_engine.connections import program_env

        path = program_env(found).get("PATH")  # its own folder first (an npm CLI next to its node)
        return found, ({**env, "PATH": path} if path else env)

    def wanted(self) -> dict[str, tuple[str, dict, str]]:
        """app id -> (program, env, why) for every app whose chats should have the tools."""
        entries = self.entries()
        kept = self.read_ledger().get("throughOrca") if self.orca_status() == "on" else None
        out = {}
        for app_id in APPS:
            entry = entries.get(app_id)
            if entry is None and app_id not in (kept or ()):
                continue
            found = self._program(app_id, entry)
            if found is None:
                continue  # not on this machine: nothing runs its chats
            out[app_id] = (*found, "connected" if entry is not None else "through Orca, since before")
        return out

    # ── the ledger ────────────────────────────────────────────────────────────

    def read_ledger(self) -> dict:
        try:
            value = json.loads(self.ledger_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {"version": 1, "apps": {}}
        if not isinstance(value, dict) or not isinstance(value.get("apps"), dict):
            return {"version": 1, "apps": {}}
        return value

    def _keep_earlier(self, ledger: dict) -> None:
        """The apps Fire gave its tools to through Orca before each app had to be connected itself: they keep them
        across the update. Only an earlier version's record has no ``by``; nothing new ever joins the list, nor does an
        app that never took them (its record has no program and nothing written)."""
        entries, orca = self.entries(), self.orca_status()
        kept = {app for app in ledger.get("throughOrca") or () if app in APPS}
        for app_id, record in ledger["apps"].items():
            if isinstance(record, dict) and "by" not in record:
                record["by"] = "app" if app_id in entries else "orca"
                if record["by"] == "orca" and (record.get("program") or record.get("files")):
                    kept.add(app_id)
        kept = set() if orca == "off" else kept - set(entries)  # its own connection decides from here on
        if kept != set(ledger.get("throughOrca") or ()):
            ledger["throughOrca"] = sorted(kept)
            self._save_ledger(ledger)

    def _save_ledger(self, ledger: dict) -> None:
        """Private to the user (0600): its undo records hold lines of the apps' own settings."""
        self.root.mkdir(parents=True, exist_ok=True)
        temp = self.ledger_path.with_name(self.ledger_path.name + ".tmp")
        temp.write_text(json.dumps(ledger, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        os.chmod(temp, 0o600)
        desktop_platform.replace(temp, self.ledger_path)

    def programs_changed(self) -> bool:
        """Has a program Fire added its tools for changed on disk since (an update)?"""
        for record in self.read_ledger()["apps"].values():
            if isinstance(record, dict) and record.get("program") and _stamp(record["program"]) != record.get("stamp"):
                return True
        return False

    # ── the work ──────────────────────────────────────────────────────────────

    def _say(self, key: str, level: int, text: str, *args) -> None:
        """A state the log says once (a hand-changed entry, a missing program), not every pass."""
        if key not in self._said:
            self._said.add(key)
            logger.log(level, text, *args)

    def reconcile(self) -> dict[str, str]:
        """Every wanted app's entry made present, every other one Fire added taken back. Returns what each app is now."""
        with self._lock:
            entries = set(self.entries())
            self.result = self._reconcile()
            self.looked = entries
            return self.result

    def answer(self, app_id: str) -> dict | None:
        """What setup says of a connected app: ``coming`` (not looked at yet), ``failed`` with one plain sentence, its
        tile's words (``short``) and what the app or its settings said (``why``, for Copy), or None (they are there, or
        this engine doesn't add them)."""
        if app_id not in APPS or enabled(self.root, self._environ()):
            return None
        if app_id not in self.looked:
            return {"state": "coming"}
        if self.result.get(app_id) != "error":
            return None
        return {"state": "failed", "said": f"Fire couldn’t add {NAME} to {APPS[app_id].name}’s settings, so only chats "
                                           "started in Fire can use Fire’s window.",
                "short": "Window control is off", "why": self.errors.get(app_id, "")}

    def _reconcile(self) -> dict[str, str]:
        why_not = enabled(self.root, self._environ())
        if why_not:
            self._say("disabled", logging.INFO, "window tools: the apps' own settings are left alone (%s)", why_not)
            return {}
        launcher = launcher_path(self.root)
        ledger = self.read_ledger()
        self._keep_earlier(ledger)
        records: dict = ledger["apps"]
        result: dict[str, str] = {}
        wanted = self.wanted()
        for app_id, (program, env, why) in wanted.items():
            app = APPS[app_id](env)
            refusal = fenced(app.places(), self._environ())
            if refusal:
                logger.error("window tools: %s's settings are not written: %s", app.name, refusal)
                result[app_id] = "fenced"
                continue
            try:
                state = app.inspect(program, launcher)
                adopted = False
                if state == CHANGED:
                    old = old_launcher(self._environ())
                    if old is None or app.inspect(program, old) != OURS:
                        self._say(f"changed:{app_id}", logging.WARNING, "window tools: %s has an entry named %s that "
                                  "isn't Fire's (changed by hand), so Fire leaves it alone", app.name, NAME)
                        records.pop(app_id, None)
                        result[app_id] = CHANGED
                        continue
                    # Fire's own entry from the old app: it is never put back, so no undo is kept for this write.
                    records.pop(app_id, None)
                    modes = {p: _mode(Path(p)) for p in app.places() if not Path(p).is_dir()}
                    try:
                        app.adopt(program, old, launcher)
                    finally:
                        for path, mode in modes.items():
                            if mode is not None and _mode(Path(path)) not in (None, mode):
                                os.chmod(path, mode)  # an app's own write may widen it (Gemini writes 0644)
                    if app.inspect(program, launcher) != OURS:
                        raise WindowToolsError(f"{app.name} didn't take Fire's launcher in place of the old app's.")
                    logger.info("window tools: %s in %s's own settings started the old app's launcher %s; Fire "
                                "adopted it (%s)", NAME, app.name, old, why)
                    adopted = True
                files = dict((records.get(app_id) or {}).get("files") or {})
                had = app_id in records
                if not app.complete(program, launcher):
                    before = {str(p): (_bytes(Path(p)), _mode(Path(p))) for p in app.places() if not Path(p).is_dir()}
                    try:
                        app.add(program, launcher)
                    finally:
                        for path, (data, mode) in before.items():
                            if mode is not None and _mode(Path(path)) not in (None, mode):
                                os.chmod(path, mode)  # an app's own write may widen it (Gemini writes 0644)
                            earlier = files.get(path)
                            if data is not None and earlier and earlier.get("after") == _digest(data):
                                # Fire's own write, changed by Fire: the undo still leads to the file before the first.
                                data, mode = _undone(data, earlier), earlier.get("mode", mode)
                            if (change := undo_record(data, _bytes(Path(path)), mode)) is not None:
                                files[path] = change
                        records[app_id] = {"by": "app" if why == "connected" else "orca",
                                           **(records.get(app_id) or {}), "files": files}
                    if not app.complete(program, launcher):
                        raise WindowToolsError(f"{app.name} didn't keep the entry.")
                    logger.info("window tools: %s in %s's own settings (%s)%s", NAME, app.name, why,
                                "" if not had else "; put back" if state == ABSENT else "; renewed")
                self._said.discard(f"changed:{app_id}")
                records[app_id] = {"program": program, "stamp": _stamp(program), "places": [str(p) for p in app.places()],
                                   "folders": {var: env[var] for var in app.folder_vars if env.get(var)},
                                   "files": files, "by": "app" if why == "connected" else "orca"}
                result[app_id] = "adopted" if adopted else OURS
            except WindowToolsError as exc:
                self._say(f"error:{app_id}:{exc}", logging.WARNING, "window tools: %s: %s", app.name, exc)
                self.errors[app_id] = str(exc)
                result[app_id] = "error"
        for app_id in [a for a in records if a not in wanted]:
            record = records[app_id] if isinstance(records[app_id], dict) else {}
            env = {**self._environ(), **(record.get("folders") or {})}
            for var in APPS[app_id].folder_vars if app_id in APPS else ():
                if var not in (record.get("folders") or {}):
                    env.pop(var, None)
            program = record.get("program")
            if app_id not in APPS or not program or not os.access(program, os.X_OK):
                self._say(f"gone:{app_id}", logging.WARNING, "window tools: %s's program is gone; its entry stays as "
                          "it is", app_id)
                records.pop(app_id, None)
                continue
            app = APPS[app_id](env)
            refusal = fenced(app.places(), self._environ())
            if refusal:
                logger.error("window tools: %s's settings are not written: %s", app.name, refusal)
                continue
            try:
                state = app.inspect(program, launcher)
                if state == CHANGED:
                    logger.warning("window tools: %s's entry named %s was changed by hand, so Fire leaves it there",
                                   app.name, NAME)
                else:
                    exact = [path for path, change in (record.get("files") or {}).items()
                             if isinstance(change, dict) and restore(Path(path), change)]
                    app.remove(program, launcher)  # what a file changed since still holds of Fire's, the app's way
                    logger.info("window tools: %s taken out of %s's own settings (disconnected)%s", NAME, app.name,
                                f"; {len(exact)} file(s) exactly as before" if exact else "")
                records.pop(app_id, None)
                result[app_id] = "removed"
            except WindowToolsError as exc:
                logger.warning("window tools: taking them out of %s: %s", app.name, exc)
                result[app_id] = "error"
        self._save_ledger(ledger)
        logger.info("window tools: %s", ", ".join(f"{app} {state}" for app, state in sorted(result.items())) or
                    "no connected app on this machine")
        return result

    async def run(self, wake: asyncio.Event | None = None) -> None:
        """At start, then whenever a connection changes or a program it added them for changes on disk."""
        wake = wake or asyncio.Event()
        seen = None
        programs_at = 0.0
        loop = asyncio.get_running_loop()
        while True:
            try:
                now = loop.time()
                current = await asyncio.to_thread(self.signature)
                look = current != seen
                if not look and now - programs_at >= PROGRAMS_S:
                    programs_at = now
                    look = await asyncio.to_thread(self.programs_changed)
                if look:
                    seen = current
                    programs_at = now
                    await asyncio.to_thread(self.reconcile)
                    self.changed()
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - one bad pass never stops the loop
                logger.exception("window tools: a pass failed")
            try:
                await asyncio.wait_for(wake.wait(), LOOK_S)
            except asyncio.TimeoutError:
                pass
            wake.clear()


__all__ = ["APPS", "WindowTools", "WindowToolsError", "enabled", "fenced", "install_launcher", "launcher_path",
           "old_launcher"]
