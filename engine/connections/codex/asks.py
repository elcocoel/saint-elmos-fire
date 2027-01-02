"""What Codex asks the user while a chat works: its approvals, its own questions, and what a connected server asks.

A request comes from the chat's own turn or from a helper agent it started. A helper's shows in the chat that started it, on
the same cards (Codex's terminal app and Orca do the same), and the chat goes on beside it. A helper can outlive the turn
that started it: the chat then stays open until the user has answered, or opens a turn for the request alone.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import re
import shlex
import uuid
from dataclasses import dataclass

from fire_engine import acp_dialect
from fire_engine.desktop_platform import open_link, path_from_uri
from saint_elmo_kit import approval_words
from saint_elmo_kit.tool_facts import patch_change

QUESTION, PERMISSIONS = "item/tool/requestUserInput", "item/permissions/requestApproval"
#: A connected server asks the user something, or Codex asks whether it may run a server's tool: the same request.
SERVER_ASKS = "mcpServer/elicitation/request"
POWERSHELL = re.compile(r"(?:^|[\\/])(?:powershell|pwsh)(?:\.exe)?$", re.I)  # the shell Codex starts on Windows
COMMAND, FILES = "item/commandExecution/requestApproval", "item/fileChange/requestApproval"
#: The requests the user answers. Codex's others (a sign-in's proof, a tool of the client's own) are none of theirs.
FOR_THE_USER = (QUESTION, PERMISSIONS, COMMAND, FILES, SERVER_ASKS)
RESOLVED = "serverRequest/resolved"
#: What Codex names a question it asked without waiting for the answer, and what its own apps write around a reply to one
#: (codex-rs 0.180.0: tui/src/bottom_pane/async_questions/state.rs, context-fragments/src/answered_question.rs).
LATER, REPLY = "request_user_input_async", ("<send_user_message_question_reply>", "</send_user_message_question_reply>")
#: Where a message keeps what Codex gets in place of the words the chat shows.
REPLY_TO = "saint-elmo/codexReply"
GRANTS = [{"id": "turn", "label": approval_words.TURN, "kind": "approve", "group": 0},
          {"id": "session", "label": approval_words.SESSION, "kind": "approve", "group": 1},
          {"id": "decline", "label": approval_words.DENY, "kind": "deny", "group": 0}]


def approval_choices(options: list[dict], decisions: list | None) -> list[dict]:
    """The choices Codex takes for this request, those that last for good after the usual ones of their kind."""
    if decisions is None:
        return options
    plain = {decision for decision in decisions if isinstance(decision, str)}
    usual, lasting = [option for option in options if option["id"] in plain], [option for option, _, _ in lasting_choices(decisions)]
    return [option for kind in ("approve", "deny") for option in (*usual, *lasting) if option["kind"] == kind]


def lasting_choices(decisions: list | None) -> list[tuple[dict, dict, str]]:
    """The choices Codex keeps as a rule of its own (0.180.0): each with the decision it is and what the rule is for, the
    start of a command or an address. One that can't be read on one line isn't offered, as in Codex's terminal."""
    found = []
    for decision in decisions or []:
        match decision:
            case {"acceptWithExecpolicyAmendment": {"execpolicy_amendment": [*words]}} if words and all(isinstance(w, str) for w in words):
                shell = len(words) == 3 and (words[0].rsplit("/", 1)[-1] in ("bash", "zsh", "sh") and words[1] in ("-lc", "-c") or
                                             POWERSHELL.search(words[0]) and words[1].lower() in ("-command", "-c"))
                ident, word, covers = "acceptAlways", approval_words.ALWAYS, words[2] if shell else shlex.join(words)
            case {"applyNetworkPolicyAmendment": {"network_policy_amendment": {"host": str(covers), "action": "allow" | "deny" as action}}}:
                ident, word = ("allowHost", approval_words.ALWAYS) if action == "allow" else ("denyHost", approval_words.NEVER)
            case _:
                continue
        if covers.isprintable() and ident not in [option["id"] for option, _, _ in found]:
            found.append(({"id": ident, "label": word, "kind": "deny" if ident == "denyHost" else "approve", "group": 1}, decision, covers))
    return found


