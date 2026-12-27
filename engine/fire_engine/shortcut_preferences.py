"""Fire's shortcut settings and the data-only map of native shortcut sources."""
import asyncio
import json
import os
import shutil
import stat
import re
import threading
import tomllib
from functools import cache
from hashlib import sha256
from pathlib import Path

from fastapi import HTTPException, Request

from fire_engine import desktop_platform, mcp_files
from saint_elmo_kit.registry import write_private_text

COMMAND = "settings.shortcuts.update"
KINDS = {"keybinding", "shortcutSource", "shortcutPreferences"}
PLATFORMS = ("darwin", "linux", "win32")
POLICIES = ("fire-first", "terminal-first")
CHORD = re.compile(
    r"(?:Ctrl\+)?(?:Alt\+)?(?:Shift\+)?(?:Meta\+)?"
    r"(?:Key[A-Z]|Digit[0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Numpad(?:[0-9]|Add|Subtract|Multiply|Divide|Decimal|Enter)"
    r"|Arrow(?:Up|Down|Left|Right)|Escape|Backspace|Delete|Enter|Tab|Space|Home|End|PageUp|PageDown"
    r"|Insert|ContextMenu|Backquote|Backslash|BracketLeft|BracketRight|Comma|Equal|Minus|Period|Quote|Semicolon|Slash)"
)
CONTRACT = Path(__file__).resolve().parents[2] / "packages/saint-elmo-contract/world"
_LOCK = threading.Lock()
_FILE_LIMIT = 128 * 1024
_EMPTY = {"revision": 0, "terminalPolicy": "fire-first", "platformBindings": {}}



@cache
def catalog():
    return {row["id"]: row for row in json.loads((CONTRACT / "fire-shortcuts.json").read_text())}


@cache
def sources():
    return json.loads((CONTRACT / "homes/shortcut-sources.json").read_text())


@cache
def orca_catalog():
    return {row["id"]: row for row in json.loads((CONTRACT / "orca-1.4.301/keybindings.json").read_text())["keybindings"]}


def rows(homes, kinds):
    def wants(home, kind):
        return (homes is None or home in homes) and (kinds is None or kind in kinds)

    if wants("fire", "keybinding"):
        for row in catalog().values():
            reference = row.get("reference")
            inherited = orca_catalog()[reference]["defaultBindings"] if reference else {}
            defaults = {platform: row.get("mac", row.get("keys", inherited.get(platform, [])))
                        if platform == "darwin" else row.get("keys", inherited.get(platform, []))
                        for platform in PLATFORMS}
            yield "keybinding", {"home": "fire", "id": row["id"], "scope": row["scope"], "label": row["label"],
                                 "defaultBindings": defaults, "index": row.get("indexed", False),
                                 "fixed": row.get("fixed", False), **({"reference": reference} if reference else {})}
    for home, declarations in sources().items():
        if wants(home, "shortcutSource"):
            for item in declarations:
                yield "shortcutSource", {"home": home, **item, "ownership": "fire"}


PROFILE_ROOTS = {
    "codex": ".codex", "claude-code": ".claude", "gemini": "",
    "pi": ".pi/agent", "hermes": ".hermes", "copilot": ".copilot",
}
#: The apps whose settings folder more than one variable moves; each says it itself.
OWN_FOLDERS = {app: adapter.folder for app, adapter in mcp_files.ADAPTERS.items()}
#: A second settings folder of an app, by the variable that moves it (Grok Build's, beside the one it had as cursor-agent).
ENV_ROOTS = {"GROK_HOME": ".grok"}
TYPING_KEYS = re.compile(r"Key[A-Z]|Digit[0-9]|Space|Tab|Enter|Escape|Backspace")


def _path(row, home):
    env = row.get("rootEnv")
    root = row["root"]
    if root == "config":
        base = Path(os.environ.get(env) or home / ".config").expanduser()
    elif root == "application":  # a desktop app's own data folder
        base = desktop_platform.app_data("")
    elif root == "profile" and env in ENV_ROOTS:
        base = Path(os.environ.get(env) or home / ENV_ROOTS[env]).expanduser()
    elif root == "profile" and row["home"] in OWN_FOLDERS:
        base = OWN_FOLDERS[row["home"]]({**os.environ, "HOME": str(home)})
    elif root == "profile":
        scratch_codex = os.environ.get("FIRE_SCRATCH_CODEX_HOME") if row["home"] == "codex" else None
        fallback = scratch_codex or home / PROFILE_ROOTS[row["home"]]
        base = Path(os.environ.get(env) or fallback).expanduser()
    else:
        base = home
    paths = [base / part for part in (row["file"], *row.get("alternates", []))]
    return next((path for path in reversed(paths) if path.is_file()), paths[0])


