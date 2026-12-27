"""Pi's settings list, read from the installed Pi: the JSON Schema its npm package ships (`schemas/settings.schema.json`).

Found from the `pi` command the bridge runs (the symlink into the package, the npm shim beside `node_modules`, or the
launcher of Pi's own installer), read
as a plain file (nothing runs), and kept while the package's `package.json` is unchanged. The schema has no labels or
groups: each setting is named from its key in plain words, on one page. With no schema (an older or a missing Pi) the
settings present in Pi's settings file show as plain read-only rows.
"""
from __future__ import annotations

import json
import os
import re
from pathlib import Path

from fire_engine.settings_schema import json_schema_entries, present_settings, settings_form, words

PACKAGE = "@earendil-works/pi-coding-agent"
SCHEMA = Path("schemas") / "settings.schema.json"
_READ: dict = {}
#: What Pi writes for itself in its settings file, and the names it has since moved: shown, never the user's to set here.
_OWN, _MOVED = "Pi keeps this one itself.", "Pi moved this to a newer setting."
LOCKED = {**dict.fromkeys(("lastChangelogVersion", "radiusIntroShown", "extensionChangelogVersions", "trackingId", "deviceId"), _OWN),
          **dict.fromkeys(("retry.maxDelayMs", "queueMode", "websockets", "showCacheMissNotices"), _MOVED),
          "defaultProvider": "Set with the default model."}


def _package_at(folder: Path) -> Path | None:
    try:
        manifest = json.loads((folder / "package.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return folder if isinstance(manifest, dict) and manifest.get("name") == PACKAGE else None


def _managed(launcher: Path) -> Path | None:
    """The package behind the launcher Pi's own installer writes (``bin/pi``, or ``bin/pi.cmd`` on Windows): the release
    ``install/current-version`` names, beside that ``bin``. The launcher looks there at each start, and so does this."""
    install = launcher.parent.parent / "install"
    try:
        version = (install / "current-version").read_text(encoding="utf-8").strip()
    except (OSError, UnicodeError):
        return None
    if launcher.parent.name != "bin" or not re.fullmatch(r"[0-9A-Za-z_+-][0-9A-Za-z._+-]*", version):
        return None
    return _package_at(install / "releases" / version / "node_modules" / Path(*PACKAGE.split("/")))


def package_root(program: str | os.PathLike | None) -> Path | None:
    if not program:
        return None
    path = Path(program)
    try:
        resolved = path.resolve()
    except (OSError, RuntimeError):
        resolved = path
    if found := _managed(resolved):
        return found
    for folder in (resolved.parent, *list(resolved.parents)[:5]):
        if found := _package_at(folder):
            return found
    scoped = Path(*PACKAGE.split("/"))
    for base in (path.parent / "node_modules", path.parent.parent / "lib" / "node_modules", path.parent.parent / "node_modules"):
        if found := _package_at(base / scoped):
            return found
    return None


def read_schema(program) -> tuple[str | None, dict | None]:
    """``(version, schema)`` of the installed Pi, or ``(version or None, None)`` when it ships no settings schema."""
    package = package_root(program)
    if package is None:
        return None, None
    try:
        stamp = (str(package), (package / "package.json").stat().st_mtime_ns)
    except OSError:
        return None, None
    if stamp not in _READ:
        try:
            version = json.loads((package / "package.json").read_text(encoding="utf-8")).get("version")
        except (OSError, ValueError, AttributeError):
            version = None
        try:
            schema = json.loads((package / SCHEMA).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            schema = None
        _READ.clear()
        _READ[stamp] = (version if isinstance(version, str) else None, schema if isinstance(schema, dict) else None)
    return _READ[stamp]


def app_form(program, settings_file: Path, read_file) -> dict:
    """Pi's settingsForm row: from its schema, or the settings in its file as plain rows."""
    version, schema = read_schema(program)
    if schema:
        form = {**settings_form(json_schema_entries(schema), title="Settings", name=words, locked=LOCKED), "origin": "schema"}
    else:
        document = read_file(settings_file)
        form = {**present_settings([document.root.value] if document else []), "origin": "files"}
    return {**form, **({"version": version} if version else {})}


__all__ = ["app_form", "package_root", "read_schema", "words"]
