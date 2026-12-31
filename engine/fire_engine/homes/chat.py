"""The lane's chat with homes (Fire contract): Orca's chats as before, a connected home's through the contract.

``HomesChat`` stands where the lane's ``OrcaChat`` stood. Every id that isn't ``<home>~<id>`` goes to Orca exactly as
before (anything not defined here is Orca's: ``rpc``, the tree, attachments, uploads). A home's chat is read from the
engine's mirror of its chat channel (subscribed on first read, kept current by the home's actions through AHP's
reducers) and drawn as the history page the lane already diffs, so the page needs no change: a turn item, the user's
message, the reply's text parts, tool calls, and an approval item while a tool call waits for confirmation.

Writes go as AHP client actions, each only when the engine's own check passed it **and** the user's grants allow it
(``Homes.allows``): sending, the queue and stop need ``drive``, approvals ``answer``, settings ``settings``. Anything
else is refused in words, with nothing sent. One send per request, never retried.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
import zlib
from datetime import datetime, timezone
from pathlib import PurePosixPath

from websockets.exceptions import ConnectionClosed

from fire_engine import desktop_platform
from fire_engine.homes.client import HomeRpcError
from fire_engine.homes.supervisor import Homes, chat_id, short_title, split_chat_id, tree_state, _folder, _ms
from fire_engine.orca_chat import ChatInfo, OptionRefused, OrcaCallError, PAGE_S, SendReceipt, _context_view, payload_fingerprint
from fire_engine.orca_rpc import OrcaUnavailable
from fire_engine.task_lists import with_list
from saint_elmo_kit import approval_words, pages, pictures
from saint_elmo_kit.extension import PAGE_FINISHED
from saint_elmo_kit.helper_chats import is_helper
from saint_elmo_kit.host import FOR_ROW, NO_ANSWER, OWN_MODELS
from saint_elmo_kit.opened_pull_requests import OPENED, opened
from saint_elmo_kit.plain_error import NO_REASON, plain_error
from saint_elmo_kit.notice import NOTICE, goal_in
from saint_elmo_kit.task_list import TASKS
from saint_elmo_kit.retry import RETRY
from saint_elmo_kit.outcome import OUTCOME, outcome
from saint_elmo_kit.tool_facts import ACP_KIND, ASKED_BECAUSE, ASKS, CHANGES, FILES_MAX, FOUND, GIVEN, OUTPUT_CUT, PLAN, REFUSED, WORDS

logger = logging.getLogger(__name__)

TOOL_STATES = {"streaming": "running", "pending-confirmation": "running", "running": "running",
               "auth-required": "running", "pending-result-confirmation": "running", "completed": "completed",
               "cancelled": "cancelled"}
HELD_BACK = "{home} didn't offer this to Fire."
# Who runs whom (the contract's x-saint-elmo/crew, Orca's crew shape): asked per listed chat, a few at a time,
# each answer bounded, and kept a short while so the panel's poll doesn't ask every chat on every beat.
CREW_TTL_S = 10.0
CREW_TIMEOUT_S = 3.0
CREW_AT_ONCE = 4
CREW_MAX_CHATS = 200
CREW_SECTIONS = ("managedBy", "managing", "talkingWith")
#: How long a setting's write waits for the app's answer (its echo, or its refusal in its own words).
SETTING_ECHO_S = 5.0
GOAL_S = 30.0
REWIND_ECHO_S = 90.0  # the app may have to open the chat first, and is read again after it
#: The setting Orca's permission chip shows, as the bridges name it (the contract template's "Permissions").
PERMISSION_KEYS = ("permissions", "permissionMode")
#: The chip's setting for an app that has none of those: ACP's "mode" (Gemini: Default, Auto Edit, YOLO, Plan).
MODE_KEY = "mode"
#: The settings that decide whether an app asks the user before it acts, under every name they are written by.
ASKING_KEYS = (*PERMISSION_KEYS, MODE_KEY)
#: Shown elsewhere in the composer: the model picker's list and its Effort row.
MODEL_KEYS = ("model", "effort")
#: How much of one file's patch travels with its row; the rest is read when the user asks for it (home_tool_detail).
PATCH_HEAD = 16_000
STALE_QUESTION = "This question changed. Look again"
#: A page a server asked for: Orca's two choices for one, and AHP's answer for each.
PAGE_CHOICES = ({"id": "open", "label": approval_words.OPEN, "kind": "approve"}, {"id": "decline", "label": approval_words.DENY, "kind": "deny"})
PAGE_ANSWERS = {"open": "accept", "decline": "decline"}
#: A yes-or-no question's two answers, as the question card's options.
YES_NO = ({"id": "true", "label": approval_words.YES}, {"id": "false", "label": approval_words.NO})


class NoAnswerYet(OrcaCallError):
    """The app was asked for the chat and hasn't answered yet. It may still, so the chat can be asked for again."""


async def _confirm_write(client, seq: int, operation: str, timeout: float, observed=None):
    """Wait for the AHP client sequence, or for the native effect of a cancel."""
    try:
        answer = await client.wait_for(
            lambda c: next(iter(c.echo_of(seq)), None) or (observed(c) if observed else None), timeout)
    except asyncio.TimeoutError as exc:
        raise OrcaCallError(f"The home did not confirm {operation}. Check the chat before trying again.") from exc
    if isinstance(answer, dict) and answer.get("rejectionReason"):
        raise OrcaCallError(str(answer["rejectionReason"]))
    return answer


def _queued_body(message: dict) -> dict:
    return {"blocks": [{"type": "text", "text": str((message.get("message") or {}).get("text") or "")}]}


def _queued_fingerprint(session_id: str, message: dict) -> str:
    """The fingerprint the queue routes give a card's body (queue_routes.body_fingerprint)."""
    return payload_fingerprint("agentSession.send", session_id, {"body": _queued_body(message)})


def _choices(prop: dict) -> list[dict]:
    """A setting's values with its app's own labels (``enumLabels``), else the values themselves."""
    labels = prop.get("enumLabels") if isinstance(prop.get("enumLabels"), list) else []
    return [{"value": value, "label": str(labels[i]) if i < len(labels) and labels[i] else value}
            for i, value in enumerate(prop.get("enum") or []) if isinstance(value, str)]


def chat_settings_view(state: dict, *, writable: bool) -> tuple[dict | None, list[dict]]:
    """A chat's own settings, as its app declares them in its config (AHP ChatState.config): the permission one, for
    Orca's chip (without one, the app's mode), and every other one with values (not the model and effort, which the model picker shows), each with
    its title, current value, the app's choices and whether it can be changed here (chatMutable, and not read-only)."""
    config = state.get("config") or {}
    props = (config.get("schema") or {}).get("properties") or {}
    values = config.get("values") or {}
    permission, settings = None, []
    for key, prop in props.items():
        if not isinstance(prop, dict) or key in MODEL_KEYS or key.startswith("saint-elmo/"):
            continue
        choices = _choices(prop)
        if not choices:
            continue
        view = {"key": key, "title": str(prop.get("title") or key), "value": values.get(key, prop.get("default")),
                "choices": choices, "editable": bool(prop.get("chatMutable")) and writable}
        if key in PERMISSION_KEYS and permission is None:
            permission = view
        else:
            settings.append(view)
    if permission is None:
        permission = next((view for view in settings if view["key"] == MODE_KEY), None)
        settings = [view for view in settings if view is not permission]
    return permission, settings


def _iso_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def _text(value) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, dict):
        return str(value.get("markdown") or value.get("value") or value.get("text") or "")
    return ""


def _revision(body: dict) -> int:
    return zlib.crc32(json.dumps(body, sort_keys=True, default=str).encode())


# ── what a tool call did, and what an app asks, in Orca's item shapes ────────


def _call_changes(call: dict) -> list[dict]:
    """The files a call changes, as its bridge said them (saint_elmo_kit/tool_facts.py)."""
    changes = (call.get("_meta") or {}).get(CHANGES)
    return [c for c in changes if isinstance(c, dict) and isinstance(c.get("path"), str) and isinstance(c.get("patch"), str)
            ] if isinstance(changes, list) else []


def _patch(change: dict) -> dict:
    patch = change["patch"]
    return {"head": patch[:PATCH_HEAD], "truncated": len(patch) > PATCH_HEAD or change.get("truncated") is True,
            "byteLength": len(patch)}


def _call_output(call: dict) -> str:
    """What a call printed, as far as the chat holds it: a running one, so far."""
    return "\n".join(str(block.get("text") or "") for block in call.get("content") or []
                     if isinstance(block, dict) and block.get("type") == "text").strip("\n")


def _call_outcome(call: dict, output: str) -> dict:
    """How a finished call's test run went, in its output's own words (saint_elmo_kit/outcome.py)."""
    meta = call.get("_meta") or {}
    went = meta.get(OUTCOME) if meta.get(OUTPUT_CUT) is True else outcome(output)
    return {"outcome": went} if isinstance(went, str) else {}