def _document(path, fmt):
    if not path.is_file():
        return {}
    with path.open("rb") as stream:
        data = stream.read(256 * 1024 + 1)
    if len(data) > 256 * 1024:
        return {}
    text = data.decode("utf-8-sig")
    if fmt == "toml":
        return tomllib.loads(text)
    if fmt == "yaml":
        from yaml import YAMLError, safe_load

        try:
            return safe_load(text)
        except YAMLError:
            return {}
    if fmt == "jsonc":
        from fire_engine.settings_files import Document

        return Document(text, True, trailing_commas=True).root.value
    return json.loads(text)


def _binding(value):
    if isinstance(value, str):
        return 0 < len(value) <= 160
    if isinstance(value, list):
        return len(value) <= 16 and all(isinstance(item, str) and _binding(item) for item in value)
    return value is None or value is False


def _group(values, *, descriptors=False):
    result = {}
    if isinstance(values, dict):
        for name, value in list(values.items())[:512]:
            if not isinstance(name, str) or not 0 < len(name) <= 160:
                continue
            if _binding(value):
                result[name] = value
            elif descriptors and isinstance(value, dict) and _binding(value.get("key")) and "key" in value:
                result[name] = {key: item for key, item in value.items()
                                if key == "key" or (key == "event" and item in ("press", "release"))
                                or (key in ("preventDefault", "fallthrough") and type(item) is bool)}
    return result


def observe(row, home=None, runtime_file=None):
    """Project only native keyboard fields, on an explicit owner read."""
    from fire_engine.home_sections import orca_profile_documents
    from fire_engine.orca_owned_settings import get

    fmt, shape = row["format"], row["shape"]
    try:
        if fmt == "profile":
            document = orca_profile_documents(runtime_file, "settings").get("settings")
        elif row.get("file"):
            document = _document(_path(row, home or Path.home()), fmt)
        else:
            return {}
    except (OSError, ValueError, RecursionError):
        return {}
    if not isinstance(document, dict):
        return {}
    fields = row["fields"]
    groups = {}
    settings = {}
    if shape == "platform-overrides":
        common = document.get("keybindings", {key: value for key, value in document.items() if key in orca_catalog()})
        groups = {"common": _group(common), **{platform: _group(get(document, "platforms." + platform)) for platform in PLATFORMS}}
    elif shape == "context-map":
        contexts = get(document, fields[0]) if fields else document
        if isinstance(contexts, dict):
            groups = {context: _group(values) for context, values in list(contexts.items())[:80] if isinstance(context, str)}
    elif shape == "context-array":
        contexts = get(document, fields[0])
        if isinstance(contexts, list):
            for context in contexts[:80]:
                if isinstance(context, dict) and isinstance(context.get("context"), str):
                    groups.setdefault(context["context"], {}).update(_group(context.get("bindings")))
    elif shape == "command-map":
        groups = {"default": _group(get(document, fields[0]) if fields else document, descriptors=True)}
        fields = fields[1:]
    if shape in ("settings", "command-map"):
        for field in fields:
            value = get(document, field)
            if type(value) in (bool, int) or isinstance(value, str) and len(value) <= 160:
                settings[field] = value
            elif fmt == "profile" and field == "keybindingOverrides":
                groups["legacy"] = _group(value)
    groups = {context: binding for context, binding in groups.items() if binding}
    return {**({"bindings": groups} if groups else {}), **({"settings": settings} if settings else {})}


