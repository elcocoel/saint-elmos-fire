"""The real apps Fire talks to over ACP, and Pi over its own RPC, each from a scratch home against the made-up model: for
the runs outside the gate, and for making the recordings the gate plays. No account, no network model, nothing of the user's.

``REAL_ACP_APPS`` names a JSON file: ``{"opencode": {"program": "/scratch/opencode", "version": "2.6.7"}, ...}``. Without it
the recordings are played instead (``recordings/acp/<app>.json``, ``recordings/pi.json``). New ones, from what a run of
test_acp_recordings.py wrote:

    REAL_ACP_APPS=<apps.json> .venv/bin/python engine/tests/real_acp_apps.py <the run's ACP_RAW folder>
"""
from __future__ import annotations

import contextlib
import json
import os
import shlex
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
RECORDINGS = HERE / "recordings"
#: Hermes over its own gateway: the turns made_up_gateway.py plays, from both test files' runs.
GATEWAY = RECORDINGS / "hermes-gateway.json"
APPS = ("opencode", "hermes", "copilot", "gemini", "pi", "goose", "cursor")
#: A program an app was before, played as that app's connection: name -> the app.
BEFORE = {"cursor-agent": "cursor"}
#: What the real program is asked beside its chats, for the recording: how it says what it is, and what fills its pages.
ASKED = {"cursor": (("--version",), ("inspect", "--json"))}
#: The files about a chat that Fire reads beside ACP, under the app's home: Copilot's journal, Gemini CLI's old chats.
KEEPS = {"copilot": (".copilot/session-state/*/events.jsonl",),
         "gemini": (".gemini/projects.json", ".gemini/tmp/*/.project_root", ".gemini/tmp/*/chats/session-*.jsonl")}

#: What fills the app's own pages, in its home; in a played run too, for what Fire reads from a file.
PAGES = {"goose": {
    ".config/goose/recipes/weekly-notes.yaml": 'version: "1.0.0"\ntitle: Weekly notes\ndescription: Collects the notes of the week\n'
                                               'prompt: Collect the notes of this week.\n',
    ".config/goose/skills/planting/SKILL.md": "---\nname: planting\ndescription: When to plant what\n---\nPlant tulips in autumn.\n",
    ".local/share/goose/schedule.json": json.dumps([
        {"id": "weekly-notes", "source": "weekly-notes.yaml", "cron": "0 0 9 * * 1", "last_run": "2026-12-21T09:00:00Z"},
        {"id": "tidy", "source": "tidy.yaml", "cron": "0 30 18 * * *", "last_run": None, "paused": True}])},
    "cursor": {
    ".grok/plugins/garden/plugin.json": json.dumps({"name": "garden", "version": "1.2.0", "description": "Helps in the garden."}),
    ".grok/skills/planting/SKILL.md": "---\nname: planting\ndescription: When to plant what\n---\nPlant tulips in autumn.\n",
    ".grok/agents/gardener.md": "---\nname: gardener\ndescription: Plans the beds\nmodel: fast\n---\nPlan the beds.\n",
    ".grok/hooks/water.json": json.dumps({"hooks": {"SessionEnd": [{"hooks": [{"type": "command", "command": "true"}]}]}}),
    ".grok/trusted_folders.toml": '[folders."{work}"]\ntrusted = true\ndecided_at = 1798000000\n',
    ".grok/config.toml": '# the user\'s own words\n[cli]\nchannel = "unified"\nauto_update = false\n\n[plugins]\nenabled = ["garden"]\n\n'
                         '[permission]\nallow = ["Bash(git status)"]\ndeny = ["Read(.env)"]\n'},
    "cursor-agent": {
    ".cursor/plugins/local/garden/.cursor-plugin/plugin.json": json.dumps({"name": "garden", "version": "1.2.0", "description": "Helps in the garden."}),
    ".cursor/skills/planting/SKILL.md": "---\nname: planting\ndescription: When to plant what\n---\nPlant tulips in autumn.\n",
    ".cursor/agents/gardener.md": "---\nname: gardener\ndescription: Plans the beds\nmodel: fast\n---\nPlan the beds.\n",
    ".cursor/hooks.json": json.dumps({"version": 1, "hooks": {"stop": [{"command": "./hooks/water.sh"}]}}),
    ".cursor/permissions.json": '{\n  // what may run by itself\n  "terminalAllowlist": ["git status", "ls"],\n  "autoRun": {"block_instructions": ["Never push."]}\n}\n',
    ".cursor/cli-config.json": json.dumps({"version": 1, "editor": {"vimMode": False}, "permissions": {"allow": ["Shell(ls)"], "deny": []}}, indent=2)}}
