"""What an agent may not say in a command it may run.

An agent runs many of the apps' commands by name, and its own app never asks the user about them. Some of those commands
take an argument that runs something (a terminal's ``command``, a new worktree's setup script), answers for the user (a
script they haven't approved, a project's trust) or speaks for them (a new chat's first message). Such an argument is the
user's own: the command without it stays the agent's.

* ``userArguments`` in the catalog (world/families): the argument's name, or its path (``updates.hookSettings``).
* ``agentArguments``: what an agent's call says when it says nothing, where the app's own default runs something.
* A file an agent names may not be a hidden one. Git's config and hooks, the shell's startup files and the agent apps'
  permission files are all hidden, and writing one runs a command later, or allows it, with nobody asked.

The user's own call (the page, its keys, the voice, a paired phone) is never read here.
"""

from __future__ import annotations

import re

SPEAKS = ("prompt", "agentPrompt", "startupPrompt")
FILES = "POST /api/orca/files/"
#: The arguments that name the folder a workspace is made of (repo.add, folderWorkspace.create, projectHostSetup.*).
FOLDERS = ("path", "folderPath", "updates.folderPath", "updates.path")
#: Where a file command puts something (files.write, files.rename, files.copy).
PLACES = ("relativePath", "newRelativePath", "oldRelativePath", "destinationRelativePath", "filePath")


def _said(arguments: dict, name: str):
    value = arguments
    for part in name.split("."):
        value = value.get(part) if isinstance(value, dict) else None
    return value


def _parts(path) -> list[str]:
    return [part for part in re.split(r"[/\\]", path) if part not in ("", ".")] if isinstance(path, str) else []


def hidden_file(path) -> bool:
    """Whether a path in a workspace is, or is in, a hidden file or folder (``GIT~1`` is Windows' short name for one)."""
    return any((part.startswith(".") and part != "..") or re.search(r"~\d", part) for part in _parts(path))


def hidden_folder(path) -> bool:
    """Whether a folder to add as a workspace is hidden or in a hidden one. Worktrees kept in one (.claude/worktrees/x)
    are ordinary checkouts; Git's own folder never is."""
    parts = _parts(path)
    if any(part.lower() == ".git" or re.fullmatch(r"(?i)git~\d", part) for part in parts):
        return True
    hidden = [i for i, part in enumerate(parts) if part.startswith(".") and part != ".."]
    return bool(hidden) and "worktrees" not in parts[hidden[-1] + 1:-1]


def refusal(entry: dict, arguments: dict) -> str | None:
    """Why an agent's call of ``entry`` is refused for what it says, and what the user can do; None when it isn't."""
    for name in entry.get("userArguments") or ():
        value = _said(arguments, name)
        if not value or value == (entry.get("agentArguments") or {}).get(name):
            continue
        if name in SPEAKS:
            return (f"`{name}` is your user's own: only they speak into a chat. Call {entry['name']} without it, and ask "
                    "your user to send the first message.")
        return (f"`{name}` is your user's own: it runs something, or allows it, without your app asking them. Call "
                f"{entry['name']} without it. Your user can do that part themselves; or run it with your own tools, "
                "where your app asks them.")
    if entry.get("effect") == "read":
        return None
    if entry["engine"].startswith(FILES) and any(hidden_file(_said(arguments, name)) for name in PLACES):
        return ("A hidden file (its name, or a folder's, starts with a dot) is your user's own here: Git, the shell and "
                "agent apps act on those without your app asking them. Change it with your own tools, where your app asks, "
                "or ask your user to.")
    if entry.get("family") == "workspaces" and any(hidden_folder(_said(arguments, name)) for name in FOLDERS):
        return "A hidden folder is your user's own to add: ask your user to add it."
    return None


def with_defaults(entry: dict, arguments: dict) -> dict:
    """An agent's call with what it leaves unsaid (``agentArguments``)."""
    return {**arguments, **{name: value for name, value in (entry.get("agentArguments") or {}).items() if not arguments.get(name)}}
