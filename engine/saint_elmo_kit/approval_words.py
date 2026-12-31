"""The words on an approval, for every app: one meaning, one word.

What a choice does decides what it is called; its id, its place and what goes back to the app stay the app's own.

- ``ALLOW``    this once
- ``TURN``     until the turn is over
- ``SESSION``  until the session is over
- ``ALWAYS``   for good
- ``DENY``     no, and the agent goes on
- ``STOP``     no, and the turn is over
- ``NEVER``    no, for good

A button says only this. What the request is for stands on the card, never on a button. A bridge of Fire's own uses these
names. An app that sends its own choices has the plain ones read here (``labels``); a choice that says something else keeps
the app's words. Never call a wider yes by a narrower name.

``title`` is the question on the card: a few plain words. The command, path or address stands under it, whole and exact, so
the title never repeats it.
"""

from __future__ import annotations

import json
import re

ALLOW, TURN, SESSION, ALWAYS = "Allow", "Allow for turn", "Allow for session", "Always allow"
DENY, STOP, NEVER = "Deny", "Deny and stop", "Always deny"
#: A yes or no to a question that isn't about permission.
YES, NO = "Yes", "No"
PLAN_TITLE = "Start this plan?"
KEEP_PLANNING = "Keep planning"
#: The agent wants to leave its plan mode and has no plan to show.
LEAVE_PLANNING = "Stop planning?"
PAGE_TITLE, OPEN = "Open this page?", "Open"
#: What more access is for: the internet, or a folder or file by its path.
MORE_ACCESS, INTERNET, EVERYTHING = "More access", "Internet", "everything"
ACCESS = {"read": "Read", "write": "Change", "deny": "No access to"}


ONCE_WORDS = frozenset(("allow", "allow once", "allow_once", "yes", "yes, proceed", "yes, just this once", "accept", "approve", "approve once"))
SESSION_WORDS = frozenset(f"{yes} for {span}" for yes in ("allow", "accept", "approve") for span in ("session", "this session"))
ALWAYS_WORDS = frozenset(("always allow", "allow always", "allow_always", "always approve", "always accept"))
NO_WORDS = frozenset(("deny", "reject", "reject_once", "reject once", "decline", "no"))
NEVER_WORDS = frozenset(("always deny", "deny always", "always reject", "reject always", "reject_always", "never"))
YES_THIS = re.compile(r"yes, run this [\w ]+", re.I)
#: A choice that lasts, with what the app says it covers.
LASTING = ((re.compile(r"(?:yes, (?:and )?)?(?:allow|accept|approve) (.+) (?:for|during) (?:this )?session", re.I), SESSION),
           (re.compile(r"yes, and don['’]t ask again for (.+) in this session", re.I), SESSION),
           (re.compile(r"(?:allow|accept|approve)(?: (.+))? (?:for|in) all future sessions", re.I), ALWAYS),
           (re.compile(r"yes, and don['’]t ask again for (.+)", re.I), ALWAYS),
           (re.compile(r"(?:yes, (?:and )?)?always (?:allow|accept|approve) (.+)", re.I), ALWAYS),
           (re.compile(r"no, and don['’]t ask again for (.+)", re.I), NEVER),
           (re.compile(r"always (?:deny|reject|decline) (.+)", re.I), NEVER))
#: The same with what it covers, for a card that would otherwise have two equal buttons.
COVERS = {SESSION: "Allow {} for session", ALWAYS: "Always allow {}", NEVER: "Always deny {}"}
#: A name in what it covers ('tool "ask_page"'): the card says it already.
QUOTED = re.compile(r'"[^"]*"')
#: The no after which the app waits for the user: its turn is over (seen in Grok Build 2.0.25, whose turn ends "cancelled").
NO_TELL = re.compile(r"no, and tell .+ what to do differently", re.I)


