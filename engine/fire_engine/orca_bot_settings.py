"""A bot's settings and operations, as Orca 1.4.309 offers them to its owner: the bridge between Fire's settings
pages (packages/orca-bots, packages/side-pane/src/bot-page/settings) and Orca's own RPC.

Fire runs nothing of a bot. Every value is Orca's and every change is Orca's own method, sent as Orca's window sends
it; Orca validates each (``bots.update`` is strict) and answers. Fire never reads or writes Orca's files.

- **Reads** go over Orca's runtime socket, as Fire's other reads do: ``bots.list`` (the bot's record),
  ``bots.tidyUp.get``, ``bots.agentChoices``, ``bots.tools.list``, ``bots.memory.history``, ``bots.access.list``,
  ``bots.share.status``, ``ui.get`` (the mute) and ``settings.get`` (only the keys named in ``GLOBAL_KEYS`` and the
  agents' default permission; never ``agentDefaultEnv`` or any token).
- **Writes** go over Orca's pairing, as the person (Orca's phone and remote windows do the same). Orca counts a call
  on its runtime socket as an agent's CLI (``isAgentRpcCaller``: ``local-cli``) and refuses the owner's own changes
  there ("Only your owner changes your Who can ask or permissions, in Orca."); a paired client that makes no agent
  claim is the person. Only the methods in ``OWNER_METHODS`` pass, each scoped to the bot the page shows: its
  ``botId`` is the route's, a workspace is the bot's own home folder, a file is inside that folder, a setting is one
  of ``GLOBAL_KEYS``.

Nothing read here is stored: the page asks again on Orca's ``botsChanged``.
"""
from __future__ import annotations

import re

#: Keys that never leave the engine: tokens, secrets, environment (Slack/Telegram tokens, agentDefaultEnv).
SECRET_KEY = re.compile(r"(token|secret|password|apikey|api_key|env$|credential|privatekey)", re.IGNORECASE)

#: Settings › Bots' switches that live on Orca's host (BotsSettingsPane): Enable bots and Automatic cleanup's rules, read
#: and written through settings.get / settings.update. Ask before removing access is each window's own preference in
#: Orca (its renderer keeps it; settings.update refuses the key), so Fire keeps its own.
GLOBAL_KEYS = ("botsEnabled", "workspaceCleanupPolicy")

#: The settings that say what a bot's Default permission is (use-bot-new-chat-permission.ts).
PERMISSION_KEYS = ("agentPermissionDefault", "agentPermissionOverrides", "nativeChatPermissionMode")

#: Reads Orca answers its owner only (``ownerActor``), which the engine sends over the pairing as the person, as Orca's
#: window reads them: the inbox's bot item rows (orca_chat.py ``_bot_items``). Never a change, and not a page route.
OWNER_READS = ("bots.items.owner.list",)

#: The owner's writes, method -> what the engine pins in its params. "bot": ``botId`` is the route's bot;
#: "home": a workspace param names the bot's home folder; "file": files.write on that folder (``worktree`` is
#: ``id:folder:<id>``), to one of HOME_FILES only; "global": settings.update with GLOBAL_KEYS only; "create": no bot yet;
#: "chat": one of the bot's own chats, never its Home Chat; "automation": one of the bot's automations; "groups": the
#: owner's group rooms (no one bot's).
OWNER_METHODS: dict[str, str] = {
    "bots.update": "bot",
    "bots.delete": "bot",
    "bots.avatar.upload": "bot",
    "bots.lookAround.lookNow": "bot",
    "bots.tidyUp.now": "bot",
    "bots.tidyUp.undo": "bot",
    "bots.memory.edit": "bot",
    "bots.memory.forget": "bot",
    "bots.memory.undo": "bot",
    "bots.access.decide": "bot",
    "bots.tools.add": "bot",
    "bots.tools.update": "bot",
    "bots.tools.remove": "bot",
    "bots.tools.setHostMcpServers": "bot",
    "bots.share.prepare": "bot",
    "bots.share.publish": "bot",
    "bots.share.stop": "bot",
    "bots.items.owner.comment": "bot",
    "bots.items.owner.status": "bot",
    "bots.items.owner.snooze": "bot",
    "bots.items.owner.mark": "bot",
    "bots.items.owner.opened": "bot",
    "bots.suggestions.start": "bot",
    "bots.suggestions.dismiss": "bot",
    "bots.upNext.seen": "bot",
    "automation.update": "automation",
    "automation.runNow": "automation",
    "automation.delete": "automation",
    "ui.setWorkspaceNotificationMuted": "home",
    "folderWorkspace.update": "home",
    "files.write": "file",
    "settings.update": "global",
    "bots.create": "create",
    "bots.chat.open": "bot",
    "bots.items.owner.reassign": "bot",
    "bots.takeOver": "bot",
    "agentSession.delete": "chat",
    "bots.groups.create": "groups",
    "bots.groups.update": "groups",
    "bots.groups.delete": "groups",
}

