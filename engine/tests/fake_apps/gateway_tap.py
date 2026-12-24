"""Between Fire and Hermes' real gateway: hands out Hermes' own answer to ``gateway attach`` with the address of a pipe of
its own, writes down what goes through that pipe, and cuts it when a test says so.

    gateway_tap.py attach <raw.jsonl> -- <the real hermes> <its arguments>     (Fire starts this instead of Hermes)

One pipe is one connection, as Hermes' tickets are; it ends with it. A file ``<raw.jsonl>.cut`` cuts every pipe there is.

``make`` (real_acp_apps.py calls it) turns what was written into recordings/hermes-gateway.json, which made_up_gateway.py
plays: each turn once, as Hermes sent it and as it kept it, without what is of the machine it ran on.
"""
import asyncio
import json
import re
import subprocess
import sys
import time
from pathlib import Path


def attach(raw, command):
    done = subprocess.run(command, stdout=subprocess.PIPE)
    lines = done.stdout.decode().strip().splitlines()
    answer = json.loads(lines[-1]) if lines else {}
    if answer.get("url"):
        pipe = subprocess.Popen([sys.executable, __file__, "pipe", raw, json.dumps([answer["url"], answer["protocols"]])],
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, start_new_session=True)
        port = int(pipe.stdout.readline())
        scheme, _, rest = answer["url"].partition("://")
        answer["url"] = f"{scheme}://127.0.0.1:{port}/{rest.partition('/')[2]}"
        with open(raw, "a", encoding="utf-8") as log:
            log.write(json.dumps({"at": round(time.time(), 3), "from": "attach", "message": answer}) + "\n")
    print(json.dumps(answer))
    sys.exit(done.returncode)


async def pipe(raw, url, protocols):
    import websockets

    cut, done = Path(raw + ".cut"), asyncio.Event()

    async def serve(fire):
        async with websockets.connect(url, subprotocols=protocols, max_size=64 << 20, ping_interval=None, proxy=None) as hermes:
            async def carry(source, target, who):
                async for frame in source:
                    with open(raw, "a", encoding="utf-8") as log:
                        for line in frame.splitlines():
                            log.write(json.dumps({"at": round(time.time(), 3), "from": who, "message": json.loads(line)}) + "\n")
                    await target.send(frame)

            async def watch():
                while not cut.exists():
                    await asyncio.sleep(0.02)
            ways = [asyncio.create_task(way) for way in (carry(fire, hermes, "fire"), carry(hermes, fire, "app"), watch())]
            await asyncio.wait(ways, return_when=asyncio.FIRST_COMPLETED)
            for way in ways:
                way.cancel()
            fire.transport.abort()
        done.set()
    async with websockets.serve(serve, "127.0.0.1", 0, subprotocols=protocols, max_size=64 << 20, ping_interval=None) as server:
        print(server.sockets[0].getsockname()[1], flush=True)
        for _ in range(100):  # nobody came: the ticket is as dead as this
            await asyncio.sleep(0.1)
            if server.connections:
                break
        else:
            return
        await done.wait()


# ── the recording ──

PIECE_S = 0.3  # a message's words are joined to pieces this far apart
#: What is kept of each event. A turn's start, its end and the queue the made-up gateway says itself.
KEPT = {
    "reasoning.delta": ("text",), "message.delta": ("text", "turn_id", "segment", "offset"),
    "message.interim": ("text", "already_streamed", "turn_id", "segment"),
    "tool.start": ("tool_id", "name", "context", "args"), "tool.complete": ("tool_id", "name", "args", "is_error", "result", "inline_diff"),
    "approval.request": ("kind", "prompt_id", "command", "description", "choices", "edit", "timeout_s"),
    "clarify.request": ("kind", "prompt_id", "question", "choices", "multi_select", "timeout_s"),
    "session.usage": ("context_tokens", "context_length"),
    **dict.fromkeys(("subagent.spawn_requested", "subagent.start", "subagent.complete"), (
        "goal", "subagent_id", "child_session_id", "delegation_id", "depth", "model", "status", "summary", "task_count", "task_index"))}
ROW = ("role", "content", "tool_calls", "tool_call_id", "tool_name", "reasoning", "display_kind", "display_metadata")
INFO = ("tools", "enabled_toolsets", "model", "provider", "version")


def picked(source, keys):
    return {key: source[key] for key in keys if source.get(key) is not None}


def make(raws, version):
    script = {"about": f"hermes {version}, real runs against a made-up model over its gateway (engine/tests/fake_apps/gateway_tap.py)", "version": version, "turns": {}}
    for raw in raws:
        rows = [json.loads(line) for line in open(raw, encoding="utf-8")]
        asked = {}
        folders = {}
        for row in rows:
            message = row["message"]
            if row["from"] == "attach":
                asked = {}
                folders[message["endpoint"]["profile_id"].removesuffix("/hermes").removeprefix("/private")] = "{home}"
            elif row["from"] == "fire":
                asked[message["id"]] = message
                if message["method"] == "session.create":
                    folders[message["params"]["cwd"].removeprefix("/private")] = "{cwd}"
            elif "result" in message and message.get("id") in asked:
                method, answer = asked[message["id"]]["method"], message["result"]
                if method == "client.capabilities":
                    script.setdefault("capabilities", answer)
                elif method == "runtime.describe":
                    script.setdefault("describe", picked(answer, ("capabilities", "session_create")))
                elif method == "session.create":
                    script.setdefault("info", picked(answer["info"], INFO))
                elif method == "model.options":
                    script.setdefault("models", {"providers": [picked(one, ("slug", "name", "models")) for one in answer["providers"]]})
                elif method == "config.get":
                    script.setdefault("tier", answer)
        for word, turn in turns(rows).items():
            turn = replaced(turn, sorted(folders.items(), key=lambda pair: -len(pair[0])))
            have = script["turns"].setdefault(word, turn)
            for key, value in turn.items():  # its end after words added on the way, or what Hermes kept of it, from another run
                have[key] = have.get(key) or value
    for word, turn in script["turns"].items():
        for part in filter(None, (turn, turn.get("steered"))):
            part["rows"] = part.get("rows") or [{"role": "assistant", "content": part["steps"][-1]["end"].get("text") or ""}]
    text = json.dumps(script, ensure_ascii=False, indent=1) + "\n"
    if left := re.findall(r"(?<![\w.}])/(?:Users|home|private|tmp|var/folders)/[^\s\"\\]*", text):
        raise SystemExit(f"hermes-gateway: still names folders of this machine: {sorted(set(left))[:12]}")
    return text