class ShortcutPreferences:
    def __init__(self, state_root: Path):
        self.path = state_root / "keyboard_shortcuts.json"
        self._last_revision = 0

    def file_bytes(self) -> bytes | None:
        if self.path.is_symlink():
            raise ValueError("Keybindings must be a regular file.")
        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
        try:
            fd = os.open(self.path, flags)
        except FileNotFoundError:
            return None
        with os.fdopen(fd, "rb") as stream:
            if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                raise ValueError("Keybindings must be a regular file.")
            data = stream.read(_FILE_LIMIT + 1)
        if len(data) > _FILE_LIMIT:
            raise ValueError("Keybindings must be JSON under 128 KB.")
        return data

    @staticmethod
    def decode(data):
        try:
            return data.decode("utf-8")
        except UnicodeDecodeError:
            raise ValueError("Keybindings must be UTF-8 JSON.") from None

    @classmethod
    def parse(cls, text):
        try:
            return cls.validate_state(json.loads(text.removeprefix("\ufeff")))
        except (json.JSONDecodeError, RecursionError):
            raise ValueError("Keybindings must be a valid JSON object.") from None

    @staticmethod
    def signature(data):
        return "missing" if data is None else sha256(data).hexdigest()

    def read(self) -> dict:
        data = self.file_bytes()
        value = self.parse(self.file_text(_EMPTY) if data is None else self.decode(data))
        self._last_revision = max(self._last_revision, value["revision"])
        return value

    @classmethod
    def validate_state(cls, value):
        if (not isinstance(value, dict) or set(value) != {"revision", "terminalPolicy", "platformBindings"}
                or value.get("terminalPolicy") not in POLICIES or type(value.get("revision")) is not int
                or value["revision"] < 0 or not isinstance(value.get("platformBindings"), dict)):
            raise ValueError("Invalid Fire shortcut settings.")
        for platform, overrides in value["platformBindings"].items():
            if platform not in PLATFORMS or not isinstance(overrides, dict):
                raise ValueError("Invalid platform in Fire shortcut settings.")
            for action, chords in overrides.items():
                cls.valid_binding(platform, action, chords)
                if chords is None:
                    raise ValueError("Use an empty list to remove a shortcut.")
        return value

    @staticmethod
    def file_text(saved):
        return json.dumps(saved, indent=2, sort_keys=True) + "\n"

    def file_description(self):
        data = self.file_bytes()
        text = self.file_text(_EMPTY) if data is None else self.decode(data)
        description = {"name": self.path.name, "contents": text, "signature": self.signature(data)}
        try:
            value = self.parse(text)
            self._last_revision = max(self._last_revision, value["revision"])
        except ValueError as exc:
            description["error"] = str(exc)
        return description

    def replace_file(self, signature, contents):
        if not isinstance(contents, str) or len(contents.encode()) > _FILE_LIMIT:
            raise ValueError("Keybindings must be JSON under 128 KB.")
        value = self.parse(contents)
        with _LOCK:
            data = self.file_bytes()
            if signature != self.signature(data):
                raise ValueError("Keybindings changed. Reload from Disk.")
            revision = 0
            if data is not None:
                try:
                    revision = self.parse(self.decode(data))["revision"]
                except ValueError:
                    revision = value["revision"]
            value["revision"] = max(self._last_revision, revision) + 1
            return self.write(value)

    @staticmethod
    def valid_binding(platform, action, bindings):
        row = catalog().get(action) if isinstance(action, str) else None
        if platform not in PLATFORMS or not row or row.get("fixed") or row.get("unavailable"):
            raise ValueError("Choose an editable shortcut and a supported platform.")
        if bindings is not None and (
            not isinstance(bindings, list) or len(bindings) > 8
            or any(not isinstance(chord, str) or not CHORD.fullmatch(chord)
                   or (row.get("indexed") and not chord.endswith("Digit1"))
                   or (row["scope"] in ("global", "tabs", "agent") and TYPING_KEYS.fullmatch(chord))
                   for chord in bindings)
            or len(set(bindings)) != len(bindings)
        ):
            raise ValueError("Choose a valid key combination.")

    def write(self, saved):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        write_private_text(self.path, self.file_text(saved))
        self._last_revision = max(self._last_revision, saved["revision"])
        return saved

    def ensure_file(self) -> Path:
        with _LOCK:
            if self.path.is_symlink():
                raise ValueError("The keybindings file is a symbolic link.")
            if not self.path.exists():
                self.write(self.read())
            return self.path.absolute()

    def update(self, change: dict) -> dict:
        fields = set(change)
        policy = fields == {"terminalPolicy"} and change["terminalPolicy"] in POLICIES
        imported = fields == {"platform", "expectedRevision", "imported", "confirmed"} and change["confirmed"] is True
        platform = change.get("platform")
        if imported:
            if type(change["expectedRevision"]) is not int or not isinstance(change["imported"], dict) or not change["imported"]:
                raise ValueError("Choose shortcuts to import.")
            for action, keys in change["imported"].items():
                self.valid_binding(platform, action, keys)
                if keys is None:
                    raise ValueError("Choose the bindings for each imported shortcut.")
        elif not policy:
            if fields != {"platform", "action", "bindings"}:
                raise ValueError("Choose a shortcut to save.")
            self.valid_binding(platform, change["action"], change["bindings"])
        with _LOCK:
            saved = self.read()
            if policy:
                saved["terminalPolicy"] = change["terminalPolicy"]
            elif imported:
                if saved["revision"] != change["expectedRevision"]:
                    raise ValueError("Shortcuts changed. Review the import again.")
                saved["platformBindings"].setdefault(platform, {}).update(change["imported"])
            else:
                by_platform = saved["platformBindings"]
                overrides = by_platform.setdefault(platform, {})
                action = change["action"]
                if change["bindings"] is None:
                    overrides.pop(action, None)
                    if not overrides:
                        by_platform.pop(platform)
                else:
                    overrides[action] = change["bindings"]
            saved["revision"] += 1
            return self.write(saved)