def _call_pictures(call: dict) -> list[dict]:
    """The pictures a finished call gave back, as the page's image blocks (saint_elmo_kit/pictures.py)."""
    paths = [desktop_platform.path_from_uri(uri) for uri in pictures.in_result(call.get("content"))]
    return [{"type": "image-ref", "path": path} for path in paths if path]


def _asks(call: dict) -> list[str]:
    """The questions of a call that only asks the user something, as its bridge said them (saint_elmo_kit/tool_facts.py)."""
    words = (call.get("_meta") or {}).get(ASKS)
    return [one for one in words if isinstance(one, str)] if isinstance(words, list) else []


def _asked_row(questions: list[str], state: str) -> dict:
    """The row Orca's chats have for a question: what was asked."""
    return {"kind": "tool-call", "name": "AskUserQuestion", "state": state,
            "input": json.dumps({"questions": [{"question": words} for words in questions]}, ensure_ascii=False)}


def _call_items(call: dict, item_id: str, *, tool_details: bool) -> list[dict]:
    """A call's row; for one that changes files, a row per file, each its diff once the change is made."""
    status = call.get("status")
    failed = status == "completed" and call.get("success") is False
    state = "failed" if failed else TOOL_STATES.get(status, "running")
    name = call.get("displayName") or call.get("toolName")
    if (asks := _asks(call)) and state != "failed":
        return [{"itemId": item_id, "body": _asked_row(asks, state)}]
    changes = _call_changes(call)
    if asks:
        rows = [{"kind": "tool-call", "name": name, "state": state, "input": "\n".join(asks)}]
    elif changes:
        done = status == "completed" and not failed
        if any(change["path"] in str(name) for change in changes):  # the file is said beside the name, once
            name = call.get("toolName") or name
        rows = [{"kind": "diff", "path": change["path"], "patch": _patch(change)} if done else
                {"kind": "tool-call", "name": name, "state": state, "input": json.dumps({"path": change["path"]}, ensure_ascii=False)}
                for change in changes]
    else:
        said = call.get("toolInput") or _text(call.get("invocationMessage"))
        if call.get("toolName") == "execute":  # an ACP app's command: named as one, with what it runs beside it
            name, said = "execute", said or name
        elif status == "pending-confirmation" and (call.get("_meta") or {}).get(PLAN):  # the plan is on the card below it
            said = ""
        elif said and name and name.endswith(said):  # ACP gives a call one title, its name and its words: said once
            said = ""
        rows = [{"kind": "tool-call", "name": name, "state": state, "input": said}]
    output = _call_output(call) if status == "completed" else ""
    if rows[0]["kind"] == "tool-call" and status == "completed" and (output or tool_details):
        rows[0].update({"detailAvailable": True}, **({"outputChars": len(output)} if output else {}),
                       **_call_outcome(call, output))
    elif rows[0]["kind"] == "tool-call" and status == "running" and (printed := _call_output(call)):
        # What it prints while it runs is read when the row is open (home_tool_detail); the mark says there is more.
        rows[0].update({"detailAvailable": True, "printed": zlib.crc32(printed.encode())})
    if failed and output and rows[0]["kind"] == "tool-call" and (call.get("_meta") or {}).get(REFUSED):
        rows[0]["refused"] = output
    if status == "completed" and (made := (call.get("_meta") or {}).get(OPENED) or opened(call.get("toolInput") or _text(call.get("invocationMessage")), output)):
        rows[0]["pullRequests"] = made
    if status == "completed" and rows[0]["kind"] == "tool-call" and (found := (call.get("_meta") or {}).get(FOUND)):
        rows[0]["webSearchResults"] = found  # Orca's own name for them
    if status == "completed" and (seen := _call_pictures(call)):
        rows[0]["blocks"] = seen
    if status == "completed" and (shown := desktop_platform.path_from_uri(pages.in_result(call.get("content")))):
        rows[0]["page"] = {"id": shown}
    return [{"itemId": item_id if n == 0 else f"{item_id}:{n}", "body": row} for n, row in enumerate(rows)]


def _approval_choice(option: dict) -> dict:
    """One choice of an approval, with what the app itself says it is (ACP's kind) where its bridge passes that on, and
    marked as Orca's journal marks it where the user's words can go with it."""
    meta = option.get("_meta") or {}
    said, words = meta.get(ACP_KIND), meta.get(WORDS)
    return {"id": option.get("id"), "label": option.get("label"), "kind": option.get("kind"), **({"acpKind": said} if said else {}),
            **({"intent": "reject_once", "words": words} if words else {})}


def _asked_words(call: dict) -> dict:
    """What an approval says: its title (the bridge's own, or the shared words for what the tool does), all the call was given,
    whole, and why the app asks. What the app's own title says beside that stays, under the title."""
    meta, changes = call.get("_meta") or {}, _call_changes(call)
    own, said = _text(call.get("confirmationTitle")), _text(call.get("invocationMessage"))
    given = meta.get(GIVEN)
    detail = approval_words.arguments(given) if isinstance(given, dict) else call.get("toolInput")
    title = approval_words.PLAN_TITLE if meta.get(PLAN) else own or approval_words.title(call.get("toolName"), said, changes)
    left = approval_words.about(said, detail, changes) if not own and not meta.get(PLAN) and title != said else ""
    if left and not detail and not changes:
        detail, left = said, ""
    return {"title": title, "detail": detail or None, **({"description": left} if left else {}),
            **({"decisionReason": meta[ASKED_BECAUSE]} if meta.get(ASKED_BECAUSE) else {})}


def _question_id(turn_id, request: dict) -> str:
    return f"{turn_id}:{request.get('id')}:question"


def _question_body(request: dict, *, pending: bool) -> dict:
    """An app's question (AHP's input request) as Orca's question item, so the page draws it with the same card."""
    asked = [q for q in request.get("questions") or [] if isinstance(q, dict) and q.get("id")]
    questions = []
    for question in asked:
        kind = question.get("kind")
        words = question.get("message") or question.get("title") or request.get("message") or "Question"
        before = str(request.get("message") or "")  # a form's own words, joined to its first question (acp_dialect.py)
        before = before if before and not questions and words.startswith(before + "\n\n") else ""
        options = [{"id": o["id"], "label": o.get("label") or o["id"], **({"description": o["description"]} if o.get("description") else {})}
                   for o in (YES_NO if kind == "boolean" else question.get("options") or []) if isinstance(o, dict) and o.get("id")]
        typed = kind in ("text", "number", "integer") or question.get("allowFreeformInput") is True or not options
        given = question.get("defaultValue")
        questions.append({
            "id": question["id"], "question": words[len(before) + 2:] if before else words, "multiSelect": kind == "multi-select", "options": options,
            **({"introduction": before} if before else {}),
            **({"header": question["title"]} if question.get("title") else {}),
            **({"optional": True} if question.get("required") is False else {}),
            **({"freeTextQuestionId": question["id"],
                "freeTextInput": {"allowEmpty": question.get("required") is False,
                                  **({"multiline": True} if question.get("multiline") is True else {}),
                                  **({"placeholder": question["placeholder"]} if isinstance(question.get("placeholder"), str) else {}),
                                  **({"initialValue": str(given)} if kind in ("text", "number", "integer") and given is not None else {})}}
               if typed else {})})
    if not questions:  # only words (a page to visit, say): it can be read and dismissed
        questions = [{"id": str(request.get("id")), "question": request.get("message") or "Question", "multiSelect": False, "options": []}]
    return {"kind": "question", "questions": questions, "resolution": {"state": "pending" if pending else "resolved"}}


def asks_page(request: dict) -> bool:
    """Is this a page a server wants the user to visit (a sign-in), with nothing else to answer?"""
    return str(request.get("url") or "").startswith(("https://", "http://")) and not request.get("questions")


def _page_body(part: dict, *, running: bool) -> dict:
    """A page a server asked for as Orca's own item for one, so its card opens it where the user presses and its row says
    when they are through with it."""
    request, response = part["request"], part.get("response")
    chosen = next((choice for choice, answer in PAGE_ANSWERS.items() if answer == response), None)
    done = (request.get("_meta") or {}).get(PAGE_FINISHED)
    return {"kind": "approval", "title": approval_words.PAGE_TITLE, "description": request.get("message") or "", "detail": None,
            "subject": {"kind": "url", "url": request["url"], **({"completedAt": done} if done else {})},
            "options": [dict(choice) for choice in PAGE_CHOICES],
            "resolution": {"state": "resolved", "selectedOptionId": chosen} if chosen else
                          {"state": "pending" if running and not response else "cancelled"}}


def _request_body(part: dict, *, running: bool) -> dict:
    if asks_page(part["request"]):
        return _page_body(part, running=running)
    return _question_body(part["request"], pending=running and not part.get("response"))


def _waiting_request(state: dict, item_id: str) -> dict | None:
    """The input request part the user hasn't answered yet that this item is of."""
    active = state.get("activeTurn") or {}
    return next((p for p in active.get("responseParts") or [] if p.get("kind") == "inputRequest"
                 and not p.get("response") and _question_id(active.get("id"), p["request"]) == item_id), None)


