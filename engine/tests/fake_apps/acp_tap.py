"""Between Fire and a real ACP app: passes every message on and writes it down; then makes the recording a test plays.

    acp_tap.py <raw.jsonl> -- <the real program> <its arguments>     (Fire starts this instead of the app)

``make`` (real_acp_apps.py calls it): a recording holds what the app sent, as it sent it, in the form ``recorded_acp.py`` plays. It leaves out what is of the
machine it ran on: the folders become ``{cwd}`` and ``{home}``, the session's id ``{session}``. It joins a message's pieces
into a few, keeps one of each kind of answer, and refuses to write a file that still names a person's folder. The machine's
name becomes ``this-machine``. Notifications of the app's own stay where they are about the chat. ``files``
is a copy of what the app itself keeps of the chat, where Fire reads that too.
"""
import json
import re
import socket
import subprocess
import sys
import threading
import time

PIECES = 3  # how many pieces a message's words keep: enough to see them grow
WORDS = ("agent_message_chunk", "agent_thought_chunk", "user_message_chunk")


def run(raw, command):
    process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    lock, who = threading.Lock(), process.pid

    def note(sender, line):
        try:
            message = json.loads(line)
        except ValueError:
            return
        with lock, open(raw, "a", encoding="utf-8") as log:
            log.write(json.dumps({"at": round(time.time(), 3), "run": who, "from": sender, "message": message}) + "\n")

    def down():
        for line in sys.stdin.buffer:
            note("fire", line)
            try:
                process.stdin.write(line)
                process.stdin.flush()
            except (BrokenPipeError, ValueError):
                return
        process.stdin.close()

    threading.Thread(target=down, daemon=True).start()
    for line in process.stdout:
        note("app", line)
        sys.stdout.buffer.write(line)
        sys.stdout.buffer.flush()
    sys.exit(process.wait())


def sessions_in(value):
    """The chats a notification names, under whichever key ends in "session id"."""
    if isinstance(value, dict):
        for key, item in value.items():
            if isinstance(item, str) and key.lower().replace("_", "").endswith("sessionid"):
                yield item
            else:
                yield from sessions_in(item)
    elif isinstance(value, list):
        for item in value:
            yield from sessions_in(item)


def told(message, session, about):
    """The step for something the app only tells: about the chat, or about one it started (``about``: those met so far)."""
    params = message.get("params") or {}
    if message.get("method") == "session/update":
        if params.get("sessionId") == session:
            return {"update": params["update"]}
        return {"update": params["update"], "of": params["sessionId"]} if params.get("sessionId") in about else None
    if "id" in message or "method" not in message or session not in (named := set(sessions_in(params))) and not named & about:
        return None
    about |= named - {session}
    return {"tell": message["method"], "params": params}


def reads(message):
    """Fire only looks something up: no part of what goes on."""
    return str(message.get("method")).startswith("_") and message["method"].endswith("/info")


def steps(rows, start):
    """What the app did from Fire's request at ``start`` to its answer, as ``recorded_acp.py``'s steps."""
    request, out, session = rows[start]["message"], [], (rows[start]["message"].get("params") or {}).get("sessionId")
    asked, called, about, given = {}, {}, set(), []
    for at in range(start + 1, len(rows)):
        row, message = rows[at], rows[at]["message"]
        if row["run"] != rows[start]["run"]:
            continue
        if row["from"] == "fire":
            if message.get("method") == "session/cancel":
                out.append({"wait": "session/cancel"})
            elif message.get("method") == "session/prompt" or str(message.get("method")).startswith("_") and not reads(message):
                called[message["id"]] = step = {"wait": message["method"], "reply": {}, "then": []}
                given += [(value, "{" + key + "}") for key, value in message["params"].items()
                          if key.endswith("Id") and key != "sessionId" and isinstance(value, str)]  # Fire's own id for it, which the app says again
                out.append(step)
            continue
        if message.get("method") == "session/update" and session is None:
            out.append({"update": message["params"]["update"]})
        elif step := told(message, session, about):
            out.append(replaced(step, given))
        elif "method" in message and "id" in message:
            step = {"ask": message["method"], "params": message["params"]}
            asked[message["id"]] = step
            out.append(step)
        elif message.get("id") == request["id"]:
            session = session or (message.get("result") or {}).get("sessionId")
            return joined([*out, *trailing(rows, at, session, about),
                           {"error": message["error"]} if "error" in message else {"result": message.get("result")}])
        elif message.get("id") in called:
            called[message["id"]]["reply"] = message.get("result", {})
    return joined([*out, {"exit": 0}])