def replaced(value, folders):
    text = json.dumps(value)
    for folder, word in folders:
        text = text.replace(f"/private{folder}", word).replace(folder, word)
    return json.loads(text)


def turns(rows):
    """first word -> {"steps", "rows"} of each turn that ran to its end, and for one that took words on the way "steered"."""
    found, texts, kept, open_turns, seen = {}, {}, {}, {}, set()
    for row in rows:
        message = row["message"]
        if row["from"] == "attach":
            open_turns = {}  # what a lost connection missed is not in here
        elif row["from"] == "fire":
            turn = next((turn for turn in open_turns.values() if turn["session"] == message["params"].get("session_id")), None)
            if turn and message["method"] == "session.interrupt":
                turn["steps"].append({"wait": message["method"]})
            elif turn and message["method"] == "session.steer":
                turn["steer"] = message["params"]["text"]
        elif message.get("method") == "event":
            event = message["params"]
            kind, payload, number = event["type"], event.get("payload") or {}, event.get("admission_id")
            if "seq" in event and (once := (event["replay_epoch"], event["seq"])) in seen:
                continue  # the other connection had it too
            elif "seq" in event:
                seen.add(once)
            for waiting in payload.get("pending") or []:
                texts[waiting["admission_id"]] = waiting["text"]
            if kind == "message.start":
                open_turns[number] = {"session": event["session_id"], "steps": [], "at": row["at"], "steer": None, "name": payload["turn_id"], "split": None}
            elif (turn := open_turns.get(number)) is None:
                continue
            elif kind == "message.complete":
                del open_turns[number]
                turn["steps"].append({"end": picked(payload, ("text", "outcome", "status", "error", "usage"))})
                if turn["steps"][-1]["end"].get("usage"):
                    turn["steps"][-1]["end"]["usage"] = picked(payload["usage"], ("context_used", "context_max"))
                turn["number"] = number
                word = texts[number].split(" ")[0]
                if word in ("Hello", "Run", "Count") or word.startswith("WAVE2_"):  # any other words get Hello's answer
                    found.setdefault(word, []).append(turn)
            elif kind in KEPT:
                step = {"event": kind, "payload": picked(payload, KEPT[kind])}
                last = turn["steps"][-1] if turn["steps"] else {}
                if kind == "message.interim" and turn["steer"] and not payload.get("text"):
                    turn["split"] = len(turn["steps"])
                if (kind == "message.delta" and last.get("event") == kind and last["payload"].get("segment") == payload.get("segment")
                        and row["at"] - turn["at"] < PIECE_S):
                    last["payload"]["text"] += payload["text"]
                    continue
                if kind == "message.delta" and last.get("event") == kind:
                    turn["steps"].append({"pause": PIECE_S})
                turn["at"] = row["at"]
                turn["steps"].append(step)
        else:
            stored = (message.get("result") or {}).get("messages") or []
            for at, one in enumerate(stored):
                if one.get("role") == "user" and one.get("message_id"):
                    rest = stored[at + 1:]
                    end = next((n for n, later in enumerate(rest) if later.get("role") == "user" and (later.get("message_id") or later.get("display_kind"))), len(rest))
                    kept.setdefault(one["message_id"], rest[:end])
    out = {}
    for word, ones in found.items():
        for turn in ones:
            stored = [picked(one, ROW) for one in kept.get(turn["number"], [])]
            for one in stored:
                one["display_metadata"] = picked(one.pop("display_metadata", None) or {}, ("display_text",))
                if not one["display_metadata"]:
                    del one["display_metadata"]
            if turn["split"] is not None:
                part = {"steps": turn["steps"][turn["split"]:], "rows": named(stored, {turn["steer"]: "{steer}"})}
                part = {"steered": named(part, names(turn))}
            else:
                part = named({"steps": turn["steps"], "rows": stored}, names(turn))
            have = out.setdefault(word, part)
            for key, value in part.items():
                have[key] = have.get(key) or value
    return out


def names(turn):
    """Every id Hermes gave in a turn, as one that is new each time the turn is played."""
    found = {turn["name"]: "{turn}"}
    for step in turn["steps"]:
        for key in ("tool_id", "prompt_id", "subagent_id", "child_session_id", "delegation_id"):
            if value := (step.get("payload") or {}).get(key):
                found.setdefault(value, f"{{turn}}-{key.partition('_')[0]}-{len(found)}")
                if value.startswith("call_"):
                    found.setdefault(value.replace("call_", "fc_", 1), found[value])
    return found


def named(value, names):
    text = json.dumps(value)
    for name, word in names.items():
        text = text.replace(name, word)
    return json.loads(text)


if __name__ == "__main__":
    if sys.argv[1] == "attach":
        attach(sys.argv[2], sys.argv[sys.argv.index("--") + 1:])
    else:
        asyncio.run(pipe(sys.argv[2], *json.loads(sys.argv[3])))