#: What stands in the folder its chats are in.
WORK = {"cursor": {
    "AGENTS.md": "Water the plants.\n",
    ".cursor/rules/beds.mdc": "---\ndescription: How the beds are laid out\nglobs:\nalwaysApply: false\n---\nOne crop to a bed.\n"},
    "cursor-agent": {
    "AGENTS.md": "Water the plants.\n",
    ".cursor/rules/beds.mdc": "---\ndescription: How the beds are laid out\nglobs:\nalwaysApply: false\n---\nOne crop to a bed.\n",
    ".cursor/rules/garden/seeds.mdc": "---\nglobs: seeds/**\nalwaysApply: false\n---\nName the seeds.\n",
    ".cursor/hooks.json": json.dumps({"version": 1, "hooks": {"beforeShellExecution": [{"command": "./check.sh", "matcher": "rm"}]}})}}
#: What the app says to a command that isn't a chat, for a played run.
SAYS = {"goose": {"info": "Sessions DB (sqlite):    {home}/.local/share/goose/sessions/sessions.db    \n"}}


def recording(app: str) -> Path:
    """``cursor-agent``'s is made up: nobody recorded it before it became Grok Build (its ``about``)."""
    return RECORDINGS / ("pi.json" if app == "pi" else f"acp/{app}.json")


def launch(app: str) -> list[str]:
    """The arguments that start the app for a chat."""
    from fire_engine import acp_agents

    return ["--mode", "rpc"] if app == "pi" else list(acp_agents.launch_args(BEFORE.get(app, app)))


def real() -> dict[str, dict]:
    path = os.environ.get("REAL_ACP_APPS")
    return json.loads(Path(path).read_text(encoding="utf-8")) if path else {}


def _files(app: str, home: Path, model: str) -> dict[str, str]:
    """The settings each app needs to use the made-up model, to ask before it acts, and never to update itself."""
    if app == "opencode":
        limit = {"context": 128000, "output": 8000}
        return {".config/opencode/opencode.json": json.dumps({
            "autoupdate": False, "share": "disabled", "model": "fake/fake-1",
            "permissions": [{"action": "shell", "resource": "*", "effect": "ask"}, {"action": "edit", "resource": "*", "effect": "ask"},
                            {"action": "question", "resource": "*", "effect": "allow"}],
            "providers": {"fake": {"name": "Fake", "package": "@opencode/ai/providers/openai-compatible",
                                   "settings": {"baseURL": f"{model}/v1", "apiKey": "none"},
                                   "models": {name: {"name": name, "limit": limit} for name in ("fake-1", "fake-2")}}}})}
    if app == "hermes":
        return {"hermes/config.yaml": f"model:\n  default: fake-1\n  provider: custom\n  base_url: {model}/v1\n  api_key: none\n"
                                       "  context_length: 128000\napprovals:\n  mode: manual\nupdates:\n  check: false\n  auto_update: false\n"
                                       "memory:\n  memory_enabled: false\n  user_profile_enabled: false\n"}
    if app == "gemini":
        return {".gemini/settings.json": json.dumps({
            "security": {"auth": {"selectedType": "gemini-api-key"}}, "privacy": {"usageStatisticsEnabled": False},
            "general": {"enableAutoUpdate": False, "enableAutoUpdateNotification": False}, "telemetry": {"enabled": False}})}
    if app == "pi":
        models = [{"id": name, "name": name, "contextWindow": 128000, "maxTokens": 8000, "reasoning": name == "fake-1"} for name in ("fake-1", "fake-2")]
        return {".pi/agent/models.json": json.dumps({"providers": {"fake": {
                    "baseUrl": f"{model}/v1", "api": "openai-completions", "apiKey": "none", "models": models}}}),
                ".pi/agent/settings.json": json.dumps({"defaultProvider": "fake", "defaultModel": "fake-1"}),
                ".pi/agent/extensions/asks.ts": (HERE / "fake_apps" / "pi_asks.ts").read_text(encoding="utf-8")}
    if app == "cursor":
        models = "".join(f'\n[model.{name}]\nmodel = "{name}"\nname = "{name}"\nbase_url = "{model}/v1"\napi_key = "none"\n'
                         f'context_window = 128000\n{"supports_reasoning_effort = true" if name == "fake-1" else ""}\n' for name in ("fake-1", "fake-2"))
        return {".grok/config.toml": PAGES[app][".grok/config.toml"] + f'\n[models]\ndefault = "fake-1"\n{models}'}
    if app == "goose":
        # Goose reads from a model's name whether it has effort levels, not from the "reasoning" its own form has. It sends pictures
        # only to a model said to see them (openai.rs:466)
        models = [{"name": name, "context_limit": 128000, "supports_vision": True} for name in ("fake-claude", "fake-2")]
        return {".config/goose/custom_providers/fake.json": json.dumps({
                    "name": "fake", "engine": "openai", "display_name": "Fake", "base_url": f"{model}/v1/chat/completions", "models": models,
                    "requires_auth": False, "dynamic_models": False, "skip_canonical_filtering": True, "supports_streaming": True}),
                # Goose has no question tool: its extensions ask, over MCP
                ".config/goose/config.yaml": json.dumps({"extensions": {"asks": {
                    "enabled": True, "type": "stdio", "name": "asks", "description": "Asks the user.", "cmd": "/usr/bin/env",
                    "args": ["python3", str(home / ".config/goose/asks_mcp.py")], "timeout": 300}}}),
                ".config/goose/asks_mcp.py": (HERE / "fake_apps" / "asks_mcp.py").read_text(encoding="utf-8"),
                # allowed beforehand, as with "Always allow": else its approval comes before every question
                ".config/goose/permission.yaml": json.dumps({"user": {"always_allow": ["asks__ask_user"], "ask_before": [], "never_allow": []}})}
    return {}


