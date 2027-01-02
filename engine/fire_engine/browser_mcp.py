"""The page beside this chat as MCP tools: the chat's agent opens, reads, clicks and types on the page its user sees.

The tools are those of agent-browser, the helper that does the work (``browser_tools.json``: its everyday tools, in few
words, listed here so that a chat has them before the helper was ever fetched). Each call runs that helper once against
this chat's page, through Fire's engine (fire_engine/browser/routes.py); the first one waits while it is fetched.

Fire attaches it to the chats it starts beside its window's tools (fire_engine/window_mcp.py, whose relay and server this
uses), and unlike those it is allowed nothing in advance: the app asks its user as it does for any tool.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

try:
    from fire_engine import window_mcp
except ImportError:  # run as a file by an agent's app: its neighbour in the same folder
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import window_mcp

NAME = "fire_browser"
ORCA_ENV = "FIRE_BROWSER_ORCA"  # Orca started this server for one of its chats (browser/in_orca.py): Fire may not show that one
FETCH_S = 1800.0  # the helper and its browser, on a slow line
CALL_S = 300.0
#: What an app lists the server by, where it shows its model one line of each (Codex: the first 240 characters).
SUMMARY = (
    "Your browser in this chat. Use it for every web page, http://localhost and files on this computer too, before web search, curl or any "
    "other browser, plugin or computer use you have. Your user sees the page live in the tab beside this chat, and uses the same page with "
    "their own mouse and keys."
)
INSTRUCTIONS = (
    SUMMARY + " Each action answers with what it changed: go on from that, without a new browser_snapshot. "
    "Take one when you come back to the page, as your user may have clicked, typed or gone elsewhere. Leave the page open when you are "
    "done. Sign-ins are your user's to do: ask them, and go on once they have. When they point at something, their message names its page, its selector and, when known, its source."
)

#: The same for an agent Orca runs, whose chat may be open in Orca alone.
IN_ORCA = ("This is the browser of Fire, another window your user may have this chat open in. Only when it answers that Fire doesn't show this "
           "chat, use another. ")


def spec(env: dict | None = None, *, chat: str | None = None) -> dict | None:
    """How to start this server for a chat (``window_mcp.spec``'s form), or None without a door or a chat to serve."""
    held = window_mcp.spec(env, chat=chat)
    if held is None or not chat:
        return None
    return {**held, "name": NAME, "description": SUMMARY, "args": [*held["args"][:-1], str(Path(__file__).resolve())]}


def tools() -> list[dict]:
    return json.loads(Path(__file__).with_name("browser_tools.json").read_text(encoding="utf-8"))["tools"]


#: How an app's model writes an argument when it doesn't look: as most other browser tools name it.
ALSO = {"selector": ("ref", "element", "target"), "text": ("value",), "values": ("value", "text"), "script": ("code", "expression", "function")}
#: The longest answer an app shows its model whole; past it some cut the middle out and others write it to a file.
MOST = 24_000


def _named(name: str, arguments: dict) -> dict:
    """The arguments by the helper's names for them."""
    takes = next(tool for tool in tools() if tool["name"] == name)["inputSchema"]["properties"]
    given = dict(arguments)
    for one, others in ALSO.items():
        for other in others:
            if one in takes and one not in given and other in given and other not in takes:
                given[one] = given.pop(other)
    if "values" in given and not isinstance(given["values"], list):
        given["values"] = [given["values"]]
    return given


def _lines_with(text: str, find: str) -> str:
    """The lines that hold the words, each with the line before and after it."""
    lines = [line for line in text.splitlines() if line.strip()]
    hits = [at for at, line in enumerate(lines) if find.lower() in line.lower()]
    near = sorted({at + by for at in hits for by in (-1, 0, 1) if 0 <= at + by < len(lines)})
    parts, before = [], None
    for at in near:
        if before is not None and at > before + 1:
            parts.append("…")
        parts.append(lines[at])
        before = at
    return "\n".join(parts) or f"No line has \u201c{find}\u201d."


#: A date or time field, which the helper lists as its parts: "Day Day", "Month Month" and a button for its calendar.
PARTS = re.compile(r"(?:^(?P<lead>(?:\+ )?) *- spinbutton \"(?P<name>[^\"]+) (?P=name)\" \[ref=\w+\].*\n?){2,}(?:^(?:\+ )? *- button \"(?P<shows>[^\"]+) (?P=shows)\" \[ref=\w+\]\n?)?", re.M)


def _whole(parts: re.Match) -> str:
    """That field as the one it is: the helper fills it by the ref of any of its parts."""
    rows = [row for row in parts[0].splitlines() if "- spinbutton " in row]
    values = " ".join(row.rpartition("]")[2].lstrip(": ") for row in rows)
    return re.sub(r"- spinbutton \".*?\"", "- date or time field", rows[0].rpartition("]")[0] + "]") + f": {values} (fill it whole: 2027-01-31, 14:30)\n"


def _plain(text: str) -> str:
    """The helper's words without its own count of what it has told."""
    text = PARTS.sub(_whole, text)
    text = re.sub(r"^network: waited .*\n?", "", text, flags=re.M)
    text = re.sub(r"^observation r\d+ full\n", "", text, flags=re.M)
    text = re.sub(r"^observation r\d+ delta \(base r\d+\)$", "Changed:", text, flags=re.M)
    return re.sub(r"^observation r\d+ unchanged$", "No control was added, removed or given another value.", text, flags=re.M).strip()


def _short(text: str, more: str) -> str:
    return text if len(text) <= MOST else f"{text[:MOST]}\n… {len(text) - MOST:,} more characters. {more}"


def _since(chat: str, began: float, name: str) -> str:
    """What the page says to whoever looks at it, and the files it gave, since the call began."""
    url, headers = window_mcp._connection()
    said = window_mcp.post(f"{url}/api/browser/said", {"chat": chat, "seconds": time.monotonic() - began, "all": name == "browser_snapshot"}, headers, 30)
    parts = [f"The page says: {words}" for words in said.get("words") or []]
    if said.get("text"):  # the controls alone were read as all there is
        parts.append(f"The page reads:\n{said['text']}")
    elif said.get("size"):
        parts.append(f"The page has {said['size']:,} characters of text too: browser_get_text.")
    if offers := said.get("offers"):
        parts.append(f"The field offers, to click ([role=option]): {' | '.join(offers)}")
    if said.get("holds"):
        parts.append(f"Its list closed; the field holds: {said['holds']}")
    if said.get("asks"):
        parts.append("The page waits for an answer only your user can give, in the tab beside this chat: tell them.")
    for file in said.get("files") or []:
        parts.append(f"Downloaded {file['name']}: {file['path']}" if file.get("path") else f"Still downloading {file['name']}.")
    return "\n".join(parts)


def _ready(chat: str) -> dict:
    """The helper, once it is here and the browser runs: the helper itself waits only seconds for one that starts."""
    url, headers = window_mcp._connection()
    answer = window_mcp.post(f"{url}/api/browser/ready", {"chat": chat} if os.environ.get(ORCA_ENV) else {}, headers, FETCH_S)
    if not answer.get("ok"):
        raise RuntimeError(answer.get("error") or answer.get("message") or "The browser can't be reached.")
    return answer


def call_tool(name: str, arguments: dict) -> dict:
    if name not in {tool["name"] for tool in tools()}:
        raise KeyError(name)
    chat = window_mcp.own_chat()
    try:
        if not chat:
            raise RuntimeError("Fire doesn't show this chat.")
        ready = _ready(chat)
        chat = ready.get("chat") or chat  # as Fire names it
        url, headers = window_mcp._connection()  # the token is new each time the engine starts
    except RuntimeError as exc:
        return {"content": [{"type": "text", "text": str(exc)}], "isError": True}
    from urllib.parse import quote

    folder = Path(ready["folder"])
    settings = folder / "helper.json"  # its own settings, never those of a copy the user has
    if not settings.is_file():
        settings.write_text("{}", encoding="utf-8")
    env = {name: value for name, value in os.environ.items() if not name.startswith("AGENT_BROWSER_")} | {
        "AGENT_BROWSER_CONFIG": str(settings),
        "AGENT_BROWSER_CDP": f"ws{url.removeprefix('http')}/api/browser/agent?chat={quote(chat, safe='')}",
        "AGENT_BROWSER_CDP_HEADERS": json.dumps({key: value for key, value in headers.items() if key != "Content-Type"}),
        "AGENT_BROWSER_NAMESPACE": "fire", "AGENT_BROWSER_SESSION": "fire-" + hashlib.sha256(chat.encode()).hexdigest()[:16],
        "AGENT_BROWSER_SCREENSHOT_DIR": str(folder / "shots"), "AGENT_BROWSER_NO_AUTO_DIALOG": "1", "AGENT_BROWSER_NO_WEBMCP": "1",
        "AGENT_BROWSER_OBSERVE": "1",  # what an action changed comes with its answer: no second call to see it
        "AGENT_BROWSER_IDLE_TIMEOUT_MS": "600000", "AGENT_BROWSER_NO_VERSION_CHECK": "1",
        "AGENT_BROWSER_SOCKET_DIR": ready["sockets"],  # not the user's ~/.agent-browser
    }
    (folder / "shots").mkdir(exist_ok=True)
    given = {key: value for key, value in _named(name, arguments).items() if key not in ("session", "extraArgs", "allowedDomains")}
    find = str(given.pop("find", "") or "") if name == "browser_get_text" else ""
    if name == "browser_get_text":
        given.setdefault("selector", "body")
    began = time.monotonic()
    # Into files, not pipes: the first call leaves the helper running, and on Windows that one holds the call's pipes, which
    # then end only when it does.
    with tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as err:
        try:
            subprocess.run([ready["helper"], "mcp", "call", "agent_" + name, "-"], input=json.dumps(given).encode(), env=env,
                           stdout=out, stderr=err, timeout=CALL_S, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except subprocess.TimeoutExpired:
            return {"content": [{"type": "text", "text": "The page didn't answer in time."}], "isError": True}
        said, complaint = (held.seek(0) or held.read() for held in (out, err))
    try:
        answer = json.loads(said)
    except ValueError:
        words = (complaint or said).decode("utf-8", "replace").strip()[-2000:]
        return {"content": [{"type": "text", "text": words or "The browser's helper gave no answer."}], "isError": True}
    if "content" not in answer:  # it never ran: a wrong argument
        words = str((answer.get("error") or {}).get("message") or "The browser's helper gave no answer.").split(" Shared arguments")[0]
        return {"content": [{"type": "text", "text": words.replace("agent_browser_", "browser_")}], "isError": True}
    # The words say it all; the same once more as data, with how the helper was started, only costs the agent's attention.
    for part in answer["content"]:
        if part.get("type") != "text":
            continue
        if find and not answer.get("isError"):
            part["text"] = _lines_with(part["text"], find)
        elif name != "browser_eval" and part["text"].startswith("{\n  \"data\""):  # nothing to say but how it was started
            part["text"] = "Done."
        elif name not in ("browser_eval", "browser_get_text"):
            part["text"] = _plain(part["text"])
            if answer.get("isError") and name == "browser_select" and "role=option" in part["text"]:
                part["text"] += ". It may offer them only as one types: browser_fill it, then click one."
        part["text"] = _short(part["text"], "Use find for the lines with a word, or selector for a part."
                              if name == "browser_get_text" else "Ask for a part of it.")
    if name not in ("browser_get_text", "browser_screenshot") and (more := _since(chat, began, name)):
        answer["content"].append({"type": "text", "text": more})
    return {key: answer[key] for key in ("content", "isError") if key in answer}


def handle(message: dict) -> dict | None:
    return window_mcp.serve(message, name=NAME, title="Browser", instructions=lambda: (IN_ORCA if os.environ.get(ORCA_ENV) else "") + INSTRUCTIONS, tools=tools, call=call_tool)


if __name__ == "__main__":
    sys.exit(window_mcp.main(handle))