#: The home files Orca's settings pages read and write (BotSoulBody, BotMemoryBody, BotMemoryTopicFiles): the soul,
#: the memory index and its topic files. Nothing else in the folder is read or written from Fire's pages.
HOME_FILE = re.compile(r"^(SOUL\.md|MEMORY\.md|memory/[A-Za-z0-9][A-Za-z0-9._ -]{0,120}\.md)$")

#: The reads the settings pages make besides the record, each the bot's own (``{"botId": id}``).
BOT_READS = ("bots.tidyUp.get", "bots.agentChoices", "bots.tools.list", "bots.memory.history", "bots.share.status")


class SettingRefused(ValueError):
    """The page asked for something Fire doesn't send to Orca (a method or a target outside this bot)."""


def scrub(value):
    """``value`` without any key that names a secret, at any depth."""
    if isinstance(value, dict):
        return {k: scrub(v) for k, v in value.items() if not (isinstance(k, str) and SECRET_KEY.search(k))}
    if isinstance(value, list):
        return [scrub(v) for v in value]
    return value


def home_key(bot: dict) -> str | None:
    """The bot's home folder as Orca keys a workspace (folderWorkspaceKey): ``folder:<id>``."""
    folder = bot.get("folderWorkspaceId")
    return f"folder:{folder}" if isinstance(folder, str) and folder else None


def home_file(path) -> bool:
    """``path`` is one of the bot's home files the settings pages read and write (HOME_FILE), relative, never ``..``."""
    return isinstance(path, str) and ".." not in path.split("/") and HOME_FILE.match(path) is not None


def owned_automations(bot: dict) -> set:
    """The bot's automation ids, as the caller read them (bots.activity) into ``bot["_automations"]``."""
    return set(bot.get("_automations") or ())


def owned_chats(bot: dict) -> set:
    """The bot's chat ids, as the caller read them (bots.chatTree) into ``bot["_chats"]``."""
    return set(bot.get("_chats") or ())


def shape_write(method: str, params: dict, bot: dict | None) -> dict:
    """The params Fire sends for ``method``, pinned to ``bot`` (None for bots.create, group rooms and settings.update);
    an automation or a chat must be one the caller read as the bot's (``_automations``, ``_chats``)."""
    kind = OWNER_METHODS.get(method)
    if kind is None:
        raise SettingRefused(f"Fire doesn't send {method} to Orca.")
    params = dict(params) if isinstance(params, dict) else {}
    if kind in ("create", "groups"):
        return params
    if kind == "global":
        settings = params.get("settings") if isinstance(params.get("settings"), dict) else params
        unknown = [key for key in settings if key not in GLOBAL_KEYS]
        if unknown or not settings:
            raise SettingRefused(f"Fire changes only {', '.join(GLOBAL_KEYS)} in Orca's settings.")
        return {key: settings[key] for key in settings}
    if bot is None:
        raise SettingRefused("Orca has no such bot.")
    if kind == "bot":
        if "botId" in params and params["botId"] != bot["id"]:
            raise SettingRefused("That change is for another bot.")
        return {**params, "botId": bot["id"]}
    if kind == "automation":
        if params.get("bot") not in (None, bot["id"]) or params.get("id") not in owned_automations(bot):
            raise SettingRefused("That automation is another bot's.")
        return params
    if kind == "chat":
        session = params.get("sessionId")
        if session not in owned_chats(bot) or session == bot.get("chatSessionId"):
            raise SettingRefused("Fire deletes only this bot's side chats here.")
        return {"sessionId": session}
    if kind == "home":
        key, folder_id = home_key(bot), bot.get("folderWorkspaceId")
        if method == "ui.setWorkspaceNotificationMuted":
            if params.get("worktreeId") != key:
                raise SettingRefused("Fire mutes only this bot's notifications here.")
            return params
        if params.get("folderWorkspaceId") != folder_id:
            raise SettingRefused("Fire changes only this bot's own folder here.")
        updates = params.get("updates") if isinstance(params.get("updates"), dict) else {}
        if set(updates) - {"isUnread"}:
            raise SettingRefused("Fire marks this bot's folder read or unread, nothing else.")
        return params
    if kind == "file":
        key = home_key(bot)
        if not key or params.get("worktree") != f"id:{key}" or not home_file(params.get("relativePath")):
            raise SettingRefused("Fire writes only this bot's soul and memory files.")
        if not isinstance(params.get("content"), str):
            raise SettingRefused("A file's text is missing.")
        # Orca takes a paired client's file write only with the host it expects (file-mutation-expectation.ts); a bot's
        # home is on Orca's own host, which Orca's web client sends as "local" (web-file-mutation-methods.ts).
        return {"worktree": params["worktree"], "relativePath": params["relativePath"], "content": params["content"],
                "expectedExecutionHostId": "local"}
    raise SettingRefused(f"Fire doesn't send {method} to Orca.")


