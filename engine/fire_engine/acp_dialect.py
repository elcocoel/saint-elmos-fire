"""What ACP apps send, as Fire's existing forms: a question, a tool call's facts, a "/" command, an effort setting.

One reading for every ACP app. Where an app's own way differs (what its steering command is called, a line it adds to a
command's output, a command that would undo the user's permission choice), that is data in its row of
engine/connections/acp/agents.json (``dialect``), never a branch here or in the bridge (``acp_home``). What each word there
means is said once, in its schema (packages/saint-elmo-contract/world/schema/acp-agents.schema.json); a new word is added
there and names no app.
"""
from __future__ import annotations

import ipaddress
import logging
import mimetypes
import os
import re
from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from urllib.parse import parse_qsl, urlsplit

import yaml

from fire_engine import acp_agents
from saint_elmo_kit import approval_words
from saint_elmo_kit.attached import own_words
from saint_elmo_kit.pictures import ENDINGS
from saint_elmo_kit.tool_facts import ACP_KIND, FOUND, WORDS, changes_meta, found_meta, output, patch_change, text_change

logger = logging.getLogger("fire.acp")


def dialect_of(agent: str, program: str | None = None) -> dict:
    """The app's dialect; ``program``: the one it is spoken to through, where the app was another one before."""
    return acp_agents.row(agent, program).get("dialect") or {} if agent in acp_agents.rows() else {}


def at(source, path):
    """What stands at ``path`` (keys, outermost first) in something an app sent; None when it isn't there."""
    for key in path or ():
        source = source.get(key) if isinstance(source, dict) else None
    return source


def changed_at(row, dialect: dict) -> str | None:
    """When a listed chat last changed, as the app's list says it."""
    path = dialect.get("listChanged")
    return path and at(row, path) or row.get("updatedAt")


def said_at(update, dialect: dict | None = None, beside=None) -> datetime | None:
    """When a replayed message was said. ACP has no word for it: a bridge that knows puts ``saidAt`` (ms) in ``_meta``, and an
    app that tells puts it where its row says (``saidAt``, in seconds; ``saidBeside``, in ms in the ``_meta`` ``beside`` it)."""
    if isinstance(told := at(beside, ((dialect or {}).get("saidBeside") or "",)), int | float):
        return datetime.fromtimestamp(told / 1000, UTC) if 0 < told < 1e14 else None
    ms, own = at(update, ("_meta", "saidAt")), at(update.get("_meta"), (dialect or {}).get("saidAt") or ("",))
    said = ms / 1000 if isinstance(ms, int | float) else own
    return datetime.fromtimestamp(said, UTC) if isinstance(said, int | float) and 0 < said < 1e11 else None


# ── methods of the app's own ──

#: JSON-RPC's "no such method".
NO_SUCH_METHOD = -32601


async def own_methods(client, dialect: dict) -> tuple[dict[str, str], bool]:
    """Which of the row's ``methods`` this app has, and whether it answered for each. It is asked each one with nothing in it:
    an app that has it says what is missing, one that hasn't says so. Nothing is done by asking."""
    from fire_engine.acp_client import AcpClosed, AcpError
    found, sure = {}, True
    for name, method in (dialect.get("methods") or {}).items():
        try:
            await client.call(method, {})
        except (AcpClosed, OSError, TimeoutError):
            sure = False
            continue
        except AcpError as exc:
            if exc.code == NO_SUCH_METHOD:
                continue
        found[name] = method
    return found, sure


# ── errors ──

#: JSON-RPC's own messages, which say nothing of what is wrong.
RPC_WORDS = ("Internal error", "Invalid params", "Invalid request", "Resource not found", "Rate limited")


def error_words(error: dict, dialect: dict) -> str:
    """What an app's error says is wrong."""
    words, more = str(error.get("message", "ACP request failed.")), error.get("data")
    more = more.get("message") if isinstance(more, dict) else more
    if dialect.get("errorData") and words in RPC_WORDS and isinstance(more, str) and more.strip():
        return more
    return words


