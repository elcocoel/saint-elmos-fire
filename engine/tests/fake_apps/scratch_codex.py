"""Credential-free Codex app-server for the scratch Orca browser and voice suites.

Reuse the bridge test double's stdio protocol. Add the lifecycle and approval
events that Orca projects into its journal. The requested command is display
data only. This process never executes it or connects to a model.
"""

from dataclasses import dataclass, field
from datetime import datetime, timezone
from itertools import count
from pathlib import Path
import json
import os
import re
import sys
import threading
import time
import uuid

import fake_codex
sys.path.insert(0, str(Path(__file__).resolve().parent))  # it may be run from another file
import many_chats  # noqa: E402
import refused  # noqa: E402


@dataclass
class Turn:
    thread: str
    id: str
    interrupted: threading.Event = field(default_factory=threading.Event)
    steered: threading.Event = field(default_factory=threading.Event)

    def notify(self, method: str, **params) -> None:
        send({"method": method, "params": {"threadId": self.thread, "turnId": self.id, **params}})

    def finish(self, status: str, *, error: dict | None = None) -> None:
        turn = {"id": self.id, "status": status, "items": []}
        if error is not None:
            turn["error"] = error
        self.notify("turn/completed", turn=turn)


def many_thread(n: int) -> dict:
    first, kind = many_chats.begins(n), {"subAgent": {"other": "guardian"}} if many_chats.helper(n) else "vscode"
    return {**fake_codex.FOREIGN, "id": many_chats.ident(n), "name": first if first == many_chats.title(n) else None,
            "preview": "" if first == many_chats.title(n) else first, "cwd": os.environ["HOME"], "source": kind,
            "createdAt": many_chats.used(n), "updatedAt": many_chats.used(n)}


_output = threading.Lock()


def send(message: dict) -> None:
    with _output:
        fake_codex.send(message)


def result(prompt: str) -> tuple[str, bool]:
    """Return stable speech text and whether to stream it slowly for stop/queue tests."""
    if exact := re.search(r"reply with exactly(?: (?:these three sentences|this text)(?: and nothing else)?)?:\s*(.+)",
                          prompt, flags=re.I | re.S):
        return exact[1].strip(), False
    # The voice e2e's clip, as a listener writes it: the numbers in words or digits, the first word sometimes lost.
    if re.search(r"slowly from (?:one|1) to (?:thirty|30)\b", prompt, re.I):
        numbers = ("One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve Thirteen Fourteen Fifteen Sixteen "
                   "Seventeen Eighteen Nineteen Twenty").split()
        numbers += [f"Twenty-{word.lower()}" for word in numbers[:9]] + ["Thirty"]
        return ". ".join(numbers) + ".", False
    if re.search(r"numbers? from one to|count (?:from one )?to", prompt, re.I):
        return ("One, two, three, four, five, six, seven, eight, nine, ten. " * 30).strip(), True
    if "huvudstad" in prompt.casefold():
        return "Frankrikes huvudstad heter vackra Paris.", False
    if "capital" in prompt.casefold() and "france" in prompt.casefold():
        return "Paris is a beautiful city. It sits on the Seine. Many people visit Paris every year.", False
    if answer := re.search(r"(?:just )?say (alpha|beta|gamma|finished|done)\b", prompt, re.I):
        return answer[1].capitalize() + ".", False
    return "Here is a short answer. This is the second sentence. Everything is ready for the next turn.", False


#: Each app-server thread's rollout, as real Codex writes one under $CODEX_HOME/sessions: Orca's history (aiVault) finds a
#: structured chat's conversation there, to copy it into a terminal ("Continue in terminal"). Off without a scratch home.
ROLLOUTS: dict[str, Path] = {}


def rollout_start(thread: str, cwd: str | None) -> None:
    scratch_home = os.environ.get("FIRE_SCRATCH_CODEX_HOME")
    if not scratch_home or thread in ROLLOUTS:
        return
    sessions = Path(os.environ.get("CODEX_HOME") or Path(scratch_home) / ".codex") / "sessions"
    known = next(sessions.glob(f"*/*/*/rollout-*-{thread}.jsonl"), None)
    if known:  # thread/resume of a thread an earlier process wrote
        ROLLOUTS[thread] = known
        return
    moment = datetime.now(timezone.utc)
    folder = sessions / moment.strftime("%Y/%m/%d")
    folder.mkdir(parents=True, exist_ok=True)
    ROLLOUTS[thread] = folder / f"rollout-{moment.strftime('%Y-%m-%dT%H-%M-%S')}-{thread}.jsonl"
    rollout_record(thread, "session_meta", {"id": thread, "cwd": cwd or os.getcwd(), "timestamp": moment.isoformat(),
                                            "originator": "codex_cli_rs", "cli_version": "0.999.0"})


