"""Close, reopen, start, and open in Orca.

The rule and the facts (tested live against Orca):

* **Close** sends what Orca's own close button sends: ``agentSession.close`` and
  ``session.tabs.close {worktree, tabId: "agent-session:<id>", reason: "user"}`` together (Orca:
  ``Promise.allSettled``). Neither call asks: both stop a running agent at once (the turn ends
  ``interrupted``). So Fire asks: a close of a working chat is refused (``CloseNeedsConfirm``)
  unless the caller says ``stop``. History is kept.
* **Reopen** is ``agentSession.reveal`` (the tab comes back, history intact, not running).
* **Closed chats** come from ``aiVault.listSessions`` (Orca chats carry ``structuredSession``), minus
  the open ones. The vault is a scan and lags, so a chat closed here is remembered until it shows up.
* **Hidden in Orca:** chats Orca still runs whose workspace its sidebar does not show: archived
  worktrees and worktrees ``worktree.detectedList`` marks ``visible: false`` (plus, in the tree,
  workspaces Orca no longer lists at all).
* **Start** is ``agent.launch`` in an existing workspace (a chat, Orca's window left alone), with the
  chosen model and effort as ``sessionOptions`` and an optional first message.
* **Add a project**: Orca's own ``repo.add {path, kind: "git"}``; its "Not a valid
  git repository" is ``NotGitFolder`` (the page asks "Open as Folder", and the yes is ``kind: "folder"``); "Create new
  project" is ``repo.create {parentPath, name, kind: "git"}``. The answer is the project's own workspace
  (``<repoId>::<path>`` in ``worktree.list``), ready for a start; a folder Orca already has is used as it is.
* **Open in Orca** is for what stays in Orca (settings, sign-in, archive, delete):
  select the closest spot over RPC, then ``open -a Orca`` (RPC selection does not raise the window).
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from datetime import datetime
from typing import Any, Awaitable, Callable

from fire_engine import terminal_agents
from fire_engine.handoff import HandoffChatMissing, launchable_agents
from fire_engine.orca_chat import OrcaCallError, _frame_result, client_operation_id
from fire_engine.orca_rpc import OrcaUnavailable

logger = logging.getLogger(__name__)

VAULT_CACHE_S = 30.0
VISIBILITY_CACHE_S = 30.0
RECENT_CLOSED_KEEP_S = 600.0  # the vault catches up within minutes; drop the memory then
WRITE_TIMEOUT_S = 20.0
LAUNCH_TIMEOUT_S = 90.0
MAX_FIRST_MESSAGE = 100_000
START_LAUNCH_SOURCE = "fire_engine_start"

#: What "Open in Orca" can land on, and the one line Fire says when it does.
OPEN_IN_ORCA_HINTS = {
    "settings": "Opening Orca: Settings is in its menu (⌘,).",
    "add-project": "Opening Orca: add the project with the + at the top of its sidebar.",
    "sign-in": "Opening Orca: sign in under Settings › Accounts.",
    "archive": "Opening Orca on this workspace: archive it from the workspace's menu.",
    "delete": "Opening Orca on this workspace: delete it from the workspace's menu.",
    "show": "Opening Orca on this chat.",
    # Orca Bots: creating and setting up a bot stay in Orca; Fire opens it on the bot's Home.
    "bot": "Opening Orca on this bot: set it up there.",
    # The usage meter (fire_engine/usage_routes.py): accounts and history stay in Orca's settings.
    "accounts": "Opening Orca: switch or add accounts under Settings › Accounts.",
    "usage": "Opening Orca: usage details and history are in its Settings (⌘,).",
}


class CloseNeedsConfirm(RuntimeError):
    """The chat is working: closing it would stop the agent, so the caller must say so."""


class PinnedCloseNeedsConfirm(CloseNeedsConfirm):
    pass


class NotGitFolder(OrcaCallError):
    """Orca's "Not a valid git repository" for a folder added as Git: the user may open it as a folder instead."""


