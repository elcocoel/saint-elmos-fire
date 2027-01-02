"""Fire's window as MCP tools: every chat Fire starts can operate the window it is shown in, natively.

Fire's page answers ``POST /api/surface`` (fire_engine/surface.py) with its window actions: open a chat, put one beside
another, hide, switch the theme, pick a voice, find and press any visible control, undo. An agent used to learn that
only from a guide and a shell helper, so a fresh user's agent said it couldn't. This is the same relay
as an MCP server (stdio, JSON-RPC, standard library only), so the agent sees the actions as its own tools:

  ``chats_panes_view``  what the window offers now (each action, its arguments), and what it shows; with ``family``, one
                        family of the connected apps' own commands (fire_engine/world_relay.py);
  ``chats_panes_act``   run one action, ``{action, arguments}``, the window's or an app's own by name; answers
                        ``{ok, code, message, result, door}``.

Every call carries this chat's id, so it reaches the door whose page shows this chat (Fire, another app's, or a door the user
keeps on this machine), all on one engine and one tool; ``door`` names another.

The live action list is also written into ``act``'s description when the tools are listed, so the agent can act
without a first lookup. A door may add its own brief to discover (``result.brief``, how to serve in it): it goes into
the server's instructions and ``act``'s description too, so every app's agent has it, whatever the app. The original Fire offered the same two tools over the same actions through its workspace MCP
shim.

Fire attaches it to the chats it starts (``spec()``: Claude Code's --mcp-config, Codex's per-thread ``config`` on
thread/start and thread/resume, ACP's ``session/new`` mcpServers), without touching the user's own app settings. Run as
a file:

  python window_mcp.py          reads FIRE_SURFACE_URL (the engine's door) and, when the app wrote one, the agent
                                token in FIRE_DIR/agent-token (the file, never the token on a command line)
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

NAME = "fire_window"  # the server's name: Claude Code's tools read mcp__fire_window__chats_panes_view / _act
URL_ENV = "FIRE_SURFACE_URL"
DIR_ENV = "FIRE_DIR"
MCP_PREFS_ENV = "FIRE_MCP_PREFERENCES"
#: The server as JSON ({name, command, args, env}), in every bridge's environment: the bridge gives it to each chat it
#: starts or resumes, with CHAT_ENV set to that chat (the contract's windowTools).
SPEC_ENV = "FIRE_WINDOW_MCP"
CHAT_ENV = "FIRE_CHAT"  # the chat this server serves, as Fire's list names it (``<app>~<id>``): "beside you"
#: The app this server serves, when one server is for all its chats in a folder (OpenCode): each call names its own chat.
APP_ENV = "FIRE_CHAT_APP"
CALL_CHAT = "ai.opencode/sessionID"  # the ``_meta`` of a call that names it, by the app's own id
#: Orca doesn't tell a server which Codex chat started it; Codex names its thread in each call, and Orca knows whose it is.
THREADS_ENV, CALL_THREAD, THREAD = "FIRE_BROWSER_ORCA", "threadId", "thread:"
ORCA_CHAT_ENV = "ORCA_AGENT_SESSION_ID"  # Orca's id for a chat it started; Codex passes it on when told to (window_tools.py)
#: MCP versions this server speaks (tools only; nothing in them differs for it). It answers the client's own version
#: when it is one of these, else the newest.
VERSIONS = ("2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")
#: A long action (a hundred new chats) keeps its call open; the relay itself gives up after 600 s.
CALL_TIMEOUT_S = 630.0
LIST_TIMEOUT_S = 2.0  # listing the tools never holds a chat's start up for long (the static list stands in)
MAX_BRIEF = 6000  # a door's brief, at most: words for the agent, not a manual
#: The tool names, for an app's allow list: Claude Code's --allowedTools.
#: Named for the words an agent searches its tools with ("chat", "pane", "window"): Codex, among a few hundred tools,
#: looked for those in tool names and missed "discover" and "act".
TOOLS = ("chats_panes_view", "chats_panes_act")

#: Fire draws a web picture as a link, never loading it (packages/transcript/src/web-pictures.ts). The project folder: an
#: app connected directly serves Fire only the files of its chats' folders, so one in the temporary folder stays a name.
PICTURES = ("Fire never loads a picture from the web: to show one, save it in your project folder on this computer first "
            "and show that file.")
#: What an agent does when Fire itself is the trouble: the facts, then help, then the report only its user can send.
HELP = ("When they say something in Fire is slow, broken or missing, run help.facts with chats_panes_act (this computer, Fire, "
        "speech, apps, last errors), try to help, and if that isn't enough offer the report: help.report(happened) opens it "
        "with what happened filled in. They change it, read it and press Send; you can't send it.")
INSTRUCTIONS = (
    "You are running inside Fire, the app your user sees this chat in. Fire's window is yours to operate when they "
    "ask: open or show a chat, put a chat beside you (panes.split), hide or bring back chats, rename one, start new "
    "chats, switch the theme or light/dark, change the layout, pick a voice, press any visible control, undo. Use the "
    "chats_panes_act tool for it (chats_panes_view lists what the window offers now); never tell your user you can't change Fire's "
    "window. Act only on what they asked, then tell them the answer's result.said in one short sentence, and that "
    "they can say \"undo\". When ok is false, tell them what didn't happen (code surface_unavailable: no Fire window "
    "is open). " + PICTURES + " " + HELP
)
#: Where the rest is written: the guide's folder the engine installs in the app's data folder at start (readable
#: without the token), else served at Fire's address (fire_engine/homes/connect.py). {where} is one or the other.
MORE = (" Each connected app's own commands (its workspaces, a chat's options and history, its settings) run through "
        "chats_panes_act too, by name: {where}/AGENCY.md says how, and {where}/COMMANDS.md lists every one and whether "
        "it is yours to run, the user confirms it, or it is the user's own. When they want a tunnel, or Fire on their "
        "phone away from home, follow {where}/TUNNEL.md.")


#: What an agent of a server for several chats is told in place of its chat's id.
NAMED = ("chats_panes_view names this chat (chat) and the pane it is in: \"beside you\" means a pane beside that one "
         "(panes.split with that pane).")


def _guide() -> str:
    folder = (os.environ.get(DIR_ENV) or "").strip()
    if folder and (Path(folder) / "connect" / "COMMANDS.md").is_file():
        return str(Path(folder) / "connect")
    address = (os.environ.get(URL_ENV) or "").strip().rstrip("/")
    return f"{address}/connect" if address else ""


_OWN: list = []
_CALLING: list = []  # the chat the call being answered comes from, as ``<app>~<the app's own id>`` (APP_ENV)


def own_chat() -> str:
    """This chat's id in Fire's list: the one Fire gave (a chat Fire started), else, for a chat Orca started, Orca's
    session id when the window lists that chat (Fire names Orca's chats by it). Empty when neither is known. While a call
    names its own chat (``APP_ENV``), that one."""
    if _CALLING:
        return _CALLING[0]
    if _OWN:
        return _OWN[0]
    chat = (os.environ.get(CHAT_ENV) or "").strip()
    orca = (os.environ.get(ORCA_CHAT_ENV) or "").strip()
    if not chat and orca:
        view = surface({"operation": "invoke", "action": "view.read", "arguments": {}}, timeout=LIST_TIMEOUT_S)
        listed = (view.get("result") or {}).get("chats") if view.get("ok") else None
        if isinstance(listed, list) and any(isinstance(c, dict) and c.get("id") == orca for c in listed):
            chat = orca
        elif not view.get("ok"):
            return ""  # no window to ask yet: ask again next time
    _OWN.append(chat)
    return chat


def brief(found: dict) -> str:
    """The door's own brief from a discover answer, trimmed to MAX_BRIEF; empty when it gave none."""
    words = (found.get("result") or {}).get("brief") if found.get("ok") else None
    if not isinstance(words, str) or not words.strip():
        return ""
    words = words.strip()
    return words if len(words) <= MAX_BRIEF else words[:MAX_BRIEF].rsplit("\n", 1)[0] + "\n…"


def _door_brief() -> str:
    words = brief(surface({"operation": "discover"}, timeout=LIST_TIMEOUT_S))
    return f"\n\nThe window this chat is shown in says how to serve in it:\n{words}" if words else ""


def instructions() -> str:
    where = _guide()
    words = INSTRUCTIONS + (MORE.format(where=where) if where else "")
    chat = own_chat()
    if chat:
        words += (f" This chat is {chat} in Fire's list; view.read shows the pane it is in, so \"beside "
                  "you\" means a pane beside that one (panes.split with that pane).")
    elif os.environ.get(APP_ENV):
        words += f" {NAMED}"
    return words + _door_brief()


# ── what Fire attaches ────────────────────────────────────────────────────────────────────────────────────────────


def spec(env: dict | None = None, *, chat: str | None = None) -> dict | None:
    """How to start this server for a chat, or None when this engine has no door to reach (tests, a bare engine).

    ``{"name", "command", "args", "env"}``: each app's own shape is built from it by its bridge. ``chat``: the chat's
    id in Fire's list, so the agent knows which pane is its own."""
    source = os.environ if env is None else env
    url = (source.get(URL_ENV) or "").strip()
    if not url:
        return None
    child = {URL_ENV: url}
    folder = (source.get(DIR_ENV) or "").strip()
    if folder:
        child[DIR_ENV] = folder
    if source.get("FIRE_MCP_CONNECTORS") != "0":
        if preferences := source.get(MCP_PREFS_ENV):
            child[MCP_PREFS_ENV] = preferences
        elif state := source.get("FIRE_STATE"):
            child[MCP_PREFS_ENV] = str(Path(state) / "mcp_preferences.json")
    if chat:
        child[CHAT_ENV] = chat
    # In UTF-8 mode by flag: the app starts it with its own environment, without Fire's PYTHONUTF8. Imported here, as
    # only the engine asks: the copy beside the launcher runs alone, without the package.
    from fire_engine.desktop_platform import python_argv
    command, *args = python_argv(Path(__file__).resolve())
    return {"name": NAME, "command": command, "args": args, "env": child}


def servers(env: dict | None = None, *, chat: str | None = None) -> list[dict]:
    """Every server a chat of Fire's gets: its window, and the page beside it (fire_engine/browser_mcp.py)."""
    from fire_engine import browser_mcp

    return [server for server in (spec(env, chat=chat), browser_mcp.spec(env, chat=chat)) if server is not None]


def claude_args(env: dict | None = None, *, chat: str | None = None) -> list[str]:
    """Claude Code: the servers for this session only (--mcp-config, the user's own servers stay), the window's two tools
    allowed without a prompt (--allowedTools)."""
    given = servers(env, chat=chat)
    if not given:
        return []
    config = {"mcpServers": {server["name"]: {"type": "stdio", "command": server["command"], "args": server["args"],
                                               "env": server["env"]} for server in given}}
    allowed = ",".join(f"mcp__{NAME}__{tool}" for tool in TOOLS)
    return [f"--mcp-config={json.dumps(config)}", f"--allowedTools={allowed}"]


def codex_config(env: dict | None = None, *, chat: str | None = None) -> dict:
    """Codex: the ``config`` overrides of app-server's thread/start and thread/resume, for that thread only (the
    user's config.toml is untouched). The window's tools run without an approval question, and a long action isn't cut off
    at Codex's 60 s tool default."""
    config = {}
    for server in servers(env, chat=chat):
        key = f"mcp_servers.{server['name']}"
        config |= {f"{key}.command": server["command"], f"{key}.args": server["args"], f"{key}.env": server["env"],
                   f"{key}.tool_timeout_sec": int(CALL_TIMEOUT_S),
                   **({f"{key}.default_tools_approval_mode": "approve"} if server["name"] == NAME else {})}
    return config


def acp_servers(env: dict | None = None, *, chat: str | None = None) -> list[dict]:
    """ACP: ``session/new``'s mcpServers (stdio, which every ACP agent must support)."""
    return [{"name": server["name"], "command": server["command"], "args": server["args"],
             "env": [{"name": k, "value": v} for k, v in server["env"].items()]} for server in servers(env, chat=chat)]


# ── the relay ─────────────────────────────────────────────────────────────────────────────────────────────────────


def _connection() -> tuple[str, dict]:
    url = (os.environ.get(URL_ENV) or "").strip().rstrip("/")
    if not url:
        raise RuntimeError("Fire's address is not set, so its window can't be reached.")
    headers = {"Content-Type": "application/json"}
    folder = (os.environ.get(DIR_ENV) or "").strip()
    token_file = Path(folder) / "agent-token" if folder else None
    token = ""
    if token_file is not None and token_file.is_file():
        token = token_file.read_text(encoding="utf-8").strip()  # rewritten each time the engine starts: read on every call
    if token:
        headers["Authorization"] = f"Bearer {token}"
    else:  # a development engine without the app's shell: its Host/Origin guard is the check
        headers["Origin"] = url
    return url, headers


def caller() -> str:
    """This chat as the engine may find it on a page: the id Fire gave it, else Orca's session id. Sent with every
    call, so the engine routes it to the door whose page shows this chat (fire_engine/surface.py)."""
    if _CALLING:
        return _CALLING[0]
    return (os.environ.get(CHAT_ENV) or "").strip() or (os.environ.get(ORCA_CHAT_ENV) or "").strip()


def surface(body: dict, timeout: float = CALL_TIMEOUT_S) -> dict:
    """POST /api/surface; the window's answer (an error answer too), or a local one when the engine isn't there."""
    try:
        url, headers = _connection()
    except RuntimeError as exc:
        return {"ok": False, "code": "surface_unavailable", "message": str(exc)}
    if chat := caller():
        body = {**body, "chat": chat}
    return post(f"{url}/api/surface", body, headers, timeout)


def post(address: str, body: dict, headers: dict, timeout: float) -> dict:
    """The engine's answer to one question, an error answer too, or a local one when it isn't there."""
    request = urllib.request.Request(address, data=json.dumps(body).encode(), headers=headers, method="POST")
    ask = urllib.request.build_opener(urllib.request.ProxyHandler({})).open  # this machine: never through a proxy
    try:
        with ask(request, timeout=timeout) as response:
            return json.loads(response.read() or b"{}")
    except urllib.error.HTTPError as exc:  # 503 (no page), 504 (no answer), 400/404 (a bad call): the body says why
        try:
            return json.loads(exc.read() or b"{}")
        except ValueError:
            return {"ok": False, "code": "engine_error", "message": f"Fire answered {exc.code}."}
    except (urllib.error.URLError, OSError, ValueError) as exc:
        return {"ok": False, "code": "engine_unreachable", "message": f"Fire's engine didn't answer ({exc})."}


def _signature(action: dict) -> str:
    schema = action.get("inputSchema") if isinstance(action.get("inputSchema"), dict) else {}
    props = schema.get("properties") if isinstance(schema.get("properties"), dict) else {}
    required = set(schema.get("required") or [])
    args = ", ".join(key if key in required else f"{key}?" for key in props)
    return f"{action.get('name')}({args})"


def _self() -> str:
    chat = own_chat()
    return f"This chat is {chat} in Fire's list (\"beside you\": beside the pane view.read shows it in). " if chat else \
        f"{NAMED} " if os.environ.get(APP_ENV) else ""


def _families(actions: list) -> str:
    """One line for the apps' own commands: each family and how many of its commands are this agent's to run."""
    counts: dict[str, int] = {}
    for action in actions:
        if isinstance(action, dict) and action.get("world"):
            counts[str(action.get("family"))] = counts.get(str(action.get("family")), 0) + 1
    if not counts:
        return ""
    return ("\nEach connected app's own commands too, by name (name what one acts on in arguments.target as {home, kind, "
            "id}); chats_panes_view with family lists a family's with their arguments: "
            + ", ".join(f"{name} ({n})" for name, n in sorted(counts.items())) + ".")


def tools(*, use_window: bool = True) -> list[dict]:
    found = surface({"operation": "discover", "world": True}, timeout=LIST_TIMEOUT_S) if use_window else {}
    everything = (found.get("result") or {}).get("actions") if found.get("ok") else None
    everything = everything if isinstance(everything, list) else []
    actions = [a for a in everything if isinstance(a, dict) and not a.get("world")]
    if actions:
        listing = "Actions the window offers now (chats_panes_view gives each one's argument schema):\n" + "\n".join(
            f"- {_signature(a)}: {str(a.get('description') or '').strip()}" for a in actions)
    else:
        listing = ("No Fire window answered just now; call chats_panes_view for the actions once one is open. They include "
                   "chats.open(chat), panes.split(chat, pane?, side?), chats.hide(chats), chats.show(chats), "
                   "chats.showOnly(keep), appearance.setMode(mode), appearance.setTheme(theme), layout.switch(name), "
                   "voice.pickVoice(voice, scope?), controls.inspect(), controls.activate(handle), undo(), view.read(), help.report(happened?).")
    listing += _families(everything)
    # The door's brief goes before the list: an app may cut a long description, and the list is in chats_panes_view too.
    if use_window and (words := brief(found)):
        listing = f"The window this chat is shown in says how to serve in it:\n{words}\n\n{listing}"
    return [
        {"name": TOOLS[0],
         "description": "What Fire's window offers right now: every action with its argument schema, and the view "
                        "(panes, tabs, focus, chats, hidden chats). Fire is the app your user sees this chat in. With "
                        "family: that family of the connected apps' own commands, each with its arguments.",
         "inputSchema": {"type": "object", "properties": {
             "family": {"type": "string", "description": "A family of the apps' own commands (e.g. chats, workspaces)."},
             "door": {"type": "string", "description": "Only when your user names another door (e.g. myapp)."}},
             "additionalProperties": False},
         "annotations": {"title": "Fire window: what it offers", "readOnlyHint": True, "openWorldHint": False}},
        {"name": TOOLS[1],
         "description": "Operate Fire's window when your user asks (open a chat, put one beside this chat, hide, "
                        "switch to dark, pick a voice, press a control, undo). Chats are named by title (or a part "
                        "that names one) or id; panes are numbered from 1 (left or top). Answers {ok, code, message, "
                        "result}: tell your user result.said. " + PICTURES + " " + HELP + " " + (_self() if use_window else "") + listing,
         "inputSchema": {"type": "object", "properties": {
             "action": {"type": "string", "description": "The action's name, e.g. panes.split."},
             "arguments": {"type": "object", "description": "The action's arguments (its schema from chats_panes_view)."},
             "door": {"type": "string", "description": "Only when your user names another door (e.g. myapp)."}},
             "required": ["action"]},
         "annotations": {"title": "Fire window: act", "readOnlyHint": False, "destructiveHint": False,
                         "openWorldHint": False}},
    ]


def call_tool(name: str, arguments: dict) -> dict:
    door = arguments.get("door") if isinstance(arguments.get("door"), str) and arguments.get("door") else None
    family = arguments.get("family") if isinstance(arguments.get("family"), str) and arguments.get("family") else None
    if name == TOOLS[0] and family:
        answer = surface({"operation": "discover", "family": family, **({"door": door} if door else {})})
        if answer.get("ok"):
            actions = [a for a in (answer.get("result") or {}).get("actions") or [] if isinstance(a, dict) and a.get("world")]
            answer = {**answer, "result": {"family": family, "actions": actions}}
            if not actions:
                answer = {**answer, "ok": False, "code": "invalid_arguments",
                          "message": f"No family {family} with commands you may run (COMMANDS.md lists them)."}
    elif name == TOOLS[0]:
        body: dict = {"operation": "discover"}
        answer = surface({**body, **({"door": door} if door else {})})
        if answer.get("ok"):
            view = surface({"operation": "invoke", "action": "view.read", "arguments": {},
                            **({"door": door} if door else {})})
            if view.get("ok"):
                answer = {**answer, "view": view.get("result")}
    elif name == TOOLS[1]:
        action = arguments.get("action")
        if not isinstance(action, str) or not action.strip():
            return _result({"ok": False, "code": "invalid_arguments", "message": "chats_panes_act needs an action name."})
        args = arguments.get("arguments") if isinstance(arguments.get("arguments"), dict) else {
            # the action's arguments given beside its name, not inside "arguments": taken as meant
            k: v for k, v in arguments.items() if k not in ("action", "arguments", "door")}
        answer = surface({"operation": "invoke", "action": action.strip(), "arguments": args,
                          **({"door": door} if door else {})})
    else:
        raise KeyError(name)
    return _result(answer)


def _result(answer: dict) -> dict:
    said = (answer.get("result") or {}).get("said") if isinstance(answer.get("result"), dict) else None
    head = said if answer.get("ok") and isinstance(said, str) else (
        "ok" if answer.get("ok") else f"not done ({answer.get('code')}): {answer.get('message') or ''}".strip())
    return {"content": [{"type": "text", "text": head + "\n" + json.dumps(answer, ensure_ascii=False)}],
            "structuredContent": answer, "isError": not answer.get("ok")}


# ── MCP over stdio ────────────────────────────────────────────────────────────────────────────────────────────────


def allowed_tools() -> tuple[str, ...]:
    """Also runs in the standalone server copied beside Fire's launcher."""
    path = os.environ.get(MCP_PREFS_ENV)
    if not path:
        return TOOLS
    try:
        saved = json.loads(Path(path).read_text(encoding="utf-8"))
        pick = saved["apps"].get("fire")
        # A default (all tools, or a named set made for other apps) never hides Fire's own window: only a choice made
        # for Fire itself narrows it.
        if pick is None or pick["mode"] in ("all", "inherit"):
            return TOOLS
        picks = pick["tools"].get("fire", {}) if pick["mode"] == "set" else pick["tools"]
        rule = picks.get(NAME, picks.get("*", []))
        if isinstance(rule, dict):
            excluded = rule["except"]
            return tuple(tool for tool in TOOLS if tool not in excluded) if isinstance(excluded, list) else ()
        return tuple(tool for tool in TOOLS if tool in rule) if isinstance(rule, list) else ()
    except FileNotFoundError:
        return TOOLS
    except (OSError, ValueError, TypeError, AttributeError, KeyError):
        return ()


def _shown() -> list[dict]:
    allowed = allowed_tools()
    return [tool for tool in tools(use_window=TOOLS[1] in allowed) if tool["name"] in allowed]


def _allowed_call(name: str, arguments: dict) -> dict:
    if name not in allowed_tools():
        raise KeyError(name)
    return call_tool(name, arguments)


def handle(message: dict) -> dict | None:
    return serve(message, name=NAME, title="Fire window", instructions=instructions, tools=_shown, call=_allowed_call)


def serve(message: dict, *, name: str, title: str, instructions, tools, call) -> dict | None:
    """One message of the protocol, for a server of these tools."""
    method, msg_id = message.get("method"), message.get("id")
    if msg_id is None:
        return None  # a notification (initialized, cancelled): nothing to answer
    params = message.get("params") if isinstance(message.get("params"), dict) else {}
    try:
        if method == "initialize":
            asked = params.get("protocolVersion")
            result = {"protocolVersion": asked if asked in VERSIONS else VERSIONS[0],
                      "capabilities": {"tools": {"listChanged": False}},
                      "serverInfo": {"name": name, "title": title, "version": "0.1.0"},
                      "instructions": instructions()}
        elif method == "ping":
            result = {}
        elif method == "tools/list":
            result = {"tools": tools()}
        elif method == "tools/call":
            arguments = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
            meta = params.get("_meta") if isinstance(params.get("_meta"), dict) else {}
            if (app := os.environ.get(APP_ENV)) and isinstance(meta.get(CALL_CHAT), str):
                _CALLING[:] = [f"{app}~{meta[CALL_CHAT]}"]
            elif os.environ.get(THREADS_ENV) and not os.environ.get(ORCA_CHAT_ENV) and isinstance(meta.get(CALL_THREAD), str):
                _CALLING[:] = [f"{THREAD}{meta[CALL_THREAD]}"]
            try:
                result = call(str(params.get("name")), arguments)
            except KeyError:
                return {"jsonrpc": "2.0", "id": msg_id,
                        "error": {"code": -32602, "message": f"Unknown tool: {params.get('name')}"}}
            finally:
                _CALLING.clear()
        elif method in ("resources/list", "prompts/list"):
            result = {method.split("/")[0]: []}
        else:
            return {"jsonrpc": "2.0", "id": msg_id, "error": {"code": -32601, "message": f"Method not found: {method}"}}
    except Exception as exc:  # noqa: BLE001 - one bad call never ends the server
        return {"jsonrpc": "2.0", "id": msg_id, "error": {"code": -32603, "message": str(exc)}}
    return {"jsonrpc": "2.0", "id": msg_id, "result": result}


def main(answer=None) -> int:
    """JSON-RPC lines, read and written as UTF-8 bytes by this code, whatever the interpreter's locale: the agent app
    starts this server with its own environment, and a piped Python on Windows would otherwise read and write the ANSI
    code page (cp1252: "Ação" reached Fire as "AÃ§Ã£o", and "Á", "→" or an emoji ended the server)."""
    reader, writer = sys.stdin.buffer, sys.stdout.buffer
    for raw in reader:
        line = raw.decode("utf-8", "replace").strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except ValueError:
            continue
        if not isinstance(message, dict):
            continue
        reply = (answer or handle)(message)
        if reply is not None:
            writer.write(json.dumps(reply, ensure_ascii=False).encode("utf-8") + b"\n")
            writer.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
