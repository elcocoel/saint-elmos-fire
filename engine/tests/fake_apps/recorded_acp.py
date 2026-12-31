"""An ACP app that plays a script: a recording of a real app (engine/tests/recordings/acp/) or one a test writes.

``RECORDED_ACP`` names the script, a JSON file:

    {"launch": ["acp"], "initialize": {...}, "new": [steps], "load": [steps], "list": {...}, "options": {"<id>=<value>": {...}},
     "prompts": {"<first word>": [steps]}, "chats": {"<another session>": [load steps]},
     "own": {"<method>": {"asked": <its answer to no params>, "answers": [{"params": {...}, "result": {...}}]}}, "files": {"{home}/<path>": "<what the app keeps there from the first message on>"}}

``"list": "{home}/<path>"``: read from that file each time, for a list that changes while the app runs.

``"trust": {"launch": [...], "error": {...}}``: the app opens no chat in a folder it wasn't started in with those arguments;
``error``: null: it opens one all the same. ``says``: what the program prints once it was started so.
``"after": {"<first word>": [steps]}``: what the app does by itself once it has answered that message.
``"says": {"<arguments>": "<words>"}``: what the program prints to a command that isn't a chat.

A step is one of:

    {"update": {...}}                      a session/update for this session; ``of``: for another one, a sub-agent's
    {"tell": "<method>", "params": {...}}  a notification of the app's own
    {"ask": "<method>", "params": {...}}   a request to Fire, waited for; ``answer``: what Fire must say (else the turn fails)
    {"withdraw": true}                     on an ``ask``: taken back at once, as an app does when it stops waiting
    {"wait": "<method>", "reply": {...}}   until Fire calls that method; ``then``: steps before its reply
    {"pause": seconds}
    {"exit": code}                         the app dies here; ``leaves``: a program it had started runs on for so many seconds, its output still open
    {"hang": seconds}                      the app stands still: it runs, and reads and answers nothing
    {"error": {...}}, {"result": {...}}    the answer to the request the steps belong to; the last step

``{session}``, ``{cwd}``, ``{home}``, after an ``ask`` ``{answer}``, and after a ``wait`` the ids Fire gave (``{interjectionId}``) are filled in. ``RECORDED_ACP_LOG`` gets every message Fire
sent, one JSON line each. A recorded app keeps what each chat runs on (its options, from Fire or by ``runs_on.py``'s message)
and says it from then on, also after it was started again. A stop ends a turn that isn't waiting for one, as every app here does.
"""
import asyncio
import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))  # it may be run from another file
import many_chats  # noqa: E402
import refused  # noqa: E402
import runs_on  # noqa: E402

USED = Path(os.environ.get("HOME", "/tmp"), ".recorded-acp-used")
OTHER = USED.with_name(".recorded-acp-other")  # the chat began with words the recording doesn't have
SCRIPT = json.loads(open(os.environ["RECORDED_ACP"], encoding="utf-8").read())
AFTER_YES = SCRIPT.get("trust", {}).get("says", {}) if Path(os.environ.get("HOME", "/tmp"), ".recorded-acp-trusted").exists() else {}
if said := {**SCRIPT.get("says", {}), **AFTER_YES, **json.loads(os.environ.get("RECORDED_ACP_SAYS", "{}"))}.get(" ".join(sys.argv[1:])):  # a command that isn't a chat
    sys.exit(print(said.replace("{home}", os.environ.get("HOME", "")).replace("{cwd}", os.environ.get("RECORDED_ACP_CWD", "/tmp")), end=""))
TRUST = SCRIPT.get("trust")
TRUSTED = USED.with_name(".recorded-acp-trusted")
if TRUST and sys.argv[1:] == TRUST["launch"]:
    with open(TRUSTED, "a", encoding="utf-8") as told:
        told.write(os.path.realpath(os.getcwd()) + "\n")
elif [arg for arg in sys.argv[1:] if arg != "--no-auto-update"] != SCRIPT.get("launch", ["acp"]):
    sys.exit(f"unknown command: {' '.join(sys.argv[1:])}")