def rollout_record(thread: str, kind: str, payload: dict) -> None:
    path = ROLLOUTS.get(thread)
    if path is None:
        return
    line = json.dumps({"timestamp": datetime.now(timezone.utc).isoformat(), "type": kind, "payload": payload}) + "\n"
    with _output, path.open("a") as output:
        output.write(line)


def rollout_message(thread: str, role: str, text: str) -> None:
    kind = "input_text" if role == "user" else "output_text"
    rollout_record(thread, "response_item", {"type": "message", "role": role, "content": [{"type": kind, "text": text}]})
    rollout_record(thread, "event_msg", {"type": "user_message" if role == "user" else "agent_message", "message": text})


def acknowledge_input(turn: Turn, params: dict) -> None:
    item = {"type": "userMessage", "id": uuid.uuid4().hex, "content": params.get("input", []),
            "clientId": params.get("clientUserMessageId")}
    turn.notify("item/started", item=item)
    turn.notify("item/completed", item=item)


def reply(turn: Turn, prompt: str) -> None:
    text, slow = result(prompt)
    item = {"type": "agentMessage", "id": f"answer-{turn.id}", "text": "", "phase": "final_answer"}
    turn.notify("item/started", item=item)
    # Leave time to exercise Stop and the queue, within one fake-mic clip loop.
    delay = 0.12 if slow else 0.025
    # Word by word, each with the whitespace before it, so a reply's line breaks (a list, a paragraph) arrive as written.
    for word in re.findall(r"\s*\S+", text):
        if turn.interrupted.wait(delay):
            turn.finish("interrupted")
            return
        delta = word.lstrip() if not item["text"] else word
        item["text"] += delta
        turn.notify("item/agentMessage/delta", itemId=item["id"], delta=delta)
    turn.notify("item/completed", item=item)
    rollout_message(turn.thread, "assistant", item["text"])
    turn.notify("thread/tokenUsage/updated", tokenUsage={"last": {"totalTokens": 4160}, "modelContextWindow": 16384})
    turn.finish("completed")


def say(turn: Turn, text: str) -> None:
    """One message of a turn, whole."""
    item = {"type": "agentMessage", "id": uuid.uuid4().hex, "text": text, "phase": "commentary"}
    turn.notify("item/started", item={**item, "text": ""})
    turn.notify("item/agentMessage/delta", itemId=item["id"], delta=text)
    turn.notify("item/completed", item=item)


def work_until_steered(turn: Turn) -> None:
    """A reply that goes on until the user's words come into the turn, then answers them."""
    say(turn, "Working on it slowly.")
    for _ in range(200):
        if turn.interrupted.wait(0.05):
            return turn.finish("interrupted")
        if turn.steered.is_set():
            break
    time.sleep(0.2)  # the user's own item comes first
    reply(turn, "reply with exactly: The added words arrived." if turn.steered.is_set() else "reply with exactly: Nobody added words.")


def hit_usage_limit(turn: Turn) -> None:
    # Codex reports the reset in seconds, then associates the failure with this turn.
    resets_at = int(time.time()) + 120
    send({"method": "account/rateLimits/updated", "params": {"rateLimits": {
        "limitId": "codex", "primary": {
            "usedPercent": 100, "windowDurationMins": 300, "resetsAt": resets_at,
        },
    }}})
    error = {"message": "Scratch Codex usage limit reached.", "codexErrorInfo": "usageLimitExceeded"}
    turn.notify("error", error=error, willRetry=False)
    turn.finish("failed", error=error)