def _read(name: str, kind: str | None) -> tuple[str, str]:
    """An app's name for a choice as the shared word, and what the name says it covers. ``kind``: what the app says it does
    (ACP's allow_once, allow_always, reject_once, reject_always); a plain yes that lasts is never the word for once."""
    said = " ".join(str(name or "").split())
    plain = said.lower()
    if plain in SESSION_WORDS:
        return SESSION, ""
    for pattern, word in LASTING:
        if found := pattern.fullmatch(said):
            return word, found[1] or ""
    if plain in ALWAYS_WORDS or kind == "allow_always" and plain in ONCE_WORDS:
        return ALWAYS, ""
    if kind == "reject_always" and plain in NEVER_WORDS | NO_WORDS:
        return NEVER, ""
    if kind == "allow_once" and (plain in ONCE_WORDS or YES_THIS.fullmatch(said)):
        return ALLOW, ""
    if kind == "reject_once" and NO_TELL.fullmatch(said):
        return STOP, ""
    if kind == "reject_once" and plain in NO_WORDS:
        return DENY, ""
    return name, ""


def labels(choices) -> list[str]:
    """What a card's choices are called, for each ``(name, kind)`` of the app in its order. Two that would read the same say
    what sets them apart, as short as it goes: what each covers, else the app's own names. Never two equal buttons."""
    ways = []  # for each choice, its names from short to long
    for name, kind in choices:
        word, covers = _read(name, kind)
        brief = " ".join(QUOTED.sub("", covers).split())
        ways.append((word, *(COVERS[word].format(said) if said else word for said in (brief, covers)), str(name)))
    shown = [way[0] for way in ways]
    for longer in range(1, 4):
        shown = [way[longer] if shown.count(said) > 1 else said for said, way in zip(shown, ways)]
    return shown


# ── the title ──

#: What a tool does, by the names apps give it (their own and ACP's kinds), in lower case.
DOES = {
    **dict.fromkeys(("bash", "shell", "powershell", "terminal", "execute", "exec", "command", "commandexecution", "run_command", "run_commands",
                     "run_shell_command", "shell_command", "exec_command", "run_terminal_cmd", "run_terminal_command", "run command"), "run"),
    **dict.fromkeys(("write", "edit", "multiedit", "notebookedit", "patch", "apply_patch", "filechange"), "change"),
    **dict.fromkeys(("read", "ls"), "read"),
    **dict.fromkeys(("delete",), "delete"), **dict.fromkeys(("move",), "move"),
    **dict.fromkeys(("fetch", "webfetch"), "fetch"), **dict.fromkeys(("websearch",), "web"),
    **dict.fromkeys(("grep", "glob", "search"), "search"), **dict.fromkeys(("task", "agent"), "helper"),
    "skill": "skill", "permissions": "access", "exitplanmode": "plan",
}
TITLES = {"run": "Run this?", "read": "Read this?", "delete": "Delete this?", "move": "Move this?", "fetch": "Read this page?",
          "web": "Search the web?", "search": "Search files?", "helper": "Start a subagent?", "skill": "Use this skill?",
          "access": "More access?", "plan": PLAN_TITLE, "change": "Change this file?"}
CHANGED = {"add": ("Create this file?", "Create these files?"), "delete": ("Delete this file?", "Delete these files?")}
CHANGE = (TITLES["change"], "Change these files?")
#: The questions an app asks in a sentence of its own that says no more than the ones here.
SAME = {"run a command?": TITLES["run"], "apply file changes?": CHANGE[1], "review proposed plan": PLAN_TITLE}
#: How apps write a tool of a connected server (MCP).
SERVER_TOOLS = (re.compile(r"mcp__(?P<server>.+?)__(?P<tool>.+)"), re.compile(r"(?P<tool>\S+) \((?P<server>.+) MCP Server\)"),
                re.compile(r'Allow the (?P<server>.+) MCP server to run tool "(?P<tool>.+)"\?'))


def server_name(server: str) -> str:
    """A connected server as the user reads it: "notes" is Notes."""
    words = server.replace("_", " ").strip()
    return words[:1].upper() + words[1:]


def server_tool(name: str | None) -> tuple[str, str] | None:
    """The server and the tool in an app's name for a server's tool."""
    found = next((match for pattern in SERVER_TOOLS if (match := pattern.fullmatch(name or ""))), None)
    return (found["server"], found["tool"]) if found else None


def use(server: str, tool: str) -> str:
    return f"Use {tool} from {server_name(server)}?"