#: The words Orca's repo.add answers with for a folder that isn't Git (store/repos/repo-add-actions.ts checks them).
NOT_GIT = "Not a valid git repository"


class LifecycleRefused(ValueError):
    """A request Fire won't send (bad agent, model, action or message)."""


async def _call(rpc, method: str, params: dict, timeout_s: float = 8.0):
    return _frame_result(await rpc.call(method, params, timeout_s=timeout_s))


def _workspace_answer(worktree: dict, path: str, name: str, added: str) -> dict:
    """What the page starts a chat in: the workspace's id, a name and its folder."""
    folder = str(worktree.get("path") or path).rstrip("/") or path
    return {"ok": True, "worktreeId": str(worktree.get("id")), "name": name, "path": folder, "added": added}


def _ms(value: Any) -> int | None:
    """The vault's ISO timestamps (or numbers) as epoch milliseconds."""
    if isinstance(value, (int, float)):
        return int(value)
    if isinstance(value, str) and value:
        try:
            return int(datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp() * 1000)
        except ValueError:
            return None
    return None


def closed_view(entry: dict, allowed: set[str] | None) -> dict:
    session_id = str((entry.get("structuredSession") or {}).get("sessionId") or entry.get("sessionId") or "")
    return {
        "sessionId": session_id,
        "title": str(entry.get("title") or entry.get("lastUserPrompt") or session_id)[:200],
        "agent": entry.get("agent") if isinstance(entry.get("agent"), str) else "",
        "model": entry.get("model") if isinstance(entry.get("model"), str) else None,
        "lastActiveAt": _ms(entry.get("modifiedAt")) or _ms(entry.get("updatedAt")),
        "messageCount": entry.get("messageCount") if isinstance(entry.get("messageCount"), int) else None,
        "selectable": allowed is None or session_id in allowed,
    }


