"""Orca chat adapter: list chats, read history, send, cancel, answer approvals.

Port of tools/orca-client/orca_chat.mjs plus item normalisation.
Every write carries the spike's envelope:
``{sessionId, clientOperationId, expectedRuntimeFence, payloadFingerprint}``,
where the fence is re-read from ``history(limit=1)`` right before the write and
the fingerprint is ``sha256(canonical_json({method, sessionId, fields}))``.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import math
import os
import re
import shlex
import time
import uuid
import zlib
from dataclasses import dataclass
from typing import Any, Callable, Iterator

from fire_engine.boxes.said import why
from fire_engine import agent_pick
from fire_engine import attachments as att
from fire_engine import image_shrink
from fire_engine import terminal_agents
from fire_engine import orca_live, preview_mode
from fire_engine.homes.client import HomeWriteRefused, agent_request
from fire_engine.orca_bots import place_bots
from fire_engine.orca_rpc import OrcaRpc, OrcaUnavailable
from fire_engine.task_lists import claude_code, is_list_tool
from fire_engine.visual_images import visual_page
from saint_elmo_kit.approval_words import orca_words
from saint_elmo_kit.outcome import outcome
from saint_elmo_kit.opened_pull_requests import opened
from saint_elmo_kit.tool_facts import FOUND, found_meta
from fire_engine.home_sections import orca_rail_profile, ssh_port_scope
from fire_engine.workspace_sidebar import WorkspaceSidebar, workspace_facts

_claude = claude_code("file_changes")
APPROVAL_FINGERPRINT_METHOD = "agentSession.respondTo:approval"
#: How much of one file's patch travels with its row; the rest is read when the user asks for it (home_tool_detail).
PATCH_HEAD = 16_000
PAGE_S = 300.0  # a page's own button runs a tool of its app
WRITE_TIMEOUT_S = 20.0  # the spike's mutate() timeout
PERSONS_ALONE = "Only the user answers a request or changes what a chat may do. Ask the user to do it in Fire."
#: Error codes that say a paired window can't make this call on this Orca, so nothing was done: the sidecar's own, an
#: Orca without the method, and one that keeps it from paired devices.
NOT_FROM_A_PAIRED_WINDOW = frozenset({"person_writes_unavailable", "method_not_found", "forbidden"})


class OrcaCallError(RuntimeError):
    """Orca answered the call with ``ok: false``."""


class AppAway(OrcaCallError):
    """The chat's app isn't connected, so nothing was asked of it. ``coming``: Fire is connecting it by itself, and nobody
    has to press anything (``Homes.coming``)."""

    def __init__(self, words: str, *, coming: bool) -> None:
        super().__init__(words)
        self.coming = coming


STALE_REQUEST = "That request has changed. Review the current request."


class RequestMoved(OrcaCallError):
    """Orca no longer has the request as Fire saw it: it was answered, withdrawn or asked anew."""

    def __init__(self) -> None:
        super().__init__(STALE_REQUEST)


class OptionRefused(ValueError):
    """A chat setting Fire won't send (``by_orca`` False) or Orca refused (``by_orca`` True)."""

    def __init__(self, message: str, *, by_orca: bool = False) -> None:
        super().__init__(message)
        self.by_orca = by_orca


# ── canonical JSON (byte-for-byte the spike's canon()) ──────────────────────


def _js_number(value: float | int) -> str:
    """JSON.stringify(number): ECMAScript Number::toString for finite values."""
    if isinstance(value, int):
        return str(value)
    if not math.isfinite(value):
        return "null"
    if value == 0:
        return "0"
    sign = "-" if value < 0 else ""
    mantissa, _, exp_part = repr(abs(value)).partition("e")
    int_part, _, frac_part = mantissa.partition(".")
    digits = (int_part + frac_part).lstrip("0")
    exponent = int(exp_part or 0) - len(frac_part)
    stripped = digits.rstrip("0")
    exponent += len(digits) - len(stripped)
    digits = stripped
    k = len(digits)
    n = exponent + k  # value = 0.digits * 10^n
    if k <= n <= 21:
        out = digits + "0" * (n - k)
    elif 0 < n <= 21:
        out = digits[:n] + "." + digits[n:]
    elif -6 < n <= 0:
        out = "0." + "0" * (-n) + digits
    else:
        e = n - 1
        e_text = ("+" if e >= 0 else "-") + str(abs(e))
        out = (digits if k == 1 else digits[0] + "." + digits[1:]) + "e" + e_text
    return sign + out


def _js_string(value: str) -> str:
    return json.dumps(value, ensure_ascii=False)


def canonical_json(value: Any) -> str:
    """Sorted keys, ``None``-valued keys kept as null (JS undefined has no Python twin)."""
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return _js_number(value)
    if isinstance(value, str):
        return _js_string(value)
    if isinstance(value, (list, tuple)):
        return "[" + ",".join(canonical_json(v) for v in value) + "]"
    if isinstance(value, dict):
        # JS compares keys by UTF-16 code units; UTF-16-BE bytes order the same way.
        keys = sorted(value, key=lambda k: str(k).encode("utf-16-be"))
        return "{" + ",".join(f"{_js_string(str(k))}:{canonical_json(value[k])}" for k in keys) + "}"
    raise TypeError(f"canonical_json cannot encode {type(value).__name__}")


def payload_fingerprint(method: str, session_id: str, fields: dict) -> str:
    return hashlib.sha256(
        canonical_json({"method": method, "sessionId": session_id, "fields": fields}).encode("utf-8")
    ).hexdigest()


def client_operation_id() -> str:
    return f"{int(time.time() * 1000):013d}-{uuid.uuid4().hex}"


# ── items ───────────────────────────────────────────────────────────────────


def item_text(item: dict) -> str:
    body = item.get("body") or {}
    return "".join(
        str(block.get("text") or "")
        for block in body.get("blocks") or []
        if isinstance(block, dict) and block.get("type") == "text"
    )


def _tool_summary(raw_input: Any) -> str:
    if isinstance(raw_input, str):
        summary = raw_input
    elif isinstance(raw_input, dict) and isinstance(raw_input.get("command"), str):
        summary = raw_input["command"]
    elif raw_input is None:
        summary = ""
    else:
        summary = json.dumps(raw_input, ensure_ascii=False, default=str)
    return summary[:200]


# Message-type styling: the page classifies rows with Orca's own helpers, so
# each ItemView also carries Orca's item as Orca wrote it (`orca`), minus what must not or need not travel:
# a tool's output (never forwarded; its size is kept), a turn's contextUsage (the options
# call carries it), and anything past these caps. Additive: every field above it is unchanged.
ORCA_INPUT_MAX = 2_000       # a tool's input, as text, for its line and its sentence
ORCA_TEXT_MAX = 40_000       # one text block's text
ORCA_BLOCKS_MAX = 64


def _capped_text(value: Any, limit: int) -> Any:
    return value[:limit] if isinstance(value, str) and len(value) > limit else value


def _command(given: Any) -> str | None:
    """The command of a tool's input, as Orca keeps it (an object, or its JSON)."""
    if isinstance(given, str) and given.lstrip().startswith("{"):
        try:
            given = json.loads(given)
        except ValueError:
            return None
    said = given.get("command") or given.get("cmd") if isinstance(given, dict) else given
    return shlex.join(said) if isinstance(said, list) and all(isinstance(word, str) for word in said) else said if isinstance(said, str) else None


def orca_passthrough(item: dict) -> dict:
    """Orca's own item fields for the page's row classifiers: body (trimmed), turnScope, observedAt, agentId."""
    body = dict(item.get("body") or {})
    kind = body.get("kind")
    if kind == "tool-call":
        output = body.pop("output", None)
        if output is not None:
            text = output if isinstance(output, str) else json.dumps(output, ensure_ascii=False, default=str)
            body["outputChars"] = len(text)
            # Orca keeps an output's beginning: one it cut has lost the summary at its end.
            whole = output.get("head") if isinstance(output, dict) and output.get("truncated") is not True else output
            if isinstance(whole, str) and body.get("state") != "running" and (went := outcome(whole)):
                body["outcome"] = went
            if body.get("state") != "running" and not body.get("incompletePrEvidence"):
                printed = output.get("head") if isinstance(output, dict) else text
                if isinstance(printed, str) and "/pull/" in printed and (made := opened(_command(body.get("input")), printed)):
                    body["pullRequests"] = made
            if (body.get("name") == "WebSearch" and body.get("state") == "completed" and "webSearchResults" not in body
                    and isinstance(whole, str) and (found := found_meta(_claude.pages_said(whole)))):
                body["webSearchResults"] = found[FOUND]
        raw_input = body.get("input")
        if raw_input is not None:
            text = raw_input if isinstance(raw_input, str) else json.dumps(raw_input, ensure_ascii=False, default=str)
            body["input"] = text[:ORCA_TEXT_MAX if is_list_tool(body) else ORCA_INPUT_MAX]  # a cut list is no list
        if isinstance(app := body.pop("mcpApp", None), dict):  # a chart or small page; where Orca keeps it stays here
            kept = zlib.crc32(f"{app.get('snapshotPath')}\n{app.get('documentPath')}".encode())
            body["page"] = {"id": item.get("itemId"), "version": f"{kept:08x}", "server": str(app.get("server") or "")}
    if kind == "turn":
        body.pop("contextUsage", None)
    blocks = body.get("blocks")
    if isinstance(blocks, list):
        body["blocks"] = [
            {**block, "text": _capped_text(block.get("text"), ORCA_TEXT_MAX)} if isinstance(block, dict) and "text" in block else block
            for block in blocks[:ORCA_BLOCKS_MAX]
        ]
    view = {"body": body}
    for key in ("turnScope", "observedAt", "agentId"):
        if item.get(key) is not None:
            view[key] = item.get(key)
    return view


def patch_view(change: dict) -> dict:
    """A changed file's patch as the page gets it: its beginning, and whether there is more to read."""
    patch = change["patch"]
    return {"head": patch[:PATCH_HEAD], "truncated": len(patch) > PATCH_HEAD or change.get("truncated") is True,
            "byteLength": len(patch)}


def made_change(body: dict) -> dict | None:
    """The file a finished edit of Claude Code's changed, as on its own connection: Claude's own patch, which Orca keeps
    beside the call (``editPatch``), else the call's words. A file written without one is a new file: its call says it all."""
    given, patch = body.get("input"), body.get("editPatch")
    if body.get("kind") != "tool-call" or body.get("state") != "completed" or not isinstance(given, dict):
        return None
    if not isinstance(patch, dict) and body.get("name") == "Write":
        return None
    changes = _claude.done_changes(str(body.get("name")), given, {"structuredPatch": patch.get("hunks")} if isinstance(patch, dict) else None)
    return changes[0] if changes else None


def refused(body: dict) -> dict | None:
    """A call of Claude Code's that a rule turned away, as on its own connection: its row holds Claude's sentence, open. Orca
    tells it a second time, as a notice that names the call: that one is ``said``, a kind the page has no row for."""
    frame, output = body.get("providerFrame") or {}, body.get("output")
    if body.get("kind") == "tool-call" and body.get("state") == "failed":
        said = output.get("head") if isinstance(output, dict) and output.get("truncated") is not True else output
        return {**body, "refused": said} if isinstance(said, str) and _claude.BY_RULE.fullmatch(said) else None
    if (frame.get("provider"), frame.get("kind")) == ("claude", "message:system:permission_denied"):
        names_it = '"tool_use_id"' in str((frame.get("payload") or {}).get("head"))
        return {"kind": "said"} if names_it and _claude.BY_RULE.fullmatch(str(body.get("text"))) else None
    return None