def trailing(rows, answered, session, about):
    """What the app still sent about the chat after its answer (commands, a title, how full it is), until Fire asked again."""
    found = []
    for row in rows[answered + 1:]:
        message = row["message"]
        if row["run"] != rows[answered]["run"] or row["from"] == "fire" and "method" in message and not reads(message):
            break
        if row["from"] == "app" and (step := told(message, session, about)):
            found.append(step)
    return found


def joined(found):
    """The same steps with each message's words in a few pieces instead of hundreds."""
    def text(step):
        update = step.get("update") or {}
        content = update.get("content") or {}
        return content["text"] if update.get("sessionUpdate") in WORDS and content.get("type") == "text" else None

    def with_text(step, words):
        return {**step, "update": {**step["update"], "content": {**step["update"]["content"], "text": words}}}

    def same(one, other):
        return {**one, "update": {**one["update"], "content": None}} == {**other, "update": {**other["update"], "content": None}}
    return pieces(found, text, with_text, same)


def pieces(found, text, with_text, same):
    """``text``: a step's words, None for one without; ``same``: do two steps belong to one message?"""
    out, at = [], 0
    while at < len(found):
        group = [found[at]]
        if text(found[at]) is not None:
            while at + len(group) < len(found) and text(found[at + len(group)]) is not None and same(found[at], found[at + len(group)]):
                group.append(found[at + len(group)])
        size = max(1, -(-len(group) // PIECES))
        for begin in range(0, len(group), size):
            part = group[begin:begin + size]
            out.append(part[0] if len(part) == 1 else with_text(group[0], "".join(text(piece) for piece in part)))
        at += len(group)
    return out


def replaced(value, names):
    if isinstance(value, str):
        for name, words in names:
            value = value.replace(name, words)
        return value
    if isinstance(value, list):
        return [replaced(item, names) for item in value]
    if isinstance(value, dict):
        return {replaced(key, names): replaced(item, names) for key, item in value.items()}
    return value


def make(raw, name, version, launch, program, folder, home, fires, files=None, says=None):
    rows = [json.loads(line) for line in open(raw, encoding="utf-8")]
    asks = [(at, row["message"]) for at, row in enumerate(rows) if row["from"] == "fire" and "id" in row["message"] and "method" in row["message"]]

    def answered(at):
        want = rows[at]["message"]["id"]
        return next((row["message"] for row in rows[at + 1:]
                     if row["run"] == rows[at]["run"] and row["from"] == "app" and row["message"].get("id") == want and "method" not in row["message"]), None)

    def answer_to(at):
        return (answered(at) or {}).get("result")

    first = {method: next((at for at, message in asks if message["method"] == method), None)
             for method in ("initialize", "session/new", "session/list")}
    session = answer_to(first["session/new"])["sessionId"]
    prompts, options = {}, {}
    for at, message in asks:
        if message["method"] == "session/prompt" and message["params"]["sessionId"] == session:
            word = next(block["text"] for block in message["params"]["prompt"] if block.get("type") == "text").split(" ")[0]
            if not word.startswith("/"):  # /steer is part of the turn it went into
                prompts.setdefault(word, steps(rows, at))
        elif message["method"] == "session/set_config_option":
            options[f"{message['params']['configId']}={message['params']['value']}"] = answer_to(at)
    loads = [at for at, message in asks if message["method"] == "session/load" and message["params"]["sessionId"] == session]
    lists = [answer_to(at) for at, message in asks if message["method"] == "session/list"]
    listed = next((found for found in reversed(lists) if found and any(row["sessionId"] == session for row in found["sessions"])), None)
    script = {"about": f"{name} {version}, a real run against a made-up model (engine/tests/fake_apps/acp_tap.py)",
              "app": name, "version": version, "launch": launch, "session": session, "initialize": answer_to(first["initialize"]),
              "new": steps(rows, first["session/new"]), "prompts": prompts, "options": options}
    if listed:
        script["list"] = {**listed, "sessions": [row for row in listed["sessions"] if row["sessionId"] == session]}
    if loads:
        script["load"] = steps(rows, loads[-1])
    others = {message["params"]["sessionId"]: at for at, message in asks if message["method"] == "session/load" and message["params"]["sessionId"] != session}
    if others:  # the chats of its sub-agents
        script["chats"] = {ident: steps(rows, at) for ident, at in others.items()}
    if own := own_methods(asks, answered):
        script["own"] = own
    if says:  # what the program prints to a command that isn't a chat
        script["says"] = says
    if files and files.is_dir():
        script["files"] = kept(files, folder, session)
    return cleaned(name, script, session, folder, home, fires, program, session_name=session)


def own_methods(asks, answered):
    """The app's own methods Fire called: what each says to being asked for with nothing in it, and what it answered."""
    found = {}
    for at, message in asks:
        if message["method"].startswith("_") and message["method"] != "_session/steering":
            method = found.setdefault(message["method"], {"answers": []})
            answer = {key: value for key, value in (answered(at) or {}).items() if key in ("result", "error")}
            if message["params"]:
                method["answers"] = [*(row for row in method["answers"] if row["params"] != message["params"]), {"params": message["params"], **answer}]
            else:
                method["asked"] = answer
    return found


def cleaned(app, script, session, folder, home, fires, program, *, session_name=None):
    """The recording's text without what is of the machine it ran on; refused when it still names a person's folder."""
    script = replaced(script, [(session, "{session}")])
    if session_name:
        script["session"] = session_name
    names = []
    for path, word in ((folder, "{cwd}"), (home, "{home}"), (fires, "{home}/Fire"), (program, app)):
        names += [(f"/private{path}", word), (path, word)]
    machine = socket.gethostname()
    names += [(name, "this-machine") for name in dict.fromkeys((machine, machine.partition(".")[0])) if name and name != "localhost"]
    script = replaced(script, names)
    text = json.dumps(script, ensure_ascii=False, indent=1)
    if left := re.findall(r"(?<![\w.])/(?:Users|home|private|tmp|var/folders)/[^\s\"\\]*", text):
        raise SystemExit(f"{app}: still names folders of this machine: {sorted(set(left))[:12]}")
    return text + "\n"


def kept(home, folder, session):
    """The app's own files about this chat (``home``: a copy of them), path -> text: as they were before the chat was opened
    again, without what the app tells the model about the machine."""
    found = {}
    for path in sorted(path for path in home.rglob("*") if path.is_file()):
        name, text = "{home}/" + str(path.relative_to(home)), path.read_text(encoding="utf-8")
        if path.name == "projects.json":
            text = json.dumps({"projects": {folder: json.loads(text)["projects"][folder]}})
        elif path.name == ".project_root" and text != folder or path.suffix == ".jsonl" and session not in text:
            continue
        elif path.suffix == ".jsonl":
            out = []
            for row in map(json.loads, text.splitlines()):
                said = "".join(part.get("text", "") for part in row.get("content") or [] if isinstance(part, dict)) if row.get("type") == "user" else ""
                if said == "Hello again":
                    break
                if "$patch" not in row and not said.startswith("<session_context>") and (
                        "data" not in row or row["type"].startswith("tool.execution_")
                        or row["type"] == "session.usage_record" or row["type"] == "session.shutdown" and "currentTokens" in row["data"]):
                    out.append(json.dumps(row, ensure_ascii=False))
            text = "\n".join(out) + "\n"
        found[name] = text
    return found


if __name__ == "__main__":
    run(sys.argv[1], sys.argv[sys.argv.index("--") + 1:])
