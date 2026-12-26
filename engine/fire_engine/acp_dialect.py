"""What ACP apps send, as Fire's existing forms: a question, a tool call's facts, a "/" command, an effort setting.

One reading for every ACP app. Where an app's own way differs (what its steering command is called, a line it adds to a
command's output, a command that would undo the user's permission choice), that is data in its row of
engine/connections/acp/agents.json (``dialect``), never a branch here or in the bridge (``acp_home``):

- ``steerCommand``: ``{"name", "receipt"}``, an app that takes words into its running turn as a "/" command and answers
  with a line of its own, which isn't the model's (Hermes);
- ``withheldCommands``: "/" commands Fire leaves out of the list;
- ``replaySkips``: openings of recorded user messages the app wrote itself;
- ``outputTidy``: ``[[pattern, replacement]]`` on what a finished call printed;
- ``titleTidy``: the same on a call's title, for an app that writes more there than what it does (Hermes' "terminal: ");
- ``commandIn``: the argument that holds a command call's whole command, for an app that cuts it in the title (Goose): the
  user sees all of what runs, and all of what they allow;
- ``failedReply``: how a reply reads that is the app's error, for an app that says it there and calls the turn finished;
- ``approvalCalls``: how the ids of approvals begin, for an app that asks under another id than the call's;
- ``errorData``: an app whose errors say what is wrong in their ``data`` when the message is only JSON-RPC's own (Goose);
- ``errorNames``: ``[[pattern, words]]``, an error only the app's makers can read, as what the user can do about it;
- ``providerSetting``: the setting that says which provider a chat runs on, for an app with several (Goose). A chat's models are
  its provider's, so one on another provider than a new chat's has a list of its own. Set again to what it is, it makes the app
  read that provider's key and server again, which it keeps from when it started: Fire does so before the first message after a
  turn that failed, because the user may have put right in the app what failed;
- ``saidAt``: where in ``_meta`` it says when a message of an old chat was said, in seconds;
- ``typedChoices``: a choice in its questions also takes typed words;
- ``emptyMessages``: words its question forms open with that say nothing (OpenCode's "Questions");
- ``tools``: ``{"name": [where in _meta], "kinds": {tool: ACP kind}}``, for an app that names a call's tool there and leaves
  its kind out (Goose);
- ``withheldSettings``: settings of its own Fire leaves out of a chat's;
- ``choiceNames``: ``{setting: {value: name}}``, the names the app's own window gives a setting's choices;
- ``methods``: what the app does by a method of its own because ACP has no word for it: ``steer``, ``rename``, ``close``,
  ``reopen`` and ``info``, each asked of the app itself (``own_methods``), once for each version of it;
- ``steerRun``: ``{"at": [where in _meta], "as": parameter}``, the running turn's id, which its ``steer`` wants back;
- ``subagents``: ``{"at": [where in _meta], "task": argument}``: the session of the agent a call started, and the call's
  argument with what that agent was asked. The app's own agent waits for them, so its next words mean they are done;
- ``folderTrust``: an app that starts no chat in a folder the user hasn't said they trust: ``refusal``, words of its answer
  then; ``title``, ``why``, ``yes`` and ``no``, its own question about it, which Fire asks on the approval form; ``refused``,
  why no chat started after a no; ``launch``, the arguments that tell it yes, for the one folder it is started in;
- ``listSearch``, ``listArchived``: the word in ``session/list``'s ``_meta`` that looks for words, and the one in a row's that
  marks an archived chat;
- ``listChanged``: where a row says when its last message came, for an app that moves ``updatedAt`` each time a chat is only
  opened (Goose): Fire would take its own reading for another program's change, and read the chat again and again.
"""
from __future__ import annotations

import os
import re
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime

from fire_engine import acp_agents
from saint_elmo_kit.attached import own_words
from saint_elmo_kit.tool_facts import ACP_KIND, changes_meta, output, patch_change, text_change