def error_name(words: str, dialect: dict) -> str | None:
    """What the user can do about an error, for one the app's row knows (``errorNames``)."""
    return next((named for pattern, named in dialect.get("errorNames") or [] if re.search(pattern, words)), None)


# ── questions: an app's request, as AHP's input request, and the user's answer in the app's own form ──

#: A choice field's text companion: the same key with one of these endings (OpenCode's ``q0_custom``).
OTHER_SUFFIXES = ("__other", "_custom", "_other")
OTHER_CHOICE = "other"


@dataclass
class Question:
    #: AHP's input request, without its id.
    request: dict
    #: The app's reply for the user's answers ({question id: AHP answer}).
    accept: Callable[[dict], dict]
    #: Its reply when the user cancels, the turn stops, or nothing can show it.
    cancel: dict
    #: And when the user says no to it.
    decline: dict
    #: The page the user's yes opens on this computer, for one that can only finish here (``finishes_here``).
    link: str = ""
    #: The app's own id of a page the user opens where they pressed, by which it says later that it is finished.
    page: str = ""

    async def reply(self, action: dict | None, open_link) -> dict:
        """The app's reply for what came of it: AHP's ``chat/inputCompleted``, or None when the turn stopped. The page the
        user's yes opens on this computer is opened first (``open_link``)."""
        if action is None or action.get("response") == "cancel":
            return self.cancel
        reply = self.accept(action.get("answers") or {}) if action.get("response") == "accept" else self.decline
        if self.link and reply != self.decline:
            try:
                token = action.get("activationToken")
                if token:
                    await open_link(self.link, token=token)
                else:
                    await open_link(self.link)
            except OSError as exc:  # no browser took it: the server hears that nobody saw its page
                logger.warning("a link was not opened: %s", exc)
                return self.cancel
        return reply


def _choices(field: dict) -> list[dict] | None:
    """A form field's choices as {id, label, description?}; None for one that takes typed words."""
    source = field.get("items") if field.get("type") == "array" else field
    source = source if isinstance(source, dict) else {}
    listed = source.get("anyOf") if field.get("type") == "array" else source.get("oneOf")
    if isinstance(listed, list):
        return [{"id": c["const"], "label": str(c.get("title") or c["const"]),
                 **({"description": str(c["description"])} if c.get("description") else {})}
                for c in listed if isinstance(c, dict) and isinstance(c.get("const"), str)]
    if isinstance(source.get("enum"), list):
        names = source.get("enumNames")  # MCP's older way to say what each value is called
        names = names if isinstance(names, list) and len(names) == len(source["enum"]) else source["enum"]
        return [{"id": value, "label": str(name)} for value, name in zip(source["enum"], names) if isinstance(value, str)]
    return None


def _companions(fields: dict, required: set) -> dict[str, str]:
    """{choice field: the field that takes its typed words}."""
    def typed(key):
        field = fields.get(key)
        return (isinstance(field, dict) and field.get("type") == "string" and _choices(field) is None
                and "format" not in field and key not in required)
    pairs = {}
    for key, field in fields.items():
        if not isinstance(field, dict) or field.get("type") not in ("string", "array") or _choices(field) is None:
            continue
        listed = any(choice["id"] == OTHER_CHOICE for choice in _choices(field))
        if key in required and not listed:
            continue  # the choice itself must be answered: typed words couldn't stand in for it
        other = next((key + suffix for suffix in OTHER_SUFFIXES if typed(key + suffix)), None)
        if other:
            pairs[key] = other
    return pairs


def given(answer) -> tuple[list[str], object]:
    """An AHP answer as (the choices picked, what was typed or set); ([], None) for one left out."""
    if not isinstance(answer, dict) or answer.get("state") == "skipped" or not isinstance(answer.get("value"), dict):
        return [], None
    value = answer["value"]
    typed = next((words for words in value.get("freeformValues") or [] if isinstance(words, str) and words.strip()), None)
    if value.get("kind") == "selected":
        return [value.get("value")], typed
    if value.get("kind") == "selected-many":
        return list(value.get("value") or []), typed
    return [], value.get("value")