def title(tool: str | None, said: str = "", changes=()) -> str:
    """The question on the card. ``said``: the app's own words, kept where the tool is none of these."""
    given = " ".join(said.split())
    for name in (tool, given, given.removeprefix("Allow ").removesuffix("?")):
        if found := server_tool(name):
            return use(*found)
    if changes:
        kinds = {change.get("kind") for change in changes}
        return CHANGED.get(kinds.pop() if len(kinds) == 1 else None, CHANGE)[len(changes) > 1]
    if does := DOES.get(str(tool or "").lower()):
        return TITLES[does]
    if given.lower() in SAME:
        return SAME[given.lower()]
    return f"Use {given}?" if re.fullmatch(r"\w+", given) else said


# ── what stands under it ──

#: What says itself what it is: a command, a path, an address.
PLAIN = frozenset(("command", "cmd", "file_path", "filePath", "notebook_path", "path", "url"))


def arguments(given: dict) -> str:
    """What a call was given, whole: a command, path or address on its own as it is, anything else by name (JSON, which the
    card draws as "name: value" lines)."""
    [name, value] = next(iter(given.items()), ("", None))
    if len(given) == 1 and name in PLAIN and isinstance(value, str):
        return value
    return json.dumps(given, ensure_ascii=False) if given else ""


#: What a title says around a command without telling the user more.
FILLER = frozenset(("", "run", "execute", "shell", "bash", "command", "run command"))


def about(said: str, detail: str | None, changes=()) -> str:
    """What the app's own title says that nothing else on the card does, once the card has a title of its own."""
    rest = " ".join(said.split())
    if server_tool(rest) or re.fullmatch(r"\w+", rest):
        return ""  # a tool's name: the title has it
    try:
        given = json.loads(detail or "")
    except ValueError:
        given = None
    for text in (*(given.values() if isinstance(given, dict) else (detail,)), *(change.get("path") for change in changes)):
        rest = rest.replace(" ".join(str(text).split()), "") if text else rest
    rest = rest.strip(" :`?\"'")
    return "" if rest.lower() in FILLER or changes and re.fullmatch(r"\d+ files|Approve edit", rest) else rest


def orca_words(body: dict) -> dict:
    """An approval of Orca's own in the shared words: its title and what its choices are called. The rest is as it came. One
    from an app connected on its own (its choices carry a ``kind``) has them already."""
    options = [option for option in body.get("options") or [] if isinstance(option, dict)]
    if any("kind" in option for option in options):
        return body
    subject = body.get("subject") if isinstance(body.get("subject"), dict) else {}
    page, plan = subject.get("kind") == "url", subject.get("kind") == "plan"
    own = {"open": OPEN, "decline": DENY} if page else {}

    def word(option, shared):
        if plan and option.get("intent") == "allow_once":
            return ALLOW
        if option.get("label") == "Stop" and not option.get("intent"):  # Codex's cancel: the turn is over
            return STOP
        return own.get(option.get("id")) or shared
    shared = labels((str(option.get("label") or ""), option.get("intent")) for option in options)
    asked = PAGE_TITLE if page else PLAN_TITLE if plan else title(body.get("toolName"), str(body.get("title") or ""))
    return {**body, "title": asked, "options": [{**option, "label": word(option, said)} for option, said in zip(options, shared)]}


def worker_words(entry: dict) -> dict:
    """A worker's request (Orca's orchestration) with the shared title; the worker's own words for it stay with Orca."""
    approval = entry.get("approval") if isinstance(entry.get("approval"), dict) else {}
    summary = approval.get("summary")
    if not isinstance(summary, dict) or not summary.get("title"):
        return entry
    return {**entry, "approval": {**approval, "summary": {**summary, "title": title(summary.get("tool"), str(summary["title"]))}}}


__all__ = ["ALLOW", "ALWAYS", "DENY", "KEEP_PLANNING", "LEAVE_PLANNING", "NEVER", "NO", "OPEN", "PAGE_TITLE", "PLAN_TITLE", "SESSION", "STOP", "TURN", "YES",
           "about", "arguments", "labels", "orca_words", "server_name", "server_tool", "title", "use", "worker_words"]