def normalize_item(item: dict) -> dict:
    """ItemView. Tool output is never forwarded."""
    body = item.get("body") or {}
    if change := made_change(body):
        body = {"kind": "diff", "path": change["path"], "patch": patch_view(change)}
        item = {**item, "body": body}
    elif told := refused(body):
        body = told
        item = {**item, "body": body}
    kind = str(body.get("kind") or "unknown")
    if kind == "approval":
        body = orca_words(body)
        item = {**item, "body": body}
    scope = item.get("turnScope") or {}
    view: dict[str, Any] = {
        "itemId": item.get("itemId"),
        "revision": item.get("revision"),
        "sequence": item.get("sequence"),
        "kind": kind,
        "turnItemId": scope.get("turnItemId") if scope.get("kind") == "turn" else None,
        "observedAt": item.get("observedAt") if isinstance(item.get("observedAt"), (int, float)) else None,
        "orca": orca_passthrough(item),
    }
    if kind == "message":
        view["role"] = body.get("role")
        view["text"] = item_text(item)
    elif kind == "status":
        view["text"] = str(body.get("text") or item_text(item))
    elif kind == "tool-call":
        view["tool"] = {
            "name": body.get("name"),
            "state": body.get("state"),
            "exitCode": body.get("exitCode"),
            "summary": _tool_summary(body.get("input")),
        }
    elif kind == "approval":
        resolution = body.get("resolution") or {}
        view["approval"] = {
            "title": body.get("title"),
            "detail": body.get("detail"),
            "options": [
                {"id": o.get("id"), "label": o.get("label")}
                for o in body.get("options") or []
                if isinstance(o, dict)
            ],
            "state": resolution.get("state") or "pending",
            "selectedOptionId": resolution.get("selectedOptionId"),
        }
    elif kind == "turn":
        view["turn"] = {"state": body.get("state"), "outcome": body.get("outcome")}
    return view


# ── chats ───────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class ChatInfo:
    session_id: str
    title: str
    agent: str
    worktree: str
    state: str | None
    is_active: bool

    def as_json(self) -> dict:
        return {
            "sessionId": self.session_id,
            "title": self.title,
            "agent": self.agent,
            "worktree": self.worktree,
            "state": self.state,
        }


#: How long Orca's follow-up setting is trusted before it is read again.
QUEUE_SETTING_TTL_S = 30.0

@dataclass(frozen=True)
class SendReceipt:
    ok: bool
    client_operation_id: str
    user_item_id: str
    error: str | None
    #: Orca's queued card ``{messageId, position, state}`` when a ``queue`` send was held behind a running turn.
    queued: dict | None = None
    #: ``error`` is already whole words for the person (Orca's attachment refusals), shown without a prefix.
    worded: bool = False
    #: The chat can't take messages now (a terminal agent that stopped or asks for permission): spoken words go to its
    #: message box with ``error``, never wait to go with the next ones.
    to_message_box: bool = False


def _error_text(frame: dict) -> str:
    error = frame.get("error")
    if isinstance(error, dict):
        return str(error.get("message") or error.get("code") or "Orca refused the call")
    return str(error or "Orca refused the call")


def _frame_result(frame: dict) -> dict:
    """The call's result, or OrcaCallError. Writes answer ``{ok, replayed, fence, value}``."""
    if not frame.get("ok"):
        raise OrcaCallError(_error_text(frame))
    result = frame.get("result") or {}
    if isinstance(result, dict) and result.get("ok") is False:
        raise OrcaCallError(_error_text(result))
    return result


def _answer_result(frame: dict) -> dict:
    """``_frame_result`` for an answer to an approval or a question. A refusal says why in Orca's own words
    (``{ok: false, refusal: {code, message, details}}``)."""
    result = frame.get("result")
    refused = result.get("refusal") if isinstance(result, dict) and result.get("ok") is False else None
    if not isinstance(refused, dict):
        return _frame_result(frame)
    details = refused.get("details") if isinstance(refused.get("details"), dict) else {}
    if refused.get("code") == "agent_session_item_revision_stale" or details.get("reason") in ("promptMoved", "promptGone"):
        raise RequestMoved()
    raise OrcaCallError(_error_text({"error": refused}))


# ── the Orca tree: projects › workspaces › chats (read-only) ─────────
#
# Joins three list calls the way Orca's own sidebar groups them:
#   session.tabs.listAll  one snapshot per workspace, keyed `repoId::path` or
#                         `repoId::path::workspace:<uuid>`, holding the chat tabs
#   worktree.list         the workspaces: `id` equals the snapshot key exactly
#   repo.list             names, and paths for snapshots whose repo Orca no longer lists
# A chat's last activity is `chatStatus.mainAgent.stateStartedAt` (when it entered
# its current state); `updatedAt` moves without activity, so it is only a fallback.

TREE_STATES = ("working", "blocked", "waiting", "done", "idle")


#: The e2e harness's worktree (apps/fire/tests/e2e/e2e_chats.py): <repo>/.claude/worktrees/fire-e2e, which Orca
#: counts as agent scratch and hides. Its test chats stay out of every door's tree unless the door allows them.
E2E_WORKTREE = "fire-e2e"


def is_e2e_workspace(path: str) -> bool:
    """The harness's worktree: any repo's .claude/worktrees/fire-e2e, or the folder FIRE_E2E_WORKSPACE names."""
    parts = path.rstrip("/").split("/")
    named = os.environ.get("FIRE_E2E_WORKSPACE", "").rstrip("/")
    return parts[-3:] == [".claude", "worktrees", E2E_WORKTREE] or bool(named and path.rstrip("/") == named)


def _snapshot_path(key: str) -> str:
    parts = key.split("::")
    return parts[1] if len(parts) > 1 else key


def open_chat_ids(snapshots: list[dict]) -> Iterator[str]:
    """The ids the tree lists, including running terminal agents, for Hide and its cleanup."""
    for snapshot in snapshots:
        for tab in snapshot.get("tabs") or []:
            if tab.get("type") == "agent-session" and tab.get("sessionId"):
                yield str(tab["sessionId"])
            elif terminal_agents.is_agent_tab(tab):
                yield terminal_agents.chat_id(tab["terminal"])


def _chat_view(tab: dict, allowed: set[str] | None, live_status: dict | None = None) -> dict:
    status = tab.get("chatStatus") or {}
    main = status.get("mainAgent") or {}
    session_id = str(tab.get("sessionId") or "")
    state = status.get("state")
    view = {
        "sessionId": session_id,
        "title": str(tab.get("title") or session_id),
        "agent": tab_agent(tab),
        "state": state if state in TREE_STATES else "idle",
        "background": status.get("workingMode") == "monitoring",
        "outcome": main.get("outcome"),
        "lastActiveAt": main.get("stateStartedAt") or status.get("updatedAt"),
        "selectable": allowed is None or session_id in allowed,
    }
    if live_status:
        live_state = live_status.get("status")
        outcome = live_status.get("turnOutcome")
        if live_state == "working":
            view["state"] = "working"
            view["background"] = state == "working" and view["background"]
        elif live_state == "attention":
            view["state"] = "waiting" if state == "waiting" else "blocked"
        elif outcome:
            view.update(state="done", outcome=outcome)
        elif live_state == "idle" and view["state"] in ("working", "blocked", "waiting"):
            view["state"] = "idle"
        if view["state"] != "working":
            view["background"] = False
        if isinstance(live_status.get("statusStartedAt"), (int, float)):
            view["lastActiveAt"] = live_status["statusStartedAt"]
    return view


def _newest(chats: list[dict]) -> int:
    return max((c.get("lastActiveAt") or 0 for c in chats), default=0)


def _subtree_newest(workspace: dict) -> int:
    """A workspace's newest activity, its nested workspaces (and its hidden chats) included."""
    own = workspace["chats"] + workspace.get("hidden", [])
    return max([_newest(own)] + [_subtree_newest(c) for c in workspace["children"]])


def _sort_subtree(workspace: dict) -> None:
    workspace["chats"].sort(key=lambda c: -(c.get("lastActiveAt") or 0))
    if "hidden" in workspace:
        workspace["hidden"].sort(key=lambda c: -(c.get("lastActiveAt") or 0))
    for child in workspace["children"]:
        _sort_subtree(child)
    workspace["children"].sort(key=lambda w: -_subtree_newest(w))


def build_tree(
    snapshots: list[dict],
    worktrees: list[dict],
    repos: list[dict],
    *,
    allowed: set[str] | None = None,
    selected: str | None = None,
    captured_at: int | None = None,
    closed: dict[str, list[dict]] | None = None,
    hidden: set[str] | None = None,
    hidden_chats: set[str] | None = None,
    attention: dict[str, dict] | None = None,
    statuses: dict[str, dict] | None = None,
    sidebar: bool = False,
    host_projects: list[dict] | None = None,
    live_tabs: bool = False,
    rail_managed: set[str] | None = None,
    include_location: bool = False,
    machine: str | None = None,
) -> dict:
    """The panel's tree, nested as Orca nests it; newest activity first.

    Both optional: ``closed`` maps a workspace to its closed chats (the panel's quiet
    "closed" fold; a registered workspace that holds only closed chats is listed too), and ``hidden``
    names workspaces Orca's sidebar does not show, whose chats are marked ``hiddenInOrca`` (as are the
    chats of workspaces Orca no longer lists at all).

    ``hidden_chats`` (optional) names open chats the door hides (fire_engine/hidden_chats.py). They leave the
    workspace's ``chats`` for its ``hidden`` fold, rows as they are (live status included); a workspace whose chats are
    all hidden is still listed. The key is there only when the workspace has hidden chats.

    A workspace whose worktree names a `parentWorktreeId` sits under that workspace,
    recursively, inside the parent's project, even when it belongs to another
    project (Orca puts a project's workspace inside another project's folder that
    way). A project whose workspaces all moved under another project is not listed.
    Workspaces with no chats anywhere below them are left out; a parent with none of
    its own but with chats further down stays as their container.
    """
    by_id = {str(w.get("id")): w for w in worktrees}
    repo_by_id = {str(r.get("id")): r for r in repos}
    project_of_repo = {str(w.get("repoId")): str(w.get("projectId")) for w in worktrees if w.get("projectId")}
    project_rows = {p["id"]: p for p in host_projects or []}
    snapshot_by_id = {s.get("worktree"): s for s in snapshots} if sidebar else {}
    nodes: dict[str, dict] = {}
    placement: dict[str, tuple[str, str]] = {}  # workspace id -> (project id, repo id)
    seen: set[str] = set()

    def registered(key: str) -> dict:
        worktree = by_id[key]
        repo_id = str(worktree.get("repoId") or "")
        repo = repo_by_id.get(repo_id) or {}
        placement[key] = (str(worktree.get("projectId") or f"repo:{repo_id}"), repo_id)
        location = where_view("", key, [worktree], [repo], machine) if include_location else None
        if location is not None:
            location.pop("sessionId")
        return {
            "id": key,
            "name": str(worktree.get("displayName") or _snapshot_path(key).rsplit("/", 1)[-1]),
            "status": worktree.get("workspaceStatus"),
            "lastActivityAt": worktree.get("lastActivityAt"),
            "unread": bool(worktree.get("isUnread")),
            "pinned": bool(worktree.get("isPinned")),
            "unregistered": False,
            "chats": [],
            "closed": [],
            "children": [],
            **({"location": location} if location is not None else {}),
            **(workspace_facts(worktree, repo, snapshot_by_id.get(key)) if sidebar else {}),
            **({"railSsh": ssh_port_scope(worktree, repo_by_id.get(repo_id) or {}, rail_managed)}
               if rail_managed is not None else {}),
        }

    def unregistered(key: str) -> dict:
        # A repo Orca no longer lists: place it under the repo whose folder holds it.
        path = _snapshot_path(key)
        holders = [r for r in repos if r.get("path") and (path == r["path"] or path.startswith(str(r["path"]).rstrip("/") + "/"))]
        holder = max(holders, key=lambda r: len(str(r["path"])), default=None)
        repo_id = str(holder.get("id")) if holder else ""
        placement[key] = (project_of_repo.get(repo_id, f"repo:{repo_id}") if holder else "other", repo_id)
        return {
            "id": key,
            "name": path.rstrip("/").rsplit("/", 1)[-1] or key,
            "status": None,
            "lastActivityAt": None,
            "unread": False,
            "pinned": False,
            "unregistered": True,
            "chats": [],
            "closed": [],
            "children": [],
        }

    # 1. Every workspace that holds chats.
    for snapshot in snapshots:
        chats, hidden_here = [], []
        e2e = is_e2e_workspace(_snapshot_path(str(snapshot.get("worktree") or "")))
        for tab in snapshot.get("tabs") or []:
            if terminal_agents.is_agent_tab(tab):
                # An agent Orca started in a terminal ("Open agents as: Terminal"): a chat whose views are its terminal
                # and its own transcript (terminal_agents.py).
                view = terminal_agents.chat_view(tab, allowed)
            elif tab.get("type") == "agent-session":
                view = _chat_view(tab, allowed, (statuses or {}).get(str(tab.get("sessionId") or "")))
                if live_tabs and view["selectable"] and isinstance(tab.get("id"), str):
                    from fire_engine.live_chat_controls import tab_facts

                    view["tab"] = tab_facts(tab)
                if attention is not None and (mark := attention.get(view["sessionId"])) is not None:
                    view["attention"] = mark
            else:
                continue
            if e2e and not (allowed and view["sessionId"] in allowed):
                continue  # the e2e harness's chats: only a test engine that allows them lists them
            if e2e and view["lastActiveAt"] is None:  # just launched (no status yet): now, so its workspace opens
                view["lastActiveAt"] = captured_at if captured_at is not None else int(time.time() * 1000)
            if view["sessionId"] and view["sessionId"] not in seen:
                seen.add(view["sessionId"])
                (hidden_here if view["sessionId"] in (hidden_chats or ()) else chats).append(view)
        if not chats and not hidden_here:
            continue
        key = str(snapshot.get("worktree") or "")
        node = nodes.get(key) or (registered(key) if key in by_id else unregistered(key))
        node["chats"].extend(chats)
        if hidden_here:
            node.setdefault("hidden", []).extend(hidden_here)
        nodes[key] = node

    # 1b. Closed chats: under their workspace, which is listed if Orca still knows it.
    for key, closed_chats in (closed or {}).items():
        if is_e2e_workspace(_snapshot_path(key)):
            closed_chats = [c for c in closed_chats if allowed and c.get("sessionId") in allowed]
        if not closed_chats or (key not in nodes and key not in by_id):
            continue
        node = nodes.get(key) or registered(key)
        node["closed"] = list(closed_chats)
        nodes[key] = node
    if sidebar:
        for key, row in by_id.items():
            # A workspace Orca hides is listed too, marked hiddenInOrca below; the page's worktree sources decide.
            if key not in nodes and not row.get("isArchived") and not is_e2e_workspace(_snapshot_path(key)):
                nodes[key] = registered(key)

    for key, node in nodes.items():
        if node["unregistered"] or key in (hidden or ()):
            node["hiddenInOrca"] = True
            for chat in node["chats"] + node.get("hidden", []):
                chat["hiddenInOrca"] = True

    def parent_of(key: str) -> str | None:
        worktree = by_id.get(key)
        parent = str(worktree.get("parentWorktreeId") or "") if worktree else ""
        return parent if parent and parent in by_id else None

    # 2. Their ancestors, so every chain stays whole (a parent may hold no chats itself).
    for key in list(nodes):
        chain = {key}
        parent = parent_of(key)
        while parent and parent not in chain:
            chain.add(parent)
            if parent not in nodes:
                nodes[parent] = registered(parent)
            parent = parent_of(parent)

    def nests_under(key: str) -> str | None:
        """The parent to nest under, unless following parents leads back here (a cycle)."""
        parent = parent_of(key)
        walked = {key}
        step = parent
        while step:
            if step == key:
                return None
            if step in walked:
                break
            walked.add(step)
            step = parent_of(step)
        return parent

    # 3. Children under their parents; the rest are the top level of their own project.
    projects: dict[str, dict] = {}
    for key, node in nodes.items():
        parent = nests_under(key)
        if parent:
            nodes[parent]["children"].append(node)
            continue
        project_id, repo_id = placement[key]
        repo = repo_by_id.get(repo_id) or {}
        host_project = project_rows.get(project_id) or {}
        projects.setdefault(project_id, {
            "id": project_id,
            "name": str(repo.get("displayName") or host_project.get("displayName") or
                        ("Other" if project_id == "other" else "Project" if sidebar else project_id)),
            "workspaces": [],
            **({"repo": repo_id, "group": repo.get("projectGroupId")} if sidebar else {}),
        })["workspaces"].append(node)

    ordered = list(projects.values())
    for project in ordered:
        for workspace in project["workspaces"]:
            _sort_subtree(workspace)
        project["workspaces"].sort(key=lambda w: -_subtree_newest(w))
        project["lastActiveAt"] = max((_subtree_newest(w) for w in project["workspaces"]), default=0)
    ordered.sort(key=lambda p: -p["lastActiveAt"])
    return {
        "capturedAt": captured_at if captured_at is not None else int(time.time() * 1000),
        "selected": selected,
        "projects": ordered,
    }