def form_question(params: dict, dialect: dict) -> Question | None:
    """ACP's form question (``elicitation/create``, mode "form"); None for one the question card can't hold."""
    schema = params.get("requestedSchema")
    fields = schema.get("properties") if isinstance(schema, dict) else None
    if params.get("mode", "form") == "form" and isinstance(schema, dict) and not fields and not schema.get("required"):
        return yes_or_no(params)
    if params.get("mode") == "url":
        return link_question(params)
    if params.get("mode", "form") != "form" or not isinstance(fields, dict):
        return None
    required = {key for key in schema.get("required") or [] if isinstance(key, str)}
    if required - fields.keys():
        return None
    others = _companions(fields, required)
    message = str(params.get("message") or "").strip()
    message = "" if message in (dialect.get("emptyMessages") or []) else message
    typed_choices = dialect.get("typedChoices") is True
    questions = []
    for key, field in fields.items():
        if key in others.values():
            continue
        kind = field.get("type") if isinstance(field, dict) else None
        if kind not in ("string", "boolean", "number", "integer", "array"):
            return None
        choices = _choices(field)
        if kind == "array" and choices is None:
            return None
        title, words = str(field.get("title") or "").strip(), str(field.get("description") or "").strip()
        # each card asks its own question; the form's words open the first, and are the question of a field on its own
        own = words or ("" if message and len(fields) - len(others) == 1 else title or key)
        question = {"id": key, "required": key in required, **({"title": title} if title else {}),
                    "message": "\n\n".join(dict.fromkeys(part for part in ("" if questions else message, own) if part))}
        default = field.get("default")
        if kind == "boolean":
            question["kind"] = "boolean"
        elif choices is not None:
            chosen = default if isinstance(default, list) else [default]
            if key in others:
                choices = [choice for choice in choices if choice["id"] != OTHER_CHOICE]
            question.update(kind="multi-select" if kind == "array" else "single-select", options=[
                {**choice, "label": f"{choice['label']} (Recommended)"} if choice["id"] in chosen else choice for choice in choices],
                allowFreeformInput=key in others or typed_choices)
        else:
            question["kind"] = "text" if kind == "string" else kind
            if default is not None and not isinstance(default, (dict, list)):
                question["defaultValue"] = default
        questions.append(question)

    def accept(answers):
        content = {}
        for question in questions:
            key, field = question["id"], fields[question["id"]]
            picked, typed = given(answers.get(key))
            if question["kind"] not in ("single-select", "multi-select"):
                if typed not in (None, ""):  # left empty is left out: as an email or an address, "" is a wrong one
                    content[key] = typed
                continue
            if typed is not None and key in others:
                content[others[key]] = typed
                if any(choice["id"] == OTHER_CHOICE for choice in _choices(field)):
                    picked = [*picked, OTHER_CHOICE]
            elif typed is not None:
                picked = [*picked, typed]
            if field["type"] == "array" and (picked or typed is not None):
                content[key] = picked
            elif picked:
                content[key] = picked[0]
        return {"action": "accept", "content": content}

    return Question({"questions": questions, **({"message": message} if message else {})}, accept,
                    {"action": "cancel"}, {"action": "decline"})


def yes_or_no(params: dict) -> Question | None:
    """A form with nothing to fill in: the server only wants a yes ("Delete all the notes?")."""
    message = str(params.get("message") or "").strip()
    if not message:
        return None
    question = {"id": "answer", "kind": "single-select", "message": message, "required": True,
                "options": [{"id": "accept", "label": approval_words.YES}, {"id": "decline", "label": approval_words.NO}]}
    no = {"action": "decline"}
    return Question({"questions": [question]},
                    lambda answers: {"action": "accept", "content": {}} if given(answers.get("answer"))[0] == ["accept"] else no,
                    {"action": "cancel"}, no)