def _given_answers(request: dict, answers: list[dict]) -> dict:
    """The card's answers ({questionId, optionIds, other?}) as AHP's, checked against what was asked."""
    asked = {q.get("id"): q for q in request.get("questions") or [] if isinstance(q, dict)}
    if len({a["questionId"] for a in answers}) != len(answers) or {a["questionId"] for a in answers} != set(asked):
        raise StaleQuestion(STALE_QUESTION)
    out = {}
    for answer in answers:
        question = asked[answer["questionId"]]
        kind, picked, other = question.get("kind"), answer.get("optionIds") or [], answer.get("other")
        offered = {o["id"] for o in (YES_NO if kind == "boolean" else question.get("options") or [])}
        if any(option not in offered for option in picked) or (len(picked) > 1 and kind != "multi-select"):
            raise StaleQuestion(STALE_QUESTION)
        typed = [other] if isinstance(other, str) and other.strip() else []
        if kind == "boolean" and picked:
            value = {"kind": "boolean", "value": picked[0] == "true"}
        elif kind == "multi-select":
            value = {"kind": "selected-many", "value": picked, **({"freeformValues": typed} if typed else {})}
        elif picked:
            value = {"kind": "selected", "value": picked[0]}
        elif kind in ("number", "integer") and typed:
            try:
                value = {"kind": "number", "value": int(other) if kind == "integer" else float(other)}
            except ValueError:
                raise OrcaCallError("Type a number.") from None
        elif typed or kind == "text" and other is not None:
            value = {"kind": "text", "value": other}
        else:
            out[answer["questionId"]] = {"state": "skipped"}
            continue
        out[answer["questionId"]] = {"state": "submitted", "value": value}
    return out


def _context_of(usage: dict | None, report: dict | None = None) -> tuple[dict | None, dict | None]:
    """The context wheel's numbers from a turn's usage, in the two shapes the page reads (as orca_chat.options_view).
    The app says the window (``_meta.contextWindow``) and, when it isn't the turn's input, what fills it
    (``_meta.contextTokens``); without a window there is nothing to show. ``report``: the app's own count of its context,
    part by part (the kit's ``context_report``), which wins."""
    if report:
        current = {"window": {"tokens": report["windowTokens"], "capturedAt": 0},
                   "used": {"kind": "report", "capturedAt": 0, **{key: report[key] for key in (
                       "model", "usedTokens", "windowTokens", "percentage", "categories")}}}
        return _context_view(current), {"current": current}
    meta = (usage or {}).get("_meta") or {}
    window = meta.get("contextWindow")
    used = meta.get("contextTokens", (usage or {}).get("inputTokens"))
    if any(isinstance(n, bool) or not isinstance(n, (int, float)) for n in (window, used)) or window <= 0 or used < 0:
        return None, None
    counts = {"inputTokens": used, "cacheCreationInputTokens": 0, "cacheReadInputTokens": 0,
              "outputTokens": (usage or {}).get("outputTokens") or 0}
    current = {"window": {"tokens": window, "capturedAt": 0}, "used": {"kind": "estimate", "usage": counts, "capturedAt": 0}}
    return _context_view(current), {"current": current}


class StaleQuestion(OrcaCallError):
    """The question isn't the one the user saw: answered elsewhere, changed, or ended with its turn."""


