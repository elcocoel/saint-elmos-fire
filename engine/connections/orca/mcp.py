"""Edit the local worktree MCP file that Orca opens in its project settings."""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
from importlib import import_module
import json
import logging
import os
from pathlib import Path
import stat
import subprocess

from fire_engine import orca_live, orca_world
from fire_engine.desktop_platform import git_program, node_environment
from fire_engine.mcp_inventory import ORCA_FILES, claude_managed_folder
from fire_engine.settings_files import Document, MISSING

# The shareable transport subset common to the Orca project file and Claude Code.
from_claude = import_module("connections.claude-code.claude_mcp")
native_config = from_claude.native_config
source_supported = from_claude.source_supported
LABEL = "Orca"
UNSUPPORTED = "Only public launch settings can be copied into an Orca project."
FILE = ".mcp.json"
STARTER = '{\n  "mcpServers": {}\n}\n'
MAX_FILE = 1024 * 1024  # Also stay within the native file read limit.
INSPECT = Path(__file__).with_name("inspect.cjs")
FINDER = Path(orca_live.__file__).with_name("orca_bundle_exports.cjs")
NO_INSPECTOR = "Fire can’t find Orca’s project MCP inspector in this version of Orca."
logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class Project:
    id: str
    name: str
    path: Path
    branch: str
    instance: str = ""

    def copy_id(self):
        return [self.id, self.instance]

    def public(self):
        return {"id": self.id, "name": self.name, "branch": self.branch, "path": str(self.path)}


def is_local(row):
    identity = row.get("identity")
    return (not any(row.get(key) for key in ("connectionId", "runtimeOwnerEnvironmentId", "wslDistro"))
            and row.get("ownership") not in ("remote", "ssh")
            and all(row.get(key) in (None, "local") for key in ("hostId", "executionHostId"))
            and (not isinstance(identity, dict) or identity.get("executionHostId") in (None, "local")))


def projects_from(repos, worktrees):
    local = {repo["id"]: repo for repo in repos if repo.get("kind") in (None, "git") and is_local(repo)}
    projects = {}
    for row in worktrees:
        repo = local.get(row.get("repoId"))
        path = row.get("path")
        if (repo is None or not is_local(row) or row.get("isBare") or row.get("isArchived")
                or not isinstance(path, str) or not Path(path).is_absolute() or path.startswith("//")):
            continue
        name = repo.get("displayName") or Path(repo["path"]).name
        branch = row.get("displayName") or (row.get("branch") or "").removeprefix("refs/heads/")
        projects[row["id"]] = Project(row["id"], name, Path(path), branch, row.get("instanceId", ""))
    return projects


async def workspace_catalog(rpc):
    try:
        (repos, _), (worktrees, _) = await asyncio.gather(
            orca_world.call(rpc, "repo.list", {}), orca_world.call(rpc, "worktree.list", {}))
        return repos["repos"], worktrees["worktrees"]
    except (orca_world.CallFailed, TypeError, KeyError):
        raise ValueError("Fire couldn’t verify Orca’s registered projects.") from None


async def projects(rpc):
    return projects_from(*await workspace_catalog(rpc))


def inspection_projects(repos, worktrees):
    names = {repo["id"]: repo.get("displayName") or repo["path"] for repo in repos}
    return [{"id": row["id"], "name": names[row["repoId"]],
             "branch": row.get("displayName") or (row.get("branch") or "").removeprefix("refs/heads/")}
            for row in worktrees if row.get("repoId") in names and isinstance(row.get("id"), str)
            and not row.get("isBare") and not row.get("isArchived")]


def read(path, root=None, *, limit=MAX_FILE):
    # The native editor can resolve links. Scope this settings action to ordinary files in the selected checkout.
    if root is not None and path.resolve() != path:
        raise ValueError("Orca’s project MCP configuration must be a regular file in this project.")
    try:
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW), "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or (root is not None and info.st_nlink != 1):
                raise ValueError("Orca’s project MCP configuration must be a regular file in this project.")
            raw = stream.read(limit + 1)
    except FileNotFoundError:
        return None
    if len(raw) > limit:
        raise ValueError("The MCP configuration exceeds Orca’s inspection limit.")
    return raw.decode("utf-8")


