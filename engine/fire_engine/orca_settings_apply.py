"""Apply a user's batch of local Orca profile settings through the bundled writer."""
from __future__ import annotations

import asyncio
from functools import lru_cache
import hashlib
import json
import logging
import os
import re
import subprocess
from pathlib import Path
from urllib.parse import urlsplit

from fire_engine import orca_live, orca_world, orca_world_admin
from fire_engine import orca_settings_ssh as ssh, orca_settings_values as form
from fire_engine.orca_rpc import OrcaUnavailable

COMMAND = "settings.orca.apply"
TARGET = {"home": "orca", "kind": "settingsScope", "id": "orca-global"}
WRITER = Path(__file__).with_name("orca_profile_settings.cjs")
MISSING = "Fire can’t find Orca’s settings writer in this version of Orca."
logger = logging.getLogger(__name__)

TOGGLES = {
    "autoRenameBranchFromWork", "sourceControlAi.enabled", "nativeChatCiResultLines",
    "nativeChatOpenedPullRequests", "nativeChatTurnDiffSummary", "pluginSystemEnabled",
    "electronHttp1CompatibilityMode", "experimentalAgentHibernation", "experimentalWslHosts",
    "experimentalEphemeralVms",
}
TEXT = {
    "workspaceDir", "branchPrefixCustom", "sourceControlAi.customAgentCommand",
    "sourceControlAi.actions.branchName.commandInputTemplate", "terminalDefaultShell",
    "httpProxyBypassRules", "nodeDistMirrorUrl",
}
CHOICES = {
    "branchPrefix": {"git-username", "custom", "none"},
    "sourceControlGroupOrder": {"changes-first", "staged-first"},
}
LISTS = {"terminalDefaultShellArgs", "devPluginPaths"}
TOGGLES.update({
    "agentWorkspaceTrustEnabled", "codexTerminalServerIsolation",
    "refreshLocalBaseRefOnWorktreeCreate", "sourceControlCompareAgainstUpstream", "nativeChatResumeWorkOnRestart",
    "nativeChatQueueFollowUps", "nativeChatInheritShellEnvironment", "nativeChatAutoName", "telemetry.optedIn",
    "wslHostOfferDismissed", *("sourceControlAi.prCreationDefaults." + key for key in
        ("draft", "useTemplate", "generateDetailsOnOpen", "openAfterCreate")),
})
CHOICES.update({
    "jiraIssueKeyCasing": {"lowercase", "preserve"}, "agentDefaultSurface": {"chat", "terminal"},
    "claudeAgentTeamsMode": {"off", "in-process", "native-panes-shim"},
    "claudeAccountSwitchRunningSessions": {"ask", "restart", "keep"},
    "terminalWindowsPowerShellImplementation": {"auto", "powershell.exe", "pwsh.exe"},
    "terminalWindowsShell": {"powershell.exe", "cmd.exe", "git-bash", "wsl.exe"},
})
LISTS.update({"nativeChatShellEnvironmentVariables", *ssh.KEYS})
TEXT.add(form.WORKTREE)
for action in form.ACTIONS:
    root = f"sourceControlAi.actions.{action}."
    TEXT.add(root + "commandInputTemplate")
    CHOICES[root + "agentId"] = form.AGENTS | {"custom", "default"}
    TEXT.add(root + "agentArgs")
    if action in form.GENERATION:
        TEXT.add(f"sourceControlAi.modelOverridesByOperation.{action}.model")
        if action != "conversationName":
            TEXT.add(f"sourceControlAi.modelOverridesByOperation.{action}.effort")
    if action in form.LAUNCH:
        CHOICES[root + "surface"] = {"chat", "terminal", "default"}
        TEXT.add(root + "launchPreferences.model")
        LISTS.add(root + "launchPreferences.options")
KEYS = TOGGLES | TEXT | CHOICES.keys() | LISTS | {"agentHibernationIdleMs", "nativeChatIdleStopMinutes", "localWindowsRuntimeDefault"}
STORAGE_KEYS = {key.split(".", 1)[0] for key in KEYS} | {"defaultTuiAgent", "disabledTuiAgents"}
LEGACY_KEYS = {"wslHostOfferDismissed"} | {key for action in form.GIT_TEXT for key in (
    f"sourceControlAi.actions.{action}.agentId",
    f"sourceControlAi.modelOverridesByOperation.{action}.model",
    f"sourceControlAi.modelOverridesByOperation.{action}.effort",
)}
KEYS.difference_update(LEGACY_KEYS)
KEYS.update(f"sourceControlAi.actions.{action}.selection" for action in form.GIT_TEXT)



def invalid(message: str) -> orca_world.CallFailed:
    return orca_world.CallFailed(message, code="invalid_arguments", status=400)


def stale() -> orca_world.CallFailed:
    return orca_world.CallFailed("Orca settings changed. Review the current values and apply again.", code="stale", status=409)