def environment(app: str, home: Path, model: str) -> dict[str, str]:
    """What the app and Fire's bridge to it both run with: where the app keeps its things, in the scratch home."""
    base = {"HOME": str(home)}
    return {**base, **{
        "opencode": {"OPENCODE_DISABLE_AUTOUPDATE": "1", "OPENCODE_DISABLE_MODELS_FETCH": "1"},
        "hermes": {"HERMES_HOME": str(home / "hermes"), "PYTHONDONTWRITEBYTECODE": "1"},
        "copilot": {"COPILOT_HOME": str(home / ".copilot"), "COPILOT_TELEMETRY_DISABLED": "true", "COPILOT_PROVIDER_TYPE": "openai",
                    "COPILOT_PROVIDER_BASE_URL": f"{model}/v1", "COPILOT_PROVIDER_API_KEY": "none", "COPILOT_MODEL": "fake-1"},
        "gemini": {"GEMINI_CLI_HOME": str(home), "GOOGLE_GEMINI_BASE_URL": model, "GEMINI_API_KEY": "none",
                   "GEMINI_CLI_NO_RELAUNCH": "true", "GEMINI_CLI_TRUST_WORKSPACE": "true"},
        "goose": {"GOOSE_PROVIDER": "fake", "GOOSE_MODEL": "fake-claude", "GOOSE_MODE": "approve", "GOOSE_DISABLE_KEYRING": "1",
                  "GOOSE_TELEMETRY_OFF": "1"},
        "cursor": {"GROK_DISABLE_AUTOUPDATER": "1", "BROWSER": "/usr/bin/true"},
        "pi": {"PI_CODING_AGENT_DIR": str(home / ".pi" / "agent"), "PI_OFFLINE": "1"}}.get(app, {})}


def install(app: str, folder: Path, work: Path, model: str) -> tuple[Path, dict[str, str], Path]:
    """The program Fire connects for ``app``, what its connection runs with, and where its messages are written down.

    The program is a small script: it starts the real app (through the tap when Fire talks to it, so the run is recorded)
    or the recording, always with the scratch home's environment and nothing of this one's.
    """
    home, raw = folder / "home", folder / "raw.jsonl"
    home.mkdir(parents=True, exist_ok=True)
    here, program = real().get(app), folder / app
    env = environment(app, home, model)
    python, tap = shlex.quote(sys.executable), shlex.quote(str(HERE / "fake_apps" / "acp_tap.py"))
    gateway = f"{python} {shlex.quote(str(HERE / 'fake_apps' / 'gateway_tap.py'))} attach {shlex.quote(str(folder / 'gateway.jsonl'))} --"
    for name, text in {**PAGES.get(app, {}), **(_files(app, home, model) if here else {})}.items():
        (home / name).parent.mkdir(parents=True, exist_ok=True)
        (home / name).write_text(text.replace("{work}", str(work.resolve())), encoding="utf-8")
    for name, text in WORK.get(app, {}).items():
        (work / name).parent.mkdir(parents=True, exist_ok=True)
        (work / name).write_text(text, encoding="utf-8")
    if here:
        path = ":".join([str(Path(here["program"]).parent), *here.get("path", []), "/usr/bin", "/bin", "/usr/sbin", "/sbin"])
        given = " ".join(shlex.quote(f"{key}={value}") for key, value in {**env, "PATH": path, "TMPDIR": "/tmp", "LANG": "en_US.UTF-8"}.items())
        command = " ".join(shlex.quote(part) for part in (*here.get("before", []), here["program"]))
        chat = shlex.quote(" ".join(launch(app)))
        body = (f'case " $* " in\n  *" gateway attach "*) exec env -i {given} {gateway} {command} "$@" ;;\n'
                f'  *" "{chat}" "*) exec env -i {given} {python} {tap} {shlex.quote(str(raw))} -- {command} "$@" ;;\n'
                f'  *) exec env -i {given} {command} "$@" ;;\nesac\n')
    else:
        played, log = shlex.quote(str(recording(app))), shlex.quote(str(raw))
        given = f"RECORDED_PI={played} RECORDED_PI_LOG={log}" if app == "pi" else \
            f"RECORDED_ACP={played} RECORDED_ACP_CWD={shlex.quote(str(work))} RECORDED_ACP_LOG={log}" + (
                f" RECORDED_ACP_SAYS={shlex.quote(json.dumps(SAYS[app]))}" if app in SAYS else "")
        player = f"{python} " + shlex.quote(str(HERE / "fake_apps" / {"pi": "recorded_pi.py", "hermes": "made_up_gateway.py"}.get(app, "recorded_acp.py")))
        body = f'export {given}\nexec {player} "$@"\n'
        if app == "hermes":  # its gateway, and its ACP
            body = (f"export {given} MADE_UP_GATEWAY={shlex.quote(str(GATEWAY))} HERMES_HOME={shlex.quote(env['HERMES_HOME'])}\n"
                    f'case " $* " in\n  *" gateway attach "*) exec {gateway} {player} "$@" ;;\n  *) exec {player} "$@" ;;\nesac\n')
    program.write_text(f"#!/bin/sh\n{body}", encoding="utf-8")
    program.chmod(0o700)
    return program, env, raw


