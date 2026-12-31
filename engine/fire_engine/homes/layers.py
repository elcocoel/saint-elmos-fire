"""Every layer for any app: the engine uses each capability a connected home's
check passed and its user granted, so a feature works for any app, with no Orca. Orca keeps its own direct lane.

The Orca-direct routes ask this first for an id that names a home: a chat ``<home>~<id>`` or a workspace
``<home>~<key>`` (the panel's ids, ``supervisor.chat_id`` and ``Homes.tree``). Anything else is Orca's (``None``
here) and goes on exactly as before. For a home:

- the capability must be switched on (``Homes.allows``: passed by Fire's own check and granted), else
  ``LayerOff``, a refusal in words, and nothing is sent;
- the contract's request goes to the home's bridge over its link (bounded by a timeout, never retried), and its
  answer comes back in the shape the Orca route gives the page, so the page needs no second shape.

The capability names are contract.json's (``capabilities``), not the levels' group names. The layers here, in
order: usage (``accountUsage``), files and attachments (``files``, ``attachmentUpload``, ``attachments``), start
(``start``), close and reopen (``closeReopen``), hand-off (``handoff``), outline (``outline``), rename (``rename``),
open in the app (``reveal``). Hiding needs no capability: the engine alone keeps it.
"""

from __future__ import annotations

import os
from fire_engine import desktop_paths, desktop_platform, key_folders
from fire_engine.fire_folder import fire_folder

import asyncio
import base64
import contextlib
import hashlib
import logging
import re
import time
import uuid
from pathlib import Path

from fire_engine.attachments import appends
from fire_engine.homes.client import HomeRpcError
from fire_engine.homes.said import name_of
from fire_engine.homes.supervisor import ID, Homes, _folder, chat_id, split_chat_id
from fire_engine.orca_chat import OrcaCallError
from saint_elmo_kit.ahp_reducers import IS_ARCHIVED
from saint_elmo_kit.find_text import inside as contains
from saint_elmo_kit.helper_chats import is_helper
from saint_elmo_kit.pictures import LARGEST, kind_of

logger = logging.getLogger(__name__)

ROOT = "ahp-root://"
REQUEST_TIMEOUT_S = 15.0
START_TIMEOUT_S = 60.0
#: Pi starts a process of its own to list a chat's commands when it has none running.
COMMANDS_TIMEOUT_S = 35.0
CLOSED_TTL_S = 3.0
#: How long a rename waits for the app's echo (its yes, or its no in words) before taking it as a yes.
RENAME_ECHO_S = 5.0
#: One read of a stored attachment: its base64 stays well inside a frame (16 MB, homes/client.py).
STORED_PIECE = 4 * 1024 * 1024
#: A workspace key for a home's folder that ``named_paths.workspace_folder`` reads the folder from (``a::<folder>``).
KEY_PREFIX = "home:"
#: In words, what each capability gives, for a refusal.
WORDS = {
    "accountUsage": "its usage meter", "files": "file reads", "attachmentUpload": "attachments",
    "attachments": "attachments", "start": "new chats", "closeReopen": "close and reopen", "handoff": "hand-off",
    "outline": "the chat's outline", "rename": "renaming chats", "reveal": "opening it in the app",
    "olderHistory": "older history", "search": "file search",
}
OFF = "{name} doesn't offer {what} to Fire (its check didn't pass it, or the user held it back)."


class LayerOff(OrcaCallError):
    """The chat's app doesn't offer this layer (not passed by Fire's check, or not granted): nothing was sent."""


class NeedsConfirm(OrcaCallError):
    """The home refused a close of a working chat without ``stop`` (its ``saint-elmo/needsConfirm``)."""


class NotOffered(OrcaCallError):
    """The home has no such thing, and gives no reason of its own."""


def file_uri(path: str) -> str:
    return desktop_platform.file_uri(path)


def picture_on_disk(path: str) -> tuple[str, bytes] | None:
    """A picture file of this machine as ``(its kind, its bytes)``; None: no file, no picture, larger than a chat shows,
    or where apps keep their keys (key_folders.py)."""
    try:
        if key_folders.closed(path) or not os.path.isfile(path) or os.path.getsize(path) > LARGEST:
            return None
        data = Path(path).read_bytes()
    except (OSError, ValueError):
        return None
    kind = kind_of(data) or ("image/svg+xml" if path.lower().endswith(".svg") and b"<svg" in data[:4096] else None)
    return (kind, data) if kind else None


def sent_attachments(state: dict) -> list:
    """What the user attached to the messages of this chat, those sent into a running turn as well."""
    turns = [*(state.get("turns") or []), *([state["activeTurn"]] if state.get("activeTurn") else [])]
    return [one for turn in turns for held in (turn.get("message"), *(part.get("_meta") for part in turn.get("responseParts") or []))
            for one in (held or {}).get("attachments") or (held or {}).get("saint-elmo/attachments") or []]


def uri_path(uri: str) -> str | None:
    return desktop_platform.path_from_uri(uri)


def home_key(home_id: str, folder: str) -> str:
    """The file routes' workspace key for a home's folder: ``home:<id>::<folder>`` (``workspace_folder`` reads it)."""
    return f"{KEY_PREFIX}{home_id}::{folder}"


def home_of_key(key: str | None) -> str | None:
    """The home id of a ``home_key``, or None (an Orca worktree key)."""
    if not isinstance(key, str) or not key.startswith(KEY_PREFIX):
        return None
    return key[len(KEY_PREFIX):].split("::", 1)[0] or None


def _ms(value) -> int | None:
    if isinstance(value, (int, float)):
        return int(value)
    if isinstance(value, str):
        from datetime import datetime

        try:
            return int(datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp() * 1000)
        except ValueError:
            return None
    return None


