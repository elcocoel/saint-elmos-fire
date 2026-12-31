"""A fake Codex app-server (``codex app-server --listen stdio://``) for the shipped Codex bridge's tests: no account,
no tokens. JSON-RPC over stdio, one message per line: the requests the bridge makes at start (initialize, model/list,
config/read, thread/start, thread/resume, project/list, thread/list) and one turn (turn/start, streamed as deltas). Every request is
written to ``$FAKE_LOG`` (one JSON line each) so a test can read what the bridge asked for. A message that starts with
``wait`` keeps its turn going until words are steered into it or it is stopped, with the items codex-cli 0.179.0 sends:
``wait-older`` as a Codex that doesn't name the steered message, ``wait-refused`` as one that refuses the words, ``wait-asks`` after a question it doesn't wait for.
``$FAKE_CODEX_SILENT`` names a file of methods, one per line, that are not answered while they stand in it
(they are at the first message after that). ``$FAKE_CODEX_ONE_BATCH``: only the first batch of a list is answered.
``$FAKE_CODEX_LONG_WALK``: a list read from Codex's files is never answered, only one from its table.
``$FAKE_CODEX_NO_TABLE``: its table can't be read.
A thread is open from thread/start or thread/resume until thread/unsubscribe. While it isn't, whatever isn't in CLOSED_WILL_DO
is answered "thread not found", as by the real one (0.180.0, which waits a minute before it closes it). Closing
forgets the sandbox and nothing else (the real one some sandboxes). ``wait-approval`` asks to run a command."""

import itertools
import json
import os
import sys
import time
import uuid

LOG = os.environ.get("FAKE_LOG")
MODELS = [{"id": "fake-big", "model": "fake-big", "displayName": "Fake Big", "hidden": False, "isDefault": True},
          {"id": "fake-small", "model": "fake-small", "displayName": "Fake Small", "hidden": False, "isDefault": False},
          {"id": "fake-hidden", "model": "fake-hidden", "displayName": "Hidden", "hidden": True, "isDefault": False}]
FOREIGN = {"id": "thread-from-the-app", "name": "A chat in the ChatGPT app", "preview": "hi", "cwd": "/tmp",
           "createdAt": 1700000000, "updatedAt": 1700000100}

PROJECTS: list[dict] = []
#: What the real one does to a thread nobody has open.
CLOSED_WILL_DO = ("thread/read", "thread/start", "thread/resume", "thread/unsubscribe", "thread/name/set", "thread/archive", "thread/unarchive")
SAID: dict[str, list[tuple[str, list]]] = {}  # by thread, its turns and the message each began with
OPEN: dict[str, dict] = {}  # the open threads: the permissions each has now
KEPT: dict[str, dict] = {}  # and what stays of them when they close


def send(message: dict) -> None:
    sys.stdout.write(json.dumps(message) + "\n")
    sys.stdout.flush()


def silent(method: str) -> bool:
    try:
        with open(os.environ["FAKE_CODEX_SILENT"]) as handle:
            return method in handle.read().split()
    except (KeyError, OSError):
        return False


def log(message: dict) -> None:
    if LOG:
        with open(LOG, "a") as handle:
            handle.write(json.dumps(message) + "\n")