def helper_choices(offered: list[dict], every: list[dict]) -> list[dict]:
    """A helper's choices: its no is Decline, never Cancel. A cancel ends the helper without a word to the chat that waits
    for it, which then works on for up to an hour (0.179.0). Codex takes a decline also where it lists only a cancel."""
    return [*[option for option in offered if option["kind"] == "approve"], *[option for option in every if option["id"] == "decline"],
            *[option for option in offered if option["id"] == "denyHost"]]


def asked_title(request: dict, changes, files: bool) -> str:
    """The question on the card: the address it wants to reach, the files it changes, or the command."""
    reached = request.get("networkApprovalContext")
    if isinstance(reached, dict) and reached.get("host"):
        return f"Connect to {reached['host']}?"
    return approval_words.title("fileChange" if files else "shell", changes=changes or ())


def _place(at) -> str | None:
    """A folder or file as Codex names it (its FileSystemPath, 0.179.0): the exact path, or plain words for a place of its
    own. None for a shape that isn't one of these."""
    match at:
        case {"type": "path", "path": str(name), **more} | {"type": "glob_pattern", "pattern": str(name), **more} if name and not more:
            return name if name.isprintable() else json.dumps(name)  # a line break in it can't pass for another line
        case {"type": "special", "value": {"kind": "root"} as value, **more} if len(value) == 1 and not more:
            return approval_words.EVERYTHING
        case {"type": "special", "value": {"kind": "slash_tmp"} as value, **more} if len(value) == 1 and not more:
            return "/tmp"
    return None


def access_lines(asked) -> str:
    """What a request for more access asks for, a line each: the internet, and every folder or file. By Codex's own shapes
    (its RequestPermissionProfile), without what it leaves empty. Anything else stays under them as it came: the user sees
    all they allow."""
    if not isinstance(asked, dict):
        return json.dumps(asked, ensure_ascii=False)
    lines, unknown = [], {key: value for key, value in asked.items() if value is not None}
    if isinstance(network := unknown.get("network"), dict):
        lines += [approval_words.INTERNET] if network.get("enabled") is True else []
        unknown["network"] = {key: value for key, value in network.items() if value is not None and (key != "enabled" or not isinstance(value, bool))}
    if isinstance(files := unknown.get("fileSystem"), dict):
        unknown["fileSystem"] = left = {}
        for key, held in files.items():
            if key not in ("read", "write", "entries") or not isinstance(held, list):
                left.update({} if held is None else {key: held})
                continue
            for entry in held:
                access, at = key, {"type": "path", "path": entry}
                if key == "entries":
                    access, at = (entry["access"], entry["path"]) if isinstance(entry, dict) and entry.keys() == {"access", "path"} else (None, None)
                word = approval_words.ACCESS.get(access) if isinstance(access, str) else None
                if word and (place := _place(at)):
                    lines.append(f"{word} {place}")
                else:
                    left.setdefault(key, []).append(entry)
    for key in ("network", "fileSystem"):
        if unknown.get(key) == {}:
            del unknown[key]
    return "\n".join([*dict.fromkeys(lines), *([json.dumps(unknown, ensure_ascii=False)] if unknown else [])])


#: What Codex offers to keep of a yes to a server's tool (``_meta.persist``), as Fire's choices.
KEEPS = {"session": ("acceptForSession", approval_words.SESSION), "always": ("acceptAlways", approval_words.ALWAYS)}


def tool_choices(options: list[dict], persist) -> list[dict]:
    """The choices for a server's tool: the usual ones, with a yes that lasts, for this one tool, only as Codex offers it."""
    offered = [persist] if isinstance(persist, str) else persist or []
    lasting = [{"id": ident, "label": name, "kind": "approve", "group": 1} for keep, (ident, name) in KEEPS.items() if keep in offered]
    kept = [option for option in options if option["id"] != "acceptForSession"]
    return [*[o for o in kept if o["kind"] == "approve"], *lasting, *[o for o in kept if o["kind"] == "deny"]]


def tool_answer(decision: str | None) -> dict:
    """Codex's answer for the choice: a yes says how long it lasts, and its cancel ends the turn as it does for a command."""
    keep = next((keep for keep, (ident, _) in KEEPS.items() if ident == decision), None)
    if decision == "accept" or keep:
        return {"action": "accept", "content": {}, "_meta": {"persist": keep} if keep else None}
    if decision == "decline":
        return {"action": "decline", "content": None, "_meta": None}
    return {"action": "cancel", "content": None, "_meta": {"codex_approval_cancellation_reason": "user"}}