class ChatLifecycle:
    def __init__(self, *, now: Callable[[], float] = time.time, opener: Callable[[], Awaitable[None]] | None = None,
                 link_opener: Callable[[str], Awaitable[None]] | None = None) -> None:
        self._now = now
        self._open_orca = opener or _open_orca_app
        self._open_link = link_opener or _open_orca_link
        self._vault: tuple[float, list[dict]] | None = None
        self._vault_last: list[dict] = []  # the last answer, also once forgotten: shown until the next one
        self._vault_asked: float | None = None  # when the background last asked; None: ask again
        self._vault_ask: asyncio.Task | None = None
        self._hidden_rows: dict[str, list[dict]] = {}  # project -> the worktrees Orca hides in it, as last answered
        self._visibility_at: float | None = None  # when all projects were last asked; None: ask again
        self._visibility_ask: asyncio.Task | None = None
        self._visibility_forgotten = False  # a change came while Orca was answering
        self._visibility_changed: set[Callable[[], None]] = set()
        self.recent_closed: dict[str, dict] = {}  # sessionId -> {workspaceId, view, closedAt}

    # ── reads for the tree ────────────────────────────────────────────────

    async def _vault_sessions(self, rpc) -> list[dict]:
        now = self._now()
        if self._vault is None or now - self._vault[0] > VAULT_CACHE_S:
            result = await _call(rpc, "aiVault.listSessions", {"unlimited": True}, timeout_s=20.0)
            self._vault = (now, [s for s in result.get("sessions") or [] if s.get("structuredSession")])
            self._vault_last = self._vault[1]
        return self._vault[1]

    async def closed_by_workspace(self, rpc, open_ids: set[str], allowed: set[str] | None) -> dict[str, list[dict]]:
        """Orca chats that exist but have no open tab, per workspace (worktree key), newest first."""
        return self._closed_in(await self._vault_sessions(rpc), open_ids, allowed)

    def closed_so_far(self, rpc, open_ids: set[str], allowed: set[str] | None,
                      changed: Callable[[], None]) -> dict[str, list[dict]]:
        """The closed chats as last read, at once: listing them can take Orca 20 s after a start, and the open chats
        don't wait for that. When the last read is old, Orca is asked in the background and ``changed`` is called if
        its answer differs; a listing that failed is asked for again after VAULT_CACHE_S, as an old one is."""
        now = self._now()
        if self._vault_ask is None and (self._vault_asked is None or now - self._vault_asked > VAULT_CACHE_S):
            self._vault_asked = now
            self._vault_ask = asyncio.create_task(self._ask_vault(rpc, changed), name="fire-orca-closed-chats")
        return self._closed_in(self._vault_last, open_ids, allowed)

    async def _ask_vault(self, rpc, changed: Callable[[], None]) -> None:
        before = self._vault_last
        try:
            await self._vault_sessions(rpc)
        except (OrcaUnavailable, OrcaCallError) as exc:
            logger.info("the closed chats didn't read (%s)", exc)
        finally:
            self._vault_ask = None
        if self._vault_last != before or self._vault_asked is None:  # None: a chat closed while Orca was answering
            changed()

    async def close_reads(self) -> None:
        asks = [ask for ask in (self._vault_ask, self._visibility_ask) if ask is not None]
        for ask in asks:
            ask.cancel()
        await asyncio.gather(*asks, return_exceptions=True)

    def _closed_in(self, sessions: list[dict], open_ids: set[str], allowed: set[str] | None) -> dict[str, list[dict]]:
        found: dict[str, dict[str, dict]] = {}
        for entry in sessions:
            ref = entry.get("structuredSession") or {}
            session_id, workspace = str(ref.get("sessionId") or ""), str(ref.get("workspaceId") or "")
            if session_id and workspace and session_id not in open_ids:
                found.setdefault(workspace, {})[session_id] = closed_view(entry, allowed)
        cutoff = self._now() - RECENT_CLOSED_KEEP_S
        for session_id, memo in list(self.recent_closed.items()):
            if session_id in open_ids or memo["closedAt"] < cutoff:
                self.recent_closed.pop(session_id, None)
                continue
            found.setdefault(memo["workspaceId"], {}).setdefault(session_id, memo["view"])
        return {
            workspace: sorted(chats.values(), key=lambda c: -(c.get("lastActiveAt") or 0))
            for workspace, chats in found.items()
        }

    async def hidden_workspaces(self, rpc, worktrees: list[dict], repos: list[dict]) -> set[str]:
        """Workspaces Orca's sidebar does not show: archived, or not visible by Orca's visibility rules."""
        while self._visibility_old():
            await asyncio.shield(self._ask_visibility(rpc, repos))
        return self._hidden_in(worktrees)

    def hidden_so_far(self, rpc, worktrees: list[dict], repos: list[dict], changed: Callable[[], None]) -> set[str]:
        """The same as last read, at once: Orca is asked one project after another, up to 8 s each, and the names don't
        wait for that. When the last read is old, Orca is asked in the background and ``changed`` is called for each
        project whose answer differs. Nothing hidden shows before its answer: Orca's own list leaves those workspaces
        out, the tree marks a chat in an unlisted one, and an archived one is marked by its own row."""
        if self._visibility_old():
            self._visibility_changed.add(changed)
            self._ask_visibility(rpc, repos)
        return self._hidden_in(worktrees)

    def _hidden_in(self, worktrees: list[dict]) -> set[str]:
        return {str(w.get("id")) for w in worktrees if w.get("isArchived")} \
            | {str(w["id"]) for rows in self._hidden_rows.values() for w in rows}

    def _visibility_old(self) -> bool:
        return self._visibility_ask is not None or self._visibility_at is None \
            or self._now() - self._visibility_at > VISIBILITY_CACHE_S

    def _ask_visibility(self, rpc, repos: list[dict]) -> asyncio.Task:
        """The reading under way, or a new one."""
        if self._visibility_ask is None:
            self._visibility_forgotten = False
            self._visibility_ask = asyncio.create_task(self._read_visibility(rpc, repos), name="fire-orca-hidden-workspaces")
        return self._visibility_ask

    async def _read_visibility(self, rpc, repos: list[dict]) -> None:
        def tell() -> None:
            for changed in list(self._visibility_changed):
                changed()

        try:
            ids = [str(repo.get("id")) for repo in repos]
            self._hidden_rows = {repo: rows for repo, rows in self._hidden_rows.items() if repo in ids}
            for repo in ids:
                try:
                    listed = await _call(rpc, "worktree.detectedList", {"repo": repo})
                except (OrcaUnavailable, OrcaCallError):
                    continue  # as last answered
                rows = [w for w in listed.get("worktrees") or []
                        if isinstance(w, dict) and w.get("id") and w.get("visible") is False]
                if rows != self._hidden_rows.get(repo, []):
                    self._hidden_rows[repo] = rows
                    tell()
            self._visibility_at = None if self._visibility_forgotten else self._now()
        finally:
            self._visibility_ask = None
        if self._visibility_forgotten:
            tell()  # something changed while Orca was answering: the next read asks again
        self._visibility_changed.clear()

    def hidden_worktrees(self) -> list[dict]:
        """The worktrees Orca hides (not archived), as its detected list gives them: the tree lists them marked
        hiddenInOrca, and the page's worktree sources (Settings) decide whether they show, as Orca's own setting does."""
        return [w for rows in self._hidden_rows.values() for w in rows if not w.get("isArchived")]

    def forget_vault(self) -> None:
        self._vault = None
        self._vault_asked = None

    def forget_visibility(self) -> None:
        self._visibility_at = None
        self._visibility_forgotten = True

    # ── writes ─────────────────────────────────────────────────────────────

    async def close(self, rpc, history, session_id: str, *, stop: bool, allowed: set[str] | None, pin: str | None = None) -> dict:
        """Orca's close: agentSession.close and session.tabs.close together. Refuses a working chat
        unless ``stop`` (the agent would be stopped mid-turn)."""
        tabs = await _call(rpc, "session.tabs.listAll", {})
        worktree, tab = _locate_open(tabs, session_id)
        if pin == "protect" and tab.get("isPinned") is True:
            raise PinnedCloseNeedsConfirm("This tab is pinned.")
        close_tab = {"worktree": worktree, "tabId": tab.get("id") or f"agent-session:{session_id}", "reason": "user"}
        if pin == "force":
            close_tab["force"] = True
        page = await history(session_id, 1)
        working = bool(page.get("working"))
        if working and not stop:
            raise CloseNeedsConfirm("The chat is working: closing it stops the agent.")
        results = await asyncio.gather(
            rpc.call("agentSession.close", {"sessionId": session_id}, timeout_s=WRITE_TIMEOUT_S),
            rpc.call("session.tabs.close", close_tab, timeout_s=WRITE_TIMEOUT_S),
            return_exceptions=True,
        )
        failures = [r for r in results if isinstance(r, BaseException) or not (isinstance(r, dict) and r.get("ok"))]
        if len(failures) == len(results):
            first = failures[0]
            raise OrcaCallError(str(first) if isinstance(first, BaseException) else str((first or {}).get("error") or "Orca refused the close."))
        view = closed_view({"structuredSession": {"sessionId": session_id}, "title": tab.get("title"),
                            "agent": tab.get("agent"), "modifiedAt": int(self._now() * 1000)}, allowed)
        self.recent_closed[session_id] = {"workspaceId": worktree, "view": view, "closedAt": self._now()}
        logger.info("close: %s in %s (was working: %s)", session_id, worktree, working)
        return {"ok": True, "sessionId": session_id, "stopped": working}

    async def reopen(self, rpc, session_id: str) -> dict:
        """agentSession.reveal: the tab comes back with its history; nothing runs."""
        await _call(rpc, "agentSession.reveal", {"sessionId": session_id}, timeout_s=WRITE_TIMEOUT_S)
        self.recent_closed.pop(session_id, None)
        self.forget_vault()
        logger.info("reopen: %s", session_id)
        return {"ok": True, "sessionId": session_id}

    async def models(self, rpc, agent: str, worktree: str, *, handoff: bool = False) -> dict:
        """agentSession.modelCatalog for one agent in one workspace (read; Orca may list models)."""
        if agent not in await launchable_agents(rpc, worktree):
            raise LifecycleRefused(f"{agent!r} cannot start a chat in this workspace.")
        catalog = await _call(rpc, "agentSession.modelCatalog", {"agent": agent, "worktree": worktree, "waitForListing": True},
                              timeout_s=60.0)
        models = []
        for row in catalog.get("models") or []:
            if not isinstance(row, dict) or not row.get("id"):
                continue
            efforts = [e for e in row.get("efforts") or [] if isinstance(e, dict) and e.get("value")]
            models.append({
                "id": str(row["id"]),
                "label": str(row.get("label") or row["id"]),
                "description": row.get("description") if isinstance(row.get("description"), str) else None,
                "isDefault": bool(row.get("isDefault")),
                "efforts": [{"value": str(e["value"]), "label": str(e.get("label") or e["value"])} for e in efforts],
                "defaultEffort": row.get("defaultEffort") or (None if handoff else row.get("declaredDefaultEffort")),
            })
        result = {"agent": agent, "worktreeId": worktree, "models": models}
        if handoff:
            # Orca's AgentLaunchSetupPanel displays structured launch seeds first. A listing can
            # identify the configured model only if the host says so (older Codex hosts imply it).
            try:
                support = await _call(rpc, "agentSession.createSupport", {"worktree": worktree, "agent": agent})
                seed = support.get("seedOptions") or {}
            except (OrcaUnavailable, OrcaCallError):
                seed = {}
            listed = next((m for m in models if m["isDefault"]), {})
            known = catalog.get("origin") != "unknown" and catalog.get("listingNamesConfiguredModel", agent == "codex")
            result["defaultModel"] = seed.get("model") or (listed.get("id") if known else None)
            result["defaultEffort"] = seed.get("effort")
        return result

    async def launch_options(self, rpc, worktree: str, agent: str, *, model: str | None,
                             effort: str | None) -> dict[str, str]:
        """Validate explicit launch choices against this agent's catalog in this checkout."""
        options: dict[str, str] = {}
        if model or effort:
            listed = (await self.models(rpc, agent, worktree))["models"]
            chosen = next((m for m in listed if m["id"] == model), None) if model else next((m for m in listed if m["isDefault"]), None)
            if model and chosen is None:
                raise LifecycleRefused(f"{model!r} is not one of {agent}'s models here.")
            if model:
                options["model"] = model
            if effort:
                if chosen is None or effort not in {e["value"] for e in chosen["efforts"]}:
                    raise LifecycleRefused(f"{effort!r} is not an effort this model offers.")
                options["effort"] = effort
        return options

    async def start(self, rpc, worktree: str, agent: str, *, model: str | None, effort: str | None,
                    prompt: str | None, terminal: bool = False) -> dict:
        """agent.launch: a new chat for ``agent`` in this workspace, with the chosen model and effort (surface 'chat').
        ``terminal`` (a "+" row whose agent opens in a terminal, Orca's "Open agents as"): the agent's own CLI in a
        terminal (surface 'terminal'), listed as the chat ``agent:orca:<handle>`` (terminal_agents.py)."""
        if not worktree:
            raise LifecycleRefused("Choose a workspace.")
        if agent not in await launchable_agents(rpc, worktree):
            raise LifecycleRefused(f"{agent!r} cannot start a chat in this workspace.")
        if prompt is not None and len(prompt) > MAX_FIRST_MESSAGE:
            raise LifecycleRefused("The first message is too long.")
        options = await self.launch_options(rpc, worktree, agent, model=model, effort=effort)
        params: dict[str, Any] = {
            "agent": agent,
            "operationId": client_operation_id(),
            "target": {"kind": "existing", "worktree": worktree},
            "surface": "terminal" if terminal else "chat",
            "presentation": "background",
            "launchSource": START_LAUNCH_SOURCE,
        }
        if options:
            params["sessionOptions"] = options
        if prompt and prompt.strip():
            params["prompt"] = {"text": prompt, "delivery": "submit"}
        result = _frame_result(await rpc.call("agent.launch", params, timeout_s=LAUNCH_TIMEOUT_S))
        outcome = result.get("outcome") or {}
        if terminal and outcome.get("kind") == "terminal" and isinstance(outcome.get("handle"), str) and outcome["handle"]:
            new_id = terminal_agents.chat_id(outcome["handle"])
            logger.info("start: %s (%s, in a terminal) in %s", new_id, agent, worktree)
            return {"ok": True, "sessionId": new_id, "agent": agent, "terminal": True,
                    "worktreeId": result.get("worktreeId") or worktree, "warning": result.get("warning")}
        if outcome.get("kind") != "structured" or not outcome.get("sessionId"):
            raise LifecycleRefused(f"Orca did not open a chat: {(result.get('receipt') or {}).get('detail') or outcome}")
        new_id = str(outcome["sessionId"])
        logger.info("start: %s (%s) in %s", new_id, agent, worktree)
        return {"ok": True, "sessionId": new_id, "agent": agent, "worktreeId": result.get("worktreeId") or worktree,
                "warning": result.get("warning")}

    # ── add a project (a new chat in any folder) ──────────────────────────

    async def add_project(self, rpc, path: str, kind: str | None = None) -> dict:
        """Orca's repo.add, Git first; a folder Orca already has as a workspace is used as it is."""
        worktrees = (await _call(rpc, "worktree.list", {})).get("worktrees") or []
        here = next((w for w in worktrees if str(w.get("path") or "").rstrip("/") == path), None)
        if here is not None:
            return _workspace_answer(here, path, os.path.basename(path) or path, "existing")
        kind = kind if kind in ("git", "folder") else "git"
        try:
            result = await _call(rpc, "repo.add", {"path": path, "kind": kind}, timeout_s=WRITE_TIMEOUT_S)
        except OrcaCallError as exc:
            if kind == "git" and NOT_GIT in str(exc):
                raise NotGitFolder(str(exc)) from None
            raise
        logger.info("add project: %s (%s)", path, kind)
        return await self._project_workspace(rpc, result, path, "folder" if kind == "folder" else "project")

    async def create_project(self, rpc, parent: str, name: str) -> dict:
        """Orca's "Create new project": repo.create, a Git project in ``parent``."""
        result = await _call(rpc, "repo.create", {"parentPath": parent, "name": name, "kind": "git"},
                             timeout_s=WRITE_TIMEOUT_S)
        if not result.get("repo") and result.get("error"):
            raise OrcaCallError(str(result["error"]))
        logger.info("create project: %s in %s", name, parent)
        return await self._project_workspace(rpc, result, os.path.join(parent, name), "project")

    async def _project_workspace(self, rpc, result: dict, path: str, added: str) -> dict:
        """The added project's own workspace in Orca's list (its main checkout, or the folder itself)."""
        repo = result.get("repo") if isinstance(result.get("repo"), dict) else {}
        repo_id = str(repo.get("id") or "")
        repo_path = str(repo.get("path") or path).rstrip("/") or path
        worktrees = (await _call(rpc, "worktree.list", {})).get("worktrees") or []
        mine = [w for w in worktrees if str(w.get("repoId") or "") == repo_id]
        workspace = next((w for w in mine if str(w.get("path") or "").rstrip("/") == repo_path), None) \
            or next((w for w in mine if w.get("isMainWorktree")), None) or (mine[0] if mine else None) \
            or {"id": f"{repo_id}::{repo_path}", "path": repo_path}
        name = str(repo.get("displayName") or os.path.basename(repo_path) or repo_path)
        return _workspace_answer(workspace, repo_path, name, added)

    async def open_in_orca(self, rpc, action: str, *, worktree: str | None, session_id: str | None) -> dict:
        """Find the closest spot over RPC, open Orca's app (``orca_open``: a hand-over while Fire keeps Orca's
        headless server) and pick the spot there, and say what to do there."""
        hint = OPEN_IN_ORCA_HINTS.get(action)
        if hint is None:
            raise LifecycleRefused(f"Fire does not open {action!r} in Orca.")
        selected, params = None, None
        try:
            if session_id:
                tabs = await _call(rpc, "session.tabs.listAll", {})
                found = _find_open(tabs, session_id)
                if found:
                    selected, params = "chat", ("session.tabs.activate",
                                                {"worktree": found, "tabId": f"agent-session:{session_id}"})
            elif worktree and action in ("archive", "delete"):
                selected, params = "workspace", ("worktree.activate", {"worktree": worktree})
        except (OrcaUnavailable, OrcaCallError) as exc:
            logger.info("open in Orca: could not find the spot (%s); opening Orca anyway", exc)

        async def select() -> None:
            nonlocal selected
            try:
                await _call(rpc, *params)
            except (OrcaUnavailable, OrcaCallError) as exc:
                selected = None
                logger.info("open in Orca: could not select the spot (%s); opening Orca anyway", exc)

        from fire_engine.orca_open import open_orca
        await open_orca(self._open_orca, select=select if params else None)
        return {"ok": True, "action": action, "selected": selected, "hint": hint}

    async def open_bot_in_orca(self, bot_id: str) -> dict:
        """Open Orca on an Orca bot's Home (``orca://bot/<id>``, Orca's own deep link), where it is set up: creating
        and setting up bots stay in Orca. Through ``orca_open`` like every opening, so a headless
        Orca Fire keeps hands its profile over first, and a scratch world opens nothing."""
        from fire_engine.orca_bots import BOT_ID
        if not BOT_ID.match(bot_id):
            raise LifecycleRefused("That is not one of Orca's bots.")

        async def launch() -> None:
            await self._open_link(f"orca://bot/{bot_id}")

        async def link_is_the_spot() -> None:
            """Orca's link picks the spot, so Orca's window doesn't land on Fire's chat (orca_landing)."""

        from fire_engine.orca_open import open_orca
        await open_orca(launch, select=link_is_the_spot)
        return {"ok": True, "action": "bot", "selected": "bot", "hint": OPEN_IN_ORCA_HINTS["bot"]}