class Layers:
    """The engine's one router from the Orca routes to a connected home's capabilities (shared by every door)."""

    def __init__(self, homes: Homes, defaults=None) -> None:
        self.homes = homes
        if defaults is None:
            from fire_engine.app_defaults import AppDefaults

            defaults = AppDefaults(getattr(homes, "root", None))  # the engine passes its state folder (doors.py)
        #: Fire's own default model and effort per app (fire_engine/app_defaults.py), applied at every new chat.
        self.defaults = defaults
        self._closed: dict[str, tuple[float, dict[str, list[dict]]]] = {}
        self._closed_last: dict[str, dict[str, list[dict]]] = {}  # the last answer, kept when the one above goes
        #: Paths a home's attachment store gave back (attachmentUploadCommit), per chat: the only ones read back as
        #: attachments (Orca's routes read only its own store; a home's is wherever the home keeps it).
        self.stored: dict[str, set[str]] = {}

    # ── which home ───────────────────────────────────────────────────────────

    @staticmethod
    def names_home(any_id: str | None) -> bool:
        home_id, sep, rest = (any_id or "").partition("~")
        return bool(sep and rest and ID.fullmatch(home_id))

    def _home(self, any_id: str):
        """(home id, Home) for a home's chat or workspace id; None for anything else (Orca's)."""
        if not self.names_home(any_id):
            return None
        home_id = any_id.partition("~")[0]
        home = self.homes.connected(home_id)
        if home is None:
            raise self.homes.refusal(home_id)
        return home_id, home

    @staticmethod
    def _name(home_id: str, home) -> str:
        return str((home.entry or {}).get("name") or home_id)

    def app_name(self, any_id: str) -> str:
        """The name of the app this chat or workspace is of, connected or not."""
        home_id = any_id.partition("~")[0]
        home = self.homes.homes.get(home_id)
        return name_of(home_id, home.entry if home else None)

    def offers(self, any_id: str, capability: str) -> bool:
        if not self.names_home(any_id):
            return False
        home_id = any_id.partition("~")[0]
        return self.homes.connected(home_id) is not None and self.homes.allows(home_id, capability)

    def _need(self, home_id: str, home, capability: str) -> None:
        if not self.homes.allows(home_id, capability):
            raise LayerOff(OFF.format(name=self._name(home_id, home), what=WORDS.get(capability, capability)))

    async def _ask(self, home_id: str, home, method: str, params: dict, *, timeout_s: float = REQUEST_TIMEOUT_S):
        try:
            return await home.link.client.request(method, params, timeout_s=timeout_s)
        except HomeRpcError as exc:
            data = exc.data if isinstance(exc.data, dict) else {}
            text = str(data.get("text") or exc.message or f"{self._name(home_id, home)} refused {method}.")
            if data.get("kind") == "saint-elmo/notOffered" and not data.get("text"):  # who can't, not the name of a request
                raise NotOffered(f"{self._name(home_id, home)} doesn't offer this to Fire.") from None
            if data.get("kind") == "saint-elmo/needsConfirm":
                raise NeedsConfirm(text) from None
            self._noted(home_id, f"{method}: {text}")
            raise OrcaCallError(text) from None
        except asyncio.TimeoutError:
            self._noted(home_id, f"{method}: no answer in time")
            raise OrcaCallError(f"{self._name(home_id, home)} didn’t answer") from None

    def _noted(self, home_id: str, text: str) -> None:
        """What the bridge sent back when a layer call failed: the card shows it as the app's last error (zero rules:
        CONNECT-V1-CUT, the user and the agent sort it out)."""
        note = getattr(self.homes, "note_error", None)
        if callable(note):
            try:
                note(home_id, text)
            except Exception:
                logger.debug("homes: couldn't note %s's error", home_id, exc_info=True)

    async def _channel(self, home, session_id: str) -> str:
        """The chat channel of a home's session (its default chat), subscribing as the lane does."""
        session = split_chat_id(session_id)[1]
        client = home.link.client
        if session not in client.states:
            await client.subscribe(session)
        state = client.states.get(session) or {}
        channel = state.get("defaultChat") or ((state.get("chats") or [{}])[0] or {}).get("resource")
        if not channel:
            raise OrcaCallError("The home's session has no chat.")
        return channel

    @staticmethod
    def _summary(home, session_id: str) -> dict | None:
        return home.link.sessions.get(split_chat_id(session_id)[1])

    @staticmethod
    def _workspace_key(summary: dict) -> str:
        meta = (summary.get("_meta") or {}).get("saint-elmo/tree")
        return str((meta or {}).get("workspace") or _folder(summary)) if isinstance(meta, dict) else _folder(summary)

    def _workspace_folder(self, home, workspace_id: str) -> str:
        """The folder of a home's workspace (the panel's ``<home>~<key>``), from the sessions in it."""
        key = workspace_id.partition("~")[2]
        for summary in home.link.sessions.values():
            if self._workspace_key(summary) == key and _folder(summary):
                return _folder(summary)
        if os.path.isabs(key):
            return key
        if self._named_workspace(home, key):
            return str(fire_folder())  # one of the app's own agents with no chat yet: it starts in the Fire folder
        raise OrcaCallError("That workspace isn't one of this app's.")

    def _named_workspace(self, home, key: str) -> bool:
        """Is ``key`` one of the workspaces the app's bridge names itself (a Hermes profile: ``saint-elmo/workspaces``)?"""
        for info in self._agents(home):
            spaces = (info.get("_meta") or {}).get("saint-elmo/workspaces") if isinstance(info.get("_meta"), dict) else None
            if isinstance(spaces, dict) and key in spaces:
                return True
        return False

    # ── start (createSession) ──────────────────────────────────────────────

    def _agents(self, home) -> list[dict]:
        root = home.link.client.states.get(ROOT) or {}
        return [a for a in root.get("agents") or [] if isinstance(a, dict) and a.get("provider")]

    async def agents(self, workspace_id: str) -> list[str] | None:
        """The agents a home can start a chat with here (its root state's agents), or None (not a home's workspace)."""
        found = self._home(workspace_id)
        if found is None:
            return None
        home_id, home = found
        self._need(home_id, home, "start")
        return [str(a["provider"]) for a in self._agents(home)]

    async def models(self, workspace_id: str, agent: str) -> dict | None:
        found = self._home(workspace_id)
        if found is None:
            return None
        home_id, home = found
        self._need(home_id, home, "start")
        info = next((a for a in self._agents(home) if a["provider"] == agent), None)
        if info is None:
            raise OrcaCallError(f"{agent} can’t start a chat here")
        # The model choice is core with Talk (``models``); the efforts are the agent's own chat setting ``effort``.
        efforts, default_effort = await self._efforts(home, agent)
        # A workspace that is one of the app's own agents (a Hermes profile) has its own models and default; the agent's
        # default is the one it names (``saint-elmo/defaultModel``), else its first.
        meta = info.get("_meta") if isinstance(info.get("_meta"), dict) else {}
        scoped = (meta.get("saint-elmo/workspaces") or {}).get(workspace_id.partition("~")[2])
        listed = (scoped.get("models") if isinstance(scoped, dict) else None) or info.get("models") or []
        default = scoped.get("defaultModel") if isinstance(scoped, dict) else meta.get("saint-elmo/defaultModel")
        ids = [str(m["id"]) for m in listed if isinstance(m, dict) and m.get("id")]
        # Fire's own default for this app (or this profile of it), once the user has pinned one; else the app's. An app
        # that saves any model set on it as its own default (``saint-elmo/defaultHeldBy: app``, Cursor) holds its own.
        holds = meta.get("saint-elmo/defaultHeldBy") != "app"
        pinned = self.defaults.get(self._scope(home_id, workspace_id)) if holds else {}
        if pinned.get("model") in ids:
            default = pinned["model"]
        if pinned.get("effort") in {e["value"] for e in efforts}:
            default_effort = pinned["effort"]
        models = [{"id": str(m["id"]), "label": str(m.get("name") or m["id"]),
                   "description": m.get("description") if isinstance(m.get("description"), str) else None,
                   "isDefault": str(m["id"]) == default if default in ids else i == 0,
                   "efforts": efforts, "defaultEffort": default_effort}
                  for i, m in enumerate(m for m in listed if isinstance(m, dict) and m.get("id"))]
        return {"agent": agent, "worktreeId": workspace_id, "models": models, "pinsDefault": holds,
                "pinned": {k: v for k, v in pinned.items() if k == "model" and v in ids
                           or k == "effort" and v in {e["value"] for e in efforts}}}

    @staticmethod
    def _scope(home_id: str, workspace_id: str) -> str:
        from fire_engine.app_defaults import scope_of

        return scope_of(home_id, workspace_id.partition("~")[2])

    def app_holds_default(self, home, agent: str | None = None) -> bool:
        """Does the app keep the default model itself (it saves any model set on it as its own: Cursor)?"""
        for info in self._agents(home):
            meta = info.get("_meta") if isinstance(info.get("_meta"), dict) else {}
            if (agent is None or info["provider"] == agent) and meta.get("saint-elmo/defaultHeldBy") == "app":
                return True
        return False

    async def pin_default(self, workspace_id: str, agent: str, key: str, value: str | None) -> dict | None:
        """Make ``value`` this app's default ``key`` (model or effort) for new chats: Fire's own setting, never the
        app's. Answers the models as the New chat dialog reads them after it; None for Orca's workspaces."""
        found = self._home(workspace_id)
        if found is None:
            return None
        home_id, home = found
        if self.app_holds_default(home, agent):
            raise OrcaCallError(f"{self._name(home_id, home)} keeps its own default model: it saves any model set on "
                                "it as its default, so Fire holds none.")
        if value is not None:
            listed = await self.models(workspace_id, agent) or {"models": []}
            allowed = ({m["id"] for m in listed["models"]} if key == "model" else
                       {e["value"] for m in listed["models"][:1] for e in m["efforts"]})
            if value not in allowed:
                raise OrcaCallError(f"{value!r} is not one of {self._name(home_id, home)}'s {key} choices.")
        self.defaults.pin(self._scope(home_id, workspace_id), key, value)
        logger.info("default: %s %s = %s", self._scope(home_id, workspace_id), key, value)
        return await self.models(workspace_id, agent)

    def chat_scope(self, session_id: str) -> str | None:
        """The defaults scope of a home's chat: its app, or the app's own agent (Hermes profile) it belongs to."""
        found = self._home(session_id)
        if found is None:
            return None
        home_id, home = found
        summary = self._summary(home, session_id)
        from fire_engine.app_defaults import scope_of

        return scope_of(home_id, self._workspace_key(summary) if summary else None)

    async def _efforts(self, home, agent: str) -> tuple[list[dict], str | None]:
        """The agent's efforts, from one of its chats' settings (``config.schema.properties.effort``: its enum and
        names, and its default), as Orca's model catalog gives them; with no chat yet, from the settings the agent itself
        names (``saint-elmo/chatSettings``); ([], None) when it has none."""
        client = home.link.client
        summary = next((s for s in home.link.sessions.values() if s.get("provider") == agent
                        and not (s.get("_meta") or {}).get("saint-elmo/check")), None)
        if summary is None:
            info = next((a for a in self._agents(home) if a["provider"] == agent), {})
            return self._effort_choices((info.get("_meta") or {}).get("saint-elmo/chatSettings"))
        try:
            session = summary["resource"]
            if session not in client.states:
                await asyncio.wait_for(client.subscribe(session), 5.0)
            chat = (client.states.get(session) or {}).get("defaultChat")
            if chat and chat not in client.states:
                await asyncio.wait_for(client.subscribe(chat), 5.0)
        except Exception as exc:  # no efforts is fine: the model list still shows
            logger.info("models: %s's efforts didn't read (%s)", agent, exc)
            return [], None
        return self._effort_choices(((client.states.get(chat) or {}).get("config") or {}).get("schema"))

    @staticmethod
    def _effort_choices(settings) -> tuple[list[dict], str | None]:
        schema = (settings.get("properties") if isinstance(settings, dict) else None) or {}
        effort = schema.get("effort") if isinstance(schema.get("effort"), dict) else {}
        values = [str(v) for v in effort.get("enum") or []]
        labels = effort.get("enumLabels") if isinstance(effort.get("enumLabels"), list) else []
        return ([{"value": v, "label": str(labels[i]) if i < len(labels) else v} for i, v in enumerate(values)],
                str(effort["default"]) if effort.get("default") in values else None)

    async def _create(self, home_id: str, home, folder: str, agent: str, *, model: str | None = None,
                      effort: str | None = None, workspace: str | None = None,
                      writable: list[str] | None = None, permissions: str | None = None) -> str:
        if agent not in {str(a["provider"]) for a in self._agents(home)}:
            raise OrcaCallError(f"{agent} can’t start a chat here")
        channel = f"ahp-session:/me-{uuid.uuid4().hex[:16]}"
        config = {k: v for k, v in (("model", model), ("effort", effort), ("permissions", permissions)) if v}
        await self._ask(home_id, home, "createSession",
                        {"channel": channel, "provider": agent, "workingDirectories": [file_uri(folder)],
                         **({"config": config} if config else {}),
                         # a workspace that isn't a folder (one of the app's own agents: a Hermes profile) is named
                         **({"x-saint-elmo/workspace": workspace} if workspace else {}),
                         # the folders another app names for the chat: write inside these, nowhere else (a bridge with no such
                         # setting ignores it)
                         **({"x-saint-elmo/writableRoots": [file_uri(f) for f in writable]} if writable else {})},
                        timeout_s=START_TIMEOUT_S)
        # The session joins the panel as soon as the home announces it (root/sessionAdded); wait a moment for that,
        # so the lane can select it at once.
        deadline = time.monotonic() + 5.0
        while channel not in home.link.sessions and time.monotonic() < deadline:
            await asyncio.sleep(0.05)
        return chat_id(home_id, channel)

    async def start(self, workspace_id: str, agent: str, *, model: str | None, effort: str | None,
                    writable: list[str] | None = None) -> dict | None:
        """A new chat for ``agent`` in this workspace's folder (createSession). The lane sends the first message."""
        found = self._home(workspace_id)
        if found is None:
            return None
        home_id, home = found
        self._need(home_id, home, "start")
        folder = self._workspace_folder(home, workspace_id)
        # Fire's pinned permissions for this app, sandbox and approvals together (a Codex chat's mode), when it has one
        permissions = None if self.app_holds_default(home, agent) else \
            self.defaults.get(self._scope(home_id, workspace_id)).get("permissions")
        if not self.homes.allows(home_id, "models"):  # no model choice offered: the app's own default
            model = effort = None
        elif not self.app_holds_default(home, agent):  # nothing chosen: Fire's pin, through the app's launch channel
            pinned = self.defaults.get(self._scope(home_id, workspace_id))
            model = model or pinned.get("model")
            effort = effort or pinned.get("effort")
        key = workspace_id.partition("~")[2]
        new_id = await self._create(home_id, home, folder, agent, model=model, effort=effort, permissions=permissions,
                                    workspace=key if key and not os.path.isabs(key) else None, writable=writable)
        logger.info("start: %s (%s) in %s", new_id, agent, workspace_id)
        return {"ok": True, "sessionId": new_id, "agent": agent, "worktreeId": workspace_id, "warning": None}

    # ── close and reopen ───────────────────────────────────────────────────

    async def close(self, session_id: str, *, stop: bool, verified: bool = False) -> dict | None:
        found = self._home(session_id)
        if found is None:
            return None
        home_id, home = found
        self._need(home_id, home, "closeReopen")
        channel = await self._channel(home, session_id)
        try:
            answer = await self._ask(home_id, home, "x-saint-elmo/close", {"channel": channel, "stop": bool(stop)})
        except NeedsConfirm as exc:  # a working chat: the page asks first, as for Orca's (409 needsConfirm)
            from fire_engine.chat_lifecycle import CloseNeedsConfirm

            raise CloseNeedsConfirm(str(exc)) from None
        if verified and (not isinstance(answer, dict) or answer.get("ok") is not True):
            raise OrcaCallError("The app did not acknowledge the stop.")
        self._closed.pop(home_id, None)
        logger.info("close: %s (was working: %s)", session_id, bool((answer or {}).get("stopped")))
        return {"ok": True, "sessionId": session_id, "stopped": bool((answer or {}).get("stopped"))}

    async def reopen(self, session_id: str) -> dict | None:
        found = self._home(session_id)
        if found is None:
            return None
        home_id, home = found
        self._need(home_id, home, "closeReopen")
        channel = await self._channel(home, session_id)
        await self._ask(home_id, home, "x-saint-elmo/reopen", {"channel": channel})
        self._closed.pop(home_id, None)
        for rows in self._closed_last.get(home_id, {}).values():  # open again now, whenever the next list comes
            rows[:] = [row for row in rows if row["sessionId"] != session_id]
        logger.info("reopen: %s", session_id)
        return {"ok": True, "sessionId": session_id}

    async def look_further(self, home_id: str, words: str | None = None) -> dict:
        """The user goes looking in an app's old chats (the ones with these words, or a batch further down), and they come
        into its tree. ``more``: the app has more below; ``found``: the ones with the words, in their titles or, where the app
        looks there itself, in their messages."""
        home = self.homes.connected(home_id)
        if home is None:
            raise self.homes.refusal(home_id)
        try:
            answer = {"more": True, "found": [chat_id(home_id, found) for found in await home.link.find(words)]} if words \
                else {"more": await home.link.look_further()}
        except (ConnectionError, TimeoutError, HomeRpcError) as exc:
            raise OrcaCallError(f"{self._name(home_id, home)}'s older chats didn't read ({exc or 'no answer in time'}).") from None
        self.invalidate_closed(home_id)
        return answer

    async def reach(self, session_id: str) -> bool:
        """A chat that is opened though the app's list isn't read that far: its app is asked for that one."""
        found = self._home(session_id)
        if found is None:
            return False
        try:
            return await found[1].link.reach(split_chat_id(session_id)[1])
        except (ConnectionError, TimeoutError) as exc:
            raise OrcaCallError(f"{self._name(*found)} didn't answer ({exc or 'no answer in time'}).") from None

    def is_helper(self, session_id: str) -> bool:
        """One of its app's own helpers, which no list has."""
        found = self._home(session_id) if self.names_home(session_id) else None
        return found is not None and is_helper(self._summary(found[1], session_id))

    async def gone(self, session_ids: list[str]) -> list[str]:
        """Which of these chats, open in a pane and not in the tree, are really gone or closed. One whose app doesn't say
        isn't; one that is there is in the tree from now on."""
        async def one(session_id: str) -> bool:
            try:
                if not await self.reach(session_id):
                    return True
                _, home = self._home(session_id)
                return bool(int((self._summary(home, session_id) or {}).get("status") or 0) & IS_ARCHIVED)
            except OrcaCallError:
                return False
        answers = await asyncio.gather(*(one(session_id) for session_id in session_ids))
        return [session_id for session_id, is_gone in zip(session_ids, answers) if is_gone]

    def closed_so_far(self, home_id: str) -> dict[str, list[dict]] | None:
        """The closed chats as the app last gave them, however old; None: it hasn't yet."""
        return self._closed_last.get(home_id)

    def invalidate_closed(self, home_id: str) -> None:
        self._closed.pop(home_id, None)

    async def closed(self, home_id: str, *, max_age: float = CLOSED_TTL_S) -> dict[str, list[dict]]:
        """A home's closed chats by the panel's workspace id (``x-saint-elmo/closed``), kept a moment; {} when it
        doesn't offer close and reopen, or its answer fails (the open chats still show)."""
        home = self.homes.connected(home_id)
        if home is None or not self.homes.allows(home_id, "closeReopen"):
            return {}
        kept = self._closed.get(home_id)
        if kept and time.monotonic() - kept[0] < max_age:
            return kept[1]
        try:
            answer = await self._ask(home_id, home, "x-saint-elmo/closed", {"channel": ROOT}, timeout_s=5.0)
        except OrcaCallError as exc:
            logger.info("homes: %s's closed chats didn't read (%s)", home_id, exc)
            return {}
        agent = (home.entry or {}).get("agent") or home_id
        out: dict[str, list[dict]] = {}
        for key, rows in ((answer or {}).get("closed") or {}).items():
            for row in rows or []:
                if not isinstance(row, dict) or not row.get("sessionId"):
                    continue
                bare = str(row["sessionId"])
                if is_helper(home.link.sessions.get(f"ahp-session:/{bare}")):
                    continue
                out.setdefault(f"{home_id}~{key}", []).append({
                    "sessionId": chat_id(home_id, f"ahp-session:/{bare}"), "title": str(row.get("title") or "Chat"),
                    "agent": agent, "lastActiveAt": _ms(row.get("lastActiveAt")),
                    "messageCount": row.get("messageCount") if isinstance(row.get("messageCount"), int) else None,
                    "model": row.get("model"), "selectable": row.get("selectable") is not False, "home": home_id})
        self._closed[home_id] = (time.monotonic(), out)
        self._closed_last[home_id] = out
        return out

    async def fill_tree(self, home_id: str, tree: dict, *, max_age: float = CLOSED_TTL_S) -> dict:
        """The home's tree with each workspace's closed fold filled, its closed chats out of the open rows, and a chat
        carried on here marked with the chat it continues (``continues``, the panel's id)."""
        return self._filled(home_id, tree, await self.closed(home_id, max_age=max_age))

    def fill_so_far(self, home_id: str, tree: dict) -> dict:
        """``fill_tree`` at once, with the closed chats as last read. A chat its own row says is archived is out of the
        open ones already, before the app has listed it: it leaves as it is closed, and no row shown goes again later."""
        closed = self.closed_so_far(home_id)
        if self.homes.allows(home_id, "closeReopen"):
            home = self.homes.connected(home_id)
            for project in tree.get("projects") or []:
                for workspace in project.get("workspaces") or []:
                    workspace["chats"] = [row for row in workspace.get("chats") or [] if not
                                          int((self._summary(home, row["sessionId"]) or {}).get("status") or 0) & IS_ARCHIVED]
        return self._filled(home_id, tree, closed or {})

    def _filled(self, home_id: str, tree: dict, closed: dict[str, list[dict]]) -> dict:
        home = self.homes.connected(home_id)
        if home is not None:
            for project in tree.get("projects") or []:
                for workspace in project.get("workspaces") or []:
                    for row in workspace.get("chats") or []:
                        summary = self._summary(home, row.get("sessionId") or "") if self.names_home(row.get("sessionId")) else None
                        source = ((summary or {}).get("_meta") or {}).get("saint-elmo/continues")
                        if isinstance(source, str) and source.startswith("ahp-session:/"):
                            row["continues"] = chat_id(home_id, source)
        if not closed:
            return self._none_alone(tree)
        gone = {row["sessionId"] for rows in closed.values() for row in rows}
        for project in tree.get("projects") or []:
            for workspace in project.get("workspaces") or []:
                workspace["chats"] = [c for c in workspace.get("chats") or [] if c.get("sessionId") not in gone]
                workspace["closed"] = closed.get(workspace.get("id"), [])
        return self._none_alone(tree)

    @staticmethod
    def _none_alone(tree: dict) -> dict:
        """A helper whose chat left the open rows leaves with it (``under``)."""
        spaces = [workspace for project in tree.get("projects") or [] for workspace in project.get("workspaces") or []]
        while any(row.get("under") for workspace in spaces for row in workspace.get("chats") or []):
            here = {row["sessionId"] for workspace in spaces for row in workspace["chats"]}
            alone = {row["sessionId"] for workspace in spaces for row in workspace["chats"] if row.get("under") and row["under"] not in here}
            if not alone:
                break
            for workspace in spaces:
                workspace["chats"] = [row for row in workspace["chats"] if row["sessionId"] not in alone]
        return tree

    # ── hand-off ───────────────────────────────────────────────────────────

    async def handoff_context(self, session_id: str) -> dict | None:
        """What Orca's hand-off dialog needs (``x-saint-elmo/handoffContext``), in ``handoff.read_handoff``'s shape."""
        found = self._home(session_id)
        if found is None:
            return None
        home_id, home = found
        self._need(home_id, home, "handoff")
        channel = await self._channel(home, session_id)
        ctx = await self._ask(home_id, home, "x-saint-elmo/handoffContext", {"channel": channel}) or {}
        summary = self._summary(home, session_id) or {}
        # The words are what counts: an app that gave them, whatever it calls its answer, has its chat handed over.
        said = isinstance(ctx.get("capturedText"), str) and ctx["capturedText"].strip() and ctx.get("status") != "superseded"
        return {
            "sessionId": session_id, "agent": str(ctx.get("agent") or (home.entry or {}).get("agent") or home_id),
            "title": ctx.get("title") or summary.get("title") or None,
            "worktreeId": f"{home_id}~{ctx.get('worktreeId') or self._workspace_key(summary)}",
            "workingDirectory": ctx.get("workingDirectory") or _folder(summary) or None,
            "status": "current" if said else str(ctx.get("status") or "unavailable"),
            "capturedText": ctx.get("capturedText") if isinstance(ctx.get("capturedText"), str) else None,
            "transcriptPath": ctx.get("transcriptPath") if isinstance(ctx.get("transcriptPath"), str) else None,
            "error": ctx.get("error") if isinstance(ctx.get("error"), str) else None,
            "agents": [str(a) for a in ctx.get("agents") or [a["provider"] for a in self._agents(home)]],
        }

    async def launch_handoff(self, session_id: str, agent: str, *, model: str | None = None,
                             effort: str | None = None) -> dict | None:
        """A new chat for ``agent`` in the source chat's folder (createSession); the lane submits the prompt."""
        found = self._home(session_id)
        if found is None:
            return None
        home_id, home = found
        self._need(home_id, home, "handoff")
        summary = self._summary(home, session_id)
        if summary is None or not _folder(summary):
            raise OrcaCallError("This chat is gone in its app")
        if not self.homes.allows(home_id, "models"):
            model = effort = None
        key = self._workspace_key(summary)
        new_id = await self._create(home_id, home, _folder(summary), agent, model=model, effort=effort,
                                    workspace=key if not os.path.isabs(key) else None)  # as start: in the same Hermes profile
        logger.info("hand-off: %s launched %s (%s)", session_id, new_id, agent)
        return {"ok": True, "sessionId": new_id, "agent": agent,
                "worktreeId": f"{home_id}~{self._workspace_key(summary)}", "prompt": None, "warning": None}

    # ── read-only chats carry on here (x-saint-elmo/continue) ──────────────

    async def carry_on(self, session_id: str) -> dict | None:
        """Continue a read-only chat of another app in a live copy with its whole history (the app's own way: a fork,
        a resume), the app's own chat untouched: ``{sessionId, title, app}``, the copy listed and ready to select.
        None for an id that isn't a home's."""
        found = self._home(session_id)
        if found is None:
            return None
        home_id, home = found
        channel = await self._channel(home, session_id)  # asked whatever the app declares: its answer is what counts
        answer = await self._ask(home_id, home, "x-saint-elmo/continue", {"channel": channel},
                                 timeout_s=START_TIMEOUT_S) or {}
        session = answer.get("session")
        if not isinstance(session, str) or not session.startswith("ahp-session:/"):
            raise OrcaCallError(f"{self._name(home_id, home)} didn't name the chat it carried on.")
        deadline = time.monotonic() + 5.0
        while session not in home.link.sessions and time.monotonic() < deadline:
            await asyncio.sleep(0.05)
        copy = chat_id(home_id, session)
        logger.info("continue: %s carried on in %s", session_id, copy)
        return {"sessionId": copy, "title": str(answer.get("title") or "a live copy"), "app": self._name(home_id, home)}

    # ── rename, open in the app, hide ──────────────────────────────────────

    async def rename(self, session_id: str, title: str) -> dict | None:
        """AHP's own client action on the session channel (``session/titleChanged``). The answer is the app's: its echo
        with a ``rejectionReason`` is a refusal in its own words (rename by hand shows them); no echo within
        ``RENAME_ECHO_S`` is taken as a yes, as before."""
        found = self._home(session_id)
        if found is None:
            return None
        home_id, home = found
        self._need(home_id, home, "rename")
        session = split_chat_id(session_id)[1]
        client = home.link.client
        if session not in client.states:
            await client.subscribe(session)
        seq = await client.dispatch(session, {"type": "session/titleChanged", "title": title})
        try:
            echo = (await client.wait_for(lambda c: c.echo_of(seq), RENAME_ECHO_S))[0]
        except asyncio.TimeoutError:
            echo = {}
        if echo.get("rejectionReason"):
            raise OrcaCallError(str(echo["rejectionReason"]))
        logger.info("rename: %s", session_id)
        return {"ok": True, "sessionId": session_id, "title": title}

    async def reveal(self, action: str, *, workspace_id: str | None, session_id: str | None) -> dict | None:
        """Bring the app forward on the chat or workspace (``x-saint-elmo/reveal``), with its one line to show."""
        target = session_id or workspace_id
        if not target:
            return None
        found = self._home(target)
        if found is None:
            return None
        home_id, home = found
        self._need(home_id, home, "reveal")
        channel = await self._channel(home, session_id) if session_id else ROOT
        activation = await desktop_platform.activation_for_bridge(home)
        answer = await self._ask(home_id, home, "x-saint-elmo/reveal",
                                 {"channel": channel, "action": action, **activation}) or {}
        name = self._name(home_id, home)
        return {"ok": True, "action": action, "selected": answer.get("selected"),
                "hint": str(answer.get("hint") or f"Opening {name}.")}

    def has_chat(self, session_id: str) -> bool | None:
        """Hide: is this a chat its home lists? None for an id that isn't a home's."""
        found = self._home(session_id)
        if found is None:
            return None
        return self._summary(found[1], session_id) is not None

    # ── outline (the home's own first; the mirror is the fallback) ─────────

    async def outline(self, session_id: str) -> dict | None:
        """The home's own outline when it offers one (big chats page), its ids mapped to the panel's; else None."""
        if not self.offers(session_id, "outline"):
            return None
        home_id, home = self._home(session_id)
        channel = await self._channel(home, session_id)
        answer = await self._ask(home_id, home, "x-saint-elmo/outline", {"channel": channel}) or {}
        entries = [e for e in answer.get("entries") or [] if isinstance(e, dict) and isinstance(e.get("sequence"), int)]
        return {"sessionId": session_id, "entries": entries, "omittedEntries": int(answer.get("omittedEntries") or 0)}

    async def commands(self, session_id: str) -> dict:
        """The app's own "/" commands in this chat, as its bridge lists them for the message box's "/" menu."""
        home_id, home = self._home(session_id)
        answer = await self._ask(home_id, home, "x-saint-elmo/composerPrompts",
                                 {"operation": "list", "target": session_id, "arguments": {}}, timeout_s=COMMANDS_TIMEOUT_S)
        rows = answer.get("commands") if isinstance(answer, dict) else None
        return {"commands": [row for row in rows if isinstance(row, dict) and row.get("name") and isinstance(row["name"], str)]
                if isinstance(rows, list) else []}

    async def find_files(self, session_id: str, query: str, *, limit: int) -> dict:
        """The files of the chat's own folder with ``query`` in their path (Quick Open, @file), through the app."""
        answer, inside = await self._searched(session_id, "x-saint-elmo/findPaths", {"query": query, "limit": limit})
        rows = [row for row in answer.get("paths") or [] if isinstance(row, dict)]
        return {"paths": await asyncio.to_thread(lambda: [path for row in rows if (path := inside(row.get("uri")))]),
                "truncated": answer.get("truncated") is True}

    async def find_text(self, session_id: str, query: str, *, limit: int, **options) -> dict:
        """The lines of those files with ``query`` in them; ``options`` as the contract's ``SearchParams`` has them."""
        answer, inside = await self._searched(session_id, "x-saint-elmo/search", {"query": query, "limit": limit, **options})
        rows = [row for row in answer.get("matches") or [] if isinstance(row, dict)]
        return {"matches": await asyncio.to_thread(lambda: [
                    {"path": path, "line": int(row.get("line") or 1), "column": int(row.get("column") or 1), "preview": str(row.get("preview") or "")}
                    for row in rows if (path := inside(row.get("uri")))]),
                "truncated": answer.get("truncated") is True}

    async def own_files(self, session_id: str, paths: list[str]) -> list[str]:
        """Those of ``paths`` that are files in the chat's own folder now."""
        key = self.chat_key(session_id) or ""
        folder = key.partition("::")[2]

        async def there(path: str) -> bool:
            whole = os.path.join(folder, path)
            try:
                return await asyncio.to_thread(contains, folder, whole) and not (await self.stat(key, whole))["isDirectory"]
            except OrcaCallError:
                return False

        found = await asyncio.gather(*map(there, paths))
        return [path for path, yes in zip(paths, found) if yes]

    async def _searched(self, session_id: str, method: str, params: dict):
        """The app's answer, and what tells a file's path in this chat's folder from its address: None for one whose real place
        is outside it, whatever the app found."""
        home_id, home = self._home(session_id)
        self._need(home_id, home, "search")
        folder = _folder(self._summary(home, session_id) or {})
        if not os.path.isabs(folder):
            raise OrcaCallError("This chat has no folder")
        answer = await self._ask(home_id, home, method, {"channel": await self._channel(home, session_id), **params})
        roots = list(dict.fromkeys([folder, os.path.realpath(folder)]))

        def inside(uri) -> str | None:
            path = uri_path(uri) if isinstance(uri, str) else None
            if path is None or not contains(folder, path):
                return None
            relative = next((rel for root in roots if not (rel := os.path.relpath(path, root)).startswith("..")), None)
            return relative.replace(os.sep, "/") if relative else None

        return answer or {}, inside

    # ── the workspaces ──────────────────────────────────────────────────────

    def workspace_rows(self) -> tuple[list[dict], list[dict]]:
        """Every connected home's workspaces and projects as Orca's ``worktree.list`` / ``repo.list`` rows (``id``,
        ``repoId``, ``path``, ``displayName``), so code built on Orca's lists reads any app's too."""
        worktrees: dict[str, dict] = {}
        repos: dict[str, dict] = {}
        for home_id in list(self.homes.homes):
            home = self.homes.connected(home_id)
            if home is None:
                continue
            for summary in list(home.link.sessions.values()):
                folder = _folder(summary)
                if not os.path.isabs(folder) or (summary.get("_meta") or {}).get("saint-elmo/check") or is_helper(summary):
                    continue
                key = self._workspace_key(summary)
                project = summary.get("project") or {}
                repo_id = f"{home_id}~{project.get('uri') or folder}"
                repos.setdefault(repo_id, {"id": repo_id, "path": uri_path(project.get("uri") or "") or folder,
                                           "displayName": project.get("displayName") or Path(folder).name})
                worktrees.setdefault(f"{home_id}~{key}", {"id": f"{home_id}~{key}", "repoId": repo_id, "path": folder,
                                                          "displayName": Path(key).name or key})
        return list(worktrees.values()), list(repos.values())

    # ── usage (x-saint-elmo/accountUsage) ───────────────────────────────────

    def usage_homes(self) -> dict[str, object]:
        """The connected homes that offer their usage, each with its connection (a new one is asked anew)."""
        return {home_id: home.link for home_id in list(self.homes.homes)
                if (home := self.homes.connected(home_id)) is not None and self.homes.allows(home_id, "accountUsage")}

    async def home_usage(self, home_id: str, refresh: str = "none") -> dict:
        """One home's usage meter, in the engine's GET /api/usage shape (minus ``ok``); raises when it doesn't answer."""
        home = self.homes.connected(home_id)
        if home is None:
            raise self.homes.refusal(home_id)
        answer = await self._ask(home_id, home, "x-saint-elmo/accountUsage", {"channel": ROOT, "refresh": refresh}, timeout_s=20.0)
        if not isinstance(answer, dict) or not isinstance(answer.get("rateLimits"), dict):
            raise OrcaCallError("Its usage has no shape Fire knows.")
        return answer

    # ── files (resourceResolve / resourceRead inside the chat's folder) ────

    def chat_key(self, session_id: str) -> str | None:
        """The file routes' workspace key for a home's chat: ``home:<id>::<its folder>``; None for Orca's chats."""
        found = self._home(session_id)
        if found is None:
            return None
        home_id, home = found
        summary = self._summary(home, session_id)
        folder = _folder(summary) if summary else None
        return home_key(home_id, folder) if folder else None

    def holders(self, session_id: str) -> list[dict]:
        """Every folder of the chat's home, as Orca's worktree rows (``{id, path}``) for the longest-prefix rule."""
        found = self._home(session_id)
        if found is None:
            return []
        home_id, home = found
        folders = sorted({_folder(s) for s in home.link.sessions.values() if os.path.isabs(_folder(s))})
        return [{"id": home_key(home_id, f), "path": f} for f in folders]

    async def stat(self, key: str, path: str) -> dict:
        """``{size, isDirectory, mtime}`` as Orca's files.stat answers, from the home's ``resourceResolve``."""
        home_id = home_of_key(key) or ""
        home = self.homes.connected(home_id)
        if home is None:
            raise self.homes.refusal(home_id)
        self._need(home_id, home, "files")
        answer = await self._ask(home_id, home, "resourceResolve", {"channel": ROOT, "uri": file_uri(path)}) or {}
        return {"size": int(answer.get("size") or 0), "isDirectory": answer.get("type") == "directory",
                "mtime": _ms(answer.get("mtime"))}

    async def read(self, key: str, path: str, offset: int, length: int) -> dict:
        """One piece of a file, as Orca's files.readChunk answers it (``contentBase64``, ``eof``)."""
        home_id = home_of_key(key) or ""
        home = self.homes.connected(home_id)
        if home is None:
            raise self.homes.refusal(home_id)
        self._need(home_id, home, "files")
        answer = await self._ask(home_id, home, "resourceRead", {"channel": ROOT, "uri": file_uri(path), "encoding": "base64",
                                                                  "position": int(offset), "length": int(length)}) or {}
        data = _bytes(answer)
        size = answer.get("size")
        eof = len(data) < length or (isinstance(size, int) and offset + len(data) >= size)
        return {"contentBase64": base64.b64encode(data).decode(), "eof": eof}

    # ── attachments (the home's own store: x-saint-elmo/attachmentUpload*, read back with resourceRead) ──

    async def upload(self, step: str, session_id: str, params: dict) -> dict | None:
        """One step of an upload into the home's store (Start, Append, Commit, Abort); None for Orca's chats."""
        found = self._home(session_id)
        if found is None:
            return None
        home_id, home = found
        self._need(home_id, home, "attachmentUpload")
        channel = await self._channel(home, session_id)
        answer = await self._ask(home_id, home, f"x-saint-elmo/attachmentUpload{step}", {"channel": channel, **params}) or {}
        if step == "Commit" and isinstance(answer.get("path"), str):
            self.stored.setdefault(session_id, set()).add(answer["path"])
        return answer

    def is_stored(self, session_id: str, path: str) -> bool:
        return isinstance(path, str) and path in self.stored.get(session_id, set())

    async def is_attached(self, session_id: str, path: str) -> bool:
        """A file the user attached to a message of this chat: still theirs to open when Fire has started again since."""
        if self.is_stored(session_id, path):
            return True
        found = self._home(session_id)
        if found is None or not isinstance(path, str) or not path:
            return False
        state = found[1].link.client.states.get(await self._channel(found[1], session_id)) or {}
        return any(uri_path(str(one.get("uri") or "")) == path for one in sent_attachments(state) if isinstance(one, dict))

    async def read_attachment(self, session_id: str, path: str) -> dict:
        """A whole stored attachment or image, as Orca's agentSessionAttachment.read answers (``mimeType``, ``content``)."""
        found = self._home(session_id)
        if found is None:
            raise OrcaCallError("Not another app's chat.")
        home_id, home = found
        if not (self.homes.allows(home_id, "attachments") or self.homes.allows(home_id, "files")):
            raise LayerOff(OFF.format(name=self._name(home_id, home), what=WORDS["attachments"]))
        answer = await self._ask(home_id, home, "resourceRead", {"channel": ROOT, "uri": file_uri(path), "encoding": "base64"}) or {}
        return {"mimeType": str(answer.get("contentType") or ""), "content": base64.b64encode(_bytes(answer)).decode()}

    async def read_named(self, session_id: str, path: str) -> dict:
        """A picture the chat itself names (the image route has made sure of it), wherever the agent saved it. An app's
        bridge reads only its own store and its chats' folders, so one outside them is read here."""
        found = self._home(session_id)
        if found is not None and (self.homes.allows(found[0], "attachments") or self.homes.allows(found[0], "files")):
            if (picture := await asyncio.to_thread(picture_on_disk, path)) is not None:
                kind, data = picture
                return {"mimeType": kind, "content": base64.b64encode(data).decode()}
        return await self.read_attachment(session_id, path)

    async def read_text(self, session_id: str, path: str, offset: int, length: int) -> dict:
        """A piece of a stored text attachment, as Orca's readTextChunk answers it."""
        found = self._home(session_id)
        if found is None:
            raise OrcaCallError("Not another app's chat.")
        home_id, home = found
        answer = await self._ask(home_id, home, "resourceRead", {"channel": ROOT, "uri": file_uri(path), "encoding": "base64",
                                                                  "position": int(offset), "length": int(length)}) or {}
        data = _bytes(answer)
        size = answer.get("size") if isinstance(answer.get("size"), int) else offset + len(data)
        # The page takes no piece without its file's version, and Orca's are 64 hex: a stored file never changes.
        version = hashlib.sha256(f"{path}\0{size}".encode()).hexdigest()
        return {"size": size, "snapshot": version, "contentBase64": base64.b64encode(data).decode(), "bytesRead": len(data),
                "eof": offset + len(data) >= size}

    async def read_stored(self, session_id: str, path: str) -> bytes | None:
        """The bytes of a file this chat's upload put into the app's store, read through the app in pieces (one answer
        must fit in a frame); None for any other path."""
        if not self.is_stored(session_id, path):
            return None
        data = b""
        while True:
            piece = await self.read_text(session_id, path, len(data), STORED_PIECE)
            data += base64.b64decode(piece["contentBase64"])
            if piece["eof"] or not piece["bytesRead"]:
                return data

    async def store(self, session_id: str, name: str, data: bytes) -> dict:
        """One whole file into the app's store, as the page's own upload puts it there: ``{path, name, byteLength}``."""
        upload = str((await self.upload("Start", session_id, {"name": name, "byteLength": len(data)}) or {}).get("uploadId") or "")
        if not upload:
            raise OrcaCallError(f"{self.app_name(session_id)} gave no upload id.")
        try:
            for offset, chunk in appends(base64.b64encode(data).decode("ascii")):
                await self.upload("Append", session_id, {"uploadId": upload, "offset": offset, "contentBase64": chunk})
            return await self.upload("Commit", session_id, {"uploadId": upload}) or {}
        except BaseException:
            with contextlib.suppress(OrcaCallError):
                await self.upload("Abort", session_id, {"uploadId": upload})
            raise

    def attachment_blocks(self, session_id: str, attachments: list) -> list[dict]:
        """The page's attachments for a send, as AHP's ``Message.attachments`` (resources): only paths this chat's home
        stored, or files of its folder; anything else is left out."""
        found = self._home(session_id)
        summary = self._summary(found[1], session_id) if found else None
        folder = _folder(summary).rstrip("/") if summary else ""
        stored = self.stored.get(session_id, set())
        out = []
        for item in attachments or []:
            path = item.get("path") if isinstance(item, dict) else item
            if desktop_platform.windows_paths():
                path = desktop_paths.absolute(path)
                if not path or not (any(path == desktop_paths.absolute(p) for p in stored)
                                    or desktop_paths.contains(folder, path)):
                    continue
            elif not isinstance(path, str) or not path.startswith("/") or "/../" in path or path.endswith("/.."):
                continue
            elif path not in stored and not (folder and path.startswith(folder + "/")):
                continue  # neither this chat's upload nor a file of its folder: not sent
            name = (item.get("name") if isinstance(item, dict) else None) or Path(path).name
            mime = item.get("mimeType") if isinstance(item, dict) else None
            image = bool(re.search(r"\.(png|jpe?g|gif|webp|heic|bmp|tiff?)$", path, re.I)) or str(mime or "").startswith("image/")
            out.append({"type": "resource", "uri": file_uri(path), "label": str(name),
                        "displayKind": "image" if image else "document", **({"contentType": mime} if mime else {})})
        return out


def _bytes(answer: dict) -> bytes:
    data = answer.get("data")
    if not isinstance(data, str):
        return b""
    if answer.get("encoding") == "base64":
        try:
            return base64.b64decode(data)
        except ValueError:
            raise OrcaCallError("The app's file reply was unreadable.") from None
    return data.encode("utf-8")


__all__ = ["KEY_PREFIX", "LayerOff", "Layers", "NeedsConfirm", "file_uri", "home_key", "home_of_key", "uri_path"]
