"""OpenCode V2 global registrations through its config-only CLI commands."""
from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
from tempfile import NamedTemporaryFile, TemporaryDirectory

from fire_engine.cli_launch import launch
from fire_engine.mcp_argv import NAME, launch_fields
from fire_engine.settings_files import Document
from saint_elmo_kit.host import CONFLICT, INVALID_PARAMS, RpcError

LABEL = "OpenCode"
CONFIRMATION = "This changes OpenCode's global MCP configuration."
FILES = ("opencode.json", "opencode.jsonc")
MAX_CONFIG = 4 * 1024 * 1024
RESERVED = {"__proto__", "prototype", "constructor", "toString", "toLocaleString", "valueOf",
            "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable", "__defineGetter__",
            "__defineSetter__", "__lookupGetter__", "__lookupSetter__"}


def global_root(env):
    xdg = Path(env.get("XDG_CONFIG_HOME") or Path.home() / ".config")
    return Path(env.get("OPENCODE_CONFIG_DIR") or xdg / "opencode")


def project_files(folders):
    ancestors = dict.fromkeys(parent for folder in folders for parent in (folder, *folder.parents))
    return [(directory / name, folder) for folder in ancestors for directory in (folder, folder / ".opencode")
            for name in FILES]


def reads_project_config(env):
    return env.get("OPENCODE_CONFIG_PROJECT_DISABLE", env.get(
        "OPENCODE_DISABLE_PROJECT_CONFIG", "")).lower() not in ("1", "true")


def is_legacy_server(value):
    return isinstance(value, dict) and (
        value.get("type") in ("local", "remote") or ("type" not in value and type(value.get("enabled")) is bool))


def server_paths(config):
    """Yield both V1 direct declarations and the V2 servers map, including collision candidates."""
    mcp = config.get("mcp", {})
    if not isinstance(mcp, dict):
        raise ValueError("OpenCode’s MCP settings are unreadable.")
    for key, value in mcp.items():
        if key == "servers" and not is_legacy_server(value):
            if not isinstance(value, dict):
                raise ValueError("OpenCode’s server settings are unreadable.")
            for name, server in value.items():
                yield ("mcp", "servers", name), server
        elif key != "timeout" or is_legacy_server(value):
            yield ("mcp", key), value


def source_supported(raw):
    empty_maps = {"env", "environment", "headers", "http_headers"}
    if any(raw[key] != {} for key in empty_maps & raw.keys()):
        return False
    if raw.keys() - empty_maps - {"type", "command", "args", "url", "httpUrl", "tools",
                                  "enabled", "disabled", "_pending"}:
        return False
    if "tools" in raw and raw["tools"] != ["*"]:
        return False
    endpoints = {"url", "httpUrl"} & raw.keys()
    if endpoints:
        return (len(endpoints) == 1 and not raw.keys() & {"command", "args"}
                and raw.get("type") in (None, "http", "streamable-http", "remote"))
    return raw.get("type") in (None, "local", "stdio")


def valid_name(name):
    return isinstance(name, str) and bool(NAME.fullmatch(name)) and name not in RESERVED


def native_config(name, config):
    fields = launch_fields(config) if valid_name(name) and isinstance(config, dict) else None
    if fields is None:
        return None
    if "url" in fields:
        return {"type": "remote", "url": fields["url"]}
    command = [fields["command"], *fields["args"]]
    if any(not part.isprintable() or "{env:" in part or "{file:" in part for part in command):
        return None
    return {"type": "local", "command": command}


def load(path):
    try:
        if not stat.S_ISREG(path.stat().st_mode):
            raise ValueError("OpenCode configuration must be a file.")
        with path.open("rb") as stream:
            raw = stream.read(MAX_CONFIG + 1)
    except FileNotFoundError:
        return None
    if len(raw) > MAX_CONFIG:
        raise ValueError("OpenCode configuration exceeds the read limit.")
    return Document(raw.decode("utf-8"), True, trailing_commas=True)


def sync_snapshot(root, folders, env, name):
    globals_ = [root / file for file in FILES]
    resolved_globals = {path.resolve() for path in globals_}
    global_documents = [(path, path.resolve(), load(path)) for path in globals_]
    if reads_project_config(env):
        for path, folder in project_files(folders):
            resolved = path.resolve()
            if resolved in resolved_globals:
                continue
            if not resolved.is_relative_to(folder.resolve()):
                raise ValueError("An OpenCode project configuration points outside its folder.")
            doc = load(path)
            if doc and any(key[-1] == name for key, _ in server_paths(doc.root.value)):
                raise conflict("An OpenCode project already declares this name.", reason="project")

    explicit = env.get("OPENCODE_CONFIG")
    content = env.get("OPENCODE_CONFIG_CONTENT")
    if explicit:
        path = Path(explicit)
        if not path.is_absolute():
            raise ValueError("OpenCode’s configuration override needs an absolute path.")
        doc = load(path)
        if doc and any(key[-1] == name for key, _ in server_paths(doc.root.value)):
            raise conflict("An OpenCode configuration override already declares this name.")
    if content and any(key[-1] == name for key, _ in
                       server_paths(Document(content, True, trailing_commas=True).root.value)):
        raise conflict("An OpenCode configuration override already declares this name.")

    return global_documents