class HomesChat:
    def __init__(self, orca, homes: Homes) -> None:
        self._orca = orca
        self._homes = homes
        self._crews: dict[str, tuple[float, dict]] = {}
        self._crews_last: dict[str, dict] = {}  # each home's last answer, kept while a newer one is on its way
        self._crew_links: dict[str, tuple[object, bool]] = {}  # home -> the connection asked on, and whether it answers
        self._tellings: dict[str, tuple[str | None, int]] = {}  # chat -> its newest turn, and which telling that is
        #: The engine's Layers (doors.py sets it): its defaults per app mark and pin the chat's default model/effort.
        self.layers = None

    def __getattr__(self, name):
        return getattr(self._orca, name)

    # ── which home ───────────────────────────────────────────────────────────

    def _home(self, session_id: str):
        split = split_chat_id(session_id)
        if split is None:
            return None, None, None
        home_id, session = split
        home = self._homes.connected(home_id)
        if home is None:
            raise self._homes.refusal(home_id)
        return home_id, home, session

    async def _chat_state(self, home, session: str, *, for_row: bool = False) -> tuple[str, dict]:
        """``for_row``: read for the chat's row in the list. Nobody opened it."""
        client = home.link.client
        try:
            if session not in client.states:
                await client.subscribe(session)
            state = client.states.get(session) or {}
            channel = state.get("defaultChat") or ((state.get("chats") or [{}])[0] or {}).get("resource")
            if not channel:
                raise OrcaCallError("The home's session has no chat.")
            if channel not in client.states:
                await client.subscribe(channel, **({"_meta": {FOR_ROW: True}} if for_row else {}))
        except (HomeRpcError, TimeoutError) as exc:
            if isinstance(exc, TimeoutError) or exc.message == NO_ANSWER:
                raise NoAnswerYet(f"{home.name} didn’t answer") from exc
            # The app couldn't open the chat (an ACP agent refusing session/load, say): its words, never a crash.
            raise OrcaCallError(f"The app couldn't open this chat: {exc.message or exc}") from exc
        except ConnectionError as exc:
            raise self._homes.refusal(home.id) from exc
        return channel, client.states.get(channel) or {}

    def _refuse(self, home_id: str, what: str) -> str | None:
        if self._homes.allows(home_id, what):
            return None
        home = self._homes.connected(home_id)
        return HELD_BACK.format(home=home.name if home else home_id)

    @staticmethod
    def _read_only(home, session: str, state: dict) -> str | None:
        """A chat its app marks read-only (``interactivity: "read-only"``), and nothing else. Zero rules: Fire
        decides nothing about who may write a chat; the app says, and it's shown as it says."""
        if state.get("interactivity") == "read-only":
            return "Read-only here"
        return None

    # ── reads ────────────────────────────────────────────────────────────────

    def home_chats(self) -> list[ChatInfo]:
        chats = []
        for home_id, home in self._homes.homes.items():
            if self._homes.connected(home_id) is None:
                continue
            agent = (home.entry or {}).get("agent") or home_id
            for summary in home.link.sessions.values():
                if (summary.get("_meta") or {}).get("saint-elmo/check"):
                    continue
                state, _ = tree_state(summary)
                chats.append(ChatInfo(session_id=chat_id(home_id, summary["resource"]),
                                      title=short_title(summary.get("title")), agent=agent,
                                      worktree=_folder(summary), state=state, is_active=False))
        return chats

    async def list_chats(self) -> list[ChatInfo]:
        """Orca's chats and every connected home's. Orca off or away never takes the other apps' chats with it (the lane
        selects from this list)."""
        try:
            orca = await self._orca.list_chats()
        except OrcaUnavailable:
            orca = []
        return orca + self.home_chats()

    async def history(self, session_id: str, limit: int = 30) -> dict:
        home_id, home, session = self._home(session_id)
        if home is None:
            return await self._orca.history(session_id, limit)
        _, state = await self._chat_state(home, session)
        return {**page_of(state, limit, tool_details=self._tool_details(home), app=home.name), "telling": self._telling(session_id, state)}

    def _telling(self, session_id: str, state: dict) -> int:
        """Which telling of this chat its turns are from. An app that starts again reads its chats from its own files,
        and the same turns come back under other ids: then this number changes, and whoever holds the chat's items lets
        the old ones go. The newest turn seen says it: it is still there, or this is another telling."""
        turns = [*(state.get("turns") or []), *filter(None, (state.get("activeTurn"),))]
        newest, telling = self._tellings.get(session_id, (None, 0))
        if turns:
            if newest is not None and turns[-1].get("id") != newest and all(turn.get("id") != newest for turn in reversed(turns)):
                telling += 1
            self._tellings[session_id] = turns[-1].get("id"), telling
        elif newest is not None:  # back to before the first message
            telling += 1
            self._tellings[session_id] = None, telling
        return telling

    @staticmethod
    def _tool_details(home):
        return (home.link.client.profile or {}).get("toolDetails") == 1

    async def home_tool_detail(self, session_id: str, item_id: str) -> dict | None:
        """What one row of this chat opens to: a changed file's whole patch, or what the call printed. The app is asked
        when it keeps its tools' detail (Copilot); otherwise it is what the chat itself holds."""
        _, home, session = self._home(session_id)
        if home is None:
            return None
        _, state = await self._chat_state(home, session)
        for turn in [*(state.get("turns") or []), state.get("activeTurn")]:
            if not turn or not item_id.startswith(f"{turn.get('id')}:"):
                continue
            for part in turn.get("responseParts") or []:
                call = (part.get("toolCall") or {}) if part.get("kind") == "toolCall" else {}
                rows = _call_items(call, f"{turn['id']}:{call['toolCallId']}", tool_details=False) if call.get("toolCallId") else []
                at = next((n for n, row in enumerate(rows) if row["itemId"] == item_id), None)
                if at is not None:
                    return await self._call_detail(home, session, call, at if rows[at]["body"]["kind"] == "diff" else None)
        return None

    async def _call_detail(self, home, session: str, call: dict, file: int | None) -> dict | None:
        if file is not None:
            change = _call_changes(call)[file]
            return {"text": change["patch"], "partial": change.get("truncated") is True}
        if call.get("status") == "running":  # what it printed so far: only the chat has that
            printed = _call_output(call)
            return {"text": printed, "partial": False} if printed else None
        if self._tool_details(home):
            try:
                detail = await home.link.client.request("x-saint-elmo/toolDetail", {"session": session, "toolCallId": call["toolCallId"]})
            except (HomeRpcError, ConnectionError, TimeoutError) as exc:
                raise OrcaCallError("No details from the app") from exc
            if not isinstance(detail, dict) or not isinstance(detail.get("text"), str):
                return None
            return {"text": detail["text"], "partial": detail.get("partial") is True}
        output = _call_output(call) if call.get("status") == "completed" else ""
        return {"text": output, "partial": (call.get("_meta") or {}).get(OUTPUT_CUT) is True} if output else None

    # ── the chat navigator's reads, from the engine's mirror (the whole chat channel) ──

    async def home_outline(self, session_id: str) -> dict | None:
        """A home chat's outline, as Orca's conversationOutline answers it: every user message, oldest first, with a
        preview and its reply's opening. Read from the engine's mirror, so it never goes to Orca. None: not a home chat."""
        home_id, home, session = self._home(session_id)
        if home is None:
            return None
        _, state = await self._chat_state(home, session)
        entries, replies = [], {}
        for item in page_of(state, 0)["items"]:
            body = item.get("body") or {}
            turn = (item.get("turnScope") or {}).get("turnItemId")
            text = "".join(str(b.get("text") or "") for b in body.get("blocks") or [] if isinstance(b, dict))
            if body.get("kind") == "message" and body.get("role") == "user":
                entries.append({"itemId": item["itemId"], "sequence": item["sequence"], "preview": text[:200],
                                "imageCount": sum(b.get("type") == "image-ref" for b in body["blocks"]), **({"turnKey": turn} if turn else {})})
            elif body.get("kind") == "message" and body.get("role") == "assistant" and turn and text and turn not in replies:
                replies[turn] = text[:200]
        for entry in entries:
            if entry.get("turnKey") in replies:
                entry["reply"] = replies[entry["turnKey"]]
        return {"sessionId": session_id, "entries": entries, "omittedEntries": 0}

    async def home_older(self, session_id: str, before: int, limit: int) -> dict | None:
        """A home chat's items just before a sequence, oldest first, from the engine's mirror (the navigator's jump and
        "Load earlier"), shaped as navigator.older_page's. None: not a home chat."""
        from fire_engine.orca_chat import normalize_item

        home_id, home, session = self._home(session_id)
        if home is None:
            return None
        _, state = await self._chat_state(home, session)
        older = [i for i in page_of(state, 0, tool_details=self._tool_details(home))["items"]
                 if i["sequence"] < int(before)]
        chunk = older[-max(1, min(int(limit), 200)):]
        return {"sessionId": session_id, "items": [normalize_item(i) for i in chunk], "hasOlder": len(older) > len(chunk),
                "oldestSequence": chunk[0]["sequence"] if chunk else None}

    # ── who runs whom (x-saint-elmo/crew) ──────────────────────────────────

    def invalidate_crew(self, home_id: str) -> None:
        self._crews.pop(home_id, None)

    async def crews(self, *, max_age: float = CREW_TTL_S) -> dict[str, dict]:
        """Each connected home's crew, for the homes that offer it (passed and granted), keyed by the panel's ids:
        ``{<home>~<id>: CrewSnapshot}``, every id in the rows mapped to ``<home>~<id>``, rows marked source "home"."""
        out: dict[str, dict] = {}
        for home_id in list(self._homes.homes):
            out.update(await self.home_crews(home_id, max_age=max_age))
        return out

    async def home_crews(self, home_id: str, *, max_age: float = CREW_TTL_S) -> dict[str, dict]:
        """One home's part of ``crews``."""
        home = self._homes.connected(home_id)
        if home is None or not self._homes.allows(home_id, "crew"):
            return {}
        cached = self._crews.get(home_id)
        if cached is None or time.monotonic() - cached[0] >= max_age:
            cached = self._crews[home_id] = (time.monotonic(), await self._home_crew(home_id, home))
            self._crews_last[home_id] = cached[1]
        return cached[1]

    def crews_so_far(self) -> dict[str, dict]:
        """``crews`` as the connected homes last answered, at once: names don't wait for who runs whom."""
        return {chat: snapshot for home_id, crew in self._crews_last.items()
                if self._homes.connected(home_id) is not None and self._homes.allows(home_id, "crew")
                for chat, snapshot in crew.items()}

    async def _home_crew(self, home_id: str, home) -> dict[str, dict]:
        """Every listed chat is asked, a few at a time. When the first few leave the question unanswered, the app isn't
        asked again for as long as this connection lasts: waiting out every chat's question took 37 s at a start."""
        link = home.link
        asked, answers_here = self._crew_links.get(home_id, (None, False))
        if asked is link and not answers_here:
            return {}
        listed = [uri for uri, summary in link.sessions.items()
                  if uri.startswith("ahp-session:/") and not ((summary or {}).get("_meta") or {}).get("saint-elmo/check")]
        gate = asyncio.Semaphore(CREW_AT_ONCE)
        silent = object()

        async def ask(uri: str):
            # One chat per session (the contract): ahp-session:/<id> holds ahp-chat:/<id>.
            channel = "ahp-chat:/" + uri.split(":/", 1)[1]
            async with gate:
                try:
                    answer = await asyncio.wait_for(link.client.request("x-saint-elmo/crew", {"channel": channel}),
                                                    CREW_TIMEOUT_S)
                except TimeoutError:
                    return uri, silent
                except Exception as exc:  # a busy or refusing chat: no crew rather than a wrong one
                    logger.info("homes: %s did not answer the crew of %s (%s)", home_id, uri, exc)
                    return uri, None
            return uri, answer

        listed = sorted(listed, key=lambda uri: is_helper(link.sessions.get(uri)))[:CREW_MAX_CHATS]  # no chat waits for them
        answers = await asyncio.gather(*(ask(uri) for uri in listed[:CREW_AT_ONCE]))
        if answers and all(answer is silent for _, answer in answers):
            if asked is link:  # it did answer before: busy now, so what it last said stands
                return self._crews_last.get(home_id, {})
            self._crew_links[home_id] = (link, False)
            logger.warning("homes: %s leaves the question who runs whom unanswered; not asked again on this connection",
                           home_id)
            return {}
        self._crew_links[home_id] = (link, True)
        answers += await asyncio.gather(*(ask(uri) for uri in listed[CREW_AT_ONCE:]))
        unanswered = sum(answer is silent for _, answer in answers)
        if unanswered:
            logger.info("homes: %s did not answer the crew of %s of %s chats", home_id, unanswered, len(answers))
        out: dict[str, dict] = {}
        for uri, answer in answers:
            snapshot = _crew_in_panel_ids(home_id, None if answer is silent else answer)
            if snapshot is not None:
                out[chat_id(home_id, uri)] = snapshot
        return out

    async def item_at(self, session_id: str, sequence: int) -> dict | None:
        if split_chat_id(session_id) is None:
            return await self._orca.item_at(session_id, sequence)
        page = await self.history(session_id, 10_000)
        return next((i for i in page["items"] if i.get("sequence") == sequence), None)

    async def chat_options(self, session_id: str, *, for_row: bool = False) -> dict:
        home_id, home, session = self._home(session_id)
        if home is None:
            return await self._orca.chat_options(session_id)
        _, state = await self._chat_state(home, session, for_row=for_row)
        return self._options_view(session_id, home_id, home, session, state)

    async def chat_options_summary(self, session_id: str) -> dict:
        if split_chat_id(session_id) is None:
            read = getattr(self._orca, "chat_options_summary", self._orca.chat_options)
            return await read(session_id)
        return await self.chat_options(session_id, for_row=True)

    def mirrored_options(self, home_id: str) -> dict[str, dict]:
        """Options of the chats already mirrored by the home link, with no new subscriptions."""
        home = self._homes.connected(home_id)
        if home is None:
            return {}
        states = home.link.client.states
        views = {}
        for session in home.link.sessions.keys() & states.keys():
            state = states[session]
            channel = state.get("defaultChat") or ((state.get("chats") or [{}])[0] or {}).get("resource")
            if channel in states:
                session_id = chat_id(home_id, session)
                views[session_id] = self._options_view(session_id, home_id, home, session, states[channel])
        return views

    def _options_view(self, session_id: str, home_id: str, home, session: str, state: dict) -> dict:
        root = home.link.client.states.get("ahp-root://") or {}
        props = ((state.get("config") or {}).get("schema") or {}).get("properties") or {}
        # The Effort row: the chat's own effort setting, its values and labels (every model offers the same ones).
        effort = props.get("effort") if isinstance(props.get("effort"), dict) else {}
        efforts = _choices(effort)
        # The default for new chats of this app: Fire's pin (fire_engine/app_defaults.py), else the app's own.
        scope = self.layers.chat_scope(session_id) if self.layers is not None else None
        if scope and self.layers.app_holds_default(home):  # the app saves any model set on it as its own (Cursor)
            scope = None
        pinned = self.layers.defaults.get(scope) if scope else {}
        listed = [m for agent in root.get("agents") or [] for m in agent.get("models") or []]
        own = isinstance(props.get("model"), dict) and props["model"].get(OWN_MODELS) is True
        if own:  # the chat runs on another provider than a new chat would: its models, and no default to pin
            listed, scope = [{"id": m["value"], "name": m["label"]} for m in _choices(props["model"])], None
        ids = [m.get("id") for m in listed]
        app_default = next((a.get("_meta", {}).get("saint-elmo/defaultModel") for a in root.get("agents") or []
                            if isinstance(a.get("_meta"), dict) and a["_meta"].get("saint-elmo/defaultModel")), None)
        default_model = pinned.get("model") if pinned.get("model") in ids else app_default if app_default in ids else None
        default_effort = pinned.get("effort") if pinned.get("effort") in [e["value"] for e in efforts] else effort.get("default")
        models = [{"id": m.get("id"), "label": m.get("name") or m.get("id"),
                   "isDefault": m.get("id") == default_model if default_model else i == 0 and not own,
                   "efforts": [e["value"] for e in efforts], "effortOptions": efforts,
                   "defaultEffort": default_effort, "description": None, "supportsFastMode": False}
                  for i, m in enumerate(listed)]
        values = (state.get("config") or {}).get("values") or {}
        # Orca's permission chip and the rest of the app's settings, from the chat's own config.
        writable = self._read_only(home, session, state) is None
        permission, settings = chat_settings_view(state, writable=writable)
        usage = turn_id = None
        turns = [*(state.get("turns") or []), *([state["activeTurn"]] if state.get("activeTurn") else [])]
        for turn in reversed(turns):
            if turn.get("usage"):
                usage, turn_id = turn["usage"], turn.get("id")
                break
        # The app's own count belongs to the turn it was taken after: a later turn's numbers are newer.
        report = ((home.link.sessions.get(session) or {}).get("_meta") or {}).get("saint-elmo/context")
        context, context_usage = _context_of(usage, report if report and report.get("turn") == turn_id else None)
        return {"sessionId": session_id, "agent": (home.entry or {}).get("agent") or home_id,
                "model": values.get("model"), "effort": values.get("effort"), "fastMode": None,
                **({"modelEditable": False} if not writable else {}),
                "permissionMode": values.get("permissions") or values.get("permissionMode"),
                "reportedPermissionMode": None, "permissionModes": [], "interactionMode": None, "planSupported": False,
                "models": models, "context": context, "contextUsage": context_usage, "acceptsImages": False,
                "permission": permission, "settings": settings,
                # The model menu's "make default" pins: Fire's own default per app (never the app's settings).
                **({"pinsDefault": True, "pinned": pinned} if scope and self._homes.allows(home_id, "models") else {}),
                **({"usage": usage} if usage else {})}

    async def chat_where(self, session_id: str) -> dict:
        home_id, home, session = self._home(session_id)
        if home is None:
            return await self._orca.chat_where(session_id)
        summary = home.link.sessions.get(session) or {}
        # Read-only chats carry on here: whether a send goes into a live copy (the app offers ``continue``), or the
        # composer says in one quiet line that it can't.
        channel, state = await self._chat_state(home, session)
        read_only = self._read_only(home, session, state)
        location = {}
        if self._homes.allows(home_id, "where"):
            try:
                reply = await home.link.client.request("x-saint-elmo/where", {"channel": channel}, timeout_s=3)
                if isinstance(reply, dict):
                    location = {key: value for key, value in reply.items() if isinstance(value, str)}
            except (HomeRpcError, ConnectionClosed, OSError):
                pass  # The session summary still supplies the folder when the optional read fails.
        path = location.get("path") or _folder(summary) or None
        name = path or location.get("checkout") or ""
        folder = PurePosixPath(name.replace("\\", "/"))
        checkout = folder.name or ("Root" if folder.anchor else None)
        # A live copy names the chat it continues (its bridge's ``saint-elmo/continues``), so its line says so for as
        # long as it's open: "Carried on in a live copy of …; the app's own chat is untouched."
        source = (summary.get("_meta") or {}).get("saint-elmo/continues")
        continues = None
        if isinstance(source, str) and source.startswith("ahp-session:/"):
            origin = home.link.sessions.get(source) or {}
            continues = {"sessionId": chat_id(home_id, source), "title": short_title(origin.get("title"), "a chat"),
                         "app": str((home.entry or {}).get("name") or home_id)}
        return {"sessionId": session_id, "machine": None, "checkout": checkout,
                "kind": None, "path": path, "branch": location.get("branch"), "head": location.get("head"),
                "worktreeId": location.get("worktreeId"), "home": home_id, "readOnly": read_only,
                "carriesOn": bool(read_only) and self._homes.allows(home_id, "continue"), "continues": continues}

    async def read_only_reason(self, session_id: str) -> str | None:
        """Why a send to this chat of another app is refused (one writer per chat), in words; None when it can be
        written to, or for Orca's own chats."""
        home_id, home, session = self._home(session_id)
        if home is None:
            return None
        _, state = await self._chat_state(home, session)
        return self._read_only(home, session, state)

    # ── writes ───────────────────────────────────────────────────────────────

    async def queue_follow_ups(self) -> bool:
        return await self._orca.queue_follow_ups()

    async def send(self, session_id: str, text: str, *, queue: bool = False, attachments: list | None = None) -> SendReceipt:
        try:
            home_id, home, session = self._home(session_id)
        except OrcaCallError as exc:
            return SendReceipt(ok=False, client_operation_id="", user_item_id="", error=str(exc), worded=True)
        if home is None:
            if attachments:
                return await self._orca.send(session_id, text, queue=queue, attachments=attachments)
            return await self._orca.send(session_id, text, queue=queue)
        refusal = self._refuse(home_id, "drive")
        blocks: list[dict] = []
        if refusal is None and attachments:
            # Every layer for any app (fire_engine/homes/layers.py): the files go as AHP's Message.attachments, only
            # this chat's own uploads or files of its folder, and only when its app takes attachments.
            layers = getattr(self, "layers", None)
            if layers is None or not self._homes.allows(home_id, "attachments"):
                refusal = HELD_BACK.format(home=home.name)
            else:
                blocks = layers.attachment_blocks(session_id, attachments)
                if not blocks:
                    refusal = "None of those files belong to this chat, so nothing was sent."
        if refusal:
            return SendReceipt(ok=False, client_operation_id="", user_item_id="", error=refusal, worded=True)
        channel, state = await self._chat_state(home, session)
        refusal = self._read_only(home, session, state)
        if refusal:
            return SendReceipt(ok=False, client_operation_id="", user_item_id="", error=refusal, worded=True)
        message = {"text": text, "origin": {"kind": "user"}, **({"attachments": blocks} if blocks else {})}
        client = home.link.client
        turn_id = f"me-{uuid.uuid4().hex[:12]}"
        waiting = bool(state.get("activeTurn"))
        steer = waiting and not queue and self._homes.allows(home_id, "steer")
        action = ({"type": "chat/pendingMessageSet", "kind": "steering" if steer else "queued", "id": turn_id,
                   "message": message} if waiting else
                  {"type": "chat/turnStarted", "turnId": turn_id, "startedAt": _iso_now(), "message": message})
        seq = await client.dispatch(channel, action)
        try:
            echo = await _confirm_write(client, seq, "sending the prompt", 80 if not waiting else 15)
        except OrcaCallError as exc:
            return SendReceipt(ok=False, client_operation_id=f"{home_id}:{seq}", user_item_id="", error=str(exc), worded=True)
        native_item = ((echo.get("action") or {}).get("_meta") or {}).get("saint-elmo/userItemId")
        return SendReceipt(ok=True, client_operation_id=f"{home_id}:{seq}",
                           user_item_id=native_item if isinstance(native_item, str) else f"{turn_id}:user",
                           error=None, queued={"messageId": turn_id, "state": "waiting"} if waiting and not steer else None)

    async def cancel(self, session_id: str) -> dict:
        home_id, home, session = self._home(session_id)
        if home is None:
            return await self._orca.cancel(session_id)
        refusal = self._refuse(home_id, "drive")
        if refusal:
            raise OrcaCallError(refusal)
        channel, state = await self._chat_state(home, session)
        refusal = self._read_only(home, session, state)
        if refusal:
            raise OrcaCallError(refusal)
        active = state.get("activeTurn")
        if not active:
            return {"value": {"cancelled": False}}
        # AHP requires the turn's duration on chat/turnCancelled (a bridge on AHP's reducers can't apply it without one):
        # from the turn's own start, as the check sends it.
        started = _ms(active.get("startedAt"))
        duration = max(0, int(time.time() * 1000) - started) if started else 0
        client = home.link.client
        turn_id = active["id"]
        seq = await client.dispatch(channel, {"type": "chat/turnCancelled", "turnId": turn_id, "duration": duration})

        def stopped(c):
            return any(turn.get("id") == turn_id and turn.get("state") == "cancelled"
                       for turn in (c.states.get(channel) or {}).get("turns") or [])

        await _confirm_write(client, seq, "stopping the turn", 18, stopped)
        return {"value": {"cancelled": True}}

    async def rewinds(self, session_id: str) -> bool:
        """Whether this home chat's app goes back to an earlier message: its bridge says so (``rewind`` in its profile)."""
        _, home, session = self._home(session_id)
        if home is None or (home.link.client.profile or {}).get("rewind") != 1:
            return False
        _, state = await self._chat_state(home, session)
        return self._read_only(home, session, state) is None

    async def rewind(self, session_id: str, item_id: str) -> dict:
        """Back to before the user's message ``item_id``, by the app's own call: its bridge asks the app, and says the turns
        that stay (AHP's chat/truncated: up to and including ``turnId``, or none)."""
        home_id, home, session = self._home(session_id)
        refusal = self._refuse(home_id, "drive")
        if refusal:
            raise OrcaCallError(refusal)
        if not await self.rewinds(session_id):
            raise OrcaCallError("Not available here")
        channel, state = await self._chat_state(home, session)
        if state.get("activeTurn"):
            raise OrcaCallError("A turn is already running.")
        turns = state.get("turns") or []
        at = next((n for n, turn in enumerate(turns) if _message_id(turn) == (item_id, "user")), None)
        if at is None:
            raise OrcaCallError("That message is no longer here.")
        client = home.link.client
        seq = await client.dispatch(channel, {"type": "chat/truncated", **({"turnId": turns[at - 1]["id"]} if at else {})})
        await _confirm_write(client, seq, "going back", REWIND_ECHO_S)
        return {"itemId": item_id, "epoch": "home"}

    async def goal(self, session_id: str) -> dict | None:
        """The goal of a home chat whose app takes one here (``goal`` in its bridge's profile): {"current": the goal or None};
        None for every other chat."""
        _, home, session = self._home(session_id)
        if home is None or (home.link.client.profile or {}).get("goal") != 1:
            return None
        _, state = await self._chat_state(home, session)
        return None if self._read_only(home, session, state) else {"current": goal_in(state)}

    async def change_goal(self, session_id: str, change: dict) -> dict:
        """Set, pause, go on with or clear the goal: the app does it, and says what became of it in the chat."""
        home_id, home, _ = self._home(session_id)
        refusal = self._refuse(home_id, "drive")
        if refusal:
            raise OrcaCallError(refusal)
        if await self.goal(session_id) is None:
            raise OrcaCallError("Not available here")
        channel, _ = await self._chat_state(home, split_chat_id(session_id)[1])
        try:
            await asyncio.wait_for(home.link.client.request("x-saint-elmo/goal", {"channel": channel, "change": change}), GOAL_S)
        except HomeRpcError as exc:
            raise OrcaCallError(str(exc.message or exc)) from exc
        return {"ok": True}

    async def page(self, session_id: str, page: str, ask: dict) -> dict:
        """The chart or small page of a call, or what the page asks of its app's server (saint_elmo_kit/pages.py)."""
        home_id, home, session = self._home(session_id)
        if home is None:
            return await self._orca.page(session_id, page, ask)
        if "call" in ask and (refusal := self._refuse(home_id, "drive")):
            raise OrcaCallError(refusal)
        channel, _ = await self._chat_state(home, session)
        try:
            return await asyncio.wait_for(home.link.client.request(
                pages.METHOD, {"channel": channel, "uri": desktop_platform.file_uri(page), **ask}, timeout_s=PAGE_S), PAGE_S)
        except HomeRpcError as exc:
            raise OrcaCallError(str(exc.message or exc)) from exc

    async def respond_approval(self, session_id: str, item_id: str, expected_revision: int, option_id: str, *, words: str = "") -> dict:
        home_id, home, session = self._home(session_id)
        if home is None:
            return await self._orca.respond_approval(session_id, item_id, expected_revision, option_id, words=words)
        refusal = self._refuse(home_id, "answer")
        if refusal:
            raise OrcaCallError(refusal)
        channel, state = await self._chat_state(home, session)
        refusal = self._read_only(home, session, state)
        if refusal:
            raise OrcaCallError(refusal)
        client = home.link.client
        if (part := _waiting_request(state, item_id)) and asks_page(part["request"]):
            if option_id not in PAGE_ANSWERS:
                raise OrcaCallError("That approval choice is no longer available.")
            seq = await client.dispatch(channel, {"type": "chat/inputCompleted", "requestId": part["request"]["id"],
                                                  "response": PAGE_ANSWERS[option_id]})
            await _confirm_write(client, seq, "the approval answer", SETTING_ECHO_S)
            return {"value": {"ok": True}}
        active = state.get("activeTurn") or {}
        call = next((p.get("toolCall") for p in active.get("responseParts") or []
                     if p.get("kind") == "toolCall" and f"{active.get('id')}:{(p.get('toolCall') or {}).get('toolCallId')}:approval" == item_id), None)
        if not call or call.get("status") != "pending-confirmation":
            raise OrcaCallError("That approval is no longer waiting.")
        option = next((o for o in call.get("options") or [] if o.get("id") == option_id), None)
        if option is None:
            raise OrcaCallError("That approval choice is no longer available.")
        seq = await client.dispatch(channel, {"type": "chat/toolCallConfirmed", "turnId": active["id"],
                                               "toolCallId": call["toolCallId"], "approved": option.get("kind", "approve") == "approve",
                                               "confirmed": "user-action", "selectedOptionId": option_id,
                                               **({"reasonMessage": words} if words else {})})
        await _confirm_write(client, seq, "the approval answer", SETTING_ECHO_S)
        return {"value": {"ok": True}}

    async def respond_question(self, session_id: str, item_id: str, expected_revision: int, answers: list[dict] | None) -> dict:
        """The user's answer to a question this home chat's app is waiting on; ``answers`` None cancels the question.
        One that has changed, was answered elsewhere or ended with its turn is refused, with nothing sent."""
        home_id, home, session = self._home(session_id)
        if home is None:
            raise StaleQuestion(STALE_QUESTION)
        refusal = self._refuse(home_id, "answer")
        if refusal:
            raise OrcaCallError(refusal)
        channel, state = await self._chat_state(home, session)
        refusal = self._read_only(home, session, state)
        if refusal:
            raise OrcaCallError(refusal)
        part = _waiting_request(state, item_id)
        if part is None or _revision(_request_body(part, running=True)) != expected_revision:
            raise StaleQuestion(STALE_QUESTION)
        request = part["request"]
        given = _given_answers(request, answers) if answers is not None else None
        # A local sign-in question (acp_dialect.link_question) opens in the bridge.
        activation = {}
        if given and given.get("answer", {}).get("value", {}).get("value") == "accept" and any(
                choice.get("id") == "accept" and str(choice.get("description")).startswith(("https://", "http://"))
                for q in request.get("questions") or [] if q.get("id") == "answer" for choice in q.get("options") or []):
            activation = await desktop_platform.activation_for_bridge(home)
        client = home.link.client
        seq = await client.dispatch(channel, {"type": "chat/inputCompleted", "requestId": request["id"], **activation,
                                              "response": "cancel" if given is None else "accept",
                                              **({"answers": given} if given is not None else {})})
        await _confirm_write(client, seq, "the answer", SETTING_ECHO_S)
        return {"cancelled": True} if given is None else {"ok": True}

    async def queued_message(self, session_id: str, action: str, message_id: str, fields: dict | None = None) -> dict:
        home_id, home, session = self._home(session_id)
        if home is None:
            return await self._orca.queued_message(session_id, action, message_id, fields)
        refusal = self._refuse(home_id, "drive")
        if refusal:
            raise OrcaCallError(refusal)
        channel, state = await self._chat_state(home, session)
        refusal = self._read_only(home, session, state)
        if refusal:
            raise OrcaCallError(refusal)
        waiting = next((m for m in state.get("queuedMessages") or [] if m.get("id") == message_id), None)
        if action == "delete" and waiting:
            await home.link.client.dispatch(channel, {"type": "chat/pendingMessageRemoved", "kind": waiting.get("kind", "queued"),
                                                      "id": message_id})
            return {"value": {"ok": True}}
        if action == "resume" and self._homes.allows(home_id, "queuePause"):  # Resume after a Stop (queuePause)
            await asyncio.wait_for(home.link.client.request("x-saint-elmo/queueResume", {"channel": channel}), 15.0)
            return {"value": {"ok": True}}
        # Into the running turn, for an app that takes words there; with nothing running it is the next turn, for any app.
        if action == "send" and waiting and (self._homes.allows(home_id, "steer") or not state.get("activeTurn")):
            await home.link.client.dispatch(channel, {"type": "chat/pendingMessageSet", "kind": "steering",
                                                      "id": message_id, "message": waiting.get("message")})
            return {"value": {"ok": True}}
        if action in ("edit-hold", "update", "move") and self._homes.allows(home_id, "queueEdit"):
            return {"value": {"status": await self._edit_queue(home.link.client, channel, session_id, state, message_id, action, fields or {})}
                    | ({"fingerprint": _queued_fingerprint(session_id, waiting)} if action == "edit-hold" and waiting else {})}
        raise OrcaCallError(f"{home.name} doesn't take that from Fire yet.")

    async def _edit_queue(self, client, channel: str, session_id: str, state: dict, message_id: str, action: str, fields: dict) -> str:
        """A waiting card's edit in place and its move, as Orca answers them. An app holds nothing back while a card is
        edited: Save says the words it began from, so a message that changed or left the queue meanwhile isn't overwritten."""
        queued = [m for m in state.get("queuedMessages") or [] if m.get("kind", "queued") == "queued"]
        waiting = next((m for m in queued if m.get("id") == message_id), None)
        if waiting is None:
            return "gone"
        expected = fields.get("expectedBodyFingerprint")
        if expected is not None and expected != _queued_fingerprint(session_id, waiting):
            return "changed"
        if action == "edit-hold":
            return "released" if fields.get("action") == "release" else "held"
        if action == "update":
            message = {**(waiting.get("message") or {}), "text": str(fields.get("text") or "")}
            change, done = {"type": "chat/pendingMessageSet", "kind": "queued", "id": message_id, "message": message}, "updated"
        else:
            order = [m["id"] for m in queued if m["id"] != message_id]
            anchor = fields.get("afterMessageId") or fields.get("beforeMessageId")
            if anchor is not None and anchor not in order:
                return "changed"
            order.insert(len(order) if anchor is None else order.index(anchor) + bool(fields.get("afterMessageId")), message_id)
            if order == [m["id"] for m in queued]:
                return "unchanged"
            change, done = {"type": "chat/queuedMessagesReordered", "order": order}, "moved"
        await _confirm_write(client, await client.dispatch(channel, change), "the change to the queue", SETTING_ECHO_S)
        return done

    async def set_chat_option(self, session_id: str, key: str, value: str) -> dict:
        home_id, home, session = self._home(session_id)
        if home is None:
            return await self._orca.set_chat_option(session_id, key, value)
        if key in ("default:model", "default:effort"):  # a pin: Fire's default for this app's new chats, not the chat's
            return await self._pin_default(session_id, key.partition(":")[2], value)
        refusal = self._refuse(home_id, "settings")
        if refusal:
            raise OrcaCallError(refusal)
        channel, state = await self._chat_state(home, session)
        refusal = self._read_only(home, session, state)
        if refusal:
            raise OrcaCallError(refusal)
        if key == "permissionMode":  # Orca's chip's key: the chat's own permission setting, as its app names it
            permission, _ = chat_settings_view(state, writable=True)
            key = permission["key"] if permission else key
        client = home.link.client
        seq = await client.dispatch(channel, {"type": "chat/configChanged", "config": {key: value}})
        if key == "remember:model":
            await _confirm_write(client, seq, "saving the model", 40)
            return {"ok": True, "key": key, "value": value, "options": await self.chat_options(session_id)}
        # The app's answer is what counts: its refusal comes back in its own words; no echo in time is a yes.
        try:
            echo = (await client.wait_for(lambda c: c.echo_of(seq), SETTING_ECHO_S))[0]
        except asyncio.TimeoutError:
            echo = {}
        if echo.get("rejectionReason"):
            raise OptionRefused(str(echo["rejectionReason"]), by_orca=True)
        return {"ok": True, "key": key, "value": value, "options": await self.chat_options(session_id)}

    async def _pin_default(self, session_id: str, key: str, value: str) -> dict:
        """Make the chat's model (or effort) the default for new chats of its app; writes nothing of the app's."""
        scope = self.layers.chat_scope(session_id) if self.layers is not None else None
        _, home, _ = self._home(session_id)
        if scope is None or self.layers.app_holds_default(home):
            raise OrcaCallError("Fire keeps no default for this chat's app: the app keeps its own.")
        options = await self.chat_options(session_id)
        allowed = ({m["id"] for m in options["models"]} if key == "model" else
                   {e["value"] for m in options["models"][:1] for e in m.get("effortOptions") or []})
        if value and value not in allowed:
            raise OrcaCallError(f"{value!r} is not one of this app's {key} choices.")
        self.layers.defaults.pin(scope, key, value or None)
        logger.info("default: %s %s = %s (from %s)", scope, key, value, session_id)
        return {"ok": True, "key": f"default:{key}", "value": value, "options": await self.chat_options(session_id)}