FILE_ROUTE = "/api/shortcuts/file"


def file_actions():
    opens = desktop_platform.opens_files()
    result = {"default": "Open with Default App"} if opens else {}
    if shutil.which("code"):
        result["vscode"] = "Open with VS Code"
    if shutil.which("cursor"):
        result["cursor"] = "Open with Cursor"
    if opens:
        result["reveal"] = "Reveal in File Manager"
    return result


def file_launch(path: Path, action: str):
    if action in {"vscode", "cursor"}:
        app = shutil.which("code" if action == "vscode" else "cursor")
        if app:
            return [app, str(path)]
    if action in {"default", "reveal"} and desktop_platform.opens_files():
        return desktop_platform.open_command(*(["-R"] if action == "reveal" else []), str(path))
    raise ValueError("This file action is unavailable.")


def mount_file_actions(app, *, run=None):
    from fire_engine.open_in_apps import launch_command

    def preferences(request):
        if "authorization" in request.headers or getattr(app.state.lane, "allowed", None) is not None:
            raise HTTPException(403, "Keybindings require the owner’s session.")
        store = getattr(app.state, "shortcut_preferences", None)
        if store is None:
            raise HTTPException(503, "Keybindings are unavailable.")
        return store

    @app.get(FILE_ROUTE)
    async def inspect(request: Request):
        store = preferences(request)
        try:
            return {**(await asyncio.to_thread(store.file_description)), "actions": file_actions()}
        except (OSError, ValueError) as exc:
            return {"name": store.path.name, "actions": file_actions(), "error": str(exc)}

    @app.put(FILE_ROUTE)
    async def save_file(request: Request, body: dict):
        store = preferences(request)
        if set(body) != {"signature", "contents", "confirmed"} or body["confirmed"] is not True:
            raise HTTPException(422, "Confirm the keybindings file save.")
        try:
            return {"ok": True, "view": await asyncio.to_thread(store.replace_file, body["signature"], body["contents"])}
        except (OSError, ValueError) as exc:
            raise HTTPException(409, str(exc)) from None

    @app.post(FILE_ROUTE)
    async def open_file(request: Request, body: dict):
        store = preferences(request)
        if set(body) != {"action", "confirmed"} or body["confirmed"] is not True or not isinstance(body["action"], str):
            raise HTTPException(422, "Confirm the keybindings file action.")
        action = body["action"]
        if action not in file_actions() or (run is None and not desktop_platform.opening_allowed()):
            raise HTTPException(503, "This file action is unavailable.")
        try:
            path = await asyncio.to_thread(store.ensure_file)
            await (run or launch_command)(file_launch(path, action))
            return {"ok": True}
        except (OSError, ValueError) as exc:
            raise HTTPException(503, str(exc)) from None
