"""User MCP registration through Gemini CLI's config commands."""
import os
from pathlib import Path
import re
import subprocess
import tempfile

from fire_engine.cli_launch import launch
from fire_engine.desktop_platform import for_system
from fire_engine.mcp_argv import NAME, launch_fields
from fire_engine.settings_files import _read

LABEL = "Gemini CLI"
# Gemini indexes plain JS objects by server name.
RESERVED = {"__proto__", "prototype", "constructor", "toString", "toLocaleString", "valueOf",
            "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable", "__defineGetter__",
            "__defineSetter__", "__lookupGetter__", "__lookupSetter__"}


def valid_name(name):
    return isinstance(name, str) and NAME.fullmatch(name) and name not in RESERVED


def source_supported(raw):
    # A portable projection can omit vendor-specific credentials (for example an OAuth client secret).
    # Only copy source shapes whose fields we understand before projecting them onto the CLI arguments.
    return raw.keys() <= {"type", "command", "args", "url", "httpUrl", "tools", "enabled_tools", "disabled_tools",
                          "includeTools", "excludeTools", "allowedTools", "toolExposure", "enabled", "disabled", "_pending"}


def native_config(name, portable):
    if not valid_name(name) or not isinstance(portable, dict):
        return None
    filters = {}
    for field, native in (("enabled_tools", "includeTools"), ("disabled_tools", "excludeTools")):
        if field in portable:
            names = portable[field]
            if not isinstance(names, list) or not names or not all(isinstance(t, str) and NAME.fullmatch(t) for t in names):
                return None
            filters[native] = names
    fields = launch_fields({k: v for k, v in portable.items() if k not in ("enabled_tools", "disabled_tools")})
    if fields is None:
        return None
    return {**fields, **({"type": "http"} if "url" in fields else {}), **filters}


def system_paths(environment=None):
    env = os.environ if environment is None else environment
    directory = for_system(mac=Path("/Library/Application Support/GeminiCli"),
                           windows=Path(r"C:\ProgramData\gemini-cli"), linux=Path("/etc/gemini-cli"))
    system = Path(env.get("GEMINI_CLI_SYSTEM_SETTINGS_PATH") or directory / "settings.json")
    return system, Path(env.get("GEMINI_CLI_SYSTEM_DEFAULTS_PATH") or system.with_name("system-defaults.json"))


def document(path):
    doc = _read(path, jsonc=True, trailing_commas=True)
    if doc is None:
        raise ValueError("Gemini CLI’s settings could not be read.")
    return doc.root.value


def other_scopes(profile, system_files):
    for path in system_files:
        yield "managed", path, None
    directory = profile / "extensions"
    try:
        installed = sorted(directory.iterdir())
    except FileNotFoundError:
        return
    for extension in installed:
        if extension.is_dir():
            metadata = document(extension / ".gemini-extension-install.json")
            root = extension
            if metadata.get("type") == "link":
                source = metadata.get("source")
                if not isinstance(source, str) or not Path(source).is_absolute():
                    raise ValueError("Gemini CLI’s linked extension could not be identified.")
                root = Path(source)
            yield "extension", root / "gemini-extension.json", extension.name


def servers(data):
    result = data.get("mcpServers", {})
    if not isinstance(result, dict) or any(not isinstance(entry, dict) for entry in result.values()):
        raise ValueError("Gemini CLI’s server declarations could not be identified.")
    return result


def saved(profile, system_files, name):
    user = document(profile / "settings.json")
    for scope, path, _ in other_scopes(profile, system_files):
        layer = document(path)
        if name in servers(layer):
            raise ValueError("Another Gemini CLI configuration declares this server name.")
        if scope == "managed":
            check_policy(layer, name)
    check_policy(user, name)
    return servers(user).get(name)