def tool_words(item):
    """What a row says beside the name: the command, the search, a tool's own arguments."""
    command=item.get('command')
    if isinstance(command,list):command=' '.join(str(word) for word in command)
    given=item.get('arguments')
    viewed=path_from_uri(str(item.get('path') or '')) or item.get('path')
    return command or item.get('query') or viewed or item.get('revisedPrompt') or item.get('revised_prompt') or (json.dumps(given,ensure_ascii=False)[:2000] if given else '') or \
        ', '.join(str(c.get('path')) for c in (item.get('changes') if isinstance(item.get('changes'),list) else [])) or searched(item.get('action')) or str(item.get('server') or '')


def searched(action):
    """What a web search without a query of its own looked at: its queries, the page it opened, the words it sought there."""
    if not isinstance(action,dict):return ''
    queries=action.get('queries') if isinstance(action.get('queries'),list) else []
    return str(action.get('query') or ', '.join(map(str,queries)) or ' '.join(str(action[key]) for key in ('pattern','url') if action.get(key)))


def file_changes(item):
    return [c for c in (patch_change(str(x.get('path') or ''),str((x.get('kind') or {}).get('type') or 'update'),str(x.get('diff') or ''))
                        for x in item['changes'] if isinstance(x,dict)) if c]


def typed_answers(action):
    """The user's answers as Codex takes them for its own questions (item/tool/requestUserInput)."""
    answers = {}
    for qid, a in (action.get("answers") or {}).items() if action.get("response") == "accept" else ():
        held = a.get("value") or {}
        value = held.get("value", "")
        given = [str(x) for x in value] if isinstance(value, list) else [str(value)] if held else []
        answers[qid] = {"answers": given + [str(x) for x in held.get("freeformValues") or a.get("freeformValues") or []]}
    return answers


def later_questions(item: dict) -> list[dict]:
    """The questions Codex puts in a message and goes on after, as AHP's: each has a title, and perhaps choices."""
    asked = item.get("questions") if isinstance(item.get("questions"), list) else []
    if not all(isinstance(q, dict) and isinstance(q.get("title"), str) for q in asked):
        return []
    return [{"id": f"q{n}", "message": q["title"], "required": False,
             **({"kind": "single-select", "allowFreeformInput": True, "options": [{"id": words, "label": words} for words in given]}
                if (given := [words for words in q.get("options") or [] if isinstance(words, str) and words]) else {"kind": "text"})}
            for n, q in enumerate(asked)]


def reply_message(item: str, questions: list[dict], answers: dict) -> dict | None:
    """The user's answers as the message Codex's own apps send for them, with the words the chat shows; None without any."""
    said = [(n, q["message"], words) for n, q in enumerate(questions) if (words := "\n".join(answers.get(q["id"], {}).get("answers") or []).strip())]
    if not said:
        return None
    def own(words: str) -> str:  # Codex looks for tools and files in the whole text: what it wrote itself names none
        return json.dumps(words, ensure_ascii=False).replace("$", "\\u0024").replace("@", "\\u0040")

    replies = []
    for n, asked, words in said:
        question = asked.encode()[:512].decode(errors="ignore").replace("\n", " ").replace("\r", " ")
        ident = json.dumps([LATER, item, n], separators=(",", ":"), ensure_ascii=False)
        replies.append(f'{{"answer":{json.dumps(words, ensure_ascii=False)},"question":{own(question)},"questionItemId":{own(ident)}}}')
    text = f"{REPLY[0]}\n[{','.join(replies)}]\n{REPLY[1]}"
    return {"text": reply_words(text), "origin": {"kind": "user"}, "_meta": {REPLY_TO: text}}


def reply_words(text: str) -> str:
    """A message as the user reads it: a reply to such a question as the question and the answer, any other as it is."""
    inner = text.strip()
    if not (inner.startswith(REPLY[0]) and inner.endswith(REPLY[1])):
        return text
    try:
        replies = json.loads(inner[len(REPLY[0]):-len(REPLY[1])])
        replies = replies if isinstance(replies, list) else [replies]
        return "\n\n".join(f"> {reply['question']}\n\n{reply['answer']}" for reply in replies) or text
    except (ValueError, KeyError, TypeError):
        return text