def _find_open(tabs: dict, session_id: str) -> str | None:
    for snapshot in tabs.get("snapshots") or []:
        for tab in snapshot.get("tabs") or []:
            if tab.get("type") == "agent-session" and tab.get("sessionId") == session_id:
                return str(snapshot.get("worktree") or "")
    return None


def _locate_open(tabs: dict, session_id: str) -> tuple[str, dict]:
    for snapshot in tabs.get("snapshots") or []:
        for tab in snapshot.get("tabs") or []:
            if tab.get("type") == "agent-session" and tab.get("sessionId") == session_id:
                return str(snapshot.get("worktree") or ""), tab
    raise HandoffChatMissing(f"Orca has no open chat {session_id}.")


async def _open_orca_link(url: str) -> None:
    """Hand one of Orca's own links (``orca://…``) to the system, which starts Orca on it."""
    from fire_engine.desktop_platform import OrcaOpenError, open_with_system
    try:
        await open_with_system(url, quiet=False)
    except OrcaOpenError as exc:
        raise LifecycleRefused(str(exc)) from exc


async def _open_orca_app() -> None:
    """macOS: bring Orca's window to the front (RPC selection alone does not)."""
    from fire_engine.desktop_platform import OrcaOpenError, open_with_system
    try:
        await open_with_system("-a", "Orca", quiet=False)
    except OrcaOpenError as exc:
        raise LifecycleRefused(str(exc)) from exc