def message_blocks(message: dict) -> list[dict]:
    """A sent message as Orca's body blocks: its words, then an ``image-ref`` per picture and a ``file-ref`` per other
    file (Orca writes those as ``@path`` in the words; an app's words stay as the user wrote them)."""
    blocks = [{"type": "text", "text": str(message.get("text") or "")}]
    for one in message.get("attachments") or []:
        path = desktop_platform.path_from_uri(str(one.get("uri") or "")) if isinstance(one, dict) else None
        if path:
            name = str(one.get("label") or PurePosixPath(path).name)
            blocks.append({"type": "image-ref", "path": path, "alt": name} if one.get("displayKind") == "image" else
                          {"type": "file-ref", "path": path, "name": name})
    return blocks


def _without_repeat(reply: str, words) -> str | None:
    """What is left of a reply that ends in the turn's own error, or None when it doesn't: some apps say the same
    sentence as their answer and again as the error."""
    error = plain_error(words)
    if error == NO_REASON or not reply.strip():
        return None
    if plain_error(reply) == error:
        return ""
    at = reply.rfind("Error: ")
    return reply[:at].rstrip() if at > 0 and plain_error(reply[at:]) == error else None


def _retry_body(part: dict, app: str | None) -> dict:
    """A bridge's retry (saint_elmo_kit/retry.py) as the status item Orca writes for one, so the chat panel shows the
    notice it has for it; ``app`` is the name it says."""
    said = str(part.get("content") or "")
    facts = dict(part["_meta"][RETRY])
    words = plain_error(facts.pop("words", None))
    words = "" if words == NO_REASON else words  # the notice's own sentence is enough
    return {"kind": "status", "type": "text", "text": said, "tone": "warning", "failure": {
        "kind": "providerRetrying", **({"app": app} if app else {}), **({"detail": {"text": words, "audience": "person"}} if words else {}),
        **({"retry": facts} if facts else {})}}


