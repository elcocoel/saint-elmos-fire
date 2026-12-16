"""Who is a coordinator and who works for whom.

"A 'coordinator' is a relationship the home supplies or the user named, remembered; the user is asked once for an
unfamiliar group." The user names it once, by voice to an agent ("A and B work for the coordinator"), and the engine
keeps it for every door in ``state/chat_roles.json``, so "only show the coordinators" works again later without
asking. A chat nobody named stays unclassified: the page leaves it where it is and the agent asks about it once.
Naming workers names their coordinator too. Homes don't supply the relationship yet (Orca's supervised workers carry
a run, but the chats people use are ordinary chats); ``by`` says who named it, so a home's answer can sit beside the
user's later.

    GET  /api/roles                                   {ok, roles: {sessionId: {role, coordinator, by}}}
    POST /api/roles {chats, role, coordinator?}       role: coordinator | worker
    POST /api/roles/forget {chats}
"""

from __future__ import annotations

import json
import logging
import os
import tempfile
import threading
import time
from collections.abc import Callable, Iterable
from pathlib import Path

from fastapi import Request
from fastapi.responses import JSONResponse

logger = logging.getLogger(__name__)

STATE_FILE = "chat_roles.json"
VERSION = 1
ROLES = frozenset({"coordinator", "worker"})
MAX_CHATS = 64


class ChatRoles:
    """One per engine state folder: sessionId -> {role, coordinator, by, at}, written whole on every change."""

    _shared: dict[Path, "ChatRoles"] = {}
    _shared_lock = threading.Lock()

    def __init__(self, state_root: Path | str, *, now: Callable[[], float] = time.time) -> None:
        self.path = Path(state_root) / STATE_FILE
        self._now = now
        self._lock = threading.Lock()
        self._entries: dict[str, dict] | None = None

    @classmethod
    def shared(cls, state_root: Path | str) -> "ChatRoles":
        """The store for this state folder, the same object for every door of the engine."""
        key = Path(state_root).resolve()
        with cls._shared_lock:
            if key not in cls._shared:
                cls._shared[key] = cls(key)
            return cls._shared[key]

    def _load(self) -> dict[str, dict]:
        if self._entries is None:
            entries: dict[str, dict] = {}
            try:
                saved = json.loads(self.path.read_text())
                for session_id, entry in (saved.get("chats") or {}).items():
                    if isinstance(session_id, str) and session_id and entry.get("role") in ROLES:
                        entries[session_id] = {"role": entry["role"], "coordinator": entry.get("coordinator") or None,
                                               "by": entry.get("by") or "user", "at": entry.get("at")}
            except FileNotFoundError:
                pass
            except (OSError, ValueError, AttributeError) as exc:
                logger.warning("chat roles: %s unreadable (%s); starting empty", self.path, exc)
            self._entries = entries
        return self._entries

    def view(self) -> dict[str, dict]:
        with self._lock:
            return {sid: {"role": e["role"], "coordinator": e["coordinator"], "by": e["by"]} for sid, e in self._load().items()}

    def invalidate(self) -> None:
        with self._lock:
            self._entries = None

    def _save(self) -> None:
        payload = json.dumps({"version": VERSION, "chats": self._entries or {}}, indent=2, sort_keys=True)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        handle, temp = tempfile.mkstemp(prefix=".chat_roles.", suffix=".tmp", dir=self.path.parent)
        try:
            with os.fdopen(handle, "w") as out:
                out.write(payload + "\n")
            os.replace(temp, self.path)
        except BaseException:
            Path(temp).unlink(missing_ok=True)
            raise

    def name(self, chats: Iterable[str], role: str, *, coordinator: str | None = None, by: str = "user") -> dict:
        """Name chats as coordinators, or as workers (of ``coordinator``, which is then named a coordinator)."""
        chats = [c for c in dict.fromkeys(chats) if isinstance(c, str) and c]
        if role not in ROLES:
            raise ValueError("role must be coordinator or worker")
        if role == "coordinator":
            coordinator = None
        if coordinator is not None and coordinator in chats:
            raise ValueError("a chat can't work for itself")
        with self._lock:
            entries = self._load()
            at = self._now()
            for session_id in chats:
                entries[session_id] = {"role": role, "coordinator": coordinator, "by": by, "at": at}
            if coordinator is not None:
                entries[coordinator] = {"role": "coordinator", "coordinator": None, "by": by, "at": at}
            self._save()
        logger.info("chat roles: %s named %s%s", ", ".join(chats), role, f" of {coordinator}" if coordinator else "")
        return self.view()

    def forget(self, chats: Iterable[str]) -> dict:
        with self._lock:
            entries = self._load()
            dropped = [c for c in chats if entries.pop(c, None) is not None]
            if dropped:
                self._save()
        return self.view()


def _chat_list(value) -> list[str] | None:
    if not isinstance(value, list) or not value or len(value) > MAX_CHATS:
        return None
    if not all(isinstance(c, str) and c.strip() and len(c) <= 200 for c in value):
        return None
    return [c.strip() for c in value]


def mount(app, roles: ChatRoles) -> None:
    from fire_engine.app import _json_body

    @app.get("/api/roles")
    async def roles_read():
        return {"ok": True, "roles": roles.view()}

    @app.post("/api/roles")
    async def roles_name(request: Request):
        body = await _json_body(request)
        chats = _chat_list(body.get("chats"))
        coordinator = body.get("coordinator")
        if chats is None or body.get("role") not in ROLES or not (coordinator is None or isinstance(coordinator, str)):
            return JSONResponse({"ok": False, "error": "chats (a list), role (coordinator or worker) and an optional coordinator."},
                                status_code=400)
        try:
            return {"ok": True, "roles": roles.name(chats, body["role"], coordinator=coordinator or None)}
        except ValueError as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)

    @app.post("/api/roles/forget")
    async def roles_forget(request: Request):
        chats = _chat_list((await _json_body(request)).get("chats"))
        if chats is None:
            return JSONResponse({"ok": False, "error": "chats must be a list of chat ids."}, status_code=400)
        return {"ok": True, "roles": roles.forget(chats)}


__all__ = ["ChatRoles", "ROLES", "STATE_FILE", "mount"]