async def read_settings(call, bot_id: str) -> dict | None:
    """One bot's settings as Orca has them. ``call(method, params)`` answers Orca's result or raises; a part Orca can't
    give is ``None``, so the page shows the rest. ``None`` for a bot Orca doesn't list."""
    listing = await call("bots.list", {})
    bot = next((b for b in listing.get("bots") or [] if isinstance(b, dict) and b.get("id") == bot_id), None)
    if bot is None:
        return None

    async def part(method: str, params: dict):
        try:
            result = await call(method, params)
        except Exception:  # noqa: BLE001 - one part's failure leaves that part empty
            return None
        return scrub(result) if isinstance(result, dict) else None

    reads = {method: await part(method, {"botId": bot_id}) for method in BOT_READS}
    access = await part("bots.access.list", {})
    ui = (await part("ui.get", {})) or {}
    muted_map = (ui.get("ui") if isinstance(ui.get("ui"), dict) else ui).get("notificationsMutedByWorktree") or {}
    settings = (await part("settings.get", {})) or {}
    settings = settings.get("settings") if isinstance(settings.get("settings"), dict) else settings
    key = home_key(bot)
    shown = (await part("worktree.show", {"worktree": f"id:{key}", "matchFolderWorkspaces": True})) if key else None
    repos = (await part("repo.list", {})) or {}
    return {
        "bot": scrub(bot),
        "botsEnabled": listing.get("botsEnabled") is not False,
        "homeKey": key,
        "muted": bool(key and muted_map.get(key) is True),
        # Settings › Bots' switches, with Orca's defaults (default-global-settings.ts: botsEnabled true; asks first).
        "global": {"botsEnabled": settings.get("botsEnabled", listing.get("botsEnabled", True)) is not False},
        # What Default means on the Permissions page (useBotDefaultPermission reads these three on the bot's computer).
        "permissionSettings": {name: scrub(settings.get(name)) for name in PERMISSION_KEYS if name in settings},
        "tidyUp": (reads["bots.tidyUp.get"] or {}).get("tidyUp"),
        "agentChoices": reads["bots.agentChoices"],
        "tools": reads["bots.tools.list"],
        "memoryHistory": reads["bots.memory.history"],
        "share": reads["bots.share.status"],
        # The folder's path on this computer (BotComputerPage's Folder row, Copy path).
        "homePath": ((shown or {}).get("worktree") or {}).get("path"),
        # Orca's projects, for Project and Skills (BotProjectBindingGroup, BotSkillsSection): id and name only.
        "projects": [{"id": r["id"], "name": r.get("displayName") or r.get("name") or r["id"]}
                     for r in repos.get("repos") or [] if isinstance(r, dict) and isinstance(r.get("id"), str)],
        "access": [row for row in (access or {}).get("requests") or [] if isinstance(row, dict) and row.get("botId") == bot_id],
    }



async def read_new_bot(call, host_platform: str) -> dict:
    """What Orca's New bot reads before a bot exists (NewBotDialog.tsx and the parts it opens): the agents this host's New
    bot offers and the one it starts on (bots.agentChoices, the host's own detection), Settings › Bots' Enable bots, the
    permission settings Default resolves from, the host's projects (project.list, with repo.list for where each runs) and
    the host's platform, by which Orca names its local host. A part Orca can't give is empty; the page says so."""
    async def part(method: str, params: dict):
        try:
            result = await call(method, params)
        except Exception:  # noqa: BLE001 - one part's failure leaves that part empty
            return None
        return scrub(result) if isinstance(result, dict) else None

    choices = await part("bots.agentChoices", {})
    settings = (await part("settings.get", {})) or {}
    settings = settings.get("settings") if isinstance(settings.get("settings"), dict) else settings
    listing = (await part("bots.list", {})) or {}
    projects = (await part("project.list", {})) or {}
    repos = (await part("repo.list", {})) or {}
    return {
        "botsEnabled": settings.get("botsEnabled", listing.get("botsEnabled", True)) is not False,
        "agentChoices": None if choices is None else {
            "agents": [a for a in choices.get("agents") or [] if isinstance(a, str)],
            **({"defaultAgent": choices["defaultAgent"]} if isinstance(choices.get("defaultAgent"), str) else {}),
            "unavailable": choices.get("unavailable") if isinstance(choices.get("unavailable"), dict) else {},
        },
        "hostPlatform": host_platform,
        "permissionSettings": {name: settings.get(name) for name in PERMISSION_KEYS if name in settings},
        "projects": [{key: p[key] for key in ("id", "displayName", "badgeColor", "sourceRepoIds") if key in p}
                     for p in projects.get("projects") or [] if isinstance(p, dict) and isinstance(p.get("id"), str)],
        "repos": [{key: r[key] for key in ("id", "connectionId", "executionHostId") if key in r}
                  for r in repos.get("repos") or [] if isinstance(r, dict) and isinstance(r.get("id"), str)],
    }