def check_policy(layer, name):
    selection = layer.get("mcp", {})
    if not isinstance(selection, dict):
        raise ValueError("Gemini CLI’s MCP policy could not be read.")
    for field in ("allowed", "excluded"):
        if field in selection:
            names = selection[field]
            if not isinstance(names, list) or not all(isinstance(item, str) for item in names):
                raise ValueError("Gemini CLI’s MCP policy could not be read.")
            matches = name.lower() in {item.strip().lower() for item in names}
            if matches != (field == "allowed"):
                raise ValueError("Gemini CLI’s MCP policy blocks this server.")
    admin = layer.get("admin", {})
    policy = admin.get("mcp", {}) if isinstance(admin, dict) else None
    if not isinstance(policy, dict) or not isinstance(policy.get("requiredConfig", {}), dict):
        raise ValueError("Gemini CLI’s administrator settings could not be read.")
    if policy.get("config") or name in policy.get("requiredConfig", {}) or policy.get("enabled") is False:
        raise ValueError("Gemini CLI’s administrator controls this server.")


def listed(output, name, expected):
    """Read the restricted listing only. Gemini labels every unrestricted entry Disabled in this context."""
    lines = output.decode().splitlines()
    if lines == ["No MCP servers configured."]:
        return False
    if "Configured MCP servers:" not in lines or not any("because this folder is untrusted" in line for line in lines):
        raise ValueError("Gemini CLI’s configuration listing could not be identified.")
    rows = [line for line in lines if re.match(r"^[^ ]+ " + re.escape(name) + r"(?::| \(from )", line)]
    if not rows:
        return False
    if "command" in expected:
        target = expected["command"] + " " + " ".join(expected["args"]) + " (stdio)"
    else:
        target = expected["url"] + " (http)"
    if rows != [f"○ {name}: {target} - Disabled"]:
        raise ValueError("Gemini CLI’s effective registration does not match the user declaration.")
    return True


def change(program, profile, system_files, name, config, remove):
    if not valid_name(name) or not isinstance(config, dict) or type(remove) is not bool:
        raise ValueError("Choose a configured MCP server.")
    expected = config if remove else native_config(name, config)
    if expected is None:
        raise ValueError("These settings cannot be safely passed on Gemini CLI’s command line.")
    with tempfile.TemporaryDirectory(prefix="fire-gemini-mcp-") as cwd:
        def run(*args):
            argv, env = launch([program, "mcp", *args], app="gemini")
            env.update(GEMINI_CLI_HOME=str(profile.parent), GEMINI_CLI_TRUST_WORKSPACE="false",
                       GEMINI_RESTRICTED_MODE="true", NO_COLOR="1", FORCE_COLOR="0", CI="1",
                       npm_config_update_notifier="false")
            result = subprocess.run(argv, env=env, cwd=cwd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                    stderr=subprocess.STDOUT, timeout=7, check=False)
            if result.returncode:
                raise ValueError("Gemini CLI declined the configuration change.")
            return result.stdout

        def verify(present):
            # list normally connects to every server. Restricted mode skips both stdio startup and HTTP.
            visible = listed(run("list"), name, expected)
            entry = saved(profile, system_files, name)
            if visible != present or entry != (expected if present else None):
                raise ValueError("Gemini CLI’s user registration changed.")

        # A config read can take time. Fence shadowed entries before starting the CLI and
        # repeat the file check after its independent listing, directly before mutation.
        if saved(profile, system_files, name) != (expected if remove else None):
            raise ValueError("Gemini CLI’s user registration changed.")
        verify(remove)
        if remove:
            run("remove", "--scope", "user", name)
        else:
            transport = "http" if "url" in expected else "stdio"
            args = ["add", "--scope", "user", "--transport", transport, name,
                    expected.get("url") or expected["command"]]
            for field, option in (("includeTools", "--include-tools"), ("excludeTools", "--exclude-tools")):
                if field in expected:
                    args.extend([option, *expected[field]])
            if expected.get("args"):
                args.extend(["--", *expected["args"]])
            run(*args)
        verify(not remove)
    return {"registered": not remove}