def _own_address(link: str) -> bool:
    """Is this web address one only this computer answers (localhost, 127.0.0.1)?"""
    try:
        host = urlsplit(link).hostname or ""
        return host == "localhost" or host.endswith(".localhost") or ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def finishes_here(link: str) -> bool:
    """Can this page only finish on this computer: it is served here, or it comes back here (a sign-in whose
    ``redirect_uri`` is this computer's)? On a phone it would never arrive."""
    return _own_address(link) or any(_own_address(value) for _name, value in parse_qsl(urlsplit(link).query)
                                     if value.startswith(("http://", "https://")))


def link_question(params: dict) -> Question | None:
    """A page the server wants the user to visit (a sign-in): AHP's request with its ``url``, which the page shows and opens
    as it does for an Orca chat. One that can only finish on this computer is a question, and the bridge opens it here."""
    link, message = str(params.get("url") or ""), str(params.get("message") or "").strip()
    if not link.startswith(("https://", "http://")):
        return None
    if not finishes_here(link):
        return Question({"url": link, **({"message": message} if message else {})}, lambda _answers: {"action": "accept"},
                        {"action": "cancel"}, {"action": "decline"}, page=str(params.get("elicitationId") or ""))
    question = {"id": "answer", "kind": "single-select", "message": message or approval_words.PAGE_TITLE, "required": True,
                "options": [{"id": "accept", "label": approval_words.OPEN, "description": link}, {"id": "decline", "label": approval_words.DENY}]}
    no = {"action": "decline"}
    return Question({"questions": [question]},
                    lambda answers: {"action": "accept"} if given(answers.get("answer"))[0] == ["accept"] else no,
                    {"action": "cancel"}, no, link)


def listed_question(params: dict, dialect: dict) -> Question | None:
    """Cursor's ``cursor/ask_question``: questions with choices only. From Orca's public source (1.4.319)."""
    asked = [q for q in params.get("questions") or [] if isinstance(q, dict) and isinstance(q.get("id"), str)]
    if not asked or len(asked) != len(params["questions"]):
        return None
    questions = []
    for question in asked:
        options = [{"id": o["id"], "label": str(o.get("label") or o["id"])} for o in question.get("options") or []
                   if isinstance(o, dict) and isinstance(o.get("id"), str)]
        if not options:
            return None
        questions.append({"id": question["id"], "message": str(question.get("prompt") or params.get("title") or "Question"),
                          "kind": "multi-select" if question.get("allowMultiple") else "single-select",
                          "options": options, "required": True})

    def accept(answers):
        return {"outcome": {"outcome": "answered", "answers": [
            {"questionId": q["id"], "selectedOptionIds": given(answers.get(q["id"]))[0]} for q in questions]}}

    no = {"outcome": {"outcome": "cancelled"}}
    return Question({"questions": questions}, accept, no, no)


def worded_question(params: dict, dialect: dict) -> Question | None:
    """Questions with choices, answered by the question's and the choices' own words; typed words go beside them."""
    questions, asked = [], params.get("questions") or []
    for place, question in enumerate(asked if isinstance(asked, list) else ()):
        words = question.get("question") if isinstance(question, dict) else None
        options = [{"id": o["label"], "label": o["label"], **({"description": o["description"]} if o.get("description") else {})}
                   for o in (question.get("options") if isinstance(question, dict) else None) or []
                   if isinstance(o, dict) and isinstance(o.get("label"), str) and o["label"]]
        if not isinstance(words, str) or not words.strip():
            return None
        questions.append({"id": f"q{place}", "message": words, "required": False,
                          **({"kind": "multi-select" if question.get("multiSelect") else "single-select", "options": options,
                              "allowFreeformInput": True} if options else {"kind": "text"})})
    if not questions:
        return None

    def accept(answers):
        said, notes = {}, {}
        for question in questions:
            picked, typed = given(answers.get(question["id"]))
            if typed is not None:
                notes[question["message"]] = {"notes": str(typed)}
                picked = picked or ["Other"]
            if picked:
                said[question["message"]] = picked if question["kind"] == "multi-select" else picked[0]
        return {"outcome": "accepted", "answers": said, **({"annotations": notes} if notes else {})}

    no = {"outcome": "cancelled"}
    return Question({"questions": questions}, accept, no, no)