def conflict(message="OpenCode’s registration changed. Review it again.", *, reason=None):
    return RpcError(CONFLICT, message, {"status": 409, **({"reason": reason} if reason else {})})


def edit(doc, parts, value):
    """Add or remove only the selected property and its necessary separator."""
    text = doc.text
    if value is not None:
        parent = doc.root
        for index, key in enumerate(parts):
            if key in parent.properties:
                parent = parent.properties[key].value
                continue
            for child in reversed(parts[index + 1:]):
                value = {child: value}
            entry = json.dumps(key) + ": " + json.dumps(value, ensure_ascii=False)
            if not parent.properties:
                at = parent.start + 1
                return text[:at] + entry + text[at:]
            last = next(reversed(parent.properties.values()))
            newline = text.rfind("\n", parent.start, last.start)
            indent = text[newline + 1:last.start] if newline >= 0 else ""
            ending = "\r\n" if newline > 0 and text[newline - 1] == "\r" else "\n"
            gap = ending + indent if newline >= 0 and not indent.strip() else " "
            at = last.value.end
            return text[:at] + "," + gap + entry + text[at:]
        raise ValueError("OpenCode’s MCP server already exists.")

    parent, _ = doc.lookup(parts[:-1])
    prop = parent.properties[parts[-1]]
    siblings = list(parent.properties.values())
    index = siblings.index(prop)
    previous = siblings[index - 1] if index else None
    if (previous and index == len(siblings) - 1
            and not text[previous.comma + 1:prop.start].strip()):
        return text[:previous.comma] + text[prop.value.end:]
    comma = prop.comma if prop.comma is not None else previous.comma if previous else None
    spans = [(prop.start, prop.value.end)]
    if comma is not None:
        spans.append((comma, comma + 1))
    for start, end in sorted(spans, reverse=True):
        text = text[:start] + text[end:]
    return text


def private_environment(scratch):
    # Keep provider credentials, service settings and config overrides out of the leased reader.
    env = {key: os.environ[key] for key in ("PATH", "SystemRoot", "WINDIR", "COMSPEC", "PATHEXT") if key in os.environ}
    env.update(HOME=str(scratch), USERPROFILE=str(scratch),
               XDG_CONFIG_HOME=str(scratch / "config"), XDG_DATA_HOME=str(scratch / "data"),
               XDG_STATE_HOME=str(scratch / "state"), XDG_CACHE_HOME=str(scratch / "cache"),
               APPDATA=str(scratch / "data"), LOCALAPPDATA=str(scratch / "state"),
               TMPDIR=str(scratch), TEMP=str(scratch), TMP=str(scratch),
               OPENCODE_DISABLE_AUTOUPDATE="1", OPENCODE_DISABLE_MODELS_FETCH="1",
               OPENCODE_DISABLE_PROJECT_CONFIG="1", OPENCODE_DISABLE_FILEWATCHER="1",
               OPENCODE_DISABLE_CLAUDE_CODE="1", OPENCODE_DISABLE_FFF="1",
               npm_config_prefix=str(scratch / "npm"), npm_config_offline="true")
    return env


def run_cli(program, args, scratch, env):
    argv, env = launch([program, "--log-level", "none", *args], env=env, app="opencode")
    result = subprocess.run(argv, env=env, cwd=scratch, stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=False, timeout=7)
    if result.returncode != 0:
        raise ValueError("OpenCode’s configuration command did not complete.")
    return result.stdout


def verify(program, scratch, env, path, doc, parts, expected):
    # Let the native loader inspect the MCP section of the proposed global file.
    # Leave other settings out of the lease, especially plugin and credential settings.
    section = doc.root.properties.get("mcp")
    config = '{"mcp":' + doc.text[section.value.start:section.value.end] + "}" if section else "{}"
    config = re.sub(r"\{(?:env|file):[^}]+\}", "", config)
    path.write_text(config, encoding="utf-8")
    # The separate virtual document takes precedence without altering the file under test.
    disabled = {"type": "local", "command": ["unused"], "disabled": True}
    overlay = {"update": "disable", "mcp": {"servers": {
        key[-1]: disabled for key, _ in server_paths(doc.root.value)}}}
    result = run_cli(program, ["debug", "config", "--standalone"], scratch,
                     {**env, "OPENCODE_CONFIG_CONTENT": json.dumps(overlay)})
    documents = json.loads(result)
    own = [entry for entry in documents if entry.get("type") == "document" and entry.get("path") == str(path)]
    if len(own) != 1 or dict(server_paths(own[0].get("info", {}))).get(("mcp", "servers", parts[-1])) != expected:
        raise ValueError("OpenCode did not load the exact global MCP registration.")
    if any(entry.get("path") and entry["path"] != str(path) and
           any(key[-1] == parts[-1] for key, _ in server_paths(entry.get("info", {}))) for entry in documents):
        raise conflict("An OpenCode system configuration already declares this name.")


