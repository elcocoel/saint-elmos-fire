"""Gemini CLI's own settings list, read from the installed Gemini.

The installed bundle exports ``getSettingsSchema()`` (``packages/cli/src/config/settingsSchema.ts``). It is loaded in a
short-lived Node process with a scratch home, offline and with child processes refused (``gemini_schema.mjs``), and
never edits or runs Gemini. The result is cached per Gemini version in Fire's own folder, so each version is read once.
An install with no such export (an older or a single-file bundle) answers ``None``.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

from fire_engine.desktop_platform import executable_name

PACKAGE = "@google/gemini-cli"
LOADER = Path(__file__).with_name("gemini_schema.mjs")
CACHE_FORMAT = 1
#: Node's permission model, newest flag first; an older Node runs without it (offline and scratch-homed regardless).
PERMISSION_FLAGS = (("--permission",), ("--experimental-permission",), ())


def _package_at(folder: Path) -> Path | None:
    try:
        manifest = json.loads((folder / "package.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return folder if isinstance(manifest, dict) and manifest.get("name") == PACKAGE else None


def package_root(program: str | os.PathLike) -> Path | None:
    """The installed ``@google/gemini-cli`` package behind the ``gemini`` command the bridge runs: a symlink into the
    package (npm, nvm, Homebrew), or an npm shim beside ``node_modules`` (Windows, some prefixes)."""
    path = Path(program)
    try:
        resolved = path.resolve()
    except (OSError, RuntimeError):
        resolved = path
    for folder in (resolved.parent, *list(resolved.parents)[:4]):
        if found := _package_at(folder):
            return found
    for base in (path.parent / "node_modules", path.parent.parent / "lib" / "node_modules", path.parent.parent / "node_modules"):
        if found := _package_at(base / "@google" / "gemini-cli"):
            return found
    return None


def version(package: Path) -> str | None:
    try:
        value = json.loads((package / "package.json").read_text(encoding="utf-8")).get("version")
    except (OSError, ValueError, AttributeError):
        return None
    return value if isinstance(value, str) and value.strip() else None


def node_for(program: str | os.PathLike, env: dict | None = None) -> str | None:
    """The Node that runs this Gemini: the one installed beside the command (nvm, the Windows npm folder), else the
    first on PATH, as the command's own ``#!/usr/bin/env node`` would find it."""
    env = os.environ if env is None else env
    beside = Path(program).parent / executable_name("node")
    if beside.is_file():
        return str(beside)
    return shutil.which("node", path=env.get("PATH"))


def _scratch_env(home: Path, env: dict) -> dict:
    keep = {key: env[key] for key in ("PATH", "SYSTEMROOT", "SystemRoot", "TEMP", "TMP", "TMPDIR", "LANG") if key in env}
    return {**keep, "HOME": str(home), "USERPROFILE": str(home), "GEMINI_CLI_HOME": str(home),
            "APPDATA": str(home), "LOCALAPPDATA": str(home), "XDG_CONFIG_HOME": str(home), "NO_COLOR": "1",
            "GEMINI_CLI_NO_RELAUNCH": "true", "NODE_OPTIONS": "", "CI": "1"}


def load_schema(package: Path, node: str, *, env: dict | None = None, timeout: float = 30) -> dict | None:
    """Run the loader once. Raises ``RuntimeError`` when it could not answer (Node failed, timed out, or printed
    something that isn't a schema), so a failure is never cached as "no schema"."""
    bundle = package / "bundle"
    if not bundle.is_dir():
        return None
    with tempfile.TemporaryDirectory(prefix="fire-gemini-schema-") as scratch:
        home = Path(scratch)
        child_env = _scratch_env(home, os.environ if env is None else env)
        reads = [str(package), str(LOADER.parent), str(home)]
        last = None
        for flags in PERMISSION_FLAGS:
            argv = [node, *flags]
            if flags:
                argv += [f"--allow-fs-read={path}" for path in reads] + [f"--allow-fs-write={home}"]
            argv += [str(LOADER), str(bundle)]
            try:
                done = subprocess.run(argv, cwd=home, env=child_env, stdin=subprocess.DEVNULL, capture_output=True,
                                      timeout=timeout, encoding="utf-8", errors="replace")
            except (OSError, subprocess.TimeoutExpired) as exc:
                raise RuntimeError(f"Gemini's settings list could not be read: {exc}") from None
            if done.returncode == 0:
                try:
                    schema = json.loads(done.stdout)
                except ValueError:
                    raise RuntimeError("Gemini's settings list was not JSON.") from None
                if schema is None or isinstance(schema, dict):
                    return schema
                raise RuntimeError("Gemini's settings list was not an object.")
            last = done.stderr.strip()[-400:]
            if flags and re.search(r"bad option|unknown option|not allowed in NODE_OPTIONS", done.stderr, re.I):
                continue
            if flags and "ERR_ACCESS_DENIED" in done.stderr:
                continue
            break
        raise RuntimeError(f"Gemini's settings list could not be read: {last}")


def cache_file(cache: Path, gemini_version: str) -> Path:
    return cache / f"gemini-cli-{re.sub(r'[^A-Za-z0-9._+-]', '_', gemini_version)}.json"


def read_schema(program: str | os.PathLike, cache: Path, *, env: dict | None = None) -> tuple[str | None, dict | None]:
    """``(version, schema)`` for the installed Gemini, from the cache when this version was read before."""
    package = package_root(program)
    if package is None:
        return None, None
    found = version(package)
    if found is None:
        return None, None
    stored = cache_file(cache, found)
    try:
        cached = json.loads(stored.read_text(encoding="utf-8"))
        if cached.get("format") == CACHE_FORMAT and cached.get("version") == found:
            return found, cached.get("schema")
    except (OSError, ValueError, AttributeError):
        pass
    node = node_for(program, env)
    if node is None:
        raise RuntimeError("Node, which runs Gemini CLI, was not found.")
    schema = load_schema(package, node, env=env)
    try:
        cache.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile("w", dir=cache, prefix=".gemini-cli-", suffix=".json", delete=False,
                                         encoding="utf-8") as file:
            json.dump({"format": CACHE_FORMAT, "version": found, "schema": schema}, file)
        os.replace(file.name, stored)
    except OSError:
        pass
    return found, schema


__all__ = ["cache_file", "load_schema", "node_for", "package_root", "read_schema", "version"]