class TerminalCodex:
    """Codex's terminal UI, as far as Orca and Fire see it: a raw-mode line editor on the PTY, a rollout in Codex's own
    JSONL shape, and Codex's hooks (``$CODEX_HOME/hooks.json``, which Orca installs) run on SessionStart,
    UserPromptSubmit and Stop with Codex's payload, so Orca learns the session and its transcript as from the real CLI.
    Keys behave as in Codex: Enter sends, ↑/↓ walk the prompt history, Esc clears the line (and interrupts a running
    turn), Ctrl-C clears it and a second Ctrl-C on an empty line quits, a bracketed paste goes into the line as it is,
    /status and /quit are slash commands. A reply streams word by word (slowly for the slow prompts). It never runs a
    model or a command."""

    PASTE_START, PASTE_END = b"\x1b[200~", b"\x1b[201~"

    PROMPT = "› "

    def __init__(self, args: list[str]) -> None:
        scratch_home = os.environ.get("FIRE_SCRATCH_CODEX_HOME")
        if not scratch_home:
            raise RuntimeError("Codex terminal double requires its scratch home")
        self.cwd = Path.cwd()
        self.home = Path(os.environ.get("CODEX_HOME") or Path(scratch_home) / ".codex")
        sessions = Path(scratch_home) / ".codex" / "sessions"
        self.turns = 0
        self.history: list[str] = []
        self.line = ""
        self.armed = False
        self.pending = b""  # keys typed while a reply streamed, read after it
        if "resume" in args or "fork" in args:
            verb = "resume" if "resume" in args else "fork"
            source = args[args.index(verb) + 1]
            found = next((path for home in {self.home, Path(scratch_home) / ".codex"}
                          for path in (home / "sessions").glob(f"*/*/*/rollout-*-{source}.jsonl")), None)
            if found is None:
                raise RuntimeError(f"No saved session {source}")
            lines = found.read_text().splitlines()
            self.turns = sum(json.loads(line).get("payload", {}).get("role") == "assistant" for line in lines)
            if verb == "resume":
                self.ident, self.rollout = source, found
            else:  # Codex's fork: a new session that starts with a copy of the old one's conversation
                self.ident = str(uuid.uuid4())
                moment = datetime.now(timezone.utc)
                folder = sessions / moment.strftime("%Y/%m/%d")
                folder.mkdir(parents=True, exist_ok=True)
                self.rollout = folder / f"rollout-{moment.strftime('%Y-%m-%dT%H-%M-%S')}-{self.ident}.jsonl"
                meta = {"id": self.ident, "cwd": str(self.cwd), "timestamp": moment.isoformat(),
                        "originator": "codex_cli_rs", "cli_version": "0.999.0", "forked_from_id": source}
                self.record("session_meta", meta, fresh=True)
                with self.rollout.open("a") as output:
                    output.writelines(line + "\n" for line in lines if json.loads(line).get("type") != "session_meta")
            self.source = verb if verb == "resume" else "startup"
        else:
            self.ident = str(uuid.uuid4())
            moment = datetime.now(timezone.utc)
            folder = sessions / moment.strftime("%Y/%m/%d")
            folder.mkdir(parents=True, exist_ok=True)
            self.rollout = folder / f"rollout-{moment.strftime('%Y-%m-%dT%H-%M-%S')}-{self.ident}.jsonl"
            meta = {"id": self.ident, "cwd": str(self.cwd), "timestamp": moment.isoformat(), "originator": "codex_cli_rs",
                    "cli_version": "0.999.0"}
            self.record("session_meta", meta, fresh=True)
            self.source = "startup"
        # Codex's own: the words after `--` are the first message.
        self.first = " ".join(args[args.index("--") + 1:]).strip() if "--" in args else ""

    def record(self, kind: str, payload: dict, *, fresh: bool = False) -> None:
        line = json.dumps({"timestamp": datetime.now(timezone.utc).isoformat(), "type": kind, "payload": payload}) + "\n"
        with self.rollout.open("w" if fresh else "a") as output:
            output.write(line)

    def hook(self, event: str, **fields) -> None:
        """Run Codex's hooks for `event` with Codex's payload on stdin, as the CLI does."""
        try:
            config = json.loads((self.home / "hooks.json").read_text())
        except (OSError, ValueError):
            return
        payload = json.dumps({"session_id": self.ident, "transcript_path": str(self.rollout), "cwd": str(self.cwd),
                              "hook_event_name": event, "model": "gpt-5-codex", "permission_mode": "bypassPermissions",
                              **fields})
        import subprocess
        for group in (config.get("hooks") or {}).get(event) or []:
            for entry in group.get("hooks") or []:
                if entry.get("type") == "command" and entry.get("command"):
                    try:
                        subprocess.run(["/bin/sh", "-c", entry["command"]], input=payload, text=True,
                                       timeout=entry.get("timeout") or 10, capture_output=True)
                    except (OSError, subprocess.SubprocessError):
                        pass

    def write(self, text: str) -> None:
        sys.stdout.write(text.replace("\n", "\r\n"))
        sys.stdout.flush()

    def redraw(self) -> None:
        self.write("\r\x1b[2K" + self.PROMPT + self.line)

    def say(self, text: str) -> None:
        self.write("\r\x1b[2K" + text + "\n")
        self.redraw()

    def turn(self, prompt: str) -> None:
        self.turns += 1
        turn_id = uuid.uuid4().hex
        self.write("\r\x1b[2K" + self.PROMPT + prompt + "\n")
        self.hook("UserPromptSubmit", prompt=prompt, turn_id=turn_id)
        self.record("response_item", {"type": "message", "role": "user",
                                      "content": [{"type": "input_text", "text": prompt}]})
        self.record("event_msg", {"type": "user_message", "message": prompt})
        text, slow = result(prompt)
        answer = f"Turn {self.turns}. {text}"
        self.write("• ")
        shown = ""
        for word in re.findall(r"\s*\S+", answer):
            if self.interrupted(0.03 if slow else 0.004):
                self.write("\n■ Interrupted.\n\n")
                self.record("event_msg", {"type": "turn_aborted", "reason": "interrupted"})
                self.hook("Stop", turn_id=turn_id, last_assistant_message=shown, stop_hook_active=False)
                return
            shown += word
            self.write(word)
        self.record("response_item", {"type": "message", "role": "assistant",
                                      "content": [{"type": "output_text", "text": answer}]})
        self.record("event_msg", {"type": "agent_message", "message": answer})
        self.write("\n\n")
        self.hook("Stop", turn_id=turn_id, last_assistant_message=answer, stop_hook_active=False)

    def interrupted(self, wait: float) -> bool:
        """While a reply streams: Esc (alone) interrupts it; any other keys wait for the line editor."""
        import select
        fd = sys.stdin.fileno()
        if not select.select([fd], [], [], wait)[0]:
            return False
        data = os.read(fd, 1024)
        if data == b"\x1b" or data.endswith(b"\x1b") and not data.endswith(self.PASTE_START):
            return True
        self.pending += data
        return False

    def submit(self) -> bool:
        prompt, self.line = self.line.strip(), ""
        if not prompt:
            self.redraw()
            return True
        self.history.append(prompt)
        self.browse = len(self.history)
        if prompt == "/quit":
            self.write("\r\x1b[2K" + self.PROMPT + prompt + "\n")
            return False
        if prompt.startswith("/"):
            self.write("\r\x1b[2K" + self.PROMPT + prompt + "\n")
            self.write((f"Session: {self.ident}\nTurns: {self.turns}" if prompt == "/status"
                        else f"Unknown command {prompt}") + "\n\n")
        else:
            self.turn(prompt)
        self.redraw()
        return True

    def key(self, data: bytes) -> bool:
        """One read from the PTY: a bracketed paste, printable text, an editing key or an escape sequence. False: quit."""
        while self.PASTE_START in data:
            before, _, rest = data.partition(self.PASTE_START)
            if before and not self.key(before):
                return False
            pasted, _, data = rest.partition(self.PASTE_END)
            self.armed = False
            self.line += pasted.decode(errors="replace")
            self.write(pasted.decode(errors="replace"))
            if not data:
                return True
        if data in (b"\x1b[A", b"\x1bOA") or data in (b"\x1b[B", b"\x1bOB"):
            step = -1 if data[-1:] == b"A" else 1
            self.browse = max(0, min(len(self.history), self.browse + step))
            self.line = self.history[self.browse] if self.browse < len(self.history) else ""
            self.redraw()
            return True
        if data == b"\x1b":
            self.line = ""
            self.say("Esc: the line is cleared.")
            return True
        if data.startswith(b"\x1b"):
            return True
        for code in data:
            if code == 3:
                if self.line:
                    self.line, self.armed = "", True
                    self.say("Ctrl-C: the line is cleared. Ctrl-C again to quit.")
                elif self.armed:
                    self.write("\r\x1b[2K^C\n")
                    return False
                else:
                    self.armed = True
                    self.say("Ctrl-C again to quit.")
                continue
            self.armed = False
            if code in (13, 10):
                if not self.submit():
                    return False
            elif code in (127, 8):
                self.line = self.line[:-1]
                self.redraw()
            elif code == 4 and not self.line:
                return False
            elif code >= 32:
                self.line += chr(code)
                self.write(chr(code))
        return True

    def run(self) -> None:
        import select
        import termios
        fd = sys.stdin.fileno()
        saved = termios.tcgetattr(fd)
        mode = termios.tcgetattr(fd)
        mode[0] &= ~(termios.ICRNL | termios.IXON)
        mode[3] &= ~(termios.ICANON | termios.ECHO | termios.ISIG | termios.IEXTEN)
        termios.tcsetattr(fd, termios.TCSANOW, mode)
        self.browse = 0
        try:
            self.write("\x1b[?2004h")  # bracketed paste, as Codex's TUI asks for it
            self.write(f"Codex (scratch) · session {self.ident}\n")
            self.write("Resumed session with %d completed turns.\n" % self.turns if self.source == "resume" else "Codex terminal ready.\n")
            self.hook("SessionStart", source=self.source)
            if self.first:
                self.history.append(self.first)
                self.browse = len(self.history)
                self.turn(self.first)
            self.redraw()
            while True:
                data, self.pending = self.pending or os.read(fd, 1024), b""
                if not data:
                    return
                # A lone Esc and an arrow key arrive the same way; wait a moment for the rest of a sequence.
                if data == b"\x1b" and select.select([fd], [], [], 0.05)[0]:
                    data += os.read(fd, 16)
                # A paste split across reads: wait for its end.
                while data.count(self.PASTE_START) > data.count(self.PASTE_END) and select.select([fd], [], [], 0.5)[0]:
                    data += os.read(fd, 4096)
                if not self.key(data):
                    return
        finally:
            self.write("\x1b[?2004l")
            termios.tcsetattr(fd, termios.TCSADRAIN, saved)