def send(**message):
    sys.stdout.write(json.dumps({"jsonrpc": "2.0", **message}) + "\n")
    sys.stdout.flush()


def filled(value, names):
    if isinstance(value, str):
        for name, words in names.items():
            value = value.replace("{" + name + "}", words)
        return value
    if isinstance(value, list):
        return [filled(item, names) for item in value]
    if isinstance(value, dict):
        return {filled(key, names): filled(item, names) for key, item in value.items()}
    return value


class RunsOn:
    """What each chat of a recorded app runs on, where it isn't what the recording says: option -> value."""
    file = USED.with_name(".recorded-acp-runs")
    legacy = {"model": ("models", "currentModelId"), "mode": ("modes", "currentModeId")}

    def __init__(self):
        self.chats = json.loads(self.file.read_text(encoding="utf-8")) if self.file.exists() else {}
        said = next((step["result"] for step in SCRIPT.get("new", []) if "result" in step), {})
        self.offered = said.get("configOptions") or []

    def option(self, key):
        """The recording's own name of a setting: its id, or its kind."""
        kind = {"effort": "thought_level"}.get(key, key)
        return next((o["id"] for o in self.offered if key == o["id"] or kind == o.get("category")), key)

    def choose(self, session, key, value):
        self.chats.setdefault(session, {})[self.option(key)] = value
        self.file.write_text(json.dumps(self.chats), encoding="utf-8")

    def said(self, session, answer):
        """The app's words with what this chat runs on in them."""
        if not (runs := self.chats.get(session)) or not isinstance(answer, dict):
            return answer
        answer = dict(answer)
        if answer.get("configOptions"):
            answer["configOptions"] = [{**o, "currentValue": runs.get(o["id"], o.get("currentValue"))} for o in answer["configOptions"]]
        for key, (group, current) in self.legacy.items():
            if answer.get(group) and self.option(key) in runs:
                answer[group] = {**answer[group], current: runs[self.option(key)]}
        return answer

    def tell(self, session):
        """A change made in the app itself, as it tells of one: the older ACP has no word for another model."""
        updates = []
        if self.offered:
            updates.append({"sessionUpdate": "config_option_update", **self.said(session, {"configOptions": self.offered})})
        if mode := self.chats[session].get("mode"):
            updates.append({"sessionUpdate": "current_mode_update", "currentModeId": mode})
        for update in updates:
            send(method="session/update", params={"sessionId": session, "update": update})