def tool_approval(params: dict) -> bool:
    """Whether a server's request is Codex's own: may it run that server's tool?"""
    return (params.get("_meta") or {}).get("codex_approval_kind") == "mcp_tool_call"


def refusal(request: dict, choices: list[dict]) -> dict | None:
    """The answer to a request no card can show; None for one the user can be asked."""
    method, params = request.get("method"), request.get("params") or {}
    if method not in FOR_THE_USER:
        return {"error": {"code": -32601, "message": "Not mapped"}}
    if method in (COMMAND, FILES) and not approval_choices(choices, params.get("availableDecisions")):
        return {"error": {"code": -32601, "message": "No supported approval decision"}}
    if method == SERVER_ASKS and not tool_approval(params) and (
            (params.get("_meta") or {}).get("codex_approval_kind") or acp_dialect.form_question(params, {}) is None):
        logging.warning("a question of the server %s can't be shown: %s", params.get("serverName"), json.dumps(params)[:2000])
        return {"result": {"action": "cancel", "content": None, "_meta": None}}  # nobody saw it, so nobody said no
    return None


@dataclass(eq=False)
class Open:
    """A request that waits for the user."""
    card: str  # its tool call, or its question
    thread: str
    question: asyncio.Future | None = None
    server: str | None = None  # whose question it is: it ends with that server's last call
    ends: tuple[str, str] | None = None  # the row is the request's own and ends with it: its words after a yes, a no
    task: asyncio.Task | None = None
    over: bool = False  # answered, or taken back
    resolved: bool = False  # Codex waits for no answer any more
    said: dict | None = None  # the message a question came in that Codex doesn't wait for: shown as words when nobody answers it


