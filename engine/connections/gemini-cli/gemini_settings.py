"""Gemini CLI's documented user, workspace and managed settings layers, and its own list of settings."""
import logging
import os
from pathlib import Path
import stat
import tomllib

from fire_engine.fire_folder import fire_folder
from fire_engine.desktop_platform import posix_permissions
from fire_engine.settings_files import ENV_REFERENCE, SettingsFiles, SettingsScope, _read
from fire_engine.settings_schema import present_settings, settings_form
from gemini_mcp import system_paths
from gemini_schema import package_root, read_schema
from saint_elmo_kit.registry import homes_dir

log = logging.getLogger(__name__)
_SCHEMAS = {}


def native_system_file(path):
    """Gemini applies POSIX system config only from root-owned, protected paths."""
    try:
        canonical = path.resolve(strict=True)
    except FileNotFoundError:
        return path
    except (OSError, RuntimeError):
        return None
    if not posix_permissions():
        # The native Windows ACL check cannot be inferred from POSIX mode bits.
        return None
    try:
        candidates = (path.absolute(), canonical)
        for candidate in candidates:
            for component in (candidate, *candidate.parents):
                link = component.lstat()
                info = component.stat()
                if link.st_uid or info.st_uid or info.st_mode & (stat.S_IWGRP | stat.S_IWOTH):
                    return None
    except OSError:
        return None
    return path


def settings_layers(store, folders):
    user = SettingsScope("user", "User Settings", store.config / "settings.json")
    system_path, defaults_path = system_paths()
    system = SettingsScope("system", "System Settings", native_system_file(system_path), "managed")
    defaults = SettingsScope("defaults", "System Defaults", native_system_file(defaults_path), "read-only")
    system_layers = tuple(layer for layer in (system, defaults) if layer.path is not None or not posix_permissions())
    workspace_dirs = {folder.resolve() for folder in (*folders, fire_folder())}
    workspace_dirs.discard(Path.home().resolve())
    workspace_dirs.discard(store.config.parent)
    workspace_dirs.discard(Path(Path.home().anchor))
    workspaces = [SettingsScope("workspace:" + str(folder), "Workspace Settings",
                                folder / ".gemini/settings.json", detail=folder.name)
                  for folder in sorted(workspace_dirs)]
    scopes = (user, *workspaces, *((system,) if system_path.exists() else ()))
    overrides = tuple(layer for layer in system_layers if layer == system)
    fallback = tuple(layer for layer in system_layers if layer == defaults)
    overlays = {"user": (*overrides, *fallback),
                **{scope.id: (*overrides, user, *fallback) for scope in workspaces}}
    return scopes, overlays


def schema_cache():
    """Fire's own folder for app settings lists, one file per app version."""
    return homes_dir().parent / "cache" / "settings-schemas"


def installed_schema(program, cache=None):
    """``(version, schema, problem)`` for the installed Gemini, read once per install and version while Fire runs."""
    package = package_root(program) if program else None
    if package is None:
        return None, None, None
    try:
        stamp = (str(package), (package / "package.json").stat().st_mtime_ns, str(cache))
    except OSError:
        return None, None, None
    if stamp not in _SCHEMAS:
        try:
            _SCHEMAS[stamp] = (*read_schema(program, cache or schema_cache()), None)
        except RuntimeError as exc:
            log.warning("%s", exc)
            _SCHEMAS[stamp] = (None, None, "Fire couldn’t read Gemini’s list of settings, so these are the settings in its files.")
        for old in [key for key in _SCHEMAS if key[0] == stamp[0] and key != stamp]:
            del _SCHEMAS[old]
    return _SCHEMAS[stamp]


def remote_only(schema):
    """Settings Gemini never takes from a settings file, with Gemini's own words for why. Gemini builds `admin` only
    from its defaults and the remote admin settings (LoadedSettings.computeMergedSettings), never from the files."""
    admin = schema.get("admin")
    if not isinstance(admin, dict):
        return {}
    reason = admin.get("description") if isinstance(admin.get("description"), str) and admin["description"].strip() else None
    return {"admin": reason or "Set by an administrator."}


def app_form(store, folders, program, cache=None):
    """Gemini's settings as pages and groups, built from the installed Gemini's own list (``getSettingsSchema()``).
    With no list to read (an older or a missing Gemini), the settings present in its files, as plain read-only rows."""
    version, schema, problem = installed_schema(program, cache)
    if schema:
        return {**settings_form(schema, locked=remote_only(schema)), "origin": "schema", "version": version}
    scopes, overlays = settings_layers(store, folders)
    paths = dict.fromkeys(layer.path for scope in scopes for layer in (scope, *overlays.get(scope.id, ())) if layer.path)
    documents = [document.root.value for path in paths if (document := _read(path, jsonc=True)) is not None]
    form = {**present_settings(documents), "origin": "files", **({"version": version} if version else {})}
    if form["pages"]:
        form["pages"][0]["description"] = problem or "Fire couldn’t find Gemini’s list of settings, so these are the settings in its files."
    return form


def settings_files(store, folders, fields, models=None):
    """`models`: what Gemini offers now, as the choices of its model setting."""
    scopes, overlays = settings_layers(store, folders)
    return SettingsFiles("gemini", fields, scopes, jsonc=True, overlays=overlays,
                         options=None if models is None else {"model.name": models})


def picked_model(form):
    """The form with Gemini's model picked from the models Gemini offers. Gemini also takes a name it doesn't list."""
    def drawn(field):
        return {**field, "kind": "choice", "optionsFromReading": True, "allowCustom": True, "optionSearch": "Search models"} if field["id"] == "model.name" else field
    return {**form, "groups": [{**group, "fields": [drawn(field) for field in group["fields"]]} for group in form["groups"]]}