def outcome_form(params: dict, dialect: dict) -> Question | None:
    """ACP's form question under a method of the app's own, which reads the answer's ``action`` as ``outcome``."""
    if (asked := form_question(params, dialect)) is None:
        return None

    def renamed(reply):
        return {"outcome": reply["action"], **{key: value for key, value in reply.items() if key != "action"}}
    return replace(asked, accept=lambda answers: renamed(asked.accept(answers)), cancel=renamed(asked.cancel),
                   decline=renamed(asked.decline))


#: The requests an app asks the user with, by their method; those of its own are in its row (``questions``).
QUESTIONS = {"elicitation/create": form_question, "cursor/ask_question": listed_question}
OWN_QUESTIONS = {"words": worded_question, "form": outcome_form}
#: MCP's word, which ACP carries, for a page the user has finished with; an app's own is in its row (``pageFinished``).
PAGE_FINISHED = "elicitation/complete"


def question_reader(method: str, dialect: dict) -> Callable[[dict, dict], Question | None] | None:
    """What reads the request an app asks the user with; None for any other request."""
    return QUESTIONS.get(method) or OWN_QUESTIONS.get((dialect.get("questions") or {}).get(method))


# ── approvals ──

#: The choices of an approval, in the order the card takes them: the first is the button it highlights, so that is "once".
APPROVAL_KINDS = ("allow_once", "allow_always", "reject_once", "reject_always")


def approval_choices(options) -> list[dict]:
    """An app's choices for an approval (ACP's ``options``), whatever order it lists them in: once, wider, then no. Each
    keeps the app's own kind, so a spoken yes is the one that allows once (voice_pipeline.voice_option), and the mark that
    the user's words can go with it (``WORDS``), which only a bridge of Fire's own sets. The names are the shared ones
    (saint_elmo_kit/approval_words.py)."""
    asked = sorted((choice for choice in options or [] if choice.get("kind") in APPROVAL_KINDS), key=lambda choice: APPROVAL_KINDS.index(choice["kind"]))
    return [{"id": choice["optionId"], "label": label, "kind": "approve" if choice["kind"].startswith("allow_") else "deny",
             "_meta": {ACP_KIND: choice["kind"], **({WORDS: words} if (words := (choice.get("_meta") or {}).get(WORDS)) else {})}}
            for choice, label in zip(asked, approval_words.labels((choice["name"], choice["kind"]) for choice in asked))]


#: The header an app's plan file opens with (YAML between two lines of dashes).
PLAN_HEADER = re.compile(r"\A---\n(.*?)\n---(?:\n+|\Z)", re.S)


def plan_text(plan) -> str:
    """A plan as the user reads it: without its file's header, whose to-dos follow the plan."""
    if not isinstance(plan, str):
        return ""
    if header := PLAN_HEADER.match(plan):
        plan = plan[header.end():]
        try:
            told = yaml.safe_load(header[1])
        except yaml.YAMLError:
            told = None
        todos = told.get("todos") if isinstance(told, dict) else None
        listed = [" ".join(str(todo["content"]).split()) for todo in (todos if isinstance(todos, list) else ())
                  if isinstance(todo, dict) and todo.get("content")]
        plan = "\n\n".join(filter(None, (plan.strip(), "\n".join(f"- [ ] {words}" for words in listed))))
    return plan.strip()


# ── tool calls: what a call says it does, printed and changed ──