class App:
    def __init__(self):
        self.runs = RunsOn() if "session" in SCRIPT else None
        self.asked, self.waiting, self.turns, self.count, self.cwds, self.made = {}, {}, {}, 0, {}, 0

    async def play(self, steps, request, names, params):
        """Run the steps and answer ``request``. Fire's stop ends it, unless a step waits for that stop."""
        for step in steps:
            if "update" in step:
                if names["session"].startswith("many-") and step["update"].get("sessionUpdate") == "session_info_update":
                    continue  # a made-up old chat keeps its own name (many_chats.py)
                send(method="session/update", params={"sessionId": step.get("of") or names["session"], "update": self.said(names, filled(step["update"], names))})
            elif "tell" in step:
                send(method=step["tell"], params=filled(step["params"], names))
            elif "ask" in step:
                self.count += 1
                ident = f"ask-{self.count}"
                future = self.asked[ident] = asyncio.get_running_loop().create_future()
                send(id=ident, method=step["ask"], params=filled(step["params"], names))
                if step.get("withdraw"):
                    await asyncio.sleep(0.3)
                    send(method="$/cancel_request", params={"requestId": ident})
                answer = await future
                names["answer"] = json.dumps(answer.get("result", answer.get("error")), sort_keys=True)
                if "answer" in step and answer.get("result") != step["answer"]:
                    return send(id=request, error={"code": -32603, "message": f"Fire answered {names['answer']}"})
            elif "wait" in step:
                future = asyncio.get_running_loop().create_future()
                self.waiting.setdefault(step["wait"], []).append(future)
                message = await future
                names.update({key: value for key, value in (message.get("params") or {}).items() if key.endswith("Id") and isinstance(value, str)})
                if "id" in message:
                    await self.play([*step.get("then", []), {"result": step.get("reply", {})}], message["id"], names, message["params"])
            elif "pause" in step:
                await asyncio.sleep(step["pause"])
            elif "hang" in step:
                time.sleep(step["hang"])
            elif "exit" in step:
                sys.stdout.flush()
                if step.get("leaves"):
                    subprocess.Popen([sys.executable, "-c", f"import time; time.sleep({step['leaves']})"])
                os._exit(step["exit"])
            elif "error" in step:
                return send(id=request, error=filled(step["error"], names))
            elif "result" in step:
                return send(id=request, result=self.said(names, filled(step["result"], names)))

    def said(self, names, answer):
        return self.runs.said(names["session"], answer) if self.runs else answer

    async def turn(self, steps, message, names):
        try:
            await self.play(steps, message["id"], names, message["params"])
        except asyncio.CancelledError:
            send(id=message["id"], result={"stopReason": "cancelled"})
        finally:
            self.turns.pop(names["session"], None)
        if after := SCRIPT.get("after", {}).get(names.pop("word", None)):
            await self.play(after, None, names, {})

    def names(self, params):
        session = params.get("sessionId")
        if session is None:  # a new chat: the recording's own id, and one of its own for each further chat
            self.made += 1
            session = SCRIPT.get("session", "session-1") + (f"-{self.made}" if self.made > 1 else "")
        self.cwds[session] = params.get("cwd") or self.cwds.get(session, "")
        return {"session": session, "cwd": self.cwds[session], "home": os.environ.get("HOME", "")}

    def heard(self, message):
        if path := os.environ.get("RECORDED_ACP_LOG"):
            with open(path, "a", encoding="utf-8") as log:
                log.write(json.dumps(message) + "\n")
        method, params = message.get("method"), message.get("params") or {}
        if method is None:
            if (future := self.asked.pop(message.get("id"), None)) and not future.done():
                future.set_result(message)
            return
        if waiting := self.waiting.get(method):
            return waiting.pop(0).set_result(message)
        run = asyncio.ensure_future
        if method == "initialize":
            send(id=message["id"], result=SCRIPT["initialize"])
        elif method == "session/cancel":
            if turn := self.turns.get(params.get("sessionId")):
                turn.cancel()
        elif method in ("session/new", "session/load") and TRUST and TRUST["error"] and not (
                TRUSTED.exists() and os.path.realpath(params["cwd"]) in TRUSTED.read_text(encoding="utf-8").splitlines()):
            send(id=message["id"], error=TRUST["error"])
        elif method == "session/new":
            self.tasks.add(run(self.play(SCRIPT.get("new", [{"result": {"sessionId": "{session}"}}]), message["id"], self.names(params), params)))
        elif method == "session/load":
            steps = SCRIPT.get("chats", {}).get(params.get("sessionId")) or SCRIPT.get("load", [{"result": {}}])
            if OTHER.exists():  # its chat isn't the recorded one: nothing of that is told again
                steps = [step for step in steps if "result" in step or "error" in step]
            if self.runs and SCRIPT["app"] == "gemini":
                self.runs.chats.pop(params["sessionId"], None)  # Gemini opens every chat on its defaults
            self.tasks.add(run(self.play(steps, message["id"], self.names(params), params)))
        elif method == "session/list" and many_chats.asked_for():
            if not many_chats.silent():
                found, below = many_chats.page(None, params.get("cursor"), words=str((params.get("_meta") or {}).get("query") or ""))
                send(id=message["id"], result={"sessions": [self.old(n) for n in found], **({"nextCursor": below} if below else {})})
        elif method == "session/list" and "list" in SCRIPT:
            # a recording's one chat is in the app's list once it was used, as it was for the real app
            listed = {"sessions": []} if "session" in SCRIPT and not USED.exists() else SCRIPT["list"]
            if isinstance(listed, str):
                listed = json.loads(Path(filled(listed, {"home": os.environ.get("HOME", "")})).read_text(encoding="utf-8"))
            send(id=message["id"], result=filled(listed, {"cwd": os.environ.get("RECORDED_ACP_CWD", "/tmp"), "session": SCRIPT.get("session", "")}))
        elif method == "session/set_config_option":
            answer = SCRIPT.get("options", {}).get(f"{params['configId']}={params['value']}", {})
            if self.runs:
                self.runs.choose(params["sessionId"], params["configId"], params["value"])
                answer = self.said({"session": params["sessionId"]}, answer or {"configOptions": self.runs.offered})
            send(id=message["id"], result=answer)
        elif method in ("session/set_model", "session/set_mode"):
            if self.runs:
                self.runs.choose(params["sessionId"], method.rpartition("_")[2], params.get("modelId") or params.get("modeId"))
            send(id=message["id"], result={})
        elif method == "session/prompt":
            names = self.names(params)
            words = next((block["text"] for block in params["prompt"] if block.get("type") == "text"), "")
            word = words.split(" ")[0]
            if self.runs and (chosen := runs_on.asked(words)):
                for key, value in chosen.items():
                    self.runs.choose(names["session"], key, value)
                self.runs.tell(names["session"])
                word = runs_on.AFTER
            if "session" in SCRIPT:
                if word not in SCRIPT["prompts"] and not USED.exists():
                    OTHER.touch()
                USED.touch()
            # what the app keeps of its chats, where Fire reads that: the recorded chat's, so not of one that said other words
            for path, text in (SCRIPT.get("files", {}) if word in SCRIPT["prompts"] else {}).items():
                file = Path(filled(path, names))
                if not file.exists():
                    file.parent.mkdir(parents=True, exist_ok=True)
                    file.write_text(filled(text, names), encoding="utf-8")
            steps = SCRIPT["prompts"].get(word) or word == refused.ASKED and [
                {"error": {"code": -32603, "message": f"400 {refused.ENVELOPE}"}}] or [
                {"update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": f"Heard {word}"}}},
                {"result": {"stopReason": "end_turn"}}]
            self.turns[names["session"]] = run(self.turn(steps, message, {**names, "word": word}))
        elif own := SCRIPT.get("own", {}).get(method):
            self.answer_own(own, message, params)
        elif "id" in message:
            send(id=message["id"], error={"code": -32601, "message": f"Method not found: {method}"})

    @staticmethod
    def old(n):
        return {"sessionId": many_chats.ident(n), "cwd": os.environ.get("RECORDED_ACP_CWD", "/tmp"), "title": many_chats.title(n),
                "updatedAt": many_chats.stamp(n)}

    def answer_own(self, own, message, params):
        """A method of the app's own, as it answered when it was recorded."""
        session = str(params.get("sessionId") or "")
        if session.startswith("many-") and message["method"].endswith("/info"):
            return send(id=message["id"], result={"session": self.old(int(session.removeprefix("many-")))})
        names = {"session": SCRIPT.get("session", ""), "cwd": os.environ.get("RECORDED_ACP_CWD", "/tmp"), "home": os.environ.get("HOME", "")}
        if not params:
            return send(id=message["id"], **filled(own["asked"], names))
        said = next((row for row in own["answers"] if filled(row["params"], names) == params), {"result": {}})
        send(id=message["id"], **{key: filled(value, names) for key, value in said.items() if key != "params"})

    async def main(self):
        self.tasks = set()
        loop = asyncio.get_running_loop()
        lines = asyncio.Queue()

        def read():
            for line in sys.stdin:
                loop.call_soon_threadsafe(lines.put_nowait, line)
            loop.call_soon_threadsafe(lines.put_nowait, None)
        threading.Thread(target=read, daemon=True).start()
        while (line := await lines.get()) is not None:
            self.heard(json.loads(line))


asyncio.run(App().main())