def change_sync(program, folders, name, config, remove):
    env = dict(os.environ)
    root = global_root(env)
    if not root.is_absolute():
        raise ValueError("OpenCode’s global configuration needs an absolute directory.")
    initial = sync_snapshot(root, folders, env, name)
    copies = [(path, target, doc, parts, value)
              for path, target, doc in initial if doc is not None
              for parts, value in server_paths(doc.root.value) if parts[-1] == name]
    if remove:
        if len(copies) != 1 or copies[0][-1] != config:
            raise conflict()
        path, target, doc, parts, _ = copies[0]
    else:
        if copies:
            raise conflict()
        path, target, doc = next((item for item in initial if item[2] is not None), initial[0])
        doc = doc or Document("{}\n", True, trailing_commas=True)
        if any(key == ("mcp", "servers") for key, _ in server_paths(doc.root.value)):
            raise ValueError("OpenCode already uses the name servers in its legacy MCP configuration.")
        parts = ("mcp", "servers", name)

    with TemporaryDirectory(prefix="fire-opencode-mcp-") as directory:
        scratch = Path(directory).resolve()
        cli_env = private_environment(scratch)
        staged_config = global_root(cli_env) / path.name
        staged_config.parent.mkdir(parents=True)
        version = run_cli(program, ["--version"], scratch, cli_env).strip()
        if not re.fullmatch(rb"opencode v2\.[0-9]+\.[0-9]+", version):
            raise ValueError("OpenCode V2 is required to verify a global MCP registration.")
        if remove:
            verify(program, scratch, cli_env, staged_config, doc, parts, config)
        else:
            staged_config.write_text("{}", encoding="utf-8")
            transport = ["--", *config["command"]] if config["type"] == "local" else ["--url", config["url"]]
            run_cli(program, ["mcp", "add", "--global", name, *transport], scratch, cli_env)
            declared = load(staged_config)
            if not declared or dict(server_paths(declared.root.value)).get(parts) != config:
                raise ValueError("OpenCode did not write the exact global MCP registration.")
            config = declared.lookup(parts)[1]

        changed = edit(doc, parts, None if remove else config)
        edited = Document(changed, True, trailing_commas=True)
        expected = None if remove else config
        if dict(server_paths(edited.root.value)).get(parts) != expected:
            raise ValueError("OpenCode’s global MCP configuration could not be edited.")
        verify(program, scratch, cli_env, staged_config, edited, parts, expected)
        target.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
        with NamedTemporaryFile(dir=target.parent, prefix=".fire-mcp-", delete=False) as stream:
            pending = Path(stream.name)
            try:
                if path.exists():
                    os.chmod(pending, stat.S_IMODE(path.stat().st_mode))
                stream.write(changed.encode("utf-8"))
                stream.flush()
                os.fsync(stream.fileno())
                stream.close()
                latest = sync_snapshot(root, folders, env, name)
                if any(path != old_path or resolved != old_resolved
                       or (current.text if current else None) != (old.text if old else None)
                       for (path, resolved, current), (old_path, old_resolved, old) in zip(latest, initial)):
                    raise conflict()
                os.replace(pending, target)
            finally:
                pending.unlink(missing_ok=True)
        saved = load(path)
        if not saved or saved.text != changed:
            raise conflict()
    return {"registered": not remove}


async def change(program, folders, params):
    name, config, remove = params.get("name"), params.get("config"), params.get("remove")
    if not program or not valid_name(name) or not isinstance(config, dict) or type(remove) is not bool:
        raise RpcError(INVALID_PARAMS, "Choose a configured OpenCode MCP server.")
    if remove:
        # Removal must still work if a once-valid executable has since been uninstalled.
        if config.keys() not in ({"type", "command"}, {"type", "url"}):
            raise RpcError(INVALID_PARAMS, "Choose an original OpenCode MCP registration.")
    else:
        config = native_config(name, config)
        if config is None:
            raise RpcError(INVALID_PARAMS, "These settings cannot be safely passed on OpenCode’s command line.")
    try:
        return await asyncio.to_thread(change_sync, program, folders, name, config, remove)
    except (ValueError, OSError, subprocess.SubprocessError, RecursionError):
        raise RpcError(INVALID_PARAMS, "OpenCode couldn’t verify its global MCP configuration.") from None