def answer(method: str, params: dict):
    if method == "initialize":
        return {"userAgent": "codex_cli_rs/0.999.0 (fake; Fire tests)"}
    if method == "account/read":  # signed in, unless the test's home says it isn't
        signed_out = os.path.exists(os.path.join(os.environ.get("HOME", ""), "codex-signed-out"))
        return {"account": None if signed_out else {"type": "chatgpt", "email": "someone@example.com"}, "requiresOpenaiAuth": True}
    if method == "model/list":
        return {"data": MODELS}
    if method == "config/read":  # the user's own config ($FAKE_CODEX_CONFIG, JSON), else none (Codex's own defaults)
        return {"config": json.loads(os.environ.get("FAKE_CODEX_CONFIG") or "{}")}
    if method in ("thread/start", "thread/resume"):  # as Codex: what the caller set, else its own rule
        sandbox = {"read-only": {"type": "readOnly"}, "workspace-write": {"type": "workspaceWrite"}}.get(
            params.get("sandbox"), {"type": "readOnly"})
        roots = (params.get("config") or {}).get("sandbox_workspace_write.writable_roots")
        if roots is not None:
            sandbox["writableRoots"] = roots
        previews = json.loads(os.environ.get("FAKE_CODEX_PREVIEWS") or "{}")  # a thread's first message, "" for none
        thread = params.get("threadId") or str(uuid.uuid4())
        said = {key: params[key] for key in ("approvalPolicy", "approvalsReviewer") if key in params}
        row = {}
        if os.environ.get("FAKE_CODEX_THREADS"):  # what its own list says it runs with
            with open(os.environ["FAKE_CODEX_THREADS"], encoding="utf-8") as handle:
                row = next(({key: one[key] for key in ("model", "reasoningEffort") if key in one} for one in json.load(handle) if one["id"] == thread), {})
        now = OPEN.setdefault(thread, {"sandbox": sandbox, "approvalPolicy": "on-request", **row, **KEPT.get(thread, {}), **said})
        return {"thread": {"id": thread, "preview": previews.get(thread, ""), "turns": []},
                **now}
    if method == "thread/settings/update":
        now = OPEN[params["threadId"]]
        now.update({key: params[key] for key in ("approvalPolicy", "approvalsReviewer") if key in params})
        now["sandbox"] = params.get("sandboxPolicy") or now["sandbox"]
        now.update({name: params[key] for key, name in (("model", "model"), ("effort", "reasoningEffort"), ("serviceTier", "serviceTier"),
                                                        ("collaborationMode", "collaborationMode")) if key in params})
    if method in ("thread/unsubscribe", "thread/archive") and params["threadId"] in OPEN:
        KEPT[params["threadId"]] = {key: value for key, value in OPEN.pop(params["threadId"]).items() if key != "sandbox"}
    if method == "project/list":
        return {"data": [*PROJECTS], "nextCursor": None}
    if method == "project/create":
        PROJECTS.append({"id": f"project-{len(PROJECTS) + 1}", "name": params["name"], "roots": params["roots"]})
        return {"project": PROJECTS[-1]}
    if method == "thread/search":  # the app's own chat has this word in a message, not in its name
        return {"data": [{"thread": FOREIGN, "snippet": "a witness"}] if params["searchTerm"] == "witness" and not params["archived"] else []}
    if method in ("thread/list", "thread/read") and os.environ.get("FAKE_CODEX_THREADS"):  # a test's own threads, a JSON file
        with open(os.environ["FAKE_CODEX_THREADS"], encoding="utf-8") as handle:
            threads = json.load(handle)
        if method == "thread/read":
            return {"thread": next(thread for thread in threads if thread["id"] == params["threadId"])}
        start = int(params.get("cursor") or 0)
        kinds = params.get("sourceKinds")
        rows = [] if params.get("archived") else [{**thread, "turns": []} for thread in threads
                                                 if (params.get("searchTerm") or "").lower() in thread["preview"].lower()
                                                 and (not kinds or ("subAgent" if isinstance(thread["source"], dict) else thread["source"]) in kinds)]
        return {"data": rows[start:start + 100], "nextCursor": str(start + 100) if start + 100 < len(rows) else None}
    if method == "thread/list":
        mine = [{**FOREIGN, "id": thread, "name": None, "preview": preview, "cwd": os.environ["HOME"]}
                for thread, preview in json.loads(os.environ.get("FAKE_CODEX_PREVIEWS") or "{}").items()]
        recording = os.environ.get("FAKE_CODEX_RECORDING")  # the app's own chat's recording, where the test wrote one
        foreign = {**FOREIGN, **({"path": recording} if recording else {})}
        return {"data": [] if params.get("archived") else [foreign, *mine], "nextCursor": None}
    if method in ("turn/start", "review/start"):
        turn = "turn-" + uuid.uuid4().hex[:8]
        SAID.setdefault(params["threadId"], []).append((turn, params.get("input")))
        return {"turn": {"id": turn}}
    if method == "thread/turns/list":  # the last one first, as asked
        return {"data": [{"id": turn, "items": [{"type": "userMessage", "id": "u-" + turn, "content": said}] if said else []}
                         for turn, said in reversed(SAID.get(params["threadId"], []))], "nextCursor": None}
    if method == "thread/revert":
        turns = SAID.get(params["threadId"], [])
        turns[:] = itertools.takewhile(lambda turn: turn[0] != params.get("beforeTurnId"), turns)
        return {"thread": {"id": params["threadId"]}}
    if method in ("thread/backgroundTerminals/list", "mcpServerStatus/list"):
        return {"data": [], "nextCursor": None}
    if method == "skills/list":
        skill = {"description": "Count the notes.", "scope": "user", "pluginId": None}
        return {"data": [{"cwd": params["cwds"][0], "errors": [], "skills": [
            {**skill, "name": "count-notes", "path": "/skills/count-notes/SKILL.md", "enabled": True},
            {**skill, "name": "switched-off", "path": "/skills/switched-off/SKILL.md", "enabled": False}]}]}
    return {}