def terminal() -> None:
    TerminalCodex(sys.argv[1:]).run()


def chats_that_start() -> None:
    """A helper and a chat of the user begin while Fire looks on (many_chats.started)."""
    while many_chats.helpers() and not many_chats.started():
        time.sleep(0.05)
    for n in many_chats.started():
        send({"method": "thread/started", "params": {"thread": {**many_thread(n), "turns": []}}})


def main() -> None:
    if sys.argv[1:2] == ["--version"]:
        print("codex-cli 0.999.0")
        return
    if sys.stdin.isatty() and "app-server" not in sys.argv[1:]:
        terminal()
        return
    threading.Thread(target=chats_that_start, daemon=True).start()
    turns: dict[str, Turn] = {}
    pending: dict[int, tuple[Turn, dict]] = {}
    questions: dict[int, Turn] = {}
    histories: dict[str, list[str]] = {}
    goals: dict[str, dict] = {}
    terminals: dict[str, dict[str, tuple[Turn, dict]]] = {}
    servers: dict[int, tuple[Turn, dict]] = {}
    request_ids = count(10000)
    for line in sys.stdin:
        message = json.loads(line)
        request_id = message.get("id")
        method = message.get("method")
        if request_id is None:
            continue
        if method is None:
            fake_codex.log(message)
            if asked := questions.pop(request_id, None):
                asked.notify("serverRequest/resolved", requestId=request_id)
                if (message.get("result") or {}).get("answers"):
                    reply(asked, "reply with exactly: Both answers received.")
                continue
            if asked := servers.pop(request_id, None):
                turn, item = asked
                if item["type"] == "none":  # a helper's, in a chat whose turn is over
                    continue
                turn.notify("serverRequest/resolved", requestId=request_id)
                turn.notify("item/completed", item={**item, "status": "completed"})
                heard = json.dumps(message.get("result") or message.get("error"))
                threading.Thread(target=reply, args=(turn, "reply with exactly: server heard " + heard), daemon=True).start()
                continue
            approval = pending.pop(request_id, None)
            if approval:
                turn, item = approval
                turn.notify("serverRequest/resolved", requestId=request_id)
                decision = (message.get("result") or {}).get("decision")
                item["status"] = "completed" if decision in ("accept", "acceptForSession") else "declined"
                turn.notify("item/completed", item=item)
                reply(turn, "say done")
            continue
        params = message.get("params") or {}
        response = fake_codex.answer(method, params)
        if method == "model/list":
            models = [
                {"id": model, "model": model, "displayName": "Scratch Codex", "hidden": False, "isDefault": i == 0,
                 "defaultReasoningEffort": "low", "supportedReasoningEfforts": [{"reasoningEffort": "low", "description": "Low"}]}
                for i, model in enumerate(("gpt-5.6-luna", "gpt-6-luna"))
            ]
            response = {"data": models}
        elif method == "thread/list":
            if many_chats.silent():
                continue
            found, below = ([], None) if params.get("archived") else \
                many_chats.page(params.get("limit"), params.get("cursor"), 100, params.get("searchTerm") or "")
            response = {"data": [many_thread(n) for n in found], "nextCursor": below}
        elif method == "thread/read" and str(params.get("threadId")).startswith("many-"):
            asked = many_thread(int(params["threadId"][5:]))
            said = [{"type": "userMessage", "id": "u"}, {"type": "agentMessage", "id": "a"}] if asked["preview"] else []
            response = {"thread": {**asked, "turns": [{"id": "t", "status": "completed", "items": said}] if said else []}}
        elif method == "account/read":
            response = {"account": {"type": "chatgpt", "email": "scratch@example.invalid", "planType": "plus"},
                        "requiresOpenaiAuth": False}
        elif method == "account/rateLimits/read":
            response = {"rateLimits": {
                "primary": {"usedPercent": 24, "windowDurationMins": 300, "resetsAt": None},
                "secondary": {"usedPercent": 48, "windowDurationMins": 10080, "resetsAt": None},
            }}
        elif method == "turn/steer":
            response = {"turnId": params.get("expectedTurnId")}
        elif method == "thread/read":
            thread = params["threadId"]
            response = {"thread": {"id": thread, "status": {"type": "idle"}, "historyMode": "paginated"}}
        elif method == "thread/turns/list":
            response = {"data": [{"id": turn} for turn in reversed(histories.get(params["threadId"], []))],
                        "nextCursor": None}
        elif method == "thread/revert" and "beforeTurnId" not in params:  # codex-cli 0.180.0's own words
            send({"id": request_id, "error": {"code": -32600, "message": "Invalid request: missing field `beforeTurnId`"}})
            continue
        elif method == "thread/revert":
            thread, before = params["threadId"], params["beforeTurnId"]
            history = histories.get(thread, [])
            if before in history:
                del history[history.index(before):]
            response = {"thread": {"id": thread}}
        elif method == "thread/backgroundTerminals/list":
            response = {"data": [{"processId": key} for key in terminals.get(params["threadId"], {})],
                        "nextCursor": None}
        elif method == "thread/backgroundTerminals/terminate":
            task = terminals.get(params["threadId"], {}).pop(params["processId"], None)
            response = {"terminated": task is not None}
        elif method == "thread/goal/get":
            response = {"goal": goals.get(params["threadId"])}
        elif method == "thread/goal/set":
            thread = params["threadId"]
            goal = goals.setdefault(thread, {"threadId": thread, "objective": "", "status": "active",
                                             "tokenBudget": None, "tokensUsed": 0, "timeUsedSeconds": 0,
                                             "createdAt": 1789067988, "updatedAt": 1789067988})
            goal.update({key: params[key] for key in ("objective", "status") if key in params})
            response = {"goal": goal}
        elif method == "thread/goal/clear":
            response = {"cleared": goals.pop(params["threadId"], None) is not None}
        send({"id": request_id, "result": response})
        if method in ("thread/start", "thread/resume") and isinstance((response.get("thread") or {}).get("id"), str):
            rollout_start(response["thread"]["id"], params.get("cwd"))
        if method == "thread/backgroundTerminals/terminate" and task:
            turn, item = task
            turn.notify("item/completed", item={**item, "status": "failed", "exitCode": 143})
        elif method == "turn/steer":
            turn = turns.get(params.get("threadId"))
            if turn and turn.id == params.get("expectedTurnId"):
                # The provider admits the user item after replying to the steer RPC.
                threading.Timer(0.05, acknowledge_input, args=(turn, params)).start()
                turn.steered.set()
        elif method == "thread/compact/start":
            compact = Turn(params["threadId"], f"compact-{uuid.uuid4().hex[:8]}")
            compact.notify("turn/started", turn={"id": compact.id, "status": "inProgress", "items": []})
            item = {"type": "contextCompaction", "id": f"item-{compact.id}"}
            compact.notify("item/started", item=item)
            compact.notify("item/completed", item=item)
            compact.finish("completed")
        elif method == "thread/settings/update":
            send({"method": "thread/settings/updated", "params": {
                "threadId": params["threadId"],
                "threadSettings": {"model": params.get("model", "gpt-6-luna"), "effort": params.get("effort")},
            }})
        elif method == "thread/goal/set":
            send({"method": "thread/goal/updated", "params": {"threadId": params["threadId"], "turnId": None, **response}})
        elif method == "thread/goal/clear" and response["cleared"]:
            send({"method": "thread/goal/cleared", "params": {"threadId": params["threadId"], "turnId": None}})
        elif method == "turn/interrupt":
            turn = turns.get(params.get("threadId"))
            if turn:
                turn.interrupted.set()
                for key, waiting in list(questions.items()):
                    if waiting is turn:
                        del questions[key]
                        turn.notify("serverRequest/resolved", requestId=key)
                        turn.finish("interrupted")
                for key, (waiting, _) in list((pending | servers).items()):
                    if waiting is turn:
                        pending.pop(key, None)
                        servers.pop(key, None)
                        turn.notify("serverRequest/resolved", requestId=key)
                        turn.finish("interrupted")
        elif method == "turn/start":
            turn = Turn(params["threadId"], response["turn"]["id"])
            turns[turn.thread] = turn
            histories.setdefault(turn.thread, []).append(turn.id)
            prompt = " ".join(part.get("text", "") for part in params.get("input", []) if part.get("type") == "text")
            rollout_message(turn.thread, "user", prompt)
            turn.notify("turn/started", turn={"id": turn.id, "status": "inProgress", "items": []})
            acknowledge_input(turn, params)
            command = re.search(r"`(touch /tmp/[^\s`]+|rm -rf \./gone)`", prompt)
            if refused.ASKED in prompt:
                turn.finish("failed", error={"message": refused.ENVELOPE, "codexErrorInfo": "other", "additionalDetails": None})
            elif "WAVE2_USAGE_LIMIT" in prompt:
                hit_usage_limit(turn)
            elif "WAVE2_A_QUESTION" in prompt:
                question_id = next(request_ids)
                questions[question_id] = turn
                send({"id": question_id, "method": "item/tool/requestUserInput", "params": {
                    "threadId": turn.thread, "turnId": turn.id, "itemId": uuid.uuid4().hex,
                    "questions": [
                        {"id": "delivery", "header": "Delivery", "question": "How should the notes be delivered?",
                         "options": [{"label": "Summary", "description": "Send the short version"},
                                     {"label": "Transcript", "description": "Send the full text"}]},
                        {"id": "heading", "header": "Heading", "question": "What heading should the notes use?"},
                    ],
                }})
            elif prompt.startswith("SERVER_ASKS "):
                # A connected server's question, or Codex's own about running a server's tool: the same request, as it stands.
                asked = json.loads(prompt.split(" ", 1)[1])
                withdraw, helper = asked.pop("withdraw", False), asked.pop("helper", None)
                method = asked.pop("method", "mcpServer/elicitation/request")
                its_helper = asked.pop("its_helper", None)
                late, edit, over = asked.pop("late", False), asked.pop("edit", None), asked.pop("over", False)
                item = {"type": "mcpToolCall", "id": uuid.uuid4().hex, "server": "notes", "tool": "ask", "status": "inProgress",
                        "arguments": {"about": "notes"}}
                if helper:  # a helper agent's: named once by the call that started it, then on a thread of its own
                    item = {"type": "collabAgentToolCall", "id": uuid.uuid4().hex, "tool": "spawnAgent", "status": "completed",
                            "senderThreadId": turn.thread, "receiverThreadIds": [helper]}
                    turn.notify("item/completed", item=item)
                else:
                    turn.notify("item/started", item=item)
                if late:  # the helper goes on when the chat's own turn is over
                    turn.finish("completed")
                    item = {"type": "none"}
                    time.sleep(1)
                if edit:
                    turn.notify("item/started", threadId=helper or turn.thread, item={"type": "fileChange", "id": asked["itemId"], "status": "inProgress",
                                "changes": [{"path": edit, "kind": {"type": "update"}, "diff": "@@ -1 +1 @@\n-old\n+new\n"}]})
                if its_helper:  # a helper's own helper asks too, at the same time
                    turn.notify("item/completed", threadId=helper, item={"type": "subAgentActivity", "id": uuid.uuid4().hex, "kind": "started",
                                "agentThreadId": its_helper, "agentPath": "/root/one/two"})
                    second = next(request_ids)
                    servers[second] = turn, {"type": "none"}
                    send({"id": second, "method": method, "params": {"threadId": its_helper, "turnId": "t2", **asked}})
                asked_id = next(request_ids)
                servers[asked_id] = turn, item
                send({"id": asked_id, "method": method, "params": {
                    "threadId": helper or turn.thread, "turnId": turn.id, "serverName": "notes", "_meta": None, **asked}})
                if over:  # the chat's turn ends while the helper still waits for the user
                    turn.finish("completed")
                    servers[asked_id] = turn, {"type": "none"}
                if withdraw == "resolved":  # the helper was closed
                    time.sleep(1)
                    turn.notify("serverRequest/resolved", threadId=helper, requestId=asked_id)
                elif withdraw:  # Codex says nothing of it: the server's call only ends
                    time.sleep(1)
                    del servers[asked_id]
                    turn.notify("item/completed", item={**item, "status": "completed"})
                    threading.Thread(target=reply, args=(turn, "reply with exactly: The server went on."), daemon=True).start()
            elif "WAVE2_A_TASKS" in prompt:
                tasks = terminals.setdefault(turn.thread, {})
                for index, label in enumerate(("Index notes", "Summarize notes")):
                    process = str(71000 + index)
                    item = {"type": "commandExecution", "id": f"task-{index}", "processId": process,
                            "source": "unifiedExecStartup", "command": label,
                            "cwd": ".", "status": "inProgress", "commandActions": []}
                    tasks[process] = (turn, item)
                    turn.notify("item/started", item=item)
                turn.finish("completed")
            elif "WAVE2_A_FILE_CHANGE" in prompt:
                # An edit, as Codex reports one: a completed fileChange with its unified diff, then the reply. Nothing
                # is written to disk; Orca draws the diff from the item (the changed-files card under the reply).
                change = {"type": "fileChange", "id": uuid.uuid4().hex, "status": "completed", "changes": [{
                    "path": "notes.md", "kind": {"type": "update"},
                    "diff": "@@ -1 +1,2 @@\n # Notes\n+A line the agent added.\n"}]}
                turn.notify("item/started", item={**change, "status": "inProgress"})
                turn.notify("item/completed", item=change)
                threading.Thread(target=reply, args=(turn, "reply with exactly: Added a line to notes.md."), daemon=True).start()
            elif "WAVE2_A_FILE_APPROVAL" in prompt:
                # An edit Codex asks about first: the item carries its diff before the request, as the app server sends
                # it. Nothing is written to disk.
                item = {"type": "fileChange", "id": uuid.uuid4().hex, "status": "inProgress", "changes": [{
                    "path": "notes.md", "kind": {"type": "update"},
                    "diff": "@@ -1 +1,2 @@\n # Notes\n+A line the agent asked about.\n"}]}
                turn.notify("item/started", item=item)
                approval_id = next(request_ids)
                pending[approval_id] = turn, item
                send({"id": approval_id, "method": "item/fileChange/requestApproval", "params": {
                    "threadId": turn.thread, "turnId": turn.id, "itemId": item["id"],
                }})
            elif "WAVE2_A_COMMAND_OUTPUT" in prompt:
                item = {"type": "commandExecution", "id": uuid.uuid4().hex, "command": "ls notes", "cwd": ".",
                        "status": "inProgress", "commandActions": []}
                turn.notify("item/started", item=item)
                turn.notify("item/completed", item={**item, "status": "completed", "exitCode": 0, "durationMs": 40,
                                                    "aggregatedOutput": "first.md\nsecond.md\nthird.md\n"})
                threading.Thread(target=reply, args=(turn, "reply with exactly: Three notes."), daemon=True).start()
            elif "WAVE2_AN_ORDER" in prompt:
                thought = {"type": "reasoning", "id": uuid.uuid4().hex, "summary": ["I am thinking about it."], "content": []}
                turn.notify("item/started", item={**thought, "summary": []})
                turn.notify("item/reasoning/summaryTextDelta", itemId=thought["id"], summaryIndex=0, delta=thought["summary"][0])
                turn.notify("item/completed", item=thought)
                say(turn, "Let me look first.")
                item = {"type": "commandExecution", "id": uuid.uuid4().hex, "command": "ls notes", "cwd": ".",
                        "status": "inProgress", "commandActions": []}
                turn.notify("item/started", item=item)
                turn.notify("item/completed", item={**item, "status": "completed", "exitCode": 0, "durationMs": 40,
                                                    "aggregatedOutput": "first.md\nsecond.md\nthird.md\n"})
                threading.Thread(target=reply, args=(turn, "reply with exactly: And three notes it is."), daemon=True).start()
            elif "WAVE2_A_STEER" in prompt:
                threading.Thread(target=work_until_steered, args=(turn,), daemon=True).start()
            elif "WAVE2_A_PAGED" in prompt:
                for i in range(52):
                    item = {"type": "agentMessage", "id": f"answer-{turn.id}-{i}", "phase": "final_answer",
                            "text": "Juniper at the beginning." if i == 1 else f"History entry {i}."}
                    turn.notify("item/started", item=item)
                    turn.notify("item/completed", item=item)
                turn.finish("completed")
            elif command:
                item = {"type": "commandExecution", "id": uuid.uuid4().hex, "command": command[1],
                        "cwd": ".", "status": "inProgress", "commandActions": []}
                turn.notify("item/started", item=item)
                approval_id = next(request_ids)
                pending[approval_id] = turn, item
                send({"id": approval_id, "method": "item/commandExecution/requestApproval", "params": {
                    "threadId": turn.thread, "turnId": turn.id, "itemId": item["id"],
                    "command": item["command"], "cwd": item["cwd"], "commandActions": [],
                }})
            else:
                threading.Thread(target=reply, args=(turn, prompt), daemon=True).start()


if __name__ == "__main__":
    main()