def servers(document):
    data = document.root.value.get("mcpServers", {})
    if not isinstance(data, dict):
        raise ValueError("The project’s MCP server settings must be a JSON object.")
    return data


def indentation(text, start, fallback):
    prefix = text[text.rfind("\n", 0, start) + 1:start]
    return prefix if not prefix.strip() else fallback


def edit(text, name, config):
    if text == STARTER and config is not None:
        return json.dumps({"mcpServers": {name: config}}, indent=2) + "\n"
    doc = Document(text, False)
    servers(doc)
    parent, found = doc.lookup(("mcpServers",))
    if config is None:
        if len(parent.properties) == 1:
            prop = parent.properties[name]
            if text == json.dumps({"mcpServers": {name: prop.value.value}}, indent=2) + "\n":
                return STARTER
            return text[:parent.start + 1] + text[prop.value.end:]
        return doc.edit(("mcpServers", name), None)
    key = name
    if found is MISSING:
        parent, key, config = doc.root, "mcpServers", {name: config}
    entries = parent.properties
    last = next(reversed(entries.values()), None)
    ending = "\r\n" if "\r\n" in text else "\n"
    multiline = "\n" in text[parent.start:parent.end]
    indent = indentation(text, last.start if last else parent.start, " " * 2)
    if multiline:
        if last is None:
            indent += " " * 2
        value = json.dumps(config, indent=2).replace("\n", ending + indent)
        gap = ending + indent
    else:
        value, gap = json.dumps(config, separators=(", ", ": ")), " " if last else ""
    at = last.value.end if last else parent.start + 1
    entry = json.dumps(key) + ": " + value
    return text[:at] + ("," if last else "") + gap + entry + text[at:]


def tracked(path):
    # Use only Git's read-only index lookup at this exact root, without inherited Git overrides.
    env = {"PATH": os.defpath, "HOME": str(Path.home()), "GIT_OPTIONAL_LOCKS": "0"}
    args = [git_program(os.defpath), "-c", "core.fsmonitor=false", "-C", path]
    options = {"env": env, "stderr": subprocess.DEVNULL, "timeout": 5}
    root = subprocess.check_output([*args, "rev-parse", "--show-toplevel"], **options)
    if Path(os.fsdecode(root.rstrip(b"\n"))) != path:
        raise ValueError("Choose a registered Orca repository.")
    return bool(subprocess.check_output([*args, "ls-files", "-z", "--cached", "--", FILE], **options))


def preferred_names(root, name):
    # Orca lists its four detected files separately. Copilot and Qoder also read
    # project-specific declarations that can shadow the shared workspace file.
    for file in (*ORCA_FILES[1:], ".github/mcp.json", ".qoder/settings.json", ".qoder/settings.local.json"):
        content = read(root / file, root)
        if content is not None and name in servers(Document(content, False)):
            return True
    for parent in root.parents:
        content = read(parent / FILE, parent)
        if content is not None and name in servers(Document(content, False)):
            return True
    # Claude's local scope outranks the checked-in .mcp.json. Read declarations only.
    profile = os.environ.get("CLAUDE_CONFIG_DIR")
    managed = claude_managed_folder()
    managed_files = (managed / "managed-mcp.json", managed / "managed-settings.json",
                     *sorted((managed / "managed-settings.d").glob("*.json")))
    for file in managed_files:
        content = read(file, limit=8 * MAX_FILE)
        if content is not None:
            data = Document(content, False).root.value
            if name in data.get("mcpServers", {}) or name in data.get("managedMcpServers", {}):
                return True
    content = read(from_claude.profile_file(Path(profile) if profile else None), limit=16 * MAX_FILE)
    if content is not None:
        data = Document(content, False).root.value
        locals_ = from_claude.mapping(data, "projects")
        for path in (root, *root.parents):
            project = locals_.get(str(path), {})
            if name in from_claude.mapping(project, "mcpServers"):
                return True
    return False


@dataclass(frozen=True)
class Snapshot:
    text: str | None
    tracked: bool
    value: dict | None

    def confirmation(self, project):
        return {"title": f"This changes {project.name}'s {FILE}.", "path": str(project.path / FILE),
                "tracked": self.tracked}