GOALS: dict = {}


def goal_call(method: str, thread: str, params: dict) -> tuple[dict, list[tuple[str, dict]]]:
    """What codex-cli 0.180.0 answers about a chat's goal, and what it says of it to everyone."""
    if method == "thread/goal/get":
        return {"result": {"goal": GOALS.get(thread)}}, []
    if method == "thread/goal/clear":
        gone = GOALS.pop(thread, None)
        return {"result": {"cleared": gone is not None}}, [("thread/goal/cleared", {"threadId": thread})] if gone else []
    if thread not in GOALS and not params.get("objective"):
        return {"error": {"code": -32600, "message": f"cannot update goal for thread {thread}: no goal exists"}}, []
    goal = GOALS.setdefault(thread, {"threadId": thread, "tokenBudget": None, "tokensUsed": 0, "timeUsedSeconds": 0, "createdAt": 1, "updatedAt": 1})
    goal.update({key: params[key] for key in ("objective", "status") if params.get(key)})
    return {"result": {"goal": dict(goal)}}, [("thread/goal/updated", {"threadId": thread, "turnId": None, "goal": dict(goal)})]


def goal_turn(thread: str, turn: str, words: str) -> list[tuple[str, dict]]:
    """One turn Codex begins by itself for the goal, up to its last word."""
    return [("turn/started", {"threadId": thread, "turn": {"id": turn}}),
            ("item/agentMessage/delta", {"threadId": thread, "turnId": turn, "itemId": "msg-" + turn, "delta": words})]


def goal_reached(thread: str) -> list[tuple[str, dict]]:
    """Two turns with nothing between them, and the goal is reached in the second."""
    one, two = "goal-" + uuid.uuid4().hex[:8], "goal-" + uuid.uuid4().hex[:8]
    over = lambda turn: ("turn/completed", {"threadId": thread, "turn": {"id": turn, "status": "completed"}})  # noqa: E731
    goal = {**GOALS[thread], "tokensUsed": 1020, "timeUsedSeconds": 64}
    GOALS[thread] = {**goal, "status": "complete"}
    said = [("thread/goal/updated", {"threadId": thread, "turnId": one, "goal": now}) for now in (goal, GOALS[thread])]
    return [*goal_turn(thread, one, "Round one."), said[0], over(one), *goal_turn(thread, two, "Round two."), said[1], over(two)]


def by_itself(method: str, thread: str, turn: str) -> list[tuple[str, dict]]:
    """What codex-cli 0.180.0 sends for a turn no message began: a chat it shortens, and a review of the changes."""
    about = {"threadId": thread, "turnId": turn}
    item = lambda kind, **more: ("item/completed", {**about, "item": {"type": kind, "id": f"{turn}-{kind}", **more}})  # noqa: E731
    found = "One small thing."
    begun = ("turn/started", {"threadId": thread, "turn": {"id": turn if method == "thread/compact/start" else turn + "-helper"}})
    return [*([begun, item("contextCompaction")] if method == "thread/compact/start" else
              [item("enteredReviewMode", review="current changes"), begun,
               ("item/started", {**about, "item": {"type": "userMessage", "id": "asked", "clientId": None, "content": []}}),
               item("exitedReviewMode", review=found), item("agentMessage", text=found)]),
            ("turn/completed", {"threadId": thread, "turn": {"id": turn, "status": "completed"}})]