def config_value(path, *keys):
    document = _read(path, jsonc=True)
    return document.lookup(keys)[1] if document else None


def remembered_model(config):
    value = config_value(config / "settings.json", "model", "name")
    return value if isinstance(value, str) and value.strip() else None


def save_model(config, model):
    # /model calls setValue(User, "model.name", model). Use the same user file
    # and the same locked, comment-preserving edit as the Settings panel.
    user = SettingsScope("user", "User Settings", config / "settings.json")
    files = SettingsFiles("gemini", [{"id": "model.name", "kind": "text"}], (user,), jsonc=True)
    revision = files.rows()[0]["fields"]["revision"]
    files.update({"target": "gemini~user", "operation": "update",
                  "arguments": {"changes": {"model.name": model}, "revision": revision}})
    if remembered_model(config) != model:
        raise ValueError("Gemini CLI’s saved model could not be verified.")


def folder_trust_enabled(layers):
    return next((value for path in reversed(layers)
                 if isinstance(value := config_value(path, "security", "folderTrust", "enabled"), bool)), True)


def folder_trust(config, folder, layers):
    forced = os.environ.get("GEMINI_CLI_TRUST_WORKSPACE")
    if os.environ.get("GEMINI_RESTRICTED_MODE") == "true" or forced == "false":
        return "DO_NOT_TRUST"
    if forced == "true":
        return "TRUST_FOLDER"
    if not folder_trust_enabled(layers):
        return "TRUST_FOLDER"
    return stored_folder_trust(config, folder)


def stored_folder_trust(config, folder):
    rules = config_value(config / "trustedFolders.json")
    closest = (0, None)
    for path, level in rules.items() if isinstance(rules, dict) else ():
        if level not in ("TRUST_FOLDER", "TRUST_PARENT", "DO_NOT_TRUST") or not Path(path).is_absolute():
            continue
        rule = Path(path)
        if level == "TRUST_PARENT":
            rule = rule.parent
        try:
            if len(path) > closest[0] and folder.is_relative_to(rule.resolve()):
                closest = (len(path), level)
        except (OSError, RuntimeError):
            continue
    return closest[1]


def native_workspace_settings(config, folder):
    system, defaults = map(native_system_file, system_paths())
    user = config / "settings.json"
    base = (defaults, user, system)
    trust = folder_trust(config, folder.resolve(), base)
    if trust in ("TRUST_FOLDER", "TRUST_PARENT") and folder.resolve() not in (config.parent, Path.home().resolve()):
        return (defaults, user, folder / ".gemini/settings.json", system)
    return base


def workspace_directories(config, folder):
    root = folder.resolve()
    layers = native_workspace_settings(config, folder)
    # An interactive Gemini session may accept unremembered roots for that
    # session. The on-disk view can only claim remembered trust.
    check_extra_trust = folder_trust_enabled(layers) and folder_trust(config, root, layers) in ("TRUST_FOLDER", "TRUST_PARENT")
    directories = {root: None}
    for file in layers:
        paths = config_value(file, "context", "includeDirectories")
        for path in paths if isinstance(paths, list) else ():
            if not isinstance(path, str) or not path.strip() or ENV_REFERENCE.search(path):
                continue
            try:
                directory = (folder / Path(path).expanduser()).resolve(strict=True)
                if directory.is_dir() and (not check_extra_trust or stored_folder_trust(config, directory) in ("TRUST_FOLDER", "TRUST_PARENT")):
                    directories[directory] = None
            except (OSError, RuntimeError, ValueError):
                continue
    return list(directories)


def permissions(config, folder):
    system, defaults = map(native_system_file, system_paths())
    trust = folder_trust(config, folder.resolve(), (defaults, config / "settings.json", system))
    explicit = config_value(config / "trustedFolders.json", str(folder.resolve()))
    levels = ("TRUST_FOLDER", "TRUST_PARENT", "DO_NOT_TRUST")
    values = {
        "trust.folder": str(folder),
        "trust.level": explicit if explicit in levels else "Not Set",
        "trust.effective": "Trusted" if trust in levels[:2] else "Not trusted" if trust else "Not Set",
    }
    modes = {"default": "normal", "autoEdit": "autoEdit", "auto_edit": "autoEdit", "yolo": "yolo", "plan": "plan"}
    rules = {name: [] for name in modes.values()}
    for location, directory in (("User", config / "policies"), ("Workspace", folder / ".gemini/policies")):
        for file in sorted(directory.glob("*.toml")):
            try:
                if file.is_symlink() or not file.is_file() or file.stat().st_size > 1024 * 1024:
                    continue
                entries = tomllib.loads(file.read_text(encoding="utf-8")).get("rule")
            except (OSError, ValueError):
                continue
            for rule in entries if isinstance(entries, list) else ():
                if not isinstance(rule, dict) or rule.get("decision") not in ("allow", "deny", "ask_user"):
                    continue
                tools = rule.get("toolName")
                if isinstance(tools, str):
                    tools = [tools]
                tool = ", ".join(name for name in tools if isinstance(name, str)) if isinstance(tools, list) else ""
                line = f"{rule['decision'].upper()} · {tool or 'all tools'} · {location} · {file.name}"
                mode_list = rule.get("modes")
                names = {modes.get(mode) for mode in mode_list if isinstance(mode, str)} if isinstance(mode_list, list) and mode_list else {"normal"}
                for name, group in rules.items():
                    if name in names and (name == "normal" or "normal" not in names) and len(group) < 100:
                        group.append(line)
    values.update({f"policy.{name}": group for name, group in rules.items()})
    return {key: {"state": "read-only", "value": value} for key, value in values.items()}