#: What a file tool calls its path, the text it replaces and the text it writes, in the arguments of apps that send no diff.
PATH_KEYS = ("path", "filePath", "file_path", "filename", "fileName")
BEFORE_KEYS = ("oldString", "old_string", "old_str", "oldText", "before")
AFTER_KEYS = ("newString", "new_string", "new_str", "newText", "after")
WHOLE_KEYS = ("content", "file_text", "contents")
#: Cursor's marks of a new file inside its diff block.
NEW_FILE = "-- /dev/null"
NEW_FILE_HEAD = re.compile(r"\A\+\+ b/[^\n]*\n?")


def _blocks(facts):
    content = facts.get("content")
    return [block for block in content if isinstance(block, dict)] if isinstance(content, list) else []


def with_kind(update: dict, dialect: dict) -> dict:
    """A call's update with the kind of its tool, for an app that sends the tool's name instead."""
    tools = dialect.get("tools") or {}
    name = at(update.get("_meta"), tools["name"]) if tools.get("name") else None
    kind = (tools.get("kinds") or {}).get(name.rpartition("__")[2]) if isinstance(name, str) else None
    return {**update, "kind": kind} if kind and update.get("kind") in (None, UNSAID) else update


def call_title(title, dialect: dict, facts: dict | None = None) -> str:
    """What a call says it does, without the marks or the tool's name its app writes around it."""
    arguments = (facts or {}).get("rawInput")
    whole = arguments.get(dialect.get("commandIn")) if isinstance(arguments, dict) and facts.get("kind") == "execute" else None
    if isinstance(whole, str) and whole.strip():
        return whole.strip()
    title = title if isinstance(title, str) else ""
    for pattern, replacement in dialect.get("titleTidy") or []:
        title = re.sub(pattern, replacement, title)
    return title


def failed_reply(text, dialect: dict) -> str | None:
    """The error a reply is, for an app that has no other word for it."""
    pattern = dialect.get("failedReply")
    return text.strip() if pattern and isinstance(text, str) and re.match(pattern, text.strip()) else None


def with_way_out(error: str, raw, dialect: dict) -> str:
    """``error`` with what else the person can do, when the app refused the model because the plan doesn't have it
    (``modelNeedsPlan``: how the app says that)."""
    pattern = dialect.get("modelNeedsPlan")
    return f"{error.rstrip('.')}. Or pick another model." if pattern and re.search(pattern, str(raw)) else error


#: ACP's kind for a call that says no kind.
UNSAID = "other"


def merge_facts(facts: dict, update: dict) -> dict:
    """An update carries only what is new, and a call's last words replace its earlier ones; the change it showed (often
    only in the approval) stays, unless the update brings a later one. So does its kind, when the update names none."""
    if update.get("kind") == UNSAID and facts.get("kind"):
        update = {**update, "kind": None}
    kept = [block for block in _blocks(facts) if block.get("type") == "diff"]
    facts.update({key: update[key] for key in ("title", "kind", "content", "rawInput", "rawOutput", "locations")
                  if update.get(key) is not None})
    if kept and not any(block.get("type") == "diff" for block in _blocks(facts)):
        facts["content"] = [*kept, *_blocks(facts)]
    return facts


def _argument(source, keys):
    return next((source[key] for key in keys if isinstance(source.get(key), str)), None)


def tool_changes(facts: dict) -> list:
    """The files a call says it changes: its diffs, else (a file tool that sends none) what its arguments write."""
    found = []
    for block in _blocks(facts):
        before, after = block.get("oldText"), block.get("newText")
        if block.get("type") == "diff" and isinstance(block.get("patch"), str):  # an app that hands over its own patch
            found.append(patch_change(str(block.get("path") or ""), block.get("change") or "update", block["patch"]))
            continue
        if block.get("type") != "diff" or not isinstance(after, str) or not isinstance(before, (str, type(None))):
            continue
        if before == NEW_FILE:
            before, after = None, NEW_FILE_HEAD.sub("", after)
        found.append(text_change(str(block.get("path") or ""), before, after))
    arguments = facts.get("rawInput")
    if found or facts.get("kind") != "edit" or not isinstance(arguments, dict):
        return found
    if isinstance(arguments.get("arguments"), dict):
        arguments = arguments["arguments"]
    path, whole = _argument(arguments, PATH_KEYS), _argument(arguments, WHOLE_KEYS)
    before, after = _argument(arguments, BEFORE_KEYS), _argument(arguments, AFTER_KEYS)
    if not path:
        return []
    return [text_change(path, None, whole) if whole is not None else text_change(path, before or "", after)
            if after is not None else None]