async def new_bot_models(call, agent: str) -> dict:
    """One agent's models for a new bot (BotAgentLaunchPicker with no workspace: a bot has none yet), as
    agentSession.modelCatalog lists them on this host: each model's efforts and whether it offers Fast."""
    catalog = await call("agentSession.modelCatalog", {"agent": agent, "waitForListing": True})
    models = []
    for row in (catalog or {}).get("models") or []:
        if not isinstance(row, dict) or not isinstance(row.get("id"), str) or not row["id"]:
            continue
        models.append({
            "id": row["id"],
            "label": str(row.get("label") or row["id"]),
            "isDefault": bool(row.get("isDefault")),
            "efforts": [{"value": str(e["value"]), "label": str(e.get("label") or e["value"])}
                        for e in row.get("efforts") or [] if isinstance(e, dict) and e.get("value")],
            "defaultEffort": row.get("defaultEffort") or row.get("declaredDefaultEffort"),
            "supportsFastMode": bool(row.get("supportsFastMode")),
        })
    return {"agent": agent, "models": models}


async def read_global(call) -> dict:
    """Settings › Bots as Orca has it: Enable bots, Automatic cleanup's rules (null on a host without them), which
    connectors any bot here is on (connectorSummary), and the owner's group rooms (bots.groups.list)."""
    listing = await call("bots.list", {})
    bots = [b for b in listing.get("bots") or [] if isinstance(b, dict)]
    try:
        settings = await call("settings.get", {})
    except Exception:  # noqa: BLE001 - the switches read as Orca's defaults
        settings = {}
    settings = settings.get("settings") if isinstance(settings.get("settings"), dict) else settings
    try:
        groups = (await call("bots.groups.list", {})).get("groups") or []
    except Exception:  # noqa: BLE001 - a host without group rooms lists none
        groups = []
    return {
        "botsEnabled": settings.get("botsEnabled", listing.get("botsEnabled", True)) is not False,
        "cleanup": scrub(settings.get("workspaceCleanupPolicy")) if isinstance(settings.get("workspaceCleanupPolicy"), dict) else None,
        # Orca shows Ask before removing access only with Orca Cloud team sharing, which Fire doesn't read.
        "sharingOffered": False,
        "connected": {name: any(bool(b.get(name)) for b in bots) for name in ("slack", "linear", "github", "google")},
        "bots": [{"id": b["id"], "name": str(b.get("name") or "")} for b in bots if isinstance(b.get("id"), str)],
        "groups": [{"id": g.get("id"), "name": g.get("name"), "revision": g.get("revision"), "botIds": g.get("botIds") or []}
                   for g in groups if isinstance(g, dict) and isinstance(g.get("id"), str)],
    }


async def read_home_file(call, bot: dict, path: str) -> str | None:
    """One of the bot's home files (HOME_FILE) as Orca reads it (files.read on the bot's folder workspace); None when
    the file isn't there."""
    key = home_key(bot)
    if not key or not home_file(path):
        raise SettingRefused("Fire reads only this bot's soul and memory files.")
    try:
        read = await call("files.read", {"worktree": f"id:{key}", "relativePath": path})
    except Exception as exc:  # noqa: BLE001 - a missing file is Orca's "not found"
        if "ENOENT" in str(exc) or "not found" in str(exc).lower() or "no such file" in str(exc).lower():
            return None
        raise
    return read.get("content") if isinstance(read, dict) and isinstance(read.get("content"), str) else None


__all__ = ["BOT_READS", "GLOBAL_KEYS", "OWNER_READS", "read_global", "owned_automations", "owned_chats", "HOME_FILE", "OWNER_METHODS", "home_file", "read_home_file", "SettingRefused", "home_key", "read_settings", "scrub",
           "shape_write"]
