"""A vendor stdio server with an existing desktop chat and independent new sessions."""
import json
import os
import sys
import time


def send(**message):
    print(json.dumps({"jsonrpc": "2.0", **message}), flush=True)


def update(session, kind, **patch):
    send(method="session/update", params={"sessionId": session, "update": {"sessionUpdate": kind, **patch}})


if sys.argv[1:] == ["status"]:
    print("Not logged in" if os.getenv("FAKE_ACP_SIGNED_OUT") else "Logged in")
    sys.exit()
# FAKE_ACP_PROFILES: an app with several agents of its own, as Hermes' profiles ([{id, model, active}]): it prints
# `hermes profile list`'s table, and `-p <id> acp` starts that profile's ACP process.
PROFILES = json.loads(os.getenv("FAKE_ACP_PROFILES") or "null")
PROFILE = ""
if PROFILES is not None and sys.argv[1:] == ["profile", "list"]:
    if os.getenv("FAKE_ACP_PROFILES_FILE"):  # a test changes the list while the bridge runs
        PROFILES = json.loads(open(os.environ["FAKE_ACP_PROFILES_FILE"]).read())
    print("\n Profile          Model                        Gateway      Alias        Distribution")
    print(" " + "\u2500" * 15 + "    " + "\u2500" * 27)
    for p in PROFILES:
        print(f" {'\u25c6' if p.get('active') else ' '}{p['id']:<16}{p.get('model') or '\u2014':<29}running      \u2014            \u2014")
    sys.exit()
if PROFILES is not None and sys.argv[1:2] == ["-p"] and sys.argv[3:] == ["acp"]:
    PROFILE = sys.argv[2]
    if os.getenv("FAKE_ACP_STARTS"):
        open(os.environ["FAKE_ACP_STARTS"], "a").write(PROFILE + "\n")
else:
    # The launch arguments the agent's row in the table promises (tests set FAKE_ACP_ARGV for other shapes).
    assert sys.argv[1:] == json.loads(os.getenv("FAKE_ACP_ARGV", '["acp"]')), sys.argv
if os.getenv("FAKE_ACP_HERMES_MISSING"):
    sys.exit("The ACP server can't start: its protocol packages are missing from this install.")
if os.getenv("FAKE_ACP_CWDS"):  # where this process started (a test asks that none starts in the home folder)
    open(os.environ["FAKE_ACP_CWDS"], "a").write(f"process {os.path.realpath(os.getcwd())}\n")
count = 0
MODELS = [("m-default", "Default model"), ("m-fast", "Fast model"), ("m-deep", "Deep model")]
chosen = {}  # session -> model: a session only, like a real agent's
modes = {}  # session -> mode, likewise


def model_block(session):
    """What a session/new or session/load answer says about models (FAKE_ACP_NO_MODELS: nothing; _LEGACY_MODELS: the older block)."""
    current = chosen.get(session, "m-default")
    if os.getenv("FAKE_ACP_NO_MODELS"):
        return {}
    if os.getenv("FAKE_ACP_LEGACY_MODELS"):
        return {"models": {"currentModelId": current, "availableModels": [{"modelId": m, "name": n} for m, n in MODELS]}}
    return {"configOptions": [{"id": "model", "name": "Model", "category": "model", "type": "select", "currentValue": current,
                               "options": [{"value": m, "name": n} for m, n in MODELS]},
                              {"id": "mode", "name": "Mode", "category": "mode", "type": "select",
                               "currentValue": modes.get(session, "build"),
                               "options": [{"value": "build", "name": "Build"}, {"value": "plan", "name": "Plan"}]}]}


later = []  # what came while a question waited for its answer: a real app answers that too


def messages():
    while line := later.pop(0) if later else sys.stdin.readline():
        yield json.loads(line)