def tool_text(facts: dict, dialect: dict) -> str:
    """What a call says it printed: its text content, else its raw output's own text."""
    texts = [block["content"]["text"] for block in _blocks(facts) if block.get("type") == "content"
             and isinstance(block.get("content"), dict) and isinstance(block["content"].get("text"), str)]
    raw = facts.get("rawOutput")
    if isinstance(raw, dict):
        raw = next((raw[key] for key in ("output", "stdout", "content") if isinstance(raw.get(key), str)), None)
    text = "\n".join(texts) or (raw if isinstance(raw, str) else "")
    for pattern, replacement in dialect.get("outputTidy") or []:
        text = re.sub(pattern, lambda found, to=replacement: found.expand(to) if to else "", text)
    return text


#: The key of a running call's facts that gathers what it printed, for an app that sends only the new part.
PRINTED = "printed"


def printed_so_far(facts: dict, update: dict, dialect: dict) -> str:
    """What a call that still runs printed until now: in ``content``, as a finished one says it, or where the app's
    ``prints`` says: whole in its raw output, piece by piece in ``_meta``, or in an update that names no status."""
    where, status = dialect.get("prints") or {}, update.get("status")
    if status != "in_progress" and not (status is None and where.get("unsaid") and update.get("content")):
        return ""
    if where.get("pieces"):
        news = (update.get("_meta") or {}).get("toolNotification") or {}
        pieces = (news.get("params") or {}).get("chunks") if news.get("type") == where["pieces"] else None
        facts[PRINTED] = facts.get(PRINTED, "") + "".join(str(one.get("output") or "") for one in pieces or [])
        return facts[PRINTED] if pieces else ""
    if where.get("raw"):
        said = (facts.get("rawOutput") or {}).get(where["raw"]) if isinstance(facts.get("rawOutput"), dict) else None
        return said if isinstance(said, str) else ""
    return tool_text(facts, dialect)


#: Where an app leaves a call's pictures in ``rawOutput`` when its ``content`` has none (Copilot: a server's own answer, else
#: what the model got).
RAW_PICTURES = ("contents", "binaryResultsForLlm")


def tool_pictures(facts: dict) -> list[tuple]:
    """The pictures a call gave back, in their order: each one's bytes (base64) or None, and the file or address it
    is named after, which is where one without bytes is."""
    found, raw = [], facts.get("rawOutput")
    for block in _blocks(facts):
        inner = block.get("content") if block.get("type") == "content" and isinstance(block.get("content"), dict) else {}
        held = inner.get("resource") if inner.get("type") == "resource" and isinstance(inner.get("resource"), dict) else {}
        if inner.get("type") == "image":
            found.append((inner.get("data"), inner.get("uri")))
        elif str(held.get("mimeType")).startswith("image/"):
            found.append((held.get("blob"), held.get("uri")))
    for key in RAW_PICTURES if isinstance(raw, dict) else ():
        if not found and isinstance(raw.get(key), list):
            found = [(block.get("data"), None) for block in raw[key] if isinstance(block, dict) and block.get("type") == "image"]
    return [(data, name if isinstance(name, str) else None) for data, name in found if data or name]


#: What Grok Build calls the ``rawOutput`` of a picture it made, which has its file.
MADE = "ImageGen"


def looked_at(facts: dict) -> str | None:
    """The picture's file, for a call that read or made one and says only which."""
    raw = facts.get("rawOutput")
    if isinstance(raw, dict) and raw.get("type") == MADE and isinstance(raw.get("path"), str):
        return raw["path"] if mimetypes.guess_type(raw["path"])[0] in ENDINGS else None
    places = [place["path"] for place in facts.get("locations") or [] if isinstance(place, dict) and isinstance(place.get("path"), str)]
    return places[0] if facts.get("kind") == "read" and len(places) == 1 and mimetypes.guess_type(places[0])[0] in ENDINGS else None