def reasoning(text: str) -> list[tuple[str, dict]]:
    """What codex-cli 0.179.0 sends around its thinking, for a message that names a kind of it: a summary in two sections,
    the model's own words, both, or one finished item with no deltas."""
    def delta(kind, words, section=0):
        return f"item/reasoning/{kind}Delta", {"itemId": "rs_1", "delta": words,
                                               "summaryIndex" if kind == "summaryText" else "contentIndex": section}

    def item(when, summary=(), content=()):
        return f"item/{when}", {"item": {"type": "reasoning", "id": "rs_1", "summary": list(summary), "content": list(content)}}

    summary = [delta("summaryText", "**Read"), delta("summaryText", "ing**"),
               ("item/reasoning/summaryPartAdded", {"itemId": "rs_1", "summaryIndex": 1}), delta("summaryText", "One line.", 1)]
    whole = item("completed", ["**Reading**", "One line."], ["raw words"])
    return {"think-summary": [item("started"), *summary, whole],
            "think-raw": [item("started"), delta("text", "raw "), delta("text", "words"), item("completed", [], ["raw words"])],
            "think-both": [item("started"), *summary, delta("text", "raw words"), whole],
            "think-whole": [item("started"), whole],
            # words that come whole, never as deltas: a question it asks without stopping, and a plan
            "say-whole": [("item/completed", {"item": {"type": "agentMessage", "id": "msg-q", "text": "Which one: blue or green?", "delivery": "async"}})],
            # a question it goes on after, with its choices (0.180.0): in a turn that goes on, and in one that is over at once
            **dict.fromkeys(("wait-asks", "asks and ends"), [("item/completed", {"item": {
                "type": "agentMessage", "id": "msg-q", "text": "Which one?\n\n- blue\n- green\n\nHow many?", "delivery": "async",
                "questions": [{"title": "Which one?", "options": ["blue", "green"]}, {"title": "How many?"}]}})]),
            "plan-whole": [("item/completed", {"item": {"type": "plan", "id": "plan-1", "text": "1. Look\n2. Change"}})],
            }.get(text, [])