def snapshot(project, name, remove):
    root = project.path
    try:
        if root != root.resolve() or not root.is_dir() or root.stat().st_uid != os.getuid():
            raise ValueError("Choose a local Orca repository you own.")
        is_tracked = tracked(root)
        text = read(root / FILE, root)
        declarations = servers(Document(text, False)) if text is not None else {}
        exists = name in declarations
        if not remove and (exists or preferred_names(root, name)):
            raise ValueError("This project already declares an MCP server with that name.")
        if remove and not exists:
            raise ValueError("The project’s registration changed. Review the action again.")
        return Snapshot(text, is_tracked, declarations.get(name))
    except (OSError, subprocess.SubprocessError, RuntimeError, TypeError, AttributeError):
        raise ValueError("Fire couldn’t check this project’s MCP configuration.") from None


def installation():
    # What the inspector needs is found by export when it runs (inspect.cjs), never by a file path or version.
    install = orca_live.supported_orca()
    if isinstance(install, str) or not install.shared.is_dir() or orca_live.fuse_problem(install.app):
        raise ValueError("Orca’s project MCP inspector is unavailable.")
    return install


async def inspect(install, text, name):
    """Run the installed Orca inspector in Node mode. Only a status and signature leave it."""
    proc = await asyncio.create_subprocess_exec(
        install.binary, INSPECT, install.shared, FINDER, stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        env={**node_environment(os.defpath), "ELECTRON_RUN_AS_NODE": "1"})
    try:
        output, _ = await asyncio.wait_for(proc.communicate(json.dumps([text, name]).encode()), timeout=5)
        if proc.returncode == 3:  # the inspector names what this Orca doesn't provide
            try:
                missing = json.loads(output)["missing"]
            except (ValueError, KeyError, TypeError):
                missing = ["unknown"]
            logger.warning("Orca's project MCP inspector: this Orca doesn't provide %s", ", ".join(map(str, missing)))
            raise ValueError(NO_INSPECTOR)
        if proc.returncode:
            raise ValueError("Orca couldn’t inspect the project’s MCP configuration.")
        return json.loads(output)
    finally:
        if proc.returncode is None:
            try:
                proc.kill()
            except ProcessLookupError:
                pass
            await proc.wait()


async def change(rpc, project, initial, params):
    name, config, remove = params["name"], params["config"], params["remove"]
    path = project.path / FILE
    if remove and initial.value != config:
        raise ValueError("The project’s registration changed. Review the action again.")
    updated = edit(initial.text if initial.text is not None else STARTER, name, None if remove else config)
    install = installation()
    proposed = await inspect(install, updated, name)
    if proposed["status"] != "valid" or proposed["server"] != (None if remove else "enabled"):
        raise ValueError("Orca couldn’t load the proposed project MCP configuration.")
    before = proposed if initial.text is None else await inspect(install, initial.text, name)
    if before["status"] != "valid":
        raise ValueError("Orca couldn’t load the existing project MCP configuration.")

    fresh = (await projects(rpc)).get(project.id)
    if fresh != project or await asyncio.to_thread(snapshot, project, name, remove) != initial:
        raise ValueError("The project or its MCP configuration changed. Review the action again.")
    precondition = {"expectedSignature": before["signature"], "requireLosslessUtf8": True}
    if initial.text is None:
        precondition["allowMissing"] = True
    arguments = {"worktree": project.id, "relativePath": FILE}
    await orca_world.call(rpc, "files.writeIfUnchanged", {
        **arguments, "content": updated, "diskPrecondition": precondition, "expectedExecutionHostId": "local",
    }, writes=True)
    result, _ = await orca_world.call(rpc, "files.read", arguments)
    if (not isinstance(result, dict) or result.get("truncated") or result.get("content") != updated
            or await asyncio.to_thread(read, path, project.path) != updated):
        raise ValueError("Orca couldn’t verify the saved project MCP configuration.")
    observed = await inspect(install, result["content"], name)
    if observed != proposed:
        raise ValueError("Orca couldn’t verify the saved project MCP configuration.")
    return {"registered": not remove}