def _context_categories(used: dict) -> list[dict]:
    """The provider's own /context breakdown (a report only), as Orca's context card lists it:
    name and tokens, and `deferred` for what is listed but loaded on demand. Malformed rows are left out."""
    rows = []
    for row in used.get("categories") or []:
        if not isinstance(row, dict):
            continue
        name, tokens = row.get("name"), row.get("tokens")
        if not isinstance(name, str) or not name.strip() or isinstance(tokens, bool) or not isinstance(tokens, (int, float)):
            continue
        rows.append({"name": name[:120], "tokens": int(tokens), **({"deferred": True} if row.get("deferred") is True else {})})
    return rows[:64]


def _context_view(usage: dict) -> dict | None:
    """Orca's contextUsage.current as the context wheel's numbers and its card's breakdown (
    `estimated` and `categories`, as Orca's StructuredAgentContextUsage carries them)."""
    used = usage.get("used") or {}
    window = (usage.get("window") or {}).get("tokens")
    if used.get("kind") == "report":
        used_tokens = used.get("usedTokens")
        window = used.get("windowTokens") or window
    else:
        counts = used.get("usage") or {}
        parts = [counts.get(k) for k in ("inputTokens", "cacheReadInputTokens", "cacheCreationInputTokens")]
        used_tokens = sum(p for p in parts if isinstance(p, (int, float))) if any(isinstance(p, (int, float)) for p in parts) else None
    if not isinstance(used_tokens, (int, float)) or not isinstance(window, (int, float)) or window <= 0:
        return None
    percentage = used.get("percentage")
    return {
        "kind": used.get("kind"),
        "usedTokens": int(used_tokens),
        "windowTokens": int(window),
        "percentage": percentage if isinstance(percentage, (int, float)) else round(100 * used_tokens / window),
        "estimated": used.get("kind") != "report",
        "categories": _context_categories(used) if used.get("kind") == "report" else [],
    }


# ── per-chat settings: Orca's agentSession.setOption ──────
#
# Ported from stablyai/orca @ ccd4592 (MIT License, Copyright (c) 2026 Lovecast Inc.; see
# THIRD-PARTY-NOTICES.md at the repo root):
#   the permission modes each agent's chats offer:
#     src/shared/agent-launch/permissions/agent-chat-permission-support.ts
#   the plan/build interaction modes:
#     src/shared/agent-session/options/agent-session-interaction-mode.ts
#   which hosts take `interactionMode` (Claude, Codex):
#     src/main/claude/structured/launch/claude-structured-options.ts:62,
#     src/main/codex/structured/turns/codex-turn-option-keys.ts:2
# The write is agentSession.setOption {envelope, key, value}: the same envelope as send
# (handler src/main/runtime/rpc/methods/structured-sessions/conversation/
# structured-agent-session-prompt-response.ts:37). Orca validates model and effort itself.

PERMISSION_MODES_BY_AGENT: dict[str, tuple[str, ...]] = {
    "claude": ("ask", "accept-edits", "auto", "full-access"),
    "codex": ("ask", "auto", "full-access"),
    "grok": ("ask", "full-access"),
    "opencode": ("ask", "full-access"),
    "opencode2": ("ask", "full-access"),
    "omp": ("ask", "full-access"),
    "antigravity": ("ask", "accept-edits", "full-access"),
}
INTERACTION_MODES = ("default", "plan")
PLAN_AGENTS = frozenset({"claude", "codex"})
# Claude's speed: `fastMode` 'true' / 'false' (claude-structured-options.ts:62), offered only where the
# chat's current model says supportsFastMode, as Orca's speed row is.
FAST_MODE_AGENTS = frozenset({"claude"})
SETTABLE_KEYS = ("permissionMode", "model", "effort", "interactionMode", "fastMode")
MAX_OPTION_VALUE = 512  # MAX_OPTION_LABEL in Orca's SetOptionParams


def tab_agent(record: dict | None) -> str:
    """A chat's agent as Orca records it (its tab's or its status record's ``agent``), or '' when Orca names none.

    Never read from the chat's id: Orca's ids were once ``claude_…`` / ``codex_…``, and are now plain UUIDs."""
    agent = (record or {}).get("agent")
    return agent if isinstance(agent, str) else ""


def option_refusal(agent: str, key: str, value: str) -> str | None:
    """Why Fire won't send this setting, or None. Mirrors what Orca accepts."""
    if key not in SETTABLE_KEYS and not (key == "serviceTier" and orca_live.hub() is not None):
        return f"{key!r} is not a chat setting Fire changes."
    if not isinstance(value, str) or not value.strip() or len(value) > MAX_OPTION_VALUE:
        return f"{key} needs a value."
    if not agent and key in ("permissionMode", "fastMode", "interactionMode"):
        return "Orca names no agent for this chat."
    if key == "permissionMode":
        modes = PERMISSION_MODES_BY_AGENT.get(agent)
        if not modes:
            return f"{agent} chats have no permission modes."
        if value not in modes:
            return f"{value!r} is not a permission mode for {agent} chats ({', '.join(modes)})."
    if key == "fastMode":
        if agent not in FAST_MODE_AGENTS and not (agent == "codex" and orca_live.hub() is not None):
            return f"{agent} chats have no fast mode."
        if value not in ("true", "false"):
            return "fastMode is 'true' or 'false'."
    if key == "interactionMode":
        if agent not in PLAN_AGENTS:
            return f"{agent} chats have no plan mode."
        if value not in INTERACTION_MODES:
            return f"{value!r} is not an interaction mode (default, plan)."
    return None


def choice_refusal(key: str, value: str, options: dict) -> str | None:
    """A model must be one the chat lists; an effort, one the chat's current model offers."""
    models = options.get("models") or []
    if key == "model" and value not in {m.get("id") for m in models}:
        return f"{value!r} is not one of this chat's models."
    if key == "fastMode" and value == "true":
        current = next((m for m in models if m.get("id") == options.get("model")), None)
        if not (current or {}).get("supportsFastMode"):
            return "This chat's model has no fast mode."
    if key == "serviceTier":
        choices = next((row["choices"] for row in options.get("settings", []) if row["key"] == key), [])
        if value not in {choice["value"] for choice in choices}:
            return f"{value!r} is not a speed for this chat's model."
    if key == "effort":
        current = next((m for m in models if m.get("id") == options.get("model")), None)
        efforts = (current or {}).get("efforts") or []
        if value not in efforts:
            return f"{value!r} is not an effort for this chat's model" + (f" ({', '.join(efforts)})." if efforts else ".")
    return None


# Orca lists a Claude alias (`opus`) next to the model it resolves to (`claude-opus-5-5`, `resolvedModel`). Its
# picker hides such an alias row when the resolved model has its own row of the same family, unless it is the
# default (stablyai/orca, structured-agent-session launch: the claude model visibility rule, and AgentsPane's filter).
_ALIAS_ID = re.compile(r"^([a-z]+)(\[1m\])?$")
_CLAUDE_ID = re.compile(r"^claude-([a-z]+)-\d[\d-]*(\[1m\])?$")


def _family(pattern: re.Pattern, model_id: str) -> str | None:
    found = pattern.match(model_id)
    return f"{found[1]}{found[2] or ''}" if found else None


def one_row_per_model(models: list[dict], current: str | None, agent: str) -> list[dict]:
    """The chat's models with each model once, as Orca's picker shows them: a Claude alias whose resolved model is
    listed is dropped. When the chat's current model is such an alias, its row takes the resolved model's place
    and name (the app's naming), so the one row of that model is the checked one."""
    if agent != "claude":
        return models
    listed = {m.get("id") for m in models if m.get("id") and m.get("resolvedModel") == m.get("id")}
    hidden: dict[str, str] = {}  # alias id -> the id it resolves to
    for model in models:
        model_id, resolved = model.get("id"), model.get("resolvedModel")
        if (isinstance(model_id, str) and isinstance(resolved, str) and resolved != model_id and resolved in listed
                and not model.get("isDefault") and _family(_ALIAS_ID, model_id)
                and _family(_ALIAS_ID, model_id) == _family(_CLAUDE_ID, resolved)):
            hidden[model_id] = resolved
    if not hidden:
        return models
    stands_in = hidden.get(current or "")
    alias = next((m for m in models if m.get("id") == current), None) if stands_in else None
    rows = []
    for model in models:
        if model.get("id") in hidden:
            continue
        if alias is not None and model.get("id") == stands_in:
            rows.append({**model, **alias, "label": model.get("label") or alias.get("label"),
                         "description": model.get("description") or alias.get("description"),
                         "isDefault": model.get("isDefault")})
            continue
        rows.append(model)
    return rows