def tool_end(facts: dict, done: bool, dialect: dict) -> tuple[dict, list]:
    """A finished call's ``_meta`` and its output, in the shared form."""
    content, cut = output(tool_text(facts, dialect))
    return {**(changes_meta(tool_changes(facts)) if done else {}), **found_meta(facts.get(FOUND)), **cut}, content


def call_of_approval(call: dict, running: dict, dialect: dict) -> str | None:
    """The running call an approval belongs to, for an app that asks under an id of its own (Hermes): the same file, or
    the same command."""
    if not str(call.get("toolCallId") or "").startswith(tuple(dialect.get("approvalCalls") or ("\0",))):
        return None
    files = {os.path.realpath(str(block.get("path"))) for block in _blocks(call) if block.get("type") == "diff"}
    raw = call.get("rawInput")
    command = raw.get("command") if isinstance(raw, dict) else None

    def same(facts):
        if facts.get("kind") == "edit":
            return files & {os.path.realpath(str(place.get("path"))) for place in facts.get("locations") or [] if isinstance(place, dict)}
        return facts.get("kind") == "execute" and command and f"$ {command}" in [
            (block.get("content") or {}).get("text") for block in _blocks(facts) if block.get("type") == "content"]
    return next((tool for tool, facts in reversed(running.items()) if same(facts)), None)


# ── "/" commands ──

def commands(rows, dialect: dict) -> list[dict]:
    """The app's own "/" commands (ACP's ``availableCommands``) in the "/" list's form (pi-prompts.schema.json).
    A name may be several words ("memory show"); one under a withheld command is withheld with it."""
    withheld = {*(dialect.get("withheldCommands") or []), (dialect.get("steerCommand") or {}).get("name")}
    out = {}
    for row in rows if isinstance(rows, list) else []:
        name = " ".join(row["name"].split()).lstrip("/") if isinstance(row, dict) and isinstance(row.get("name"), str) else ""
        if name and withheld.isdisjoint((name, name.split(" ")[0])):
            out.setdefault(name, {"name": name, "kind": "command", "source": "extension",
                                  "description": str(row.get("description") or ""), "sourceInfo": {}})
    return list(out.values())


def command_names(rows) -> set[str]:
    return {row["name"] for row in rows if isinstance(row, dict) and isinstance(row.get("name"), str)} if isinstance(rows, list) else set()


# ── effort: one setting among the app's, under the name Fire's effort control reads ──

EFFORT = "effort"
EFFORT_IDS = ("effort", "reasoning_effort")


def is_effort(option: dict) -> bool:
    return option.get("id") in EFFORT_IDS or str(option.get("category") or "").startswith("thought")


#: ACP's categories for whether the agent asks first, by the name Fire's permission control reads each under
#: (homes/chat.py PERMISSION_KEYS and MODE_KEY). An app gives the option an id of its own (Hermes: edit_approval_policy).
ASKING_CATEGORIES = {"permissions": "permissions", "mode": "mode"}


def setting_key(option: dict) -> str:
    """The name Fire keeps an agent's setting under: the option's own id, unless a control of Fire's reads it."""
    return EFFORT if is_effort(option) else ASKING_CATEGORIES.get(str(option.get("category") or ""), option["id"])


def title_of(text) -> str:
    """An app's own chat title as one line."""
    return " ".join(own_words(text).split())[:200] if isinstance(text, str) else ""


__all__ = ["EFFORT", "EFFORT_IDS", "QUESTIONS", "Question", "approval_choices", "at", "call_of_approval", "command_names", "commands", "dialect_of",
           "given", "is_effort", "merge_facts", "own_methods", "question_reader", "setting_key", "title_of", "tool_changes", "tool_end", "tool_text",
           "with_kind"]