OPEN = set()  # FAKE_ACP_CLOSE: the threads open here
for msg in messages():
    if "method" not in msg or "id" not in msg:
        continue
    method, args = msg["method"], msg["params"]
    result = {}
    if method == "initialize":
        result = {"protocolVersion": 1, "agentCapabilities": {"loadSession": True, "sessionCapabilities": {"list": {}}}}
        if os.getenv("FAKE_ACP_IMAGES"):
            result["agentCapabilities"]["promptCapabilities"] = {"image": True}
        if os.getenv("FAKE_ACP_CLOSE"):
            result["agentCapabilities"]["sessionCapabilities"]["close"] = {}
        if os.getenv("FAKE_ACP_HERMES_SETUP"):
            result["authMethods"] = [{"id": "hermes-setup", "type": "terminal", "args": ["--setup"]}]
    elif method == "session/list" and os.getenv("FAKE_ACP_STORE"):  # the app's own store, which a test changes
        result = {"sessions": json.loads(open(os.environ["FAKE_ACP_STORE"]).read())["sessions"]}
    elif method == "session/load" and args["sessionId"] in OPEN:  # Copilot: an open thread has to be closed first
        send(id=msg["id"], error={"code": -32602, "message": f"Session {args['sessionId']} is already loaded"})
        continue
    elif method == "session/load" and os.getenv("FAKE_ACP_STORE"):
        if os.getenv("FAKE_ACP_CLOSE"):
            OPEN.add(args["sessionId"])
        store = json.loads(open(os.environ["FAKE_ACP_STORE"]).read())
        if os.getenv("FAKE_ACP_TOUCHES"):  # Goose: a chat that is only opened is "updated" in its list
            for row in store["sessions"]:
                row["updatedAt"] += "1" if row["sessionId"] == args["sessionId"] else ""
            open(os.environ["FAKE_ACP_STORE"], "w").write(json.dumps(store))
        result = model_block(args["sessionId"])
        for question, answer in store["history"].get(args["sessionId"], []):
            update(args["sessionId"], "user_message_chunk", content={"type": "text", "text": question})
            update(args["sessionId"], "agent_message_chunk", content={"type": "text", "text": answer})
    elif method == "session/list":
        result = {"sessions": ([] if PROFILE == os.getenv("FAKE_ACP_NO_THREADS") else
                               [{"sessionId": f"{PROFILE}-thread", "title": f"{PROFILE} thread", "cwd": "/tmp"}])
                  if PROFILE else json.loads(os.getenv("FAKE_ACP_LISTED") or "null")
                  or [{"sessionId": "from-desktop", "title": "Desktop chat", "cwd": "/tmp"}]}
    elif method == "session/load":
        if os.getenv("FAKE_ACP_LOAD_ERROR"):  # as Hermes answers for a session whose folder is gone
            send(id=msg["id"], error={"code": -32603, "message": "Internal error"})
            continue
        assert args["sessionId"] in ("from-desktop", "new-1", f"{PROFILE}-thread")
        result = model_block(args["sessionId"])
        update(args["sessionId"], "user_message_chunk", content={"type": "text", "text": "Earlier question"})
        update(args["sessionId"], "agent_message_chunk", content={"type": "text", "text": "Earlier answer"})
    elif method == "session/new":
        if os.getenv("FAKE_ACP_SIGNED_OUT") == "auth":
            send(id=msg["id"], error={"code": -32000, "message": "Authentication required"})
            continue
        if os.getenv("FAKE_ACP_SIGNED_OUT") == "403":
            send(id=msg["id"], error={"code": -32603, "message": '403 "unauthorized: not authorized to use this Copilot feature"'})
            continue
        count += 1
        if os.getenv("FAKE_ACP_CWDS"):
            open(os.environ["FAKE_ACP_CWDS"], "a").write(f"session {os.path.realpath(args['cwd'])}\n")
        result = {"sessionId": f"new-{count}", **model_block(f"new-{count}")}
        if os.getenv("FAKE_ACP_LOG"):
            open(os.environ["FAKE_ACP_LOG"], "a").write("new\n")
    elif method == "session/close":
        OPEN.discard(args["sessionId"])
        if os.getenv("FAKE_ACP_LOG"):
            open(os.environ["FAKE_ACP_LOG"], "a").write("close\n")
    elif method == "session/set_config_option":
        if args["configId"] == "mode":
            assert args["value"] in ("build", "plan"), args
            modes[args["sessionId"]] = args["value"]
        else:
            assert args["configId"] == "model" and args["value"] in dict(MODELS), args
            chosen[args["sessionId"]] = args["value"]
        result = model_block(args["sessionId"])
    elif method == "session/set_model":
        assert args["modelId"] in dict(MODELS), args
        chosen[args["sessionId"]] = args["modelId"]
    elif method == "session/prompt" and os.getenv("FAKE_ACP_PROMPTS"):  # what each prompt carried, block by block
        open(os.environ["FAKE_ACP_PROMPTS"], "a").write(json.dumps(
            [{k: (v if k != "data" else len(v)) for k, v in b.items()} for b in args["prompt"]]) + "\n")
        update(args["sessionId"], "agent_message_chunk", content={"type": "text", "text": f"blocks:{len(args['prompt'])}"})
        result = {"stopReason": "end_turn"}
    elif method == "session/prompt" and args["prompt"][0].get("text") == "which profile":
        update(args["sessionId"], "agent_message_chunk", content={"type": "text", "text": "profile:" + PROFILE})
        result = {"stopReason": "end_turn"}
    elif method == "session/prompt":
        if args["prompt"][0].get("text") == "ask permission":
            send(id="permission-1", method="session/request_permission", params={
                "sessionId": args["sessionId"], "toolCall": {"toolCallId": "tool", "title": "Read a file"},
                "options": [{"optionId": "yes", "name": "Allow once", "kind": "allow_once"},
                            {"optionId": "no", "name": "Deny", "kind": "reject_once"}],
            })
            while (answer := json.loads(line := sys.stdin.readline())).get("id") != "permission-1":
                later.append(line)
            assert answer["result"]["outcome"] == {"outcome": "selected", "optionId": "no"}
        if args["prompt"][0].get("text") == "which model":
            update(args["sessionId"], "agent_message_chunk", content={"type": "text", "text": "model:" + chosen.get(args["sessionId"], "m-default")})
            send(id=msg["id"], result={"stopReason": "end_turn"})
            continue
        if args["prompt"][0].get("text") == "which mode":
            update(args["sessionId"], "agent_message_chunk", content={"type": "text", "text": "mode:" + modes.get(args["sessionId"], "build")})
            send(id=msg["id"], result={"stopReason": "end_turn"})
            continue
        if os.getenv("FAKE_ACP_NETWORK"):  # no network until this file is there: what the app says meanwhile
            for patch in json.loads(os.environ["FAKE_ACP_RETRIES"]):
                update(args["sessionId"], patch.pop("sessionUpdate"), **patch)
            while not os.path.exists(os.environ["FAKE_ACP_NETWORK"]):
                time.sleep(0.05)
        if args["prompt"][0].get("text") == "take your time":  # nothing at all before the first word
            time.sleep(4)
        if args["prompt"][0].get("text") == "think first":  # reasoning before the reply, as Hermes sends it
            update(args["sessionId"], "agent_thought_chunk", content={"type": "text", "text": "Let me see. "})
            update(args["sessionId"], "agent_thought_chunk", content={"type": "text", "text": "Done."})
        update(args["sessionId"], "agent_message_chunk", content={"type": "text", "text": "Reply to "})
        update(args["sessionId"], "agent_message_chunk", content=args["prompt"][0])
        result = {"stopReason": "end_turn"}
    else:
        send(id=msg["id"], error={"code": -32601, "message": "Method not found"})
        continue
    send(id=msg["id"], result=result)