def clean(key: str, value):
    if key.endswith(".selection"):
        return form.clean_text_selection(value)
    if key in TOGGLES and type(value) is bool:
        return value
    if key in CHOICES and isinstance(value, str) and value in CHOICES[key]:
        return value
    if key in LISTS and isinstance(value, list) and len(value) <= 100 and all(
        isinstance(item, str) and (item if key == "terminalDefaultShellArgs" else item.strip())
        and len(item) <= 4096 and "\0" not in item for item in value
    ):
        if key == "nativeChatShellEnvironmentVariables" and not all(form.ENV_NAME.fullmatch(item) for item in value):
            raise invalid("Enter each environment variable by its name.")
        if key.endswith(".launchPreferences.options"):
            form.model_options(value)
        return list(dict.fromkeys(value)) if key == "nativeChatShellEnvironmentVariables" else value
    if key == "nativeChatIdleStopMinutes" and type(value) in (float, int) and 0 <= value <= 2**53 - 1:
        return value
    if key == "localWindowsRuntimeDefault" and isinstance(value, str) and (
        value == "windows-host" or re.fullmatch(r"wsl:[^\x00-\x1f]{1,255}", value)
    ):
        return value
    if key == "terminalDefaultShellArgs" and value is None:
        return None  # Orca treats an absent argument list as its default login-shell mode.
    if key == "sourceControlAi.actions.branchName.commandInputTemplate" and value is None:
        return "{basePrompt}"
    if key == "agentHibernationIdleMs" and type(value) is int and 60_000 <= value <= 86_400_000:
        return value
    if key in TEXT and isinstance(value, str) and len(value) <= 4096 and "\0" not in value:
        if key.endswith(".model") and len(value.strip()) > 512:
            raise invalid("Enter a model ID of up to 512 characters.")
        if key == form.WORKTREE or key == "terminalDefaultShell" or key.endswith((".model", ".effort")):
            return value.strip()
        if key == "workspaceDir" and not Path(value).is_absolute():
            raise invalid("Enter an absolute workspace directory.")
        if key == "branchPrefixCustom":
            prefix = re.sub(r"/+", "/", value.strip().strip("/"))
            if prefix and (re.search(r"[\x00-\x20\x7f~^:?*\[\\]", prefix) or ".." in prefix or "@{" in prefix
                           or prefix.startswith("-") or prefix.endswith(".")
                           or any(part.startswith(".") or part.endswith(".lock") for part in prefix.split("/"))):
                raise invalid("Enter a branch prefix Git accepts.")
        if key == "nodeDistMirrorUrl" and value:
            try:
                url = urlsplit(value)
                valid = url.scheme in {"http", "https"} and url.hostname and url.username is None and url.password is None
            except ValueError:
                valid = False
            if not valid:
                raise invalid("Enter an HTTP or HTTPS download mirror without credentials.")
        return value
    raise invalid("Enter a valid value for each pending Orca setting.")


def revision(snapshot: dict) -> str:
    data = json.dumps([snapshot["profileId"], snapshot.get("storage", snapshot["values"])], sort_keys=True)
    return hashlib.sha256(data.encode()).hexdigest()


async def native(app: Path, root: Path, action: str, payload: dict) -> dict:
    proc = None
    try:
        async with asyncio.timeout(20):
            proc = await asyncio.create_subprocess_exec(
                app / "Contents/MacOS/Orca", WRITER, app / "Contents/Resources", root, action,
                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
                env={"HOME": str(Path.home()), "PATH": os.defpath, "ELECTRON_RUN_AS_NODE": "1"},
            )
            stdout, _ = await proc.communicate(json.dumps(payload).encode())
            if proc.returncode == 3:  # the writer names what this Orca doesn't provide
                try:
                    missing = json.loads(stdout.splitlines()[-1])["missing"]
                except (ValueError, KeyError, IndexError, TypeError):
                    missing = ["unknown"]
                logger.warning("Orca profile settings %s: this Orca doesn't provide %s", action, ", ".join(map(str, missing)))
                raise OrcaUnavailable(MISSING)
            if proc.returncode:
                logger.warning("Orca profile settings %s failed (exit %s)", action, proc.returncode)
                raise ValueError
            reply = json.loads(stdout)
            if action == "apply" and reply == {"status": "backup_failed"}:
                raise OrcaUnavailable("Orca could not back up your profile. Your settings were left unchanged.")
            if not isinstance(reply, dict) or reply.get("status") not in {"ok", "stale"}:
                raise ValueError
            return reply
    except (OSError, ValueError, TimeoutError) as exc:
        raise OrcaUnavailable("Orca could not verify the settings document." if action == "read" else
                              "Orca could not confirm saving the settings. Review the current values before trying again.") from exc
    finally:
        if proc is not None and proc.returncode is None:
            try:
                proc.kill()
            except ProcessLookupError:
                pass
            await proc.wait()