#: The looks the page has for what an app says itself: a line across the chat, words in columns, a warning, a plain line.
NOTICE_LOOKS = {"compaction": {"presentation": "compaction"}, "columns": {"presentation": "command-output"}, "warning": {"tone": "warning"}}


def _notice_body(part: dict) -> dict:
    said, words = part["_meta"][NOTICE], str(part.get("content") or "")
    look = NOTICE_LOOKS.get(said.get("kind"), {"tone": "notice"}) if words else {}  # no words of the app's: nothing to draw
    goal = {} if "goal" not in said else {"threadGoal": {"state": "set", "goal": said["goal"]} if said["goal"] else {"state": "cleared"}}
    return {"kind": "status", "type": "text", "text": words, **look, **goal}


def _message_id(turn: dict) -> tuple[str, str]:
    """The id of the message a turn began with, and whose it is."""
    message = turn.get("message") or {}
    role = "system" if (message.get("origin") or {}).get("kind") == "systemNotification" else "user"
    return (message.get("_meta") or {}).get("saint-elmo/nativeItemId") or f"{turn.get('id')}:{role}", role


def page_of(state: dict, limit: int = 30, *, tool_details: bool = False, app: str | None = None) -> dict:
    """A contract chat's state as the history page the lane diffs (Orca's item shapes), newest ``limit`` items."""
    items: list[dict] = []
    actionable: list[str] = []
    turns = list(state.get("turns") or [])
    active = state.get("activeTurn")
    latest = None
    for turn, running in [*((t, False) for t in turns), *([(active, True)] if active else [])]:
        turn_id = str(turn.get("id"))
        started = _ms(turn.get("startedAt"))
        if running:
            body = {"kind": "turn", "state": "running", "outcome": None, "startedAt": started}
        else:
            ended = turn.get("state")
            outcome = (turn.get("_meta") or {}).get("saint-elmo/turnOutcome") or {
                "complete": "success", "cancelled": "cancellation"}.get(ended, "failure")
            finished = (started or 0) + int(turn.get("duration") or 0) or started or 1
            state_name = {"complete": "completed", "cancelled": "interrupted"}.get(ended, "failed")
            body = {"kind": "turn", "state": state_name, "outcome": outcome,
                    "startedAt": started, "completedAt": finished}
        turn_item = {"itemId": turn_id, "body": body, "observedAt": started}
        items.append(turn_item)
        latest = {"itemId": turn_id, "turn": body}
        scope = {"kind": "turn", "turnItemId": turn_id}
        message = turn.get("message") or {}
        message_id, role = _message_id(turn)
        items.append({"itemId": message_id, "turnScope": scope, "observedAt": started,
                      "body": {"kind": "message", "role": role, "blocks": message_blocks(message)}})
        asked: list[str] = []  # what this turn's own calls asked the user: their rows say it already
        retry = None  # the row of the retries going on: one row says the latest, until the app does something else
        for number, part in enumerate(turn.get("responseParts") or []):
            kind = part.get("kind")
            if kind == "systemNotification" and isinstance((part.get("_meta") or {}).get(RETRY), dict):
                if not running:  # over: the turn's own end says how it went
                    continue
                if retry is None:
                    retry = {"itemId": f"{turn_id}:retry-{number}", "turnScope": scope, "observedAt": started}
                    items.append(retry)
                retry["body"] = _retry_body(part, app)
                continue
            retry = None
            if kind == "systemNotification" and isinstance((part.get("_meta") or {}).get(NOTICE), dict):
                items.append({"itemId": f"{turn_id}:notice-{number}", "turnScope": scope, "observedAt": started,
                              "body": _notice_body(part)})
            elif kind == "systemNotification" and isinstance((part.get("_meta") or {}).get(TASKS), dict):
                items.append({"itemId": f"{turn_id}:tasks-{number}", "turnScope": scope, "observedAt": started,
                              "body": {"kind": "tasks", "name": "update_steps", "input": part["_meta"][TASKS]}})
            elif kind == "markdown":
                meta = part.get("_meta") or {}
                items.append({"itemId": f"{turn_id}:{part.get('id')}", "turnScope": scope, "observedAt": started,
                              **({"nativeItemId": meta["saint-elmo/nativeItemId"]} if "saint-elmo/nativeItemId" in meta else {}),
                              "body": {"kind": "message", "role": "user" if meta.get("saint-elmo/role") == "user" else "assistant",
                                       **({"delivery": meta["saint-elmo/delivery"]} if "saint-elmo/delivery" in meta else {}),
                                       "blocks": message_blocks({"text": part.get("content"), "attachments": meta.get("saint-elmo/attachments")})}})
            elif kind == "reasoning":
                items.append({"itemId": f"{turn_id}:{part.get('id')}", "turnScope": scope, "observedAt": started,
                              "body": {"kind": "message", "role": "reasoning", "blocks": [{"type": "text", "text": str(part.get("content") or "")}]}})
            elif kind == "error":  # the app's own words for a failed turn, as Orca draws an error line
                said = str((part.get("error") or {}).get("message") or "").strip()
                if not said:
                    continue
                words = plain_error(said)
                before = items[-1]["body"] if items[-1]["body"].get("role") == "assistant" else None
                if before and (shown := _without_repeat(before["blocks"][0]["text"], words)) is not None:
                    before["shown"] = shown  # the app said the same as its reply: read aloud as ever, on the page once
                items.append({"itemId": f"{turn_id}:{part.get('id') or 'error'}", "turnScope": scope,
                              "observedAt": started,
                              "body": {"kind": "status", "type": "text", "text": words, "tone": "error"}})
            elif kind == "toolCall":
                call = part.get("toolCall") or {}
                status = call.get("status")
                rows = _call_items(call, f"{turn_id}:{call.get('toolCallId')}", tool_details=tool_details)
                if asks := _asks(call):
                    asked += asks
                elif call.get("options") and _text(call.get("displayName")) in asked:
                    rows = []  # a call's question, put to the user as a choice: the choice alone
                # A call's further files sit between its first row and the next one, so later rows keep their place.
                items.extend({**row, "turnScope": scope, "observedAt": started, **({"between": n / (FILES_MAX + 1)} if n else {})}
                             for n, row in enumerate(rows))
                said = _text(call.get("reasonMessage")) if status == "cancelled" else ""  # the user's own words with their no
                options = call.get("options") or ([call["selectedOption"]] if said and call.get("selectedOption") else [])
                if options and (status == "pending-confirmation" or call.get("confirmed") == "user-action" or said):
                    approval_id = f"{turn_id}:{call.get('toolCallId')}:approval"
                    pending = status == "pending-confirmation" and running
                    chosen = (call.get("selectedOption") or {}).get("id")
                    items.append({"itemId": approval_id, "turnScope": scope, "observedAt": started, "body": {
                        "kind": "approval", **_asked_words(call),
                        "options": (choices := [_approval_choice(o) for o in options]),
                        **({"declineFeedback": True} if any("words" in choice for choice in choices) else {}),
                        "toolName": call.get("toolName") or call.get("displayName"),
                        "resolution": {"state": "pending"} if pending else {
                            "state": "resolved", "selectedOptionId": chosen, **({"feedback": said} if said else {})},
                        # a plan, as Orca's journal names one: the card draws its Markdown
                        **({"subject": {"kind": "plan", "text": call["toolInput"]}}
                           if (call.get("_meta") or {}).get(PLAN) and call.get("toolInput") else {}),
                        # what it would write, shown before the user says yes
                        **({"changes": [{"path": c["path"], "patch": _patch(c)} for c in _call_changes(call)]}
                           if pending and _call_changes(call) else {})},
                        **({"nativeItemId": call["_meta"]["saint-elmo/nativeItemId"]}
                           if "saint-elmo/nativeItemId" in (call.get("_meta") or {}) else {})})
                    if pending:
                        actionable.append(approval_id)
            elif kind == "inputRequest" and isinstance(part.get("request"), dict):
                pending = running and not part.get("response")
                items.append({"itemId": _question_id(turn_id, part["request"]), "turnScope": scope, "observedAt": started,
                              "body": _request_body(part, running=running)})
                if pending:
                    actionable.append(items[-1]["itemId"])
                elif part.get("response") == "accept" and not asks_page(part["request"]):  # the card goes; the row Orca's chats leave for it says what was asked
                    questions = [q["question"] for q in items[-1]["body"]["questions"]]
                    if not all(any(words in question for words in asked) for question in questions):
                        items.append({"itemId": items[-1]["itemId"] + ":asked", "turnScope": scope, "observedAt": started,
                                      "body": _asked_row(questions, "completed")})
    sequence = -1
    for item in items:
        between = item.pop("between", 0)
        sequence += 0 if between else 1
        item["sequence"] = sequence + between
    items = with_list(items[-limit:], items) if limit else items
    for item in items:  # only what is handed over: a long chat's older diffs cost nothing here
        item["revision"] = _revision(item["body"])
    waiting = [m for m in state.get("queuedMessages") or [] if m.get("kind", "queued") == "queued"]
    queue = (state.get("_meta") or {}).get("saint-elmo/queue") or {}
    pause = queue.get("queuePause")
    queued = [{"messageId": m.get("id"), "position": i, "state": "waiting",
               "body": _queued_body(m)} for i, m in enumerate(waiting)]
    return {"items": items, "latestTurn": latest or {}, "working": bool(active),
            "actionablePromptIds": actionable, "queuedMessages": queued, "queuePause": pause,
            "nextQueuedMessageId": queue.get("nextQueuedMessageId") if queue else (queued[0]["messageId"] if queued else None), "epoch": "home", "fence": None}