def dialect_of(agent: str) -> dict:
    return acp_agents.rows().get(agent, {}).get("dialect") or {}


def at(source, path):
    """What stands at ``path`` (keys, outermost first) in something an app sent; None when it isn't there."""
    for key in path or ():
        source = source.get(key) if isinstance(source, dict) else None
    return source


def changed_at(row, dialect: dict) -> str | None:
    """When a listed chat last changed, as the app's list says it."""
    path = dialect.get("listChanged")
    return path and at(row, path) or row.get("updatedAt")


def said_at(update, dialect: dict | None = None) -> datetime | None:
    """When a replayed message was said. ACP has no word for it: a bridge that knows puts ``saidAt`` (ms) in ``_meta``, and an
    app that tells puts it where its row says (``saidAt``, in seconds)."""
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

#: JSON-RPC's own message for "something went wrong in the app".
INTERNAL_ERROR = "Internal error"


def error_words(error: dict, dialect: dict) -> str:
    """What an app's error says is wrong."""
    words, more = str(error.get("message", "ACP request failed.")), error.get("data")
    if dialect.get("errorData") and words == INTERNAL_ERROR and isinstance(more, str) and more.strip():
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
        return [{"id": value, "label": value} for value in source["enum"] if isinstance(value, str)]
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
    if params.get("mode", "form") != "form" or not isinstance(fields, dict) or not fields:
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
        # its title is the card's heading; the form's own words open the first card, or stand in for a field with none
        shared = message if not questions or not words else ""
        question = {"id": key, "required": key in required, **({"title": title} if title else {}),
                    "message": "\n\n".join(dict.fromkeys(part for part in (shared, words) if part)) or title or "Question"}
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
                if typed is not None:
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


#: The requests an app asks the user with, by their method.
QUESTIONS = {"elicitation/create": form_question, "cursor/ask_question": listed_question}


# ── approvals ──

#: The choices of an approval, in the order the card takes them: the first is the button it highlights, so that is "once".
APPROVAL_KINDS = ("allow_once", "allow_always", "reject_once", "reject_always")
#: What a choice is called whose app names it by ACP's word for it alone.
APPROVAL_NAMES = {"allow_once": "Allow once", "allow_always": "Always allow", "reject_once": "Reject", "reject_always": "Always reject"}


def approval_choices(options) -> list[dict]:
    """An app's choices for an approval (ACP's ``options``), whatever order it lists them in: once, wider, then no. Each
    keeps the app's own kind, so a spoken yes is the one that allows once (voice_pipeline.voice_option)."""
    asked = [choice for choice in options or [] if choice.get("kind") in APPROVAL_KINDS]
    return [{"id": choice["optionId"], "label": APPROVAL_NAMES.get(choice["name"], choice["name"]), "kind": "approve" if choice["kind"].startswith("allow_") else "deny",
             "_meta": {ACP_KIND: choice["kind"]}}
            for choice in sorted(asked, key=lambda choice: APPROVAL_KINDS.index(choice["kind"]))]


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


def tool_end(facts: dict, done: bool, dialect: dict) -> tuple[dict, list]:
    """A finished call's ``_meta`` and its output, in the shared form."""
    content, cut = output(tool_text(facts, dialect))
    return {**(changes_meta(tool_changes(facts)) if done else {}), **cut}, content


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
    """The app's own "/" commands (ACP's ``availableCommands``) in the "/" list's form (pi-prompts.schema.json)."""
    withheld = {*(dialect.get("withheldCommands") or []), (dialect.get("steerCommand") or {}).get("name")}
    out = {}
    for row in rows if isinstance(rows, list) else []:
        name = row.get("name").strip().lstrip("/") if isinstance(row, dict) and isinstance(row.get("name"), str) else ""
        if name and name not in withheld and not re.search(r"\s", name):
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
           "given", "is_effort", "merge_facts", "own_methods", "setting_key", "title_of", "tool_changes", "tool_end", "tool_text",
           "with_kind"]