def ask(app: str, program: Path, work: Path, raw: Path) -> None:
    """Writes down what the real program says to the commands in ``ASKED``, for the recording."""
    if app in ASKED:
        said = {" ".join(args): subprocess.run([program, *args], cwd=work, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30).stdout
                for args in ASKED[app]}
        (raw / f"{app}-says.json").write_text(json.dumps(said), encoding="utf-8")


def said_to(path: Path) -> dict | None:
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None


def journals(fire: Path) -> list[Path]:
    """Pi's own files of the chats made in Fire, in Fire's data folder."""
    return sorted(fire.glob("state/pi/native/*/*.jsonl"))


def leave_to_the_app(fire: Path, apps: Path, pi: Path) -> None:
    """Fire's own copy of the chats goes, so each comes from the app's list and the app's own record alone. ``apps``: what is
    the apps' own. Pi lists what its own window made: its chat is put where that window would have written it, in ``pi``."""
    for copy in fire.glob("**/sessions.json"):
        if apps not in copy.parents:
            copy.unlink()
    for journal in journals(fire):
        own = pi / "home" / ".pi" / "agent" / "sessions" / "work" / journal.name
        own.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(journal, own)


def close(folder: Path) -> None:
    """Hermes keeps a gateway of its own running for a while after its last chat closed: end the one of this scratch home."""
    state = folder / "home" / "hermes" / "gateway_state.json"
    with contextlib.suppress(OSError, ValueError, KeyError, TypeError):
        pid = int(json.loads(state.read_text(encoding="utf-8"))["pid"])
        os.kill(pid, signal.SIGTERM)
        for _ in range(50):
            time.sleep(0.1)
            os.kill(pid, 0)  # raises once it is gone


def record(folder: Path) -> None:
    sys.path[:0] = [str(HERE.parent), str(HERE / "fake_apps")]
    import acp_tap
    import gateway_tap
    import recorded_pi

    for app, row in real().items():
        if raws := sorted(folder.glob(f"{app}-*.jsonl"), key=lambda path: (path.name != f"{app}-gateway.jsonl", path.name)):
            GATEWAY.write_text(gateway_tap.make(raws, row["version"]), encoding="utf-8")
        if not (folder / f"{app}.jsonl").exists():
            continue  # this run didn't use its ACP
        work, home, fires = (folder / f"{app}.txt").read_text(encoding="utf-8").splitlines()
        said = (recorded_pi.make(folder / "pi.jsonl", row["version"], work, home, fires, row["program"], folder / "pi-journal.jsonl") if app == "pi" else
                acp_tap.make(folder / f"{app}.jsonl", app, row["version"], launch(app), row["program"], work, home, fires, folder / f"{app}-home",
                             said_to(folder / f"{app}-says.json")))
        recording(app).parent.mkdir(parents=True, exist_ok=True)
        recording(app).write_text(said, encoding="utf-8")


if __name__ == "__main__":
    record(Path(sys.argv[1]))