__all__ = ["HomesChat", "page_of"]


def _panel_id(home_id: str, value):
    """A home's own id (a session or chat URI) as the panel's ``<home>~<id>``; anything else stays as the home said it."""
    if isinstance(value, str) and (value.startswith("ahp-session:/") or value.startswith("ahp-chat:/")):
        return chat_id(home_id, "ahp-session:/" + value.split(":/", 1)[1])
    return value


def _crew_in_panel_ids(home_id: str, answer) -> dict | None:
    """A home's CrewSnapshot with the panel's ids and each row's source, or None when it isn't one."""
    if not isinstance(answer, dict) or answer.get("status") not in ("ok", "unknown"):
        return None
    sections = answer.get("sections")
    if not isinstance(sections, dict) or not all(isinstance(sections.get(k), list) for k in CREW_SECTIONS):
        return None
    mapped: dict[str, list] = {}
    for key in CREW_SECTIONS:
        rows = []
        for row in sections[key]:
            if not isinstance(row, dict) or not isinstance(row.get("partyKey"), str) or row.get("role") not in ("manager", "worker", "peer"):
                continue
            row = dict(row)
            row["partyKey"] = _panel_id(home_id, row["partyKey"])
            if "sendAddress" in row:
                row["sendAddress"] = _panel_id(home_id, row["sendAddress"])
            target = row.get("openTarget")
            if isinstance(target, dict) and target.get("kind") == "chat":
                row["openTarget"] = {**target, "sessionId": _panel_id(home_id, target.get("sessionId"))}
            row["source"] = row.get("source") if row.get("source") in ("home", "user") else "home"
            rows.append(row)
        mapped[key] = rows
    role = "worker" if mapped["managedBy"] else "manager" if mapped["managing"] else None
    return {"status": answer["status"], "role": role, "sections": mapped}