class Asks:
    """The requests of one turn. ``heard`` gives what the turn shows for a message; the answers go to Codex from here."""

    def __init__(self, app, chat, queue: asyncio.Queue, ask, *, over: bool = False):
        self.app, self.chat, self.queue, self.ask = app, chat, queue, ask
        self.thread, self.over = app.native[chat.id], over  # over: only helpers still ask
        self.open: dict[object, Open] = {}
        self.tools: set[str] = set()  # the rows the turn has
        self.edits: dict[str, list] = {}  # an edit's call -> what it changes
        self.calls: dict[str, dict] = {}  # the servers' calls that run

    async def heard(self, message: dict) -> list[dict]:
        if "said" in message:
            return message["said"]
        if "id" in message:
            if (answer := refusal(message, self.app.approval_choices)) is not None:
                await self._send(message["id"], answer)
                return []
            return self._show(message)
        method, params = message.get("method"), message.get("params") or {}
        if method == RESOLVED:
            return self._withdraw([params.get("requestId")], resolved=True)
        if params.get("threadId") != self.thread:  # a helper's: its turn is over, or a server's last call
            server = None if method == "turn/completed" else (params.get("item") or {}).get("server")
            return self._withdraw([key for key, it in self.open.items() if it.thread == params.get("threadId")
                                   and (server is None or it.server == server)])
        return []

    def server_done(self, server: str) -> list[dict]:
        """Codex says nothing when a server takes its question back: its last call is over, so nothing waits for it."""
        if any(item.get("server") == server for item in self.calls.values()):
            return []
        return self._withdraw([key for key, it in self.open.items() if it.thread == self.thread and it.server == server])

    def turn_done(self, finished: bool = True) -> list[dict]:
        """The chat's own turn ended, and its own requests with it. A helper's still wait for the user, and so does a question
        Codex didn't wait for, unless the turn was stopped or failed (``finished``)."""
        events = self._withdraw([key for key, it in self.open.items() if it.thread == self.thread and not (it.said and finished)])
        self.over = True
        return events

    async def rest(self):
        """What is left when only helpers ask: until the user has answered it all."""
        while self.open or not self.queue.empty():
            for event in await self.heard(await self.queue.get()):
                yield event

    def close(self) -> None:
        """The turn was stopped: Codex hears a cancel for each request still open."""
        for it in self.open.values():
            if not it.over:
                (it.question or it.task).cancel()

    # ── a question Codex goes on after ──

    def asked(self, item: dict, questions: list[dict]) -> list[dict]:
        """Codex asked in a message and works on: the question card. The answer goes to it as a message of the user's."""
        it = Open(item["id"], self.thread, asyncio.get_running_loop().create_future(), said=item)
        self._wait((LATER, item["id"]), it, self._replied(it, questions))
        return [{"asks": {"id": it.card, "questions": questions}, "answer": it.question}]

    def waits_for_words(self) -> bool:
        """Only questions Codex goes on after are open: what the user writes next is as good an answer."""
        return bool(self.open) and all(it.said for it in self.open.values())

    def answered_in_words(self) -> None:
        self.queue.put_nowait({"said": self._withdraw([key for key, it in self.open.items() if it.said])})

    async def _replied(self, it: Open, questions: list[dict]):
        await asyncio.wait({it.question})
        message = None if it.question.cancelled() else reply_message(it.card, questions, typed_answers(it.question.result()))
        if message:
            self.app.on_reply(self.chat, message)
        elif not it.over:
            self.queue.put_nowait({"said": [self._words(it)]})
        return None, True

    @staticmethod
    def _words(it: Open) -> dict:
        return {"text": it.said.get("text") or "", "partId": it.card, "delivery": it.said.get("delivery")}

    # ── one request ──────────────────────────────────────────────────────────

    def _show(self, message: dict) -> list[dict]:
        method, params = message["method"], message.get("params") or {}
        thread = params.get("threadId")
        mine = thread == self.thread and not self.over
        if method == QUESTION or method == SERVER_ASKS and not tool_approval(params):
            return self._question(message["id"], method, params, mine)
        row, start, said, answer = self._approval(method, params, mine)
        it = Open(row, thread)
        if method == PERMISSIONS:
            it.ends = ("Permissions granted", "Permissions declined")
        elif not mine or method == SERVER_ASKS and start:
            it.ends = ("", "")
        self._wait(message["id"], it, self._choice(row, said, answer, mine))
        return [start] if start else []

    def _question(self, key, method: str, params: dict, mine: bool) -> list[dict]:
        future = asyncio.get_running_loop().create_future()
        if method == QUESTION:
            self._wait(key, Open(params["itemId"], params.get("threadId"), future), self._answers(future))
            return [{"question": params, "answer": future}]
        about, server = acp_dialect.form_question(params, {}), params.get("serverName")
        if mine and not any(item.get("server") == server for item in self.calls.values()):
            server = None  # asked outside a call: no call's end takes it back
        it = Open(f"question-{uuid.uuid4().hex[:12]}", params.get("threadId"), future, server)
        self._wait(key, it, self._servers_answer(about, future))
        return [{"asks": {"id": it.card, **about.request}, "answer": future}]

    def _approval(self, method: str, params: dict, mine: bool):
        """A request for a yes: its row, the row's start where it has none yet, what the card says, and Codex's answer for
        the choice."""
        call = params.get("itemId")
        if method == PERMISSIONS:
            call += "-permissions"
            name, label = "permissions", "Permissions"
            words = access_lines(params["permissions"])
            said = {"input": words, "title": approval_words.title(name), "options": GRANTS, "reason": params.get("reason")}

            def answer(picked):
                yes = picked in ("turn", "session")
                return {"result": {"permissions": params["permissions"] if yes else {}, "scope": picked if yes else "turn"}}, yes
        elif method == SERVER_ASKS:
            about = params["_meta"]
            given, server, tool = about.get("tool_params") or {}, params.get("serverName"), about.get("tool_name")
            call = next((ident for ident, item in self.calls.items() if mine and
                         (item.get("server"), item.get("tool"), item.get("arguments") or {}) == (server, tool, given)),
                        f"server-{uuid.uuid4().hex[:12]}")
            name, label = "mcpToolCall", tool or "Tool"
            words = tool_words({"arguments": given, "server": server})
            options = tool_choices(self.app.approval_choices, about.get("persist"))
            said = {"input": words, "title": approval_words.title(None, params.get("message") or ""), "given": given,
                    "options": options if mine else helper_choices(options, options)}

            def answer(picked):
                result = tool_answer(picked)
                return {"result": result}, result["action"] == "accept"
        else:
            name, label = ("shell", "Shell") if method == COMMAND else ("fileChange", "Edit")
            changes = (self.edits if mine else self.app.world.helper_edits).get(call)
            command, reason, files = params.get("command"), params.get("reason"), method == FILES
            words = command or reason or "File change"
            offered = approval_choices(self.app.approval_choices, params.get("availableDecisions"))
            options = offered if mine else helper_choices(offered, self.app.approval_choices)
            said = {"input": command or ("" if changes else words), "options": options, "changes": changes,
                    "reason": reason if command or changes else None, "title": asked_title(params, changes, files)}
            if command and (more := params.get("additionalPermissions")) and (more := access_lines(more)):
                said["given"] = {"command": command, approval_words.MORE_ACCESS: more}
            lasting = lasting_choices(params.get("availableDecisions"))
            if lasting:  # a button says only that it lasts: what for stands on the card
                said["given"] = {**(said.get("given") or ({"command": command} if command else {})),
                                 **{option["label"]: covers for option, _, covers in lasting}}
            if files and (root := params.get("grantRoot")):  # the yes is for all of this folder, not only for these files
                said |= {"given": {approval_words.MORE_ACCESS: access_lines({"fileSystem": {"write": [root]}})}, "reason": reason}

            def answer(picked):
                kinds = {option["id"]: option["kind"] for option in (*offered, *options)}
                if picked not in kinds:  # stopped: a cancel, where Codex takes one here
                    picked = next((i for i in ("cancel", *kinds) if kinds.get(i) == "deny"), None)
                if picked is None:
                    return {"error": {"code": -32601, "message": "Approval was not granted"}}, False
                rule = next((decision for option, decision, _ in lasting if option["id"] == picked), picked)
                return {"result": {"decision": rule}}, kinds[picked] == "approve"
        if not mine:
            call = f"{call}-{uuid.uuid4().hex[:6]}"  # a helper can ask more than once about one call
        start = None if call in self.tools else {"tool": call, "name": name, "label": label, "input": words,
                                                 "state": "running", "approval": True}
        self.tools.add(call)
        return call, start, said, answer

    async def _choice(self, row: str, said: dict, answer, mine: bool):
        try:
            picked = await self.ask({"tool": row, **said})
        except asyncio.CancelledError:
            picked = None
        if picked is None and mine:
            return None, False  # the turn itself was stopped, and its requests with it
        return answer(picked)

    async def _answers(self, future):
        await asyncio.wait({future})
        return {"result": {"answers": {} if future.cancelled() else typed_answers(future.result())}}, True

    async def _servers_answer(self, about, future):
        """What a server hears: the user's answer; a cancel when it ended without one."""
        await asyncio.wait({future})
        reply = await about.reply(None if future.cancelled() else future.result(), open_link)
        return {"result": {"content": None, "_meta": None, **reply}}, True

    def _wait(self, key, it: Open, reply) -> None:
        self.open[key] = it
        it.task = asyncio.create_task(self._settle(key, it, reply))
        self.app.answering.add(it.task)
        it.task.add_done_callback(self.app.answering.discard)

    async def _settle(self, key, it: Open, reply) -> None:
        try:
            answer, yes = await reply
        except Exception:
            logging.exception("a request's answer")
            answer, yes = {"error": {"code": -32603, "message": "The answer could not be read"}}, False
        withdrawn, it.over = it.over, True
        if answer is not None and not it.resolved:
            await self._send(key, answer)
        if withdrawn:
            return
        self.open.pop(key, None)
        self.queue.put_nowait({"said": [{"tool": it.card, "state": "done" if yes else "denied",
                                         "result": it.ends[0 if yes else 1]}] if it.ends else []})

    def _withdraw(self, keys, *, resolved: bool = False) -> list[dict]:
        events = []
        for key in keys:
            it = self.open.get(key)
            if it is None or it.over or it.question is not None and it.question.done():
                continue
            del self.open[key]
            it.over, it.resolved = True, resolved
            if it.question is not None:
                events += [{"withdrawn": it.card}, *([self._words(it)] if it.said else [])]  # ends the wait for it, too
                continue
            it.task.cancel()
            if it.ends:
                events.append({"tool": it.card, "state": "denied", "result": ""})
        return events

    async def _send(self, key, answer: dict) -> None:
        with contextlib.suppress(OSError):
            await self.app.rpc.send({"id": key, **answer})
