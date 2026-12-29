"""A fake Codex app-server (``codex app-server --listen stdio://``) for the shipped Codex bridge's tests: no account,
no tokens. JSON-RPC over stdio, one message per line: the requests the bridge makes at start (initialize, model/list,
config/read, thread/start, thread/resume, project/list, thread/list) and one turn (turn/start, streamed as deltas). Every request is
written to ``$FAKE_LOG`` (one JSON line each) so a test can read what the bridge asked for. A message that starts with
``wait`` keeps its turn going until words are steered into it or it is stopped, with the items codex-cli 0.179.0 sends:
``wait-older`` as a Codex that doesn't name the steered message, ``wait-refused`` as one that refuses the words.
``$FAKE_CODEX_SILENT`` names a file of methods, one per line, that are not answered while they stand in it
(they are at the first message after that). ``$FAKE_CODEX_ONE_BATCH``: only the first batch of a list is answered.
``$FAKE_CODEX_LONG_WALK``: a list read from Codex's files is never answered, only one from its table.
``$FAKE_CODEX_NO_TABLE``: its table can't be read."""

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
        return {"thread": {"id": thread, "preview": previews.get(thread, ""), "turns": []},
                "approvalPolicy": params.get("approvalPolicy") or "on-request", "sandbox": sandbox}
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
    if method == "turn/start":
        return {"turn": {"id": "turn-" + uuid.uuid4().hex[:8]}}
    return {}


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
            "say-whole": [("item/completed", {"item": {"type": "agentMessage", "id": "msg-q", "text": "Which one: blue or green?",
                                                            "delivery": "async", "questions": [{"title": "Which one", "options": ["blue", "green"]}]}})],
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
        if method == "turn/steer" and waiting.get("word") == "wait-refused":
            send({"id": message["id"], "error": {"code": -32600, "message": "no active turn to steer"}})
            continue
        result = answer(method, params)
        send({"id": message["id"], "result": result})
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