def running(current: dict, agent: str = "") -> dict:
    """A chat's options as it really runs: the model its app fell back to stands for the one chosen, and Pi's own effort
    for the one asked of it, as Orca's own pickers show them."""
    shown = {"model": current.get("fallbackModel"), "effort": current.get("reportedEffort") if agent == "pi" else None}
    return {**current, **{key: value for key, value in shown.items() if value}}


def options_view(session_id: str, result: dict, agent: str = "") -> dict:
    """agentSession.options, trimmed to what the composer's model and settings pickers show. ``agent`` is the
    chat's agent as Orca records it (``OrcaChat.chat_agent``); '' when Orca names none."""
    current = running(result.get("current") or {}, agent)
    live = orca_live.hub() is not None
    settings = []
    models = []
    for model in one_row_per_model(list(result.get("models") or []), current.get("model"), agent):
        efforts = [e for e in model.get("efforts") or [] if e.get("value")]
        fast = bool(model.get("supportsFastMode"))
        if live:
            known = {e["value"] for e in efforts}
            efforts.extend(e for e in model.get("chatEfforts") or [] if e.get("value") and e["value"] not in known)
            tiers = [t for t in model.get("serviceTiers") or [] if t.get("value") and t["value"] != "default"]
            fast = fast and not tiers and (result.get("fastModeSupport") or {}).get("supported") is not False
            if tiers and model.get("id") == current.get("model"):
                settings.append({"key": "serviceTier", "title": "Speed", "value": current.get("serviceTier") or "default",
                                 "choices": [{"value": "default", "label": "Standard"},
                                             *({"value": t["value"], "label": t.get("label") or t["value"]} for t in tiers)],
                                 "editable": True})
        models.append({
            "id": model.get("id"),
            "label": model.get("label"),
            "isDefault": bool(model.get("isDefault")),
            "efforts": [e.get("value") for e in efforts],
            "effortOptions": [{"value": e.get("value"), "label": e.get("label") or e.get("value")} for e in efforts],
            "defaultEffort": model.get("defaultEffort"),
            # Orca's model list shows the host's one-line description; its speed row needs this flag.
            "description": model.get("description"),
            "supportsFastMode": fast,
        })
    usage = (result.get("contextUsage") or {}).get("current") or {}
    return {
        "sessionId": session_id,
        "agent": agent,
        "model": current.get("model"),
        "effort": current.get("effort"),
        "fastMode": current.get("fastMode"),
        "permissionMode": current.get("permissionMode"),
        "reportedPermissionMode": current.get("reportedPermissionMode"),
        "permissionModes": list(PERMISSION_MODES_BY_AGENT.get(agent, ())),
        "interactionMode": current.get("interactionMode"),
        "planSupported": current.get("interactionMode") in INTERACTION_MODES if live else agent in PLAN_AGENTS,
        "models": models,
        **({"modelChoices": True} if result.get("modelChoices") else {}),
        **({"settings": settings, "serviceTier": current.get("serviceTier")} if live else {}),
        "context": _context_view(usage) if usage else None,
        # Orca 1.4.309: the host's whole answer ({current, contextFloor}) as Orca sent it, for the composer's run of
        # Orca's own selector (packages/orca-chat/src/context-usage.ts).
        "contextUsage": result.get("contextUsage") if isinstance(result.get("contextUsage"), dict) else None,
        # False when the agent takes no image input, so images go as @path text, as
        # Orca's composer sends them; missing (an older Orca) counts as Orca's own default, true.
        "acceptsImages": result.get("acceptsImages") is not False,
    }


# ── where a chat works: Orca's composer footer ─────────────
#
# Ported from stablyai/orca @ ccd4592 (MIT License, Copyright (c) 2026 Lovecast Inc.):
#   the footer's fields and its checkout kind:
#     src/renderer/src/components/native-chat/composer/controls/native-chat-composer-workspace.ts
#   the branch text:
#     src/shared/worktree/git-identity-display.ts
# Orca reads its own store; here the same fields come from session.tabs.listAll (the chat's
# workspace key), worktree.list, repo.list, and settings.get / status.get (the machine name).


def where_view(session_id: str, worktree_key: str | None, worktrees: list[dict], repos: list[dict],
               machine: str | None) -> dict:
    """One chat's machine, checkout, checkout kind, path, branch and short head."""
    row = next((w for w in worktrees if str(w.get("id")) == worktree_key), None) if worktree_key else None
    repo = next((r for r in repos if str(r.get("id")) == str((row or {}).get("repoId"))), None) if row else None
    path = (row or {}).get("path") or (_snapshot_path(worktree_key) if worktree_key else None)
    kind = None
    if row is not None:
        folder = (repo or {}).get("kind") == "folder" or str(row.get("id") or "").startswith("folder:")
        kind = "folder" if folder else "main" if row.get("isMainWorktree") else "worktree"
    branch = str((row or {}).get("branch") or "")
    if branch.startswith("refs/heads/"):
        branch = branch[len("refs/heads/"):]
    head = str((row or {}).get("head") or "").strip()[:7]
    checkout = (row or {}).get("displayName") or (path.rstrip("/").rsplit("/", 1)[-1] if path else None)
    return {
        "sessionId": session_id,
        "machine": machine or None,
        "worktreeId": worktree_key,
        "checkout": checkout,
        "kind": kind,
        "path": path,
        "branch": branch.strip() or None,
        "head": head or None,
    }


