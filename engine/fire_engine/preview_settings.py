"""Read-only preview: Gemini's, Hermes's and Pi's settings pages from this checkout's own readers, on the user's data.

The user's own Fire serves these apps through its installed bridges, so the preview builds their settings itself, split
so the user's files can't be touched:

- **The list** comes from each app's own code run in a scratch home under the preview's folder: Gemini's bundle under
  Node (``gemini_schema``: offline, Node's permission model, scratch HOME), Hermes's ``get_schema`` under Hermes's own
  Python (``desktop_api.py``, with ``-B`` so no bytecode is written beside Hermes), Pi's schema file read as a file.
- **The values** come from the user's real settings files, read inside this process under the preview's audit hook
  (reads only): Gemini's ``settings.json`` files through its ``SettingsFiles``, Hermes's ``config.yaml`` per profile.

No agent process and no app start: the guard allows only these readers' executables, and only with a scratch HOME and
working folder inside the preview's folder. Off unless the read-only preview is on.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile

from fire_engine import preview_mode

ENGINE = Path(__file__).resolve().parents[1]
NAMES = {"gemini": "Gemini CLI", "hermes": "Hermes", "pi": "Pi"}
KINDS = frozenset({"settingsForm", "settingsScope"})
_cache: dict[str, tuple[float, object]] = {}


def _connection(folder: str) -> None:
    path = str(ENGINE / "connections" / folder)
    if path not in sys.path:
        sys.path.append(path)


def _which(name: str) -> str | None:
    from fire_engine.connections import _which as which

    return which(name, login=False)  # PATH and the usual install places; never a login shell


def _scratch() -> Path:
    folder = Path(tempfile.mkdtemp(prefix="settings-reader-"))  # TMPDIR is inside the preview's folder
    return folder


def _row(kind: str, ident: str, **fields) -> dict:
    return {"kind": kind, "id": ident, "fields": fields}


# ── Gemini ──────────────────────────────────────────────────────────────────────────────────────────────────────────

def gemini_rows(kinds: set[str]) -> list[dict]:
    program = _which("gemini")
    if program is None:
        return []
    _connection("gemini-cli")
    from gemini_schema import node_for
    from gemini_settings import app_form, settings_files
    from store import Store
    from fire_engine.settings_schema import form_fields

    node = node_for(program)
    if node:
        preview_mode.allow_reader(node)
    store = Store(Path.home() / ".gemini")
    folders = set(store.projects())
    cache = Path(os.environ["FIRE_STATE"]) / "cache" / "settings-schemas"
    form = app_form(store, folders, program, cache)
    rows = []
    if "settingsForm" in kinds:
        rows.append(_row("settingsForm", "gemini~settings", **form))
    if "settingsScope" in kinds:
        rows.extend(settings_files(store, folders, form_fields(form)).rows())
    return rows


# ── Hermes ──────────────────────────────────────────────────────────────────────────────────────────────────────────

#: Hermes's schema types and the values Fire passes on for them (connections/hermes/world.py, SCHEMA_VALUE_TYPES).
VALUE_TYPES = {"string": (str,), "number": (int, float), "boolean": (bool,), "select": (str, int, float, bool),
               "list": (list,)}
TOGGLE = "display.show_reasoning"


def _lookup(config, key):
    for part in key.split("."):
        if not isinstance(config, dict) or part not in config:
            return None
        config = config[part]
    return config


def for_web(config: dict) -> dict:
    """Hermes's own ``_normalize_config_for_web`` (hermes_cli/web_server_config.py): a dict-form ``model`` shows as its
    name, and its context length as ``model_context_length`` (0 = auto-detect)."""
    config = dict(config)
    model = config.get("model")
    if isinstance(model, dict):
        length = model.get("context_length", 0)
        config["model"] = model.get("default", model.get("name", ""))
        config["model_context_length"] = length if isinstance(length, int) else 0
    else:
        config["model_context_length"] = 0
    return config


def hermes_values(fields: dict, config: dict) -> dict:
    values = {}
    for key, field in fields.items():
        value = _lookup(config, key)
        kinds = VALUE_TYPES.get(field.get("type") if isinstance(field, dict) else None, ())
        if value is not None and type(value) in kinds and not (type(value) is bool and bool not in kinds):
            try:
                json.dumps(value)
            except (TypeError, ValueError):
                continue
            values[key] = value
    return values


async def hermes_schema() -> dict:
    """Hermes's own list (fields, category order, defaults, version), from Hermes's Python in a scratch home.

    Hermes's own launcher takes a lock in its install state at start, so the preview runs Hermes's in-tree venv Python
    on Hermes's ``desktop_api.py`` instead, inside macOS's sandbox: every file write outside the scratch home is denied
    (so nothing of the user's can change, whatever Hermes's code tries), with ``-B`` so no bytecode is written."""
    root = Path.home() / ".hermes" / "hermes-agent"
    python = next((candidate for candidate in (root / "venv/bin/python", root / ".venv/bin/python") if candidate.is_file()), None)
    if python is None:
        raise RuntimeError("Hermes isn't installed on this machine.")
    home = _scratch().resolve()
    env = {"PATH": "/usr/bin:/bin", "HOME": str(home), "HERMES_HOME": str(home), "TMPDIR": str(home),
           "HERMES_DISABLE_LAZY_INSTALLS": "1", "LANG": "en_US.UTF-8"}
    profile = ('(version 1)(allow default)(deny file-write* (subpath "/"))'
               f'(allow file-write* (subpath "{home}") (literal "/dev/null") (literal "/dev/tty") (regex #"^/dev/fd/"))')
    preview_mode.allow_reader(SANDBOX)
    bootstrap = (f"import os, sys, runpy; sys.path.insert(0, {str(root)!r}); sys.path.append(os.path.dirname(sys.argv[1])); "
                 "runpy.run_path(sys.argv[1], run_name='__main__')")
    script = ENGINE / "connections" / "hermes" / "desktop_api.py"
    query = json.dumps({"operation": "settings", "profile": None, "native": None, "arguments": {}}).encode()
    answer = json.loads(await _run([SANDBOX, "-p", profile, str(python), "-B", "-I", "-c", bootstrap, str(script)],
                                   env, home, query))
    if "status" in answer:
        raise RuntimeError(answer.get("message") or "Hermes could not list its settings.")
    return answer["result"]


SANDBOX = "/usr/bin/sandbox-exec"


async def _run(argv: list[str], env: dict, cwd: Path, stdin: bytes) -> bytes:
    proc = await asyncio.create_subprocess_exec(*argv, env=env, cwd=str(cwd), stdin=asyncio.subprocess.PIPE,
                                                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
    try:
        output, _ = await asyncio.wait_for(proc.communicate(stdin), 60)
    finally:
        if proc.returncode is None:
            proc.kill()
            await proc.wait()
    if proc.returncode:
        raise RuntimeError(f"{Path(argv[0]).name} exited {proc.returncode}")
    return output


def hermes_profiles() -> dict[str, Path]:
    root = Path.home() / ".hermes"
    found = {"default": root / "config.yaml"}
    for folder in sorted((root / "profiles").glob("*")):
        if folder.is_dir() and folder.name.replace("-", "").replace("_", "").isalnum() and (folder / "config.yaml").is_file():
            found[folder.name] = folder / "config.yaml"
    return found


async def hermes_rows(kinds: set[str]) -> list[dict]:
    kept = _cache.get("hermes")
    if kept is None:
        facts = await hermes_schema()
        _cache["hermes"] = (0.0, facts)
    else:
        facts = kept[1]
    _connection("hermes")
    from hermes_schema import hermes_form
    import yaml

    rows = []
    if "settingsForm" in kinds:
        rows.append(_row("settingsForm", "hermes~settings", **hermes_form(facts)))
    if "settingsScope" in kinds:
        fields = facts.get("fields") or {}
        for profile, path in hermes_profiles().items():
            try:
                config = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
            except (OSError, ValueError, yaml.YAMLError):
                continue
            # As Hermes's own GET /api/config: its defaults, then the profile's file over them (load_config), flattened
            # for its screen. Not applied here: Hermes's managed scope and ${VAR} expansion (those need Hermes's code).
            values = {**(facts.get("defaults") or {}), **hermes_values(fields, for_web(config if isinstance(config, dict) else {}))}
            readings = {key: {"state": "set" if key == TOGGLE else "read-only", "value": value} for key, value in values.items()}
            readings.update({key: {"state": "read-only"} for key in fields if key not in readings})
            revision = hashlib.sha256(json.dumps(values, sort_keys=True).encode()).hexdigest()
            rows.append(_row("settingsScope", f"hermes~settings/{profile}", label=profile.title() if profile == "default" else profile,
                             access="editable", revision=revision, values=readings))
    return rows


# ── Pi ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

def pi_installed() -> bool:
    _connection("pi")
    from pi_schema import package_root

    return package_root(_which("pi")) is not None


# ── for the engine ──────────────────────────────────────────────────────────────────────────────────────────────────

def homes() -> list[dict]:
    """The rows /api/homes adds in the preview: Gemini when installed; Pi when installed, or a line saying it isn't."""
    rows = []
    if _which("gemini"):
        rows.append({"id": "gemini", "name": NAMES["gemini"], "agent": "gemini", "state": "connected", "settingsOnly": True,
                     "settings": {"commandLine": False, "mcpRegistration": False}})
    if pi_installed():
        rows.append({"id": "pi", "name": NAMES["pi"], "agent": "pi", "state": "connected", "settingsOnly": True,
                     "settings": {"commandLine": False, "mcpRegistration": False}})
    else:
        rows.append({"id": "pi", "name": NAMES["pi"], "agent": "pi", "state": "absent", "settingsOnly": True,
                     "reason": "Pi isn't installed on this machine."})
    return rows


def serves(home: str) -> bool:
    """Whether the preview reads this app's settings itself and the app is on this machine."""
    return any(row["id"] == home and row["state"] == "connected" for row in homes())


async def rows(home: str, kinds: set[str]) -> tuple[list[dict], str | None]:
    """World rows for one of these apps, or why they couldn't be read."""
    try:
        if home == "gemini":
            return await asyncio.to_thread(gemini_rows, kinds), None
        if home == "hermes":
            return await hermes_rows(kinds), None
    except (RuntimeError, OSError, ValueError) as exc:
        return [], str(exc)
    return [], None


__all__ = ["KINDS", "NAMES", "homes", "rows", "serves"]
