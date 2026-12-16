"""User-scoped MCP registration through the installed Copilot CLI."""
from __future__ import annotations

import json
import subprocess
import tempfile

from fire_engine.cli_launch import launch
from fire_engine.mcp_argv import NAME, launch_fields
from fire_engine.mcp_inventory import read


LABEL = "GitHub Copilot CLI"


def native_config(name, portable):
    """Only expose launch coordinates and tool names on the CLI's argument vector."""
    if not isinstance(name, str) or not NAME.fullmatch(name) or not isinstance(portable, dict):
        return None
    tools = portable.get("enabled_tools", ["*"])
    if not isinstance(tools, list) or any(not isinstance(t, str) or not NAME.fullmatch(t)
                                          for t in tools if t != "*") or ("*" in tools and tools != ["*"]):
        return None
    fields = launch_fields({key: value for key, value in portable.items() if key != "enabled_tools"})
    if fields is not None:
        return {"type": "http" if "url" in fields else "local", **fields, "tools": tools}
    return None


def change(program, profile, name, config, remove):
    if not isinstance(name, str) or not NAME.fullmatch(name) or not isinstance(config, dict) or type(remove) is not bool:
        raise ValueError("Choose a configured MCP server.")
    expected = config if remove else native_config(name, config)
    if expected is None:
        raise ValueError("This declaration cannot be copied through the Copilot CLI.")
    with tempfile.TemporaryDirectory(prefix="fire-copilot-mcp-") as cwd:
        def run(*args):
            command, env = launch([program, "mcp", *args], app="copilot")
            env.update(COPILOT_HOME=str(profile))
            return subprocess.run(command, env=env, cwd=cwd, stdin=subprocess.DEVNULL,
                                  capture_output=True, timeout=7, check=False)

        def current():
            result = run("get", name, "--json")
            if result.returncode == 1 and result.stderr.splitlines()[:1] == [f'Error: Server "{name}" not found.'.encode()]:
                return None
            if result.returncode == 0:
                value = json.loads(result.stdout)
                if isinstance(value, dict) and set(value) == {name} and isinstance(value[name], dict):
                    return value[name]
            raise ValueError("Copilot could not identify this server.")

        def saved():
            issues = []
            document = read(profile / "mcp-config.json", issues)
            servers = document.get("mcpServers", {} if not document else None)
            if issues or not isinstance(servers, dict) or (name in servers and not isinstance(servers[name], dict)):
                raise ValueError("Copilot’s user MCP configuration is unreadable.")
            return servers.get(name)

        before = current()
        user_entry = saved()
        effective = {**expected, "source": "user", "enabled": True}
        if remove:
            if user_entry != expected or before != effective:
                raise ValueError("The original user registration changed.")
            result = run("remove", name)
        else:
            if before is not None or user_entry is not None:
                raise ValueError("Copilot already has this server name.")
            args = ["add", "--tools", ",".join(expected["tools"])]
            if expected["type"] == "http":
                args += ["--transport", "http", name, expected["url"]]
            else:
                args += [name, "--", expected["command"], *expected["args"]]
            result = run(*args)
        if result.returncode:
            raise ValueError("Copilot declined the registration change.")
        after = current()
        if remove:
            if saved() is not None or after is not None and after.get("source") == "user":
                raise ValueError("Copilot could not confirm removal.")
        elif saved() != expected or after != effective:
            raise ValueError("Copilot could not confirm the new user registration.")
        return {"registered": not remove}