def main() -> None:
    if sys.argv[1:2] == ["--version"]:
        print("codex-cli 0.999.0")
        return
    unanswered: list = []
    waiting: dict = {}  # the one turn that goes on until words come into it: its ids, and its first word
    for line in sys.stdin:
        try:
            message = json.loads(line)
        except ValueError:
            continue
        log(message)
        if message.get("id") == "approval" and "method" not in message and waiting:
            tell = {"threadId": waiting["thread"], "turn": {"id": waiting["turn"], "status": "completed"}}
            waiting = {}
            send({"method": "turn/completed", "params": tell})
        if "id" not in message or "method" not in message:
            continue  # a notification (initialized) or an answer to a request of ours
        method, params = message["method"], message.get("params") or {}
        if method == "thread/list" and params.get("cursor") and os.environ.get("FAKE_CODEX_ONE_BATCH"):
            continue  # a slow machine: the first batch of a reading has come, and the next is still on its way
        if method == "thread/list" and not params.get("useStateDbOnly") and os.environ.get("FAKE_CODEX_LONG_WALK"):
            continue
        if method == "thread/list" and params.get("useStateDbOnly") and os.environ.get("FAKE_CODEX_NO_TABLE"):
            send({"id": message["id"], "error": {"code": -32603, "message": "failed to list threads from state database"}})
            continue
        for late in [held for held in unanswered if not silent(held["method"])]:
            unanswered.remove(late)
            send({"id": late["id"], "result": answer(late["method"], late.get("params") or {})})
        if silent(method):
            unanswered.append(message)
            continue
        if method == "thread/resume" and params.get("threadId") in os.environ.get("FAKE_CODEX_HELD", "").split(","):
            send({"id": message["id"], "error": {"code": -32603, "message": f"thread {params['threadId']} already has an active writer"}})
            continue
        if method in ("thread/resume", "thread/archive", "thread/unarchive", "thread/name/set", "thread/settings/update",
                      "turn/start") and params.get("threadId") in os.environ.get("FAKE_CODEX_EMPTY", "").split(","):
            send({"id": message["id"], "error": {"code": -32600, "message": f"no rollout found for thread id {params['threadId']}"}})
            continue
        if params.get("threadId") and params["threadId"] not in OPEN and method not in CLOSED_WILL_DO:
            send({"id": message["id"], "error": {"code": -32600, "message": f"thread not found: {params['threadId']}"}})
            continue
        if method == "thread/revert" and "beforeTurnId" not in params:  # codex-cli 0.180.0's own words
            send({"id": message["id"], "error": {"code": -32600, "message": "Invalid request: missing field `beforeTurnId`"}})
            continue
        if method == "turn/steer" and waiting.get("word") == "wait-refused":
            send({"id": message["id"], "error": {"code": -32600, "message": "no active turn to steer"}})
            continue
        if method.startswith("thread/goal/"):
            thread, (reply, told) = params["threadId"], goal_call(method, params["threadId"], params)
            for kind, more in told:
                send({"method": kind, "params": more})
            send({"id": message["id"], **reply})
            if method == "thread/goal/set" and GOALS.get(thread, {}).get("status") == "active" and not waiting:
                if GOALS[thread]["objective"].startswith("wait"):
                    waiting = {"thread": thread, "turn": "goal-" + uuid.uuid4().hex[:8], "word": "wait"}
                    told = goal_turn(thread, waiting["turn"], "Working.")
                else:
                    told = goal_reached(thread)
                for kind, more in told:
                    send({"method": kind, "params": more})
                    time.sleep(0.05)
            continue
        result = answer(method, params)
        send({"id": message["id"], "result": result})
        if method == "thread/unsubscribe":
            send({"method": "thread/closed", "params": {"threadId": params["threadId"]}})
        if method in ("thread/compact/start", "review/start"):
            for kind, more in by_itself(method, params["threadId"], (result.get("turn") or {}).get("id") or "turn-compact"):
                send({"method": kind, "params": more})
        if method == "project/create":
            send({"method": "project/changed", "params": {"projectId": result["project"]["id"], "changeType": "created"}})

        def tell(kind, **more):
            send({"method": kind, "params": {"threadId": waiting["thread"], "turnId": waiting["turn"], **more}})

        def said(part, client=None):
            tell("item/started", item={"type": "userMessage", "id": "user-" + uuid.uuid4().hex[:6], "clientId": client, "content": part})

        if method == "turn/start" and params["input"][0]["text"].startswith("wait"):
            waiting = {"thread": params["threadId"], "turn": result["turn"]["id"], "word": params["input"][0]["text"]}
            said(params["input"])
            tell("item/agentMessage/delta", itemId="msg-1", delta="Working.")
            if waiting["word"] == "wait-approval":
                send({"id": "approval", "method": "item/commandExecution/requestApproval", "params": {
                    "threadId": waiting["thread"], "turnId": waiting["turn"], "itemId": "command-1", "command": "ls", "cwd": "/tmp"}})
            for kind, more in reasoning(waiting["word"]):
                tell(kind, **more)
            if waiting["word"] == "wait-crash":  # its whole process goes, in the middle of the answer
                time.sleep(1)
                os._exit(1)
        elif method in ("turn/steer", "turn/interrupt") and waiting:
            if method == "turn/steer":
                said(params["input"], None if waiting["word"] == "wait-older" else params.get("clientUserMessageId"))
                tell("item/agentMessage/delta", itemId="msg-2", delta="Seen.")
            tell("turn/completed", turn={"id": waiting["turn"], "status": "completed" if method == "turn/steer" else "interrupted"})
            waiting = {}
        elif method == "turn/start":
            thread, turn = params["threadId"], result["turn"]["id"]
            text = " ".join(part.get("text", "") for part in params.get("input") or [] if part.get("type") == "text")
            if text == "warn me":  # what codex-cli 0.180.0 sends when its service answers with another model
                send({"method": "model/rerouted", "params": {"threadId": thread, "turnId": turn, "fromModel": "one", "toModel": "two",
                                                             "reason": "highRiskCyberActivity"}})
                send({"method": "warning", "params": {"threadId": thread, "message": "This was routed to two."}})
                send({"method": "guardianWarning", "params": {"threadId": thread, "message": "Automatic approval review approved (risk: low)"}})
            for method, more in reasoning(text):
                send({"method": method, "params": {"threadId": thread, "turnId": turn, **more}})
            if os.environ.get("FAKE_CODEX_NETWORK"):  # no network until this file is there: what Codex 0.179.0 says then
                for _ in range(2):
                    send({"method": "error", "params": {"threadId": thread, "turnId": turn, "willRetry": True, "error": {
                        "message": "Reconnecting... waiting for network", "additionalDetails": "Connection failed: error sending request",
                        "codexErrorInfo": {"responseStreamDisconnected": {"httpStatusCode": None}}}}})
                while not os.path.exists(os.environ["FAKE_CODEX_NETWORK"]):
                    time.sleep(0.05)
            for word in ["ok:", *text.split()]:
                send({"method": "item/agentMessage/delta",
                      "params": {"threadId": thread, "turnId": turn, "itemId": "msg-" + turn, "delta": word + " "}})
            if text == "say-deltas":  # and the same words again, whole, once they are all there
                send({"method": "item/completed", "params": {"threadId": thread, "turnId": turn, "item": {
                    "type": "agentMessage", "id": "msg-" + turn, "text": "ok: say-deltas"}}})
            ended = {"ends early": "interrupted", "fails": "failed"}.get(text, "completed")
            if ended != "completed":  # time to queue something behind it
                time.sleep(1)
            send({"method": "turn/completed", "params": {"threadId": thread, "turn": {
                "id": turn, "status": ended, **({"error": {"message": "No more."}} if ended == "failed" else {})}}})


if __name__ == "__main__":
    main()