class OrcaChat:
    TREE_CACHE_S = 30.0  # worktree.list and repo.list change rarely
    SIDEBAR_CACHE_S = 120.0
    BOTS_CACHE_S = 30.0  # botsChanged re-reads sooner (orca_live bots_revision)
    DETECTED_WAIT_S = 0.5
    MACHINE_CACHE_S = 300.0  # the machine's name changes almost never
    CATALOG_CACHE_S = 300.0
    CATALOG_READY_RETRY_S = 0.5
    CATALOG_LIMIT = 64

    def __init__(self, rpc: OrcaRpc | None = None) -> None:
        self.rpc = rpc or OrcaRpc()
        self._visual_reads = asyncio.Semaphore(2)  # Bound multi-megabyte replies across all mounted visuals.
        self._tree_cache: tuple[float, list[dict], list[dict]] | None = None
        self._workspace_revision: tuple[str | None, int] | None = None
        self._sidebar_cache: tuple[float, dict, list[dict], list[dict], set[str]] | None = None
        self._organizer_cache: tuple[float, tuple | None, dict] | None = None
        self._detected: dict[str, dict] = {}  # project -> its discovered worktrees, as last answered
        self._detected_ask: asyncio.Task | None = None
        self._detected_stale = False
        self._bots_cache: tuple[float, tuple | None, dict] | None = None
        self._bot_trees_cache: tuple[float, tuple | None, dict[str, dict]] | None = None
        self._bot_items_cache: tuple[float, tuple | None, dict[str, dict | None]] | None = None
        self._open_tab_ids: set[str] = set()
        self._machine_cache: tuple[float, str | None] | None = None
        self._queue_setting_cache: tuple[float, bool] | None = None
        self._agents: dict[str, str] = {}  # sessionId -> agent, as Orca last recorded it (a switch moves it: chat_agent)
        self._picks: dict[str, dict] = {}  # sessionId -> the agent picked for its next message (agent_pick.py)
        # status.get's capabilities and host system, per Orca runtime
        self._capabilities: tuple[float, object, frozenset[str], str | None] | None = None
        self._catalogs: dict[tuple[str, str | None], tuple[float, dict]] = {}
        self._catalog_reads: dict[tuple[str, str | None], asyncio.Task] = {}

    async def _result(self, method: str, params: dict, *, timeout_s: float = 8.0) -> dict:
        frame = await self.rpc.call(method, params, timeout_s=timeout_s)
        return _frame_result(frame)

    async def _tab_snapshots(self) -> list[dict]:
        live = orca_live.hub()
        if live is not None and live.state.tabs_ready:
            return live.state.tab_snapshots()
        return (await self._result("session.tabs.listAll", {})).get("snapshots") or []

    def invalidate_sidebar(self) -> None:
        self._sidebar_cache = None
        self._organizer_cache = None

    async def _sidebar(self) -> tuple[dict, list[dict], list[dict], set[str]]:
        cached = self._sidebar_cache
        if cached is None or time.monotonic() - cached[0] >= self.SIDEBAR_CACHE_S:
            sidebar, projects, folders = await WorkspaceSidebar(self._result).view()
            rail_settings, rail_managed = await asyncio.to_thread(orca_rail_profile, getattr(self.rpc, "runtime_json", None))
            sidebar["railSettings"] = rail_settings
            cached = self._sidebar_cache = (time.monotonic(), sidebar, projects, folders, rail_managed)
        return cached[1:]

    async def list_tree(self, *, allowed: set[str] | None = None, selected: str | None = None,
                        lifecycle=None, hidden_chats=None, door: str | None = "fire", include_sidebar: bool = False,
                        include_location: bool = False, later: Callable[[], None] | None = None) -> dict:
        """Three read-only list calls, joined (worktree and repo lists cached for 30 s). With a
        ``ChatLifecycle``: each workspace's closed chats and Orca's hidden workspaces too. With the
        engine's ``HiddenChats``: ``door``'s hidden chats in their own fold, and chats Orca closed on its
        own side dropped from the set. With ``later`` the closed chats and the hidden workspaces are the ones already
        read, and it is called when newer ones have come (``ChatLifecycle.closed_so_far``, ``hidden_so_far``)."""
        live = orca_live.hub()
        snapshots = await self._tab_snapshots()
        revision = (live.state.runtime_id, live.state.workspace_revision) if live is not None else None
        if revision != self._workspace_revision:
            self._tree_cache = None
            self.invalidate_sidebar()
            if lifecycle is not None:
                lifecycle.forget_visibility()
            self._workspace_revision = revision
        worktrees, repos = await self._lists()
        open_ids = set(open_chat_ids(snapshots))
        chosen = None
        if hidden_chats is not None:
            hidden_chats.prune(open_ids)
            if door is not None:
                chosen = hidden_chats.hidden_in(door)
        closed = hidden = None
        if lifecycle is not None:
            if self._open_tab_ids - open_ids:
                lifecycle.forget_vault()
            self._open_tab_ids = open_ids
            try:
                if later is not None:
                    closed = lifecycle.closed_so_far(self.rpc, open_ids, allowed, later)
                    hidden = lifecycle.hidden_so_far(self.rpc, worktrees, repos, later)
                else:
                    closed = await lifecycle.closed_by_workspace(self.rpc, open_ids, allowed)
                    hidden = await lifecycle.hidden_workspaces(self.rpc, worktrees, repos)
                known = {str(row.get("id")) for row in worktrees}
                worktrees = [*worktrees, *(row for row in lifecycle.hidden_worktrees() if str(row.get("id")) not in known)]
            except (OrcaUnavailable, OrcaCallError):
                closed = hidden = None  # the open chats still show
        sidebar = None
        rail_managed = None
        projects = []
        if live is not None and include_sidebar and allowed is None:
            try:
                sidebar, projects, folders, rail_managed = await self._sidebar()
                known = {row["id"] for row in worktrees}
                worktrees = [*worktrees, *(row for row in folders if row["id"] not in known)]
                if orca_hidden := {row["id"] for row in folders if row.get("hiddenInOrca") is True}:
                    hidden = {*(hidden or ()), *orca_hidden}
            except (OrcaUnavailable, OrcaCallError):
                pass  # a host that cannot supply sidebar facts keeps the existing chat tree
        machine = None
        if include_location:
            try:
                machine = await self._machine()
            except (OrcaUnavailable, OrcaCallError):
                pass
        tree = build_tree(snapshots, worktrees, repos, allowed=allowed, selected=selected, closed=closed, hidden=hidden,
                          hidden_chats=chosen, attention=live.state.attention if live is not None else None,
                          statuses=live.state.status if live is not None else None,
                          sidebar=sidebar is not None, host_projects=projects, live_tabs=live is not None,
                          rail_managed=rail_managed, include_location=include_location, machine=machine)
        if sidebar is not None:
            tree["sidebar"] = sidebar
        try:
            listing = await self._bots()
            place_bots(tree, listing, statuses=live.state.status if live is not None else None,
                       chat_trees=await self._bot_chat_trees(listing))
        except (OrcaUnavailable, OrcaCallError):
            pass  # an Orca without Bots (before 1.4.301), or one that cannot list them now: the tree as it is
        return tree

    async def organizer_reads(self) -> dict:
        """The reads Fire's organizer takes (packages/orca-sidebar/src/organize.ts, OrcaReads), and each workspace's chats
        in Orca's tab listing (``chatOrder``). The same eleven read methods as packages/orca-sidebar/tools/read_orca.py;
        nothing here writes. worktree.list and repo.list come from the tree's own cache; the rest are kept as long, and
        dropped with the sidebar's (a workspace change, a new Orca, a workspace write)."""
        live = orca_live.hub()
        revision = (live.state.runtime_id, live.state.workspace_revision) if live is not None else None
        worktrees, repos = await self._lists()
        snapshots = await self._tab_snapshots()
        cached = self._organizer_cache
        if cached is None or cached[1] != revision or time.monotonic() - cached[0] > self.TREE_CACHE_S:
            names = ("status.get", "project.list", "projectHostSetup.list", "projectGroup.list", "folderWorkspace.list",
                     "worktree.lineageList", "ui.get", "settings.get")
            answers = dict(zip(names, await asyncio.gather(*(self._result(name, {}) for name in names))))
            self._detected_stale = True
            settings = dict(answers["settings.get"].get("settings") or {})
            settings.pop("agentDefaultEnv", None)  # the saved environment values never leave the engine (redact_result)
            reads = {
                # status.get also names the machine: only the version is kept.
                "status": {"appVersion": answers["status.get"].get("appVersion")},
                "projects": answers["project.list"].get("projects") or [],
                "projectHostSetups": answers["projectHostSetup.list"].get("setups") or [],
                "projectGroups": answers["projectGroup.list"].get("groups") or [],
                "folderWorkspaces": answers["folderWorkspace.list"].get("folderWorkspaces") or [],
                "lineage": answers["worktree.lineageList"].get("lineage") or {},
                "ui": answers["ui.get"].get("ui") or {},
                "settings": settings,
            }
            cached = self._organizer_cache = (time.monotonic(), revision, reads)
        detected = await self._detected_so_far([str(repo.get("id") or "") for repo in repos])
        chat_order: dict[str, list[str]] = {}
        pane_chats: dict[str, str] = {}
        pane_terminals: dict[str, str] = {}
        agent_status: dict[str, dict] = {}
        tabs: list[dict] = []
        for snapshot in snapshots:
            ids = []
            for tab in snapshot.get("tabs") or []:
                dated = self._agent_session_dates(tab)
                if dated:
                    agent_status[dated[0]] = dated[1]
                # Every terminal pane's live handle by its pane key: an agent row Fire lists no chat for opens its
                # terminal, as Orca's row opens its tab (use-worktree-agent-activation.ts).
                if tab.get("type") == "terminal" and tab.get("parentTabId") and tab.get("leafId") \
                        and isinstance(tab.get("terminal"), str) and tab["terminal"]:
                    pane_terminals[f"{tab['parentTabId']}:{tab['leafId']}"] = tab["terminal"]
                if terminal_agents.is_agent_tab(tab):
                    ids.append(terminal_agents.chat_view(tab, None)["sessionId"])
                    # Orca's pane key for a terminal agent is <tab>:<leaf> (stable-pane-id.ts makePaneKey).
                    if tab.get("parentTabId") and tab.get("leafId"):
                        pane_chats[f"{tab['parentTabId']}:{tab['leafId']}"] = ids[-1]
                elif tab.get("type") == "agent-session" and tab.get("sessionId"):
                    ids.append(str(tab["sessionId"]))
            if ids:
                chat_order[str(snapshot.get("worktree") or "")] = ids
            # The window's sleeping inputs read each tab's kind and session only (visible-worktree-activity-inputs.ts).
            tabs.append({"worktree": str(snapshot.get("worktree") or ""), "tabs": [
                {key: tab[key] for key in ("id", "type", "sessionId") if isinstance(tab.get(key), str)}
                for tab in snapshot.get("tabs") or []]})
        # Each chat's model from Orca's status stream (orca_live LiveState.models): the entry.model a chat's row shows.
        models = dict(live.state.models) if live is not None else {}
        window = {"ps": {"worktrees": await self._agent_rows()}, "tabs": tabs, "paneChats": pane_chats, "paneTerminals": pane_terminals,
                  "models": models, "agentStatus": agent_status}
        if live is not None and live.state.census:
            # Each chat's Sleep fields (AgentSessionSleepFields): the window's sleep marks are made from them
            # (packages/orca-sidebar/src/card-agents.ts sleepMarks), once the census has come.
            window["statusSleep"] = {sid: self._sleep_fields(record) for sid, record in live.state.status.items()
                                     if isinstance(record, dict)}
        return {**cached[2], "detectedByRepo": detected, "repos": repos, "worktrees": worktrees, "chatOrder": chat_order, "window": window,
                "bots": await self._organizer_bots()}

    async def _detected_so_far(self, repos: list[str]) -> dict[str, dict]:
        """Each project's discovered worktrees, as last answered. Orca is asked one project after another, up to 8 s
        each, and the panel doesn't wait for that: what comes later than DETECTED_WAIT_S is in the page's next read. A
        project without an answer stays unknown: no card for it, never a guess."""
        if self._detected_stale and (self._detected_ask is None or self._detected_ask.done()):
            self._detected_ask = asyncio.create_task(self._read_detected(repos), name="fire-orca-detected-worktrees")
        if self._detected_ask is not None:
            await asyncio.wait({self._detected_ask}, timeout=self.DETECTED_WAIT_S)
        return {repo: self._detected[repo] for repo in repos if repo in self._detected}

    async def _read_detected(self, repos: list[str]) -> None:
        self._detected_stale = False  # a newer read meanwhile marks it again, and the next page read asks
        for repo in repos:
            try:
                self._detected[repo] = await self._result(
                    "worktree.detectedList", {"repo": repo, "acceptRepoCatalogKind": True})
            except OrcaCallError:
                self._detected.pop(repo, None)
            except OrcaUnavailable:
                continue  # as last answered

    #: The fields of a terminal tab's agentStatus that date its agent's session (packages/orca-sidebar/src/card-agents.ts
    #: HostAgentStatus, read by Orca's resolveAgentSessionStartedAt); the rest of the status stays in the engine.
    AGENT_SESSION_DATE_FIELDS = ("agentType", "connectionId", "worktreeId", "firstStateStartedAt", "stateStartedAt",
                                 "evidenceObservedAt", "updatedAt")

    @classmethod
    def _agent_session_dates(cls, tab: dict) -> tuple[str, dict] | None:
        """A terminal tab's agent session dates, by its pane key: the agentStatus fields Orca dates a session by, the
        provider session's identity (key and id; the transcript path only where it names the conversation, Pi's), and
        the first state of its history. None for a tab with no agent status."""
        status = tab.get("agentStatus") if tab.get("type") == "terminal" else None
        if not isinstance(status, dict):
            return None
        pane = status.get("paneKey")
        if not isinstance(pane, str) or not pane:
            if not (tab.get("parentTabId") and tab.get("leafId")):
                return None
            pane = f"{tab['parentTabId']}:{tab['leafId']}"
        dates = {key: status[key] for key in cls.AGENT_SESSION_DATE_FIELDS if key in status and status[key] is not None}
        session = status.get("providerSession")
        if isinstance(session, dict):
            # agent-provider-session-equality.ts: key and id name a session; the transcript path too for Pi's agents.
            locator = status.get("agentType") in ("pi", "prime-agent")
            dates["providerSession"] = {key: session[key] for key in ("key", "id", "transcriptPath")
                                        if key in session and (key != "transcriptPath" or locator)}
        history = status.get("stateHistory")
        if isinstance(history, list) and history and isinstance(history[0], dict) \
                and isinstance(history[0].get("startedAt"), (int, float)):
            dates["stateHistory"] = [{"startedAt": history[0]["startedAt"]}]
        return pane, dates

    @staticmethod
    def _sleep_fields(record: dict) -> dict:
        """A status record's AgentSessionSleepFields (agent-session-status-slept-at.ts): sleptAt, hostExecutionOwned."""
        fields: dict = {}
        slept = record.get("sleptAt")
        if isinstance(slept, (int, float)) and not isinstance(slept, bool):
            fields["sleptAt"] = slept
        if record.get("hostExecutionOwned") is True:
            fields["hostExecutionOwned"] = True
        return fields

    #: The bots.list fields Orca's Bots section reads (packages/orca-sidebar/src/bots-view.ts); a bot's accounts and
    #: connections stay in the engine.
    BOT_SIDEBAR_FIELDS = ("id", "hostId", "name", "folderWorkspaceId", "sidebarOrder", "createdAt", "paused",
                          "chatSessionId", "agent",
                          # The inbox's item rows (inbox-view.ts): the bot's seen and cleared marks and its item marks.
                          "itemsSeen", "itemsCleared", "itemActivityMarks")

    #: The fields of an item the inbox's rows read (activity-inbox-bot-item-reads.ts, activity-inbox-entries.tsx).
    BOT_ITEM_FIELDS = ("uid", "number", "title", "status", "question", "waitingAsk", "othersLastEventId", "lastEventId",
                       "snoozedUntil", "lastActivityAt")

    async def _organizer_bots(self) -> dict | None:
        """The Bots section's reads: bots.list (its sidebar fields), bots.groups.list and each bot's bots.chatTree.
        None when Orca cannot list its bots: the page then draws no Bots section, never a guessed one."""
        try:
            listing = await self._bots()
        except (OrcaUnavailable, OrcaCallError):
            return None
        try:
            groups = (await self._result("bots.groups.list", {})).get("groups")
        except (OrcaUnavailable, OrcaCallError):
            groups = None  # named in the plan's gaps
        bots = [{key: bot[key] for key in self.BOT_SIDEBAR_FIELDS if key in bot}
                for bot in listing.get("bots") or [] if isinstance(bot, dict)]
        needs_you = listing.get("needsYou") if isinstance(listing.get("needsYou"), dict) else {}
        others_last = listing.get("needsYouOthersLast")
        return {
            "listing": {"bots": bots,
                        "needsYou": needs_you,
                        **({"needsYouOthersLast": others_last} if isinstance(others_last, dict) else {}),
                        "pairedServerAskBotIds": [b for b in listing.get("pairedServerAskBotIds") or [] if isinstance(b, str)]},
            "groups": groups if isinstance(groups, list) else None,
            "chatTrees": await self._bot_chat_trees(listing),
            "items": await self._bot_items(listing),
            "accessRequests": await self._access_requests(),
        }

    async def _bot_items(self, listing: dict) -> dict[str, dict | None]:
        """Each bot with items needing the user: its bots.items.owner.list ({botId, summary: true}), as Orca's inbox reads
        it (use-bot-items.ts:51-57). Orca answers it to its owner only, so it goes over the pairing as the person, read
        only (orca_live_sidecar.cjs ownerReads); kept as bots.list is. None for a bot whose list is not in hand: the
        inbox then names it, never a guessed row."""
        counts = listing.get("needsYou") if isinstance(listing.get("needsYou"), dict) else {}
        wanted = [bot["id"] for bot in listing.get("bots") or []
                  if isinstance(bot, dict) and isinstance(bot.get("id"), str) and not bot.get("paused")
                  and isinstance(counts.get(bot["id"]), int) and counts[bot["id"]] > 0]
        if not wanted:
            return {}
        live = orca_live.hub()
        revision = (live.state.runtime_id, live.state.bots_revision) if live is not None else None
        cached = self._bot_items_cache
        if cached is not None and cached[1] == revision and time.monotonic() - cached[0] < self.BOTS_CACHE_S \
                and set(cached[2]) == set(wanted):
            return cached[2]
        items: dict[str, dict | None] = {}
        for bot_id in wanted:
            items[bot_id] = None
            if live is None:
                continue
            try:
                frame = await live.owner_call("bots.items.owner.list", {"botId": bot_id, "summary": True})
            except OrcaUnavailable:
                continue
            result = frame.get("result") if isinstance(frame, dict) and frame.get("ok") else None
            if isinstance(result, dict) and isinstance(result.get("seenEventId"), str):
                items[bot_id] = {
                    "seenEventId": result["seenEventId"],
                    "items": [{key: item[key] for key in self.BOT_ITEM_FIELDS if key in item}
                              for item in result.get("items") or [] if isinstance(item, dict)],
                }
        self._bot_items_cache = (time.monotonic(), revision, items)
        return items

    async def _access_requests(self) -> list[dict] | None:
        """bots.access.list: the people waiting to be let onto a bot's Who can ask, as this host's account lists them
        (bot-access-requests.ts:118-140; a signed-out host lists none). None when Orca does not answer."""
        try:
            frame = await self.rpc.call("bots.access.list", {})
        except OrcaUnavailable:
            return None
        result = frame.get("result") if isinstance(frame, dict) and frame.get("ok") else None
        if not isinstance(result, dict):
            return None
        if result.get("ok") is True and isinstance(result.get("value"), list):
            return [request for request in result["value"] if isinstance(request, dict)]
        return [] if result.get("error") == "signed_out" else None

    # The ps fields a card's agent rows and the sleeping filter read (packages/orca-sidebar/src/card-agents.ts, PsAgent).
    PS_AGENT_FIELDS = ("paneKey", "parentPaneKey", "state", "workingMode", "agentType", "prompt", "taskTitle", "displayName",
                       "conversationName", "lastAssistantMessage", "toolName", "toolInput", "interrupted", "mainAgent",
                       "stateStartedAt", "updatedAt", "structuredHostOwned", "hasLivePty", "subagentObservation",
                       # The desktop window's Agents-list verdict for the pane (runtime-worktree-agent-rows.ts:168-175):
                       # the Agents body is drawn from it (packages/orca-sidebar/src/agents-view.ts).
                       "activity")

    async def _agent_rows(self) -> list[dict]:
        """worktree.ps, each workspace's agents and live terminal facts only: what Orca's card draws its agents from."""
        try:
            result = await self._result("worktree.ps", {"limit": 500})
        except OrcaCallError:
            return []  # an Orca that cannot list its agents now: cards show none, never a guess
        rows = []
        for row in result.get("worktrees") or []:
            if not isinstance(row, dict) or not isinstance(row.get("worktreeId"), str):
                continue
            rows.append({
                "worktreeId": row["worktreeId"],
                "liveTerminalCount": row.get("liveTerminalCount") or 0,
                "hasAttachedPty": row.get("hasAttachedPty") is True,
                # The desktop sidebar's dot for the workspace: the Bots section ranks and hides by it.
                **({"sidebarStatus": row["sidebarStatus"]} if isinstance(row.get("sidebarStatus"), str) else {}),
                "agents": [{key: agent[key] for key in self.PS_AGENT_FIELDS if key in agent}
                           for agent in row.get("agents") or [] if isinstance(agent, dict)],
            })
        return rows

    async def _bots(self) -> dict:
        """bots.list, kept until Orca says its bots changed (botsChanged) or BOTS_CACHE_S passes."""
        live = orca_live.hub()
        revision = (live.state.runtime_id, live.state.bots_revision) if live is not None else None
        cached = self._bots_cache
        if cached is None or cached[1] != revision or time.monotonic() - cached[0] >= self.BOTS_CACHE_S:
            cached = self._bots_cache = (time.monotonic(), revision, await self._result("bots.list", {}))
        return cached[2]

    async def _bot_chat_trees(self, listing: dict) -> dict[str, dict]:
        """Each bot's bots.chatTree, kept as bots.list is: which of its chats Orca keeps open with their tab closed."""
        live = orca_live.hub()
        revision = (live.state.runtime_id, live.state.bots_revision, live.state.workspace_revision) if live is not None else None
        cached = self._bot_trees_cache
        if cached is not None and cached[1] == revision and time.monotonic() - cached[0] < self.BOTS_CACHE_S:
            return cached[2]
        trees: dict[str, dict] = {}
        for bot in listing.get("bots") or []:
            if isinstance(bot, dict) and isinstance(bot.get("id"), str):
                try:
                    trees[bot["id"]] = await self._result("bots.chatTree", {"botId": bot["id"]})
                except (OrcaUnavailable, OrcaCallError):
                    continue  # this bot's closed chats stay as the vault says
        self._bot_trees_cache = (time.monotonic(), revision, trees)
        return trees

    async def acknowledge_attention(self, session_id: str, cursor: dict) -> dict:
        return await self._result("agentSession.acknowledgeAttention", {"sessionId": session_id, "observedCursor": cursor})

    async def _lists(self) -> tuple[list[dict], list[dict]]:
        """worktree.list and repo.list, cached for TREE_CACHE_S."""
        now = time.monotonic()
        if self._tree_cache is None or now - self._tree_cache[0] > self.TREE_CACHE_S:
            worktrees = (await self._result("worktree.list", {})).get("worktrees") or []
            repos = (await self._result("repo.list", {})).get("repos") or []
            self._tree_cache = (now, worktrees, repos)
        _, worktrees, repos = self._tree_cache
        return worktrees, repos

    async def _machine(self) -> str | None:
        """Orca's machine name: the settings override, else the host's own (status.get)."""
        now = time.monotonic()
        if self._machine_cache is None or now - self._machine_cache[0] > self.MACHINE_CACHE_S:
            settings = await self._result("settings.get", {})
            name = str((settings.get("settings") or settings).get("machineName") or "").strip()
            if not name:
                name = str((await self._result("status.get", {})).get("machineName") or "").strip()
            self._machine_cache = (now, name or None)
        return self._machine_cache[1]

    async def chat_where(self, session_id: str) -> dict:
        """Where a chat works (read-only): machine · checkout · kind · branch, as Orca's composer footer."""
        worktree_key = next(
            (str(snapshot.get("worktree") or "") for snapshot in await self._tab_snapshots()
             for tab in snapshot.get("tabs") or [] if tab.get("sessionId") == session_id),
            None,
        )
        worktrees, repos = await self._lists()
        if worktree_key and worktree_key.startswith("folder:") and not any(row["id"] == worktree_key for row in worktrees):
            try:
                folder = await WorkspaceSidebar(self._result)._worktree(worktree_key)
                if folder:
                    worktrees = [*worktrees, folder]
            except (OrcaUnavailable, OrcaCallError):
                pass
        try:
            machine = await self._machine()
        except (OrcaUnavailable, OrcaCallError):
            machine = None
        return where_view(session_id, worktree_key, worktrees, repos, machine)

    async def _chat_tab(self, session_id: str) -> tuple[str | None, dict | None]:
        """The chat's tab as Orca publishes it, and the workspace key it sits in: the live tab stream when it is
        ready, else ``session.tabs.listAll``. ``(None, None)`` for a chat with no open tab."""
        for snapshot in await self._tab_snapshots():
            for tab in snapshot.get("tabs") or []:
                if tab.get("type") == "agent-session" and tab.get("sessionId") == session_id:
                    return str(snapshot.get("worktree") or "") or None, tab
        return None, None

    async def chat_agent(self, session_id: str) -> str:
        """The chat's agent (``claude``, ``codex``, ``opencode``…) as Orca records it: its live status record's
        ``agent``, else its tab's. Never read from the id. '' when Orca names none (no open tab, no status).
        The live status comes first: a chat moved to another agent (an agent switch) says so there at once."""
        live = orca_live.hub()
        agent = tab_agent(live.state.status.get(session_id)) if live is not None else ""
        if agent:
            self._agents[session_id] = agent
            return agent
        known = self._agents.get(session_id)
        if known:
            return known
        if not agent:
            try:
                agent = tab_agent((await self._chat_tab(session_id))[1])
            except (OrcaUnavailable, OrcaCallError):
                agent = ""
        if agent:
            self._agents[session_id] = agent
        return agent

    # ── agent switching (Orca 1.4.309): another agent for a chat's next message ─────────────────────────────────
    #
    # Orca keeps the pick in the composer's draft and the send carries it as ``targetSelection``; here the engine
    # sends, so it keeps the pick per chat. The rules are Orca's (fire_engine/agent_pick.py). A chat with no live pick
    # sends exactly what it sent before.

    CAPABILITIES_CACHE_S = 60.0

    async def runtime_capabilities(self) -> frozenset[str]:
        """What this Orca says it takes (status.get's ``capabilities``), read once per runtime and a minute."""
        live = orca_live.hub()
        runtime = live.state.runtime_id if live is not None else None
        cached = self._capabilities
        if cached is not None and cached[1] == runtime and time.monotonic() - cached[0] < self.CAPABILITIES_CACHE_S:
            return cached[2]
        status = await self._result("status.get", {})
        listed, system = status.get("capabilities"), status.get("hostPlatform")
        names = frozenset(str(name) for name in listed if isinstance(name, str)) if isinstance(listed, list) else frozenset()
        self._capabilities = (time.monotonic(), runtime, names, system if isinstance(system, str) else None)
        return names

    async def host_system(self) -> str | None:
        """The system this Orca runs on, as Node names it (status.get's ``hostPlatform``), or None when it doesn't say."""
        try:
            await self.runtime_capabilities()
        except (OrcaUnavailable, OrcaCallError):
            return None
        return self._capabilities[3]

    async def switch_supported(self) -> bool:
        try:
            return agent_pick.SWITCH_CAPABILITY in await self.runtime_capabilities()
        except (OrcaUnavailable, OrcaCallError):
            return False

    async def live_agent_pick(self, session_id: str) -> tuple[str, dict | None]:
        """The chat's agent and the pick that still applies to its next message; a stale pick is dropped."""
        agent = await self.chat_agent(session_id)
        picked = self._picks.get(session_id)
        if picked is not None and agent_pick.pick_is_stale(picked, agent):
            self._picks.pop(session_id, None)
            picked = None
        return agent, agent_pick.live_pick(picked, agent)

    async def set_agent_pick(self, session_id: str, agent: str, options: dict | None = None,
                             model_label: str | None = None) -> tuple[str, dict | None]:
        """Pick ``agent`` for the chat's next message (the running agent clears the pick). Orca must say it takes
        picks; a terminal agent's chat has none."""
        if terminal_agents.handle_of(session_id) or not await self.switch_supported():
            raise OrcaCallError("This chat can't switch agents here.")
        active = await self.chat_agent(session_id)
        if not active:
            raise OrcaCallError("Orca names no agent for this chat.")
        picked = agent_pick.pick_for(agent, active, options, model_label)
        if picked is None:
            self._picks.pop(session_id, None)
        else:
            self._picks[session_id] = picked
        return active, picked

    def invalidate_model_catalogs(self) -> None:
        self._catalogs.clear()
        self._catalog_reads.clear()

    async def _read_model_catalog(self, scope: tuple[str, str | None], session_id: str) -> dict:
        agent, workspace = scope
        params = {"agent": agent, "sessionId": session_id}
        if workspace:
            params["worktree"] = f"id:{workspace}"
        try:
            result = await self._result("agentSession.modelCatalog", params)
            if not result.get("models"):
                # A cold provider can start loading its catalogue on the first request. One shared
                # follow-up keeps that gap from looking like the workspace has no model picker.
                await asyncio.sleep(self.CATALOG_READY_RETRY_S)
                result = await self._result("agentSession.modelCatalog", params)
            if result.get("models") and self._catalog_reads.get(scope) is asyncio.current_task():
                if len(self._catalogs) >= self.CATALOG_LIMIT:
                    self._catalogs.pop(next(iter(self._catalogs)))
                self._catalogs[scope] = (time.monotonic(), result)
            return result
        finally:
            if self._catalog_reads.get(scope) is asyncio.current_task():
                self._catalog_reads.pop(scope)

    async def _model_catalog(self, session_id: str, agent: str) -> dict:
        """The workspace's model listing for this agent: one read shared by every chat of that agent and workspace,
        kept CATALOG_CACHE_S and dropped when Orca's availability, repos, worktrees or runtime change."""
        scope = (agent, await self.chat_worktree(session_id))
        kept = self._catalogs.get(scope)
        if kept is not None and time.monotonic() - kept[0] < self.CATALOG_CACHE_S:
            return kept[1]
        task = self._catalog_reads.get(scope)
        if task is None:
            task = self._catalog_reads[scope] = asyncio.create_task(self._read_model_catalog(scope, session_id))
        return await asyncio.shield(task)

    async def chat_options_summary(self, session_id: str) -> dict:
        """The current choices only: the model picker asks for its list when it opens."""
        return await self.chat_options(session_id, catalog=False)

    async def chat_options(self, session_id: str, *, catalog: bool = True) -> dict:
        """agentSession.options: models, efforts, the current choices, permission mode, context usage."""
        if handle := terminal_agents.handle_of(session_id):  # an agent in a terminal: what it runs with, read-only
            tab = await self._agent_tab(handle)
            agent = terminal_agents.agent_of(tab)
            try:
                launch = (await self._result("settings.getAgentLaunch", {})).get("settings") or {}
            except (OrcaCallError, OrcaUnavailable):
                launch = {}
            return terminal_agents.options_view(tab, terminal_agents.access_of(launch, agent),
                                                PERMISSION_MODES_BY_AGENT.get(agent, ()))
        result = await self._result("agentSession.options", {"sessionId": session_id})
        agent = await self.chat_agent(session_id)
        # A read-only preview has no live connection; it fills the choices the way the live engine does.
        if (orca_live.hub() is not None or preview_mode.on()) and result.get("modelsKnown") is False and agent:
            # A resting chat can return only its selected id, and can omit the host's label. The workspace's shared
            # listing supplies both; the choices go to the page only when a picker asks for them.
            try:
                listed_models = await self._model_catalog(session_id, agent)
            except (OrcaCallError, OrcaUnavailable):
                listed_models = {}
            if listed_models.get("models"):
                listed = {m["id"]: m for m in listed_models["models"]}
                for session_model in result.get("models", []):
                    if session_model["id"] not in listed or session_model.get("effortsKnown") is not False:
                        catalog_row = listed.get(session_model["id"], {})
                        # The listing says which model is the default and what an alias resolves to.
                        listed[session_model["id"]] = {**catalog_row, **session_model, **({
                            "isDefault": bool(catalog_row.get("isDefault")),
                            "resolvedModel": catalog_row.get("resolvedModel")} if catalog_row else {})}
                if catalog:
                    result = {**listed_models, **result, "models": list(listed.values())}
                else:
                    current = (result.get("current") or {}).get("model")
                    result = {**result, "modelChoices": True, "models": [listed[current]] if current in listed else []}
        return options_view(session_id, result, agent)

    async def set_chat_option(self, session_id: str, key: str, value: str) -> dict:
        """agentSession.setOption: a write. Permission mode, model, effort or plan mode; then re-read."""
        if terminal_agents.handle_of(session_id):
            raise OptionRefused(terminal_agents.KEPT)
        refusal = option_refusal(await self.chat_agent(session_id), key, value)
        if refusal:
            raise OptionRefused(refusal)
        if key in ("model", "effort", "fastMode", "serviceTier"):
            # Orca stores any model or effort string it is given (checked live), as its own
            # pickers only ever offer listed ones. Fire offers the same lists, and holds to them.
            refusal = choice_refusal(key, value, await self.chat_options(session_id))
            if refusal:
                raise OptionRefused(refusal)
        _, frame = await self._mutate("agentSession.setOption", session_id, {"key": key, "value": value},
                                      person=key == "permissionMode")
        result = frame.get("result") if frame.get("ok") else None
        if isinstance(result, dict) and result.get("ok") is False:
            refused = result.get("refusal") or {}
            raise OptionRefused(str(refused.get("message") or refused.get("code") or "Orca refused the setting."),
                                by_orca=True)
        _frame_result(frame)
        return {"ok": True, "key": key, "value": value, "options": await self.chat_options(session_id)}

    async def list_chats(self) -> list[ChatInfo]:
        chats: dict[str, ChatInfo] = {}
        for snapshot in await self._tab_snapshots():
            worktree_key = str(snapshot.get("worktree") or "")
            parts = worktree_key.split("::")
            worktree = parts[1] if len(parts) > 1 else worktree_key
            for tab in snapshot.get("tabs") or []:
                if terminal_agents.is_agent_tab(tab):  # an agent in a terminal: the lane follows it too
                    fields = terminal_agents.chat_fields(tab)
                    chats.setdefault(fields["session_id"], ChatInfo(worktree=worktree, **fields))
                    continue
                if tab.get("type") != "agent-session":
                    continue
                session_id = str(tab.get("sessionId") or "")
                if not session_id or session_id in chats:
                    continue
                status = tab.get("chatStatus") or {}
                chats[session_id] = ChatInfo(
                    session_id=session_id,
                    title=str(tab.get("title") or session_id),
                    agent=tab_agent(tab),
                    worktree=worktree,
                    state=status.get("state"),
                    is_active=bool(tab.get("isActive")),
                )
        return list(chats.values())

    async def _agent_tab(self, handle: str) -> dict:
        tab = terminal_agents.find_tab(await self._tab_snapshots(), handle)
        if tab is None:
            raise OrcaCallError("This terminal agent has ended.")
        return tab

    async def history(self, session_id: str, limit: int = 30) -> dict:
        if handle := terminal_agents.handle_of(session_id):  # an agent in a terminal: its own transcript
            return await terminal_agents.history_page(self._result, await self._agent_tab(handle), limit)
        result = await self._result(
            "agentSession.history", {"sessionId": session_id, "direction": "tail", "limit": limit}
        )
        return result.get("page") or {}

    async def _mutate(
        self, method: str, session_id: str, fields: dict, fingerprint_method: str | None = None,
        *, timeout_s: float = WRITE_TIMEOUT_S, person: bool = False,
    ) -> tuple[str, dict]:
        if person and agent_request.get():
            raise HomeWriteRefused(PERSONS_ALONE)
        page = await self.history(session_id, 1)
        coid = client_operation_id()
        envelope = {
            "sessionId": session_id,
            "clientOperationId": coid,
            "expectedRuntimeFence": page.get("fence"),
            "payloadFingerprint": payload_fingerprint(fingerprint_method or method, session_id, fields),
        }
        params = {"envelope": envelope, **fields}
        frame = await self._as_the_person(method, params) if person else None
        if frame is None:
            frame = await self.rpc.call(method, params, timeout_s=timeout_s)
        return coid, frame

    async def _as_the_person(self, method: str, params: dict) -> dict | None:
        """The user's own press over Fire's paired window, the way newer Orcas ask for it (an agent can use the socket
        too). None when it was not taken there: the pairing is down, or this Orca doesn't take the call from one. The
        socket is then the way, and an Orca that wants a person says so. A press Orca got but didn't answer is never
        sent again: it raises OrcaUnavailable."""
        live = orca_live.hub()
        if live is None:
            return None
        try:
            frame = await live.person_write(method, params)
        except orca_live.NotPaired:
            return None
        error = frame.get("error")
        return None if isinstance(error, dict) and error.get("code") in NOT_FROM_A_PAIRED_WINDOW else frame

    async def queue_follow_ups(self) -> bool:
        """Orca's own follow-up setting, as its composer reads it.

        ``settings.get`` → ``nativeChatQueueFollowUps``; only an explicit false steers ("Only explicit OFF disables
        queueing", stablyai/orca @ ccd4592 native-chat-follow-up-behavior.ts). Read at most every
        QUEUE_SETTING_TTL_S; unreadable counts as Orca's default, on.
        """
        now = time.monotonic()
        cached = self._queue_setting_cache
        if cached is not None and now - cached[0] < QUEUE_SETTING_TTL_S:
            return cached[1]
        try:
            result = await self._result("settings.get", {})
        except (OrcaUnavailable, OrcaCallError):
            result = {}
        settings = result.get("settings") if isinstance(result.get("settings"), dict) else result
        queues = settings.get("nativeChatQueueFollowUps") is not False
        self._queue_setting_cache = (now, queues)
        return queues

    async def send(self, session_id: str, text: str, *, queue: bool = False,
                   attachments: list | None = None) -> SendReceipt:
        """One agentSession.send. ``queue``: Orca's ``delivery: 'queue-if-active'``, so a turn that is running
        keeps running and the words wait as Orca's queued card; without it the words go in at once.

        ``attachments``: Orca store paths (or Fire's draft ``{path, name}``). They go as Orca's composer
        sends them: the words first, an ``image-ref`` per image, and ``@path`` text for any other file (and for
        images when the chat takes none). Without attachments the body is exactly as before. An image over the
        agent's limit goes as a smaller copy (``fit_images``). An agent in a terminal takes the words into its PTY
        (terminal_agents.send): once it is ready, one bracketed paste, then Enter."""
        if handle := terminal_agents.handle_of(session_id):
            coid = client_operation_id()
            try:
                await terminal_agents.send(self._result, self._tab_snapshots, handle, text, system=self.host_system)
            except terminal_agents.SendRefused as exc:
                return SendReceipt(ok=False, client_operation_id=coid, user_item_id="", error=str(exc), worded=True,
                                   to_message_box=True)
            except (terminal_agents.AgentGone, TimeoutError) as exc:
                return SendReceipt(ok=False, client_operation_id=coid, user_item_id="", error=why(exc, "Orca didn’t answer"), worded=True)
            except (OrcaUnavailable, OrcaCallError) as exc:
                return SendReceipt(ok=False, client_operation_id=coid, user_item_id="", error=str(exc))
            return SendReceipt(ok=True, client_operation_id=coid, user_item_id="", error=None)
        blocks: list[dict] = [{"type": "text", "text": text}]
        if attachments:
            try:
                paths = att.attachment_paths(attachments)
                accepts = await self.accepts_images(session_id)
                blocks = att.send_blocks(text, paths, accepts_images=accepts)
                agent = await self.chat_agent(session_id)
                # What no copy helps (too many blocks or images, a type the agent doesn't take, too long) first.
                refusal = att.send_refusal(agent, blocks)
                if not refusal:
                    blocks = await self.fit_images(session_id, agent, blocks)
                    refusal = att.send_refusal(agent, blocks, att.file_sizes(
                        b["path"] for b in blocks if b.get("type") == "image-ref"))
            except att.AttachmentRefused as exc:
                refusal = str(exc)
            if refusal:
                return SendReceipt(ok=False, client_operation_id="", user_item_id="", error=refusal, worded=True)
        fields: dict = {"body": {"kind": "message", "role": "user", "blocks": blocks}}
        if queue:
            fields["delivery"] = "queue-if-active"
        if session_id in self._picks:
            # Another agent picked for this message: Orca's wire (a switch never joins the running turn: it queues).
            agent, picked = await self.live_agent_pick(session_id)
            if picked is not None:
                fields.update(agent_pick.send_wire("queue-if-active" if queue else None, True,
                                                   agent_pick.sendable(picked), agent))
        coid = ""
        try:
            coid, frame = await self._mutate("agentSession.send", session_id, fields)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return SendReceipt(ok=False, client_operation_id=coid, user_item_id="", error=str(exc))
        refused = frame.get("result") if frame.get("ok") else None
        if attachments and isinstance(refused, dict) and refused.get("ok") is False:
            # Orca's refusal (an expired upload, above all), in Orca's words.
            error = att.refusal_copy(refused.get("refusal"), _error_text(refused))
            return SendReceipt(ok=False, client_operation_id=coid, user_item_id="", error=error, worded=True)
        try:
            result = _frame_result(frame)
        except OrcaCallError as exc:
            return SendReceipt(ok=False, client_operation_id=coid, user_item_id="", error=str(exc))
        value = result.get("value") if isinstance(result.get("value"), dict) else {}
        queued = value.get("queued") if isinstance(value.get("queued"), dict) else None
        return SendReceipt(ok=True, client_operation_id=coid, user_item_id=f"orca:{coid}", error=None, queued=queued)

    # ── attachments: Orca's store, through its own calls ────────────────────
    #
    # agentSessionAttachment.* (stablyai/orca @ ccd4592, MIT; src/main/runtime/rpc/methods/
    # structured-sessions/attachments/structured-agent-session-attachments.ts) and files.readChatImage
    # (src/main/runtime/rpc/methods/files/files.ts:163). Workspace permission, no write envelope. Every
    # call is its own connection; Orca keys uploads to the caller (`trusted-local:runtime` for every
    # local-socket call), so the chunks of one upload may arrive on different connections.

    async def fit_images(self, session_id: str, agent: str, blocks: list[dict]) -> list[dict]:
        """The send's blocks, each image over the agent's limit (``att.IMAGE_LIMITS``: its own size, or the message's
        total) swapped for a smaller copy (``image_shrink``) put into Orca's store through Orca's own upload calls.
        The original stays in the store as it was; any other image goes byte for byte. When no copy can be made
        (an empty file, one that doesn't read as an image, an upload Orca refuses) the block stays and
        ``send_refusal`` says why, in Orca's words."""
        limits = att.IMAGE_LIMITS.get(agent)
        images = [i for i, b in enumerate(blocks) if b.get("type") == "image-ref" and b.get("path")]
        if limits is None or (limits.each is None and limits.total is None) or not images:
            return blocks
        from fire_engine.attachment_convert import stored_original

        sources = [stored_original(blocks[i]["path"]) for i in images]
        sizes = att.file_sizes(str(source) for source in sources if source is not None)
        if any(source is None or not sizes.get(str(source)) for source in sources):
            return blocks  # gone or empty: the refusal (or Orca's own) stands, with no copy uploaded for nothing
        named = [(source, os.path.basename(blocks[i]["path"])) for i, source in zip(images, sources)]
        copies = await image_shrink.fit(named, each=limits.each, total=limits.total)
        out = list(blocks)
        for index, copy in zip(images, copies):
            if copy is None:
                continue
            data, name = copy
            try:
                result = await self.upload_bytes(session_id, name, data)
            except (OrcaUnavailable, OrcaCallError):
                continue
            path = result.get("path") if isinstance(result, dict) else None
            if isinstance(path, str) and att.is_store_path(path):
                out[index] = {**out[index], "path": path}
        return out

    async def accepts_images(self, session_id: str) -> bool:
        """Does this chat take image input (``agentSession.options`` → ``acceptsImages``)? Unreadable → True,
        Orca's default; an agent that takes none still gets the image, as ``@path`` text, from Orca itself."""
        try:
            return bool(options_view(session_id, await self._result(
                "agentSession.options", {"sessionId": session_id}))["acceptsImages"])
        except (OrcaUnavailable, OrcaCallError):
            return True

    async def _attachment_call(self, method: str, params: dict, *, timeout_s: float = WRITE_TIMEOUT_S) -> dict:
        frame = await self.rpc.call(method, params, timeout_s=timeout_s)
        error = frame.get("error") if not frame.get("ok") else None
        if isinstance(error, dict) and error.get("code") == "method_not_found":
            raise OrcaCallError(att.COPY["unsupported"])  # a host without agent-session.attachments.v1
        return _frame_result(frame)

    async def upload_start(self, session_id: str, name: str, byte_length: int) -> dict:
        """``{uploadId}``. Orca refuses a chat it doesn't hold and anything over 50 MiB."""
        return await self._attachment_call("agentSessionAttachment.uploadStart",
                                           {"sessionId": session_id, "name": name, "byteLength": byte_length})

    async def upload_append(self, upload_id: str, offset: int, content_base64: str) -> dict:
        """``{receivedBytes}``. Chunks come in byte order, each at most 524,288 base64 characters."""
        return await self._attachment_call("agentSessionAttachment.uploadAppend",
                                           {"uploadId": upload_id, "offset": offset, "contentBase64": content_base64})

    async def upload_commit(self, upload_id: str) -> dict:
        """``{path, name, byteLength}``: the committed file's absolute store path."""
        return await self._attachment_call("agentSessionAttachment.uploadCommit", {"uploadId": upload_id})

    async def upload_abort(self, upload_id: str) -> dict:
        return await self._attachment_call("agentSessionAttachment.uploadAbort", {"uploadId": upload_id})

    async def upload_bytes(self, session_id: str, name: str, data: bytes) -> dict:
        """One whole file into Orca's store, as Orca's web uploader sends it: start, the appends in byte order,
        commit; any failure aborts the upload. ``{path, name, byteLength}``."""
        import base64

        if len(data) > att.MAX_BYTES:
            raise OrcaCallError(att.COPY["overLimit"].format(name=name))
        upload_id = str((await self.upload_start(session_id, name, len(data))).get("uploadId") or "")
        if not upload_id:
            raise OrcaCallError("Orca gave no upload id")
        try:
            for offset, chunk in att.appends(base64.b64encode(data).decode("ascii")):
                await self.upload_append(upload_id, offset, chunk)
            return await self.upload_commit(upload_id)
        except BaseException:
            try:
                await self.upload_abort(upload_id)
            except (OrcaUnavailable, OrcaCallError):
                pass
            raise

    async def read_attachment(self, path: str) -> dict:
        """A store image's bytes: ``{content (base64), mimeType, isBinary, isImage}``. Store image paths only."""
        return await self._attachment_call("agentSessionAttachment.read", {"path": path})

    async def read_text_chunk(self, path: str, offset: int, length: int, expected_snapshot: str | None = None) -> dict:
        """A store file's bytes from ``offset``: ``{size, snapshot, contentBase64, bytesRead, eof}``."""
        params: dict = {"path": path, "offset": offset, "length": length}
        if expected_snapshot:
            params["expectedSnapshot"] = expected_snapshot
        return await self._attachment_call("agentSessionAttachment.readTextChunk", params)

    async def chat_worktree(self, session_id: str) -> str | None:
        """The Orca workspace key a chat's tab sits in (``repoId::path``), or None."""
        return next(
            (str(snapshot.get("worktree") or "") for snapshot in await self._tab_snapshots()
             for tab in snapshot.get("tabs") or [] if tab.get("sessionId") == session_id),
            None,
        ) or None

    async def folder_path(self, worktree: str) -> str | None:
        """The folder of a folder workspace on this machine (a bot's home), whose key, ``folder:<id>``, doesn't name it."""
        rows = (await self._result("folderWorkspace.list", {})).get("folderWorkspaces") or []
        return next((row.get("folderPath") for row in rows if isinstance(row, dict) and not row.get("connectionId")
                     and f"folder:{row.get('id')}" == worktree), None)

    async def page(self, session_id: str, page: str, ask: dict) -> dict:
        """The chart or small page of one row, or what the page asks of its app's server (Orca's mcp-apps), in the form
        every app's have (saint_elmo_kit/pages.py)."""
        row = {"sessionId": session_id, "itemId": page}

        async def orca(method: str, params: dict, timeout_s: float = PAGE_S) -> dict:
            frame = await self.rpc.call(method, params, timeout_s=timeout_s)
            said = frame.get("result")  # its own no comes in the result, with what to ask the user first
            return said if frame.get("ok") and isinstance(said, dict) else _frame_result(frame)

        if "read" in ask:
            said = await orca("agentSession.mcpAppReadResource", {**row, "uri": ask["read"]})
        elif "call" in ask:
            said = await orca("agentSession.mcpAppCallTool", {**row, **{key: value for key, value in ask["call"].items() if value is not False}})
            if isinstance(said.get("confirm"), dict):
                return {"confirm": {"tool": said["confirm"].get("tool")}}
        else:
            said = await orca("agentSession.mcpAppDocument", row, 8.0)
            kept = said.get("snapshot")
            if said.get("ok") is True and isinstance(kept, dict) and isinstance(kept.get("html"), str):
                return {key: kept[key] for key in ("html", "csp", "input", "result") if kept.get(key) is not None}
            raise OrcaCallError("No such page.")
        if said.get("ok") is not True:
            raise OrcaCallError(str(said.get("message") or "That didn’t work"))
        return {"value": said.get("value")}

    async def read_visual(self, session_id: str, file: str) -> dict | None:
        """Orca checks the local session, basename, symlinks, size and UTF-8 before returning HTML.
        Its read can also find a fork ancestor's file. Accept only this session's own scratch folder
        (native-chat-scratch-folder.ts), and never pass the host path to the page."""
        result = await self._result("agentSession.readVisual", {"sessionId": session_id, "file": file})
        folder = hashlib.sha256(session_id.encode()).hexdigest()[:32]
        path, html = result.get("path"), result.get("html")
        if (result.get("ok") is not True or not isinstance(path, str)
                or not path.replace("\\", "/").endswith(f"/chat-scratch/{folder}/{file}")
                or not isinstance(html, str) or len(html.encode()) > 512 * 1024):
            return None

        offline = False

        async def image(src, limit):
            # Orca's shared-copy mode enforces realpath containment in this scratch folder,
            # excluding project files and fork ancestors. Never retry with broader access.
            nonlocal offline
            if offline:
                return None
            try:
                async with self._visual_reads:
                    return await self._result("agentSession.readVisualImage", {
                        "sessionId": session_id, "src": src, "sharedCopy": True, "maxBytes": limit,
                    })
            except OrcaUnavailable:
                offline = True
                return None
            except OrcaCallError:
                return None

        return await visual_page(html, image)

    async def read_chat_image(self, worktree: str, path: str) -> dict:
        """A local image outside the store (a Codex image, a file Claude read), through Orca's own chat-image
        read for that workspace: ``{content (base64), mimeType, isBinary, isImage}``."""
        return await self._attachment_call("files.readChatImage", {"worktree": f"id:{worktree}", "path": path},
                                           timeout_s=8.0)

    async def item_at(self, session_id: str, sequence: int) -> dict | None:
        """The raw history item at one sequence as Orca holds it now (``direction: before`` the next one)."""
        if terminal_agents.handle_of(session_id):
            return None  # a terminal agent's page is its whole transcript's tail, read again each time
        epoch = (await self.history(session_id, 1)).get("epoch")
        if not epoch:
            return None
        result = await self._result("agentSession.history", {
            "sessionId": session_id, "direction": "before",
            "cursor": {"epoch": epoch, "sequence": int(sequence) + 1}, "limit": 1,
        })
        items = (result.get("page") or {}).get("items") or []
        return next((item for item in items if item.get("sequence") == sequence), None)

    async def queued_message(self, session_id: str, action: str, message_id: str, fields: dict | None = None) -> dict:
        """Orca's queued-card actions: ``send`` (its Steer while a turn runs, Send when idle) and ``delete``;
        ``resume`` lifts the queue's pause (the paused header's Resume; no message id); ``move`` (``fields``:
        Orca's anchor) and ``update`` (``fields``: the text and the body's expected fingerprint); and
        ``edit-hold`` (``fields``: editId, action and, to acquire, the expected fingerprint), Orca's edit lease, a
        plain call with no envelope (QueuedMessageEditHoldParams)."""
        if action == "edit-hold":
            return await self._result("agentSession.queuedMessageEditHold",
                                      {"sessionId": session_id, "messageId": message_id, **(fields or {})})
        method = {"send": "agentSession.queuedMessageSend", "delete": "agentSession.queuedMessageDelete",
                  "resume": "agentSession.queuedMessagesResume", "move": "agentSession.queuedMessageMove",
                  "update": "agentSession.queuedMessageUpdate"}[action]
        params = {} if action == "resume" else {"messageId": message_id, **(fields or {})}
        _, frame = await self._mutate(method, session_id, params)
        return _frame_result(frame)

    async def cancel(self, session_id: str) -> dict:
        if handle := terminal_agents.handle_of(session_id):  # Stop for an agent in a terminal: Esc, as its CLI takes it
            await terminal_agents.interrupt(self._result, handle)
            return {"cancelled": True}
        _, frame = await self._mutate("agentSession.cancel", session_id, {})
        return _frame_result(frame)

    async def respond_approval(
        self, session_id: str, item_id: str, expected_revision: int, option_id: str, *, words: str = ""
    ) -> dict:
        """``words``: what the user wants instead, only for a request that takes them (``declineFeedback``)."""
        fields = {"itemId": item_id, "expectedRevision": expected_revision, "optionId": option_id, **({"feedback": words} if words else {})}
        _, frame = await self._mutate(
            "agentSession.respondToApproval", session_id, fields, APPROVAL_FINGERPRINT_METHOD, person=True
        )
        return _answer_result(frame)
