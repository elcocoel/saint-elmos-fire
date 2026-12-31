"""Fail a release when a known vendor launch stops carrying its update policy."""
from __future__ import annotations

import ast
import json
from pathlib import Path
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]

# This includes secondary launch surfaces, which do not go through the chat bridge.
SITES = (
    ("connections/codex/native.py", "start", "codex"),
    ("connections/claude-code/bridge.py", "cli_version", "claude-code"),
    ("connections/claude-code/claude_cli.py", "connect", "claude-code"),
    ("connections/claude-code/claude_sections.py", "cli_run", "claude-code"),
    ("connections/claude-code/claude_mcp.py", "change", "claude-code"),
    ("connections/copilot/world.py", "native_inventory", "copilot"),
    ("connections/copilot/mcp.py", "change", "copilot"),
    ("connections/gemini-cli/bridge.py", "set_extension", "gemini"),
    ("connections/gemini-cli/gemini_mcp.py", "change", "gemini"),
    ("connections/pi/pi_rpc.py", "open", "pi"),
    ("connections/pi/pi_native.py", "sdk_root", "pi"),
    ("connections/opencode/native.py", "start_server", "opencode"),
    ("connections/opencode/mcp.py", "run_cli", "opencode"),
    ("fire_engine/acp_client.py", "start", "agent"),
    ("fire_engine/connection_setup.py", "command", "app"),
    ("fire_engine/connection_setup.py", "open_vendor_terminal", "app"),
    ("fire_engine/window_tools.py", "_run", "app"),
)

REQUIRED = {
    "codex": (["-c", "check_for_update_on_startup=false"], {}),
    "claude-code": ([], {"DISABLE_AUTOUPDATER": "1"}),
    "copilot": (["--no-auto-update"], {"COPILOT_AUTO_UPDATE": "false"}),
    "gemini": ([], {}),
    "pi": ([], {"PI_OFFLINE": "1"}),
    "opencode": ([], {"OPENCODE_DISABLE_AUTOUPDATE": "1"}),
}


def check_sites(engine):
    declared = {(path, name): app for path, name, app in SITES}
    covered = set()
    for source in [*(engine / "fire_engine").rglob("*.py"), *(engine / "connections").rglob("*.py")]:
        name = source.relative_to(engine).as_posix()
        for function in ast.walk(ast.parse(source.read_bytes(), filename=name)):
            if not isinstance(function, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            site = (name, function.name)
            calls = [node for node in ast.walk(function) if isinstance(node, ast.Call)
                     and isinstance(node.func, ast.Name) and node.func.id == "launch"]
            if site in declared:
                if len(calls) != 1 or not any(keyword.arg == "app" and (
                    keyword.value.value if isinstance(keyword.value, ast.Constant) else ast.unparse(keyword.value)
                ) == declared[site] for keyword in calls[0].keywords):
                    raise RuntimeError(f"{name}:{function.name} must pass the {declared[site]} update policy")
                covered.add(site)
    if missing := declared.keys() - covered:
        raise RuntimeError(f"update launch site missing: {sorted(missing)}")
    for filename in ("fire_engine/orca_live.py", "fire_engine/orca_settings_apply.py", "connections/orca/mcp.py"):
        if '"ELECTRON_RUN_AS_NODE": "1"' not in (engine / filename).read_text():
            raise RuntimeError(f"{filename} must start its Orca helper in Node mode")
    keeper = (engine / "fire_engine/orca_keeper.py").read_text()
    node = (engine / "fire_engine/orca_node_serve.cjs").read_text()
    if ('"ELECTRON_RUN_AS_NODE": "1", **policy_env' not in keeper or '[parts.binary, NODE_SERVE,' not in keeper
            or "delegated_environment(agent, os.environ)" not in keeper
            or "usesMacUpdateHandoff: false" not in node or "selected.kind !== 'orcad'" not in node
            or "assertNoUpdateHandoff();\n  return serveWithOrcad" not in node):
        raise RuntimeError("Orca keeper must use the Node server with update handoff disabled")
    history = (engine / "fire_engine/orca_history.py").read_text()
    # A line Fire starts itself. What Orca resumes by the session's id (terminal.ensureAgentSession) is Orca's own launch,
    # with Orca's own update control.
    if ('{"env": update_env}' not in history or "delegated_environment(" not in history
            or "check_for_update_on_startup=false" not in history):
        raise RuntimeError("Orca terminal resume must carry the vendor update policy")


def check_arguments(engine):
    sys.path.insert(0, str(engine))
    try:
        from fire_engine.cli_launch import launch

        with tempfile.TemporaryDirectory() as directory:
            state = Path(directory)
            system = state / "vendor.json"
            system.write_text('{"general":{"enableAutoUpdate":true,"enableAutoUpdateNotification":true}}')
            for app, (args, required_env) in REQUIRED.items():
                argv, env = launch(["/vendor/renamed", "subcommand"],
                                   {"FIRE_STATE": directory, "GEMINI_CLI_SYSTEM_SETTINGS_PATH": str(system)},
                                   app=app)
                if argv[1:] != [*args, "subcommand"] or any(env.get(key) != value for key, value in required_env.items()):
                    raise RuntimeError(f"{app} launch missing its vendor update control")
                if app == "gemini":
                    settings = Path(env["GEMINI_CLI_SYSTEM_SETTINGS_PATH"])
                    values = json.loads(settings.read_text())["general"]
                    if settings == system or any(values.get(key) is not False for key in
                                                ("enableAutoUpdate", "enableAutoUpdateNotification")):
                        raise RuntimeError("gemini launch missing its system update policy")
    finally:
        sys.path.pop(0)


def main():
    engine = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / "engine"
    try:
        check_sites(engine)
        check_arguments(engine)
    except (OSError, ValueError, KeyError, RuntimeError) as exc:
        sys.exit(f"Connected-app update gate: {exc}")
    print(f"Connected-app update gate passed ({len(SITES)} launch sites and Orca’s Node keeper).")


if __name__ == "__main__":
    main()