async def read(keeper) -> dict:
    app = keeper.app_for() if keeper.app_for is not None else None
    if not isinstance(app, Path):
        raise OrcaUnavailable("Orca’s installed settings writer is unavailable.")
    snapshot = await native(app, keeper.runtime_json.parent, "read", {"keys": sorted(STORAGE_KEYS)})
    if snapshot["status"] != "ok":
        raise OrcaUnavailable("Orca’s active profile is unavailable.")
    storage = snapshot["values"]
    return {**snapshot, "storage": storage, "values": {
        key: ssh.column(storage["sshTargets"], key.split(".")[1]) if key in ssh.KEYS else form.project(storage, key)
        for key in KEYS | LEGACY_KEYS if key.split(".", 1)[0] in storage
    }}


@lru_cache(maxsize=4)
def _recipe_catalog(app: Path, modified: int) -> dict:
    binary = app / "Contents/MacOS/Orca"
    result = subprocess.run([binary, WRITER, app / "Contents/Resources", "-", "--recipe-models"],
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=8, check=True,
                            env={"HOME": str(Path.home()), "PATH": os.defpath, "ELECTRON_RUN_AS_NODE": "1"})
    return json.loads(result.stdout)["agents"]


async def recipe_catalog() -> dict:
    from fire_engine import preview_mode

    app = orca_live._orca_app()
    if not isinstance(app, Path) or preview_mode.on():  # a read-only preview never runs Orca's binary
        return {}
    try:
        return await asyncio.to_thread(_recipe_catalog, app, (app / "Contents/Info.plist").stat().st_mtime_ns)
    except (OSError, subprocess.SubprocessError, ValueError, KeyError):
        return {}


def keeper_for(rpc):
    live = orca_live.hub()
    keeper = live.keeper if live is not None else None
    home = getattr(rpc, "home", None)
    if (keeper is None or getattr(rpc, "runtime_json", None) != keeper.runtime_json
            or (home is not None and home.quiet())):
        return None
    return keeper


async def apply(app, target: dict | None, args: dict) -> dict:
    pending = args.get("changes")
    base = args.get("revision")
    if (target != TARGET or set(args) != {"revision", "changes", "confirmed"} or args.get("confirmed") is not True
            or not isinstance(base, str) or not re.fullmatch(r"[0-9a-f]{64}", base)
            or not isinstance(pending, dict) or not pending or not pending.keys() <= KEYS | LEGACY_KEYS):
        raise invalid("Confirm a batch of pending Orca settings.")
    changes = {key: clean(key, value) for key, value in pending.items()}
    live = orca_live.hub()
    rpc = orca_world_admin.rpc_for(app)
    home = getattr(rpc, "home", None)
    if home is not None and home.on:
        await home.refresh()
    keeper = keeper_for(rpc)
    if keeper is None:
        raise orca_world.CallFailed("Apply requires Orca’s headless server running through Fire.",
                                    code="not_supported", status=503)
    installed = keeper.app_for() if keeper.app_for is not None else None
    if not isinstance(installed, Path):
        raise orca_world.CallFailed("Orca’s installed settings writer is unavailable.", code="not_supported", status=503)

    async def prepare():
        nonlocal snapshot, patch
        snapshot = await read(keeper)
        if revision(snapshot) != base:
            raise stale()
        patch = form.storage_patch(snapshot, {k: v for k, v in changes.items() if k not in ssh.KEYS})
        ssh_changes = {k: v for k, v in changes.items() if k in ssh.KEYS}
        if ssh_changes:
            rows = snapshot["storage"].get("sshTargets", [])
            updated = ssh.patch(rows, ssh_changes)
            if rows != updated:
                patch["sshTargets"] = updated
        return bool(patch)

    async def write():
        values = snapshot.get("storage", snapshot["values"])
        text_models = {key.split(".")[2] for key in changes
                       if key.startswith("sourceControlAi.modelOverridesByOperation.") and key.endswith(".model")}
        text_models.update(key.split(".")[2] for key, value in changes.items()
                           if key.endswith(".selection") and value[1])
        reply = await native(installed, keeper.runtime_json.parent, "apply", {
            "keys": list(patch), "changes": patch, "profileId": snapshot["profileId"],
            "textModels": [{"action": action, "agent": form.text_model_agent({**values, **patch}, action)}
                           for action in sorted(text_models)],
            "expectedKeys": sorted(STORAGE_KEYS if "storage" in snapshot else values.keys() | patch.keys()), "expected": values,
        })
        if reply["status"] == "stale":
            raise stale()

    async def reconnect():
        # The normal probe can still cache a closed connection from during the restart.
        if home is not None and home.on:
            await home.refresh(force=True)
        await live.reconnect()

    snapshot = {}
    patch = {}
    try:
        await keeper.restart_for_settings(write, prepare=prepare, reconnected=reconnect)
    except OrcaUnavailable as exc:
        raise orca_world.CallFailed(str(exc), code="not_supported", status=503) from exc
    return {"saved": True}
