"""The fixture home (Fire contract), driven through the engine's contract client, in both modes.

What the check will demand of every bridge, shown here on the home it is proven on: streaming, the echo
exactly once, the queue, steer, stop, approvals with the home's own choices, a question, settings, files,
attachments, start, older history; in full mode the extension, every answer valid against the contract's schema.
"""

from __future__ import annotations

import base64

import pytest

from contract_support import (
    CHECK_CHAT, CHECK_SESSION, HISTORY_CHAT, client_for, completed_turns, message, run, served, spec_schemas,
    turn_started,
)
from fire_engine.homes.client import HomeRpcError
from saint_elmo_kit.fixture_home import file_uri


def last_text(turn: dict) -> str:
    return "".join(p.get("content", "") for p in turn["responseParts"] if p.get("kind") == "markdown")


def active(client) -> dict | None:
    return client.states[CHECK_CHAT].get("activeTurn")


def tool_call(client) -> dict | None:
    turn = active(client) or {}
    return next((p["toolCall"] for p in turn.get("responseParts", []) if p.get("kind") == "toolCall"), None)


@pytest.mark.parametrize("mode", ["full", "ahp"])
def test_a_turn_streams_and_its_echo_comes_back_once(mode):
    async def scenario():
        async with served(mode) as (_host, home, url, token):
            client = await client_for(url, token)
            await client.subscribe(CHECK_CHAT)
            seq = await client.dispatch(CHECK_CHAT, turn_started("t1", "hello there"))
            await client.wait_for(lambda c: completed_turns(c))
            deltas = [e for e in client.envelopes if e["action"]["type"] == "chat/delta"]
            echo = client.echo_of(seq)
            await client.close()
            return completed_turns(client)[0], echo, len(deltas), home.prompts

    turn, echo, deltas, prompts = run(scenario())
    assert len(echo) == 1 and echo[0]["action"]["type"] == "chat/turnStarted" and "rejectionReason" not in echo[0]
    assert turn["state"] == "complete" and last_text(turn).startswith("ok: hello there")
    assert deltas >= 5 and prompts == ["hello there"]


def test_deltas_come_at_least_every_250_ms():
    async def scenario():
        async with served(delta_ms=40) as (_host, _home, url, token):
            client = await client_for(url, token)
            await client.subscribe(CHECK_CHAT)
            stamps = []
            client.listeners.append(lambda m: stamps.append(__import__("time").monotonic())
                                    if (m.get("params") or {}).get("action", {}).get("type") == "chat/delta" else None)
            await client.dispatch(CHECK_CHAT, turn_started("t1", "hello"))
            await client.wait_for(lambda c: completed_turns(c))
            await client.close()
            return [b - a for a, b in zip(stamps, stamps[1:])]

    gaps = run(scenario())
    assert gaps and max(gaps) < 0.25


def test_words_sent_during_a_turn_queue_and_become_the_next_turn_and_a_removed_one_never_arrives():
    async def scenario():
        async with served() as (_host, home, url, token):
            client = await client_for(url, token)
            await client.subscribe(CHECK_CHAT)
            await client.dispatch(CHECK_CHAT, turn_started("t1", "first"))
            await client.wait_for(lambda c: active(c))
            for mid, text in (("m1", "second"), ("m2", "never")):
                await client.dispatch(CHECK_CHAT, {"type": "chat/pendingMessageSet", "kind": "queued", "id": mid,
                                                   "message": message(text)})
            await client.wait_for(lambda c: len(c.states[CHECK_CHAT].get("queuedMessages") or []) == 2)
            queue_meta = (client.states[CHECK_CHAT].get("_meta") or {}).get("saint-elmo/queue")
            await client.dispatch(CHECK_CHAT, {"type": "chat/pendingMessageRemoved", "kind": "queued", "id": "m2"})
            await client.wait_for(lambda c: len(completed_turns(c)) == 2, timeout_s=15)
            started = [e["action"] for e in client.envelopes if e["action"]["type"] == "chat/turnStarted"]
            await client.close()
            return started, home.prompts, queue_meta, client.states[CHECK_CHAT].get("queuedMessages")

    started, prompts, queue_meta, left = run(scenario())
    assert started[1]["queuedMessageId"] == "m1" and started[1]["message"]["text"] == "second"
    assert prompts == ["first", "second"] and left is None
    assert queue_meta["nextQueuedMessageId"] == "m1" and set(queue_meta["cards"]) == {"m1", "m2"}


def test_steering_words_reach_the_running_turn_without_stopping_it():
    async def scenario():
        async with served(delta_ms=60) as (_host, home, url, token):
            client = await client_for(url, token)
            await client.subscribe(CHECK_CHAT)
            await client.dispatch(CHECK_CHAT, turn_started("t1", "write something long"))
            await client.wait_for(lambda c: any(e["action"]["type"] == "chat/delta" for e in c.envelopes))
            await client.dispatch(CHECK_CHAT, {"type": "chat/pendingMessageSet", "kind": "steering", "id": "s1",
                                               "message": message("and mention bees")})
            await client.wait_for(lambda c: completed_turns(c))
            await client.close()
            return completed_turns(client), home.prompts

    turns, prompts = run(scenario())
    assert len(turns) == 1 and turns[0]["state"] == "complete"
    assert "(steered: and mention bees)" in last_text(turns[0]) and prompts == ["write something long", "and mention bees"]


def test_stop_ends_the_turn_as_cancelled_and_pauses_a_waiting_queue_until_resume():
    async def scenario():
        async with served(delta_ms=80) as (_host, _home, url, token):
            client = await client_for(url, token)
            await client.subscribe(CHECK_CHAT)
            await client.dispatch(CHECK_CHAT, turn_started("t1", "a long answer please"))
            await client.wait_for(lambda c: active(c))
            await client.dispatch(CHECK_CHAT, {"type": "chat/pendingMessageSet", "kind": "queued", "id": "m1",
                                               "message": message("after the stop")})
            await client.dispatch(CHECK_CHAT, {"type": "chat/turnCancelled", "turnId": "t1", "duration": 100})
            await client.wait_for(lambda c: completed_turns(c))
            paused = client.states[CHECK_CHAT]["_meta"]["saint-elmo/queue"]
            resumed = await client.request("x-saint-elmo/queueResume", {"channel": CHECK_CHAT})
            await client.wait_for(lambda c: len(completed_turns(c)) == 2, timeout_s=15)
            await client.close()
            return completed_turns(client), paused, resumed

    turns, paused, resumed = run(scenario())
    assert turns[0]["state"] == "cancelled" and turns[1]["message"]["text"] == "after the stop"
    assert paused["queuePause"] == {"reason": "cancelled"} and paused["cards"]["m1"]["paused"] is True
    assert resumed == {"ok": True, "resumed": True}


@pytest.mark.parametrize("choice,approved", [("allow", True), ("deny", False)])
def test_an_approval_uses_the_home_s_own_three_choices(choice, approved):
    async def scenario():
        async with served() as (_host, _home, url, token):
            client = await client_for(url, token)
            await client.subscribe(CHECK_CHAT)
            await client.dispatch(CHECK_CHAT, turn_started("t1", "run date +%s%N"))
            call = await client.wait_for(lambda c: (tool_call(c) or {}).get("status") == "pending-confirmation" and tool_call(c))
            blocked = client.states[CHECK_CHAT]["status"] & 24 == 24
            answer = {"type": "chat/toolCallConfirmed", "turnId": "t1", "toolCallId": call["toolCallId"],
                      "approved": approved, "selectedOptionId": choice}
            answer.update({"confirmed": "user-action"} if approved else {"reason": "denied"})
            await client.dispatch(CHECK_CHAT, answer)
            await client.wait_for(lambda c: completed_turns(c))
            await client.close()
            return call["options"], blocked, completed_turns(client)[0]

    options, blocked, turn = run(scenario())
    assert [o["id"] for o in options] == ["allow", "allow-always", "deny"] and blocked
    tool = next(p["toolCall"] for p in turn["responseParts"] if p["kind"] == "toolCall")
    if approved:
        assert tool["status"] == "completed" and tool["selectedOption"]["id"] == "allow"
        assert last_text(turn).startswith("The value is ") and last_text(turn).split()[3].rstrip(".").isdigit()
    else:
        assert tool["status"] == "cancelled" and last_text(turn).startswith("I did not run it.")


def test_a_question_is_asked_and_answered():
    async def scenario():
        async with served() as (_host, _home, url, token):
            client = await client_for(url, token)
            await client.subscribe(CHECK_CHAT)
            await client.dispatch(CHECK_CHAT, turn_started("t1", "ask me something"))
            request = await client.wait_for(lambda c: next((p["request"] for p in (active(c) or {}).get("responseParts", [])
                                                            if p.get("kind") == "inputRequest"), None))
            await client.dispatch(CHECK_CHAT, {"type": "chat/inputCompleted", "requestId": request["id"], "response": "accept",
                                               "answers": {"name": {"state": "submitted", "value": {"kind": "text", "value": "Sam"}}}})
            await client.wait_for(lambda c: completed_turns(c))
            await client.close()
            return completed_turns(client)[0]

    assert last_text(run(scenario())).startswith("Hello, Sam.")


def test_settings_take_the_current_value_and_refuse_what_is_not_a_chat_setting():
    async def scenario():
        async with served() as (_host, _home, url, token):
            client = await client_for(url, token)
            state = await client.subscribe(CHECK_CHAT)
            schema, values = state["config"]["schema"], dict(state["config"]["values"])
            mutable = [k for k, p in schema["properties"].items() if p.get("chatMutable")]
            ok = await client.dispatch(CHECK_CHAT, {"type": "chat/configChanged", "config": {k: values[k] for k in mutable}})
            bad = await client.dispatch(CHECK_CHAT, {"type": "chat/configChanged", "config": {"model": "nonsense"}})
            await client.wait_for(lambda c: c.echo_of(ok) and c.echo_of(bad))
            await client.close()
            return mutable, client.echo_of(ok)[0], client.echo_of(bad)[0], client.states[CHECK_CHAT]["config"]["values"] == values

    mutable, ok, bad, unchanged = run(scenario())
    assert mutable == ["model", "effort", "permissions"] and "rejectionReason" not in ok
    assert "rejectionReason" in bad and unchanged


@pytest.mark.parametrize("mode", ["full", "ahp"])
def test_files_inside_the_folder_and_a_stale_write_is_refused(mode):
    async def scenario():
        async with served(mode) as (_host, home, url, token):
            client = await client_for(url, token)
            folder = home.folder
            note = file_uri(folder / "note.txt")
            await client.request("resourceWrite", {"channel": "ahp-root://", "uri": note, "data": "hello", "encoding": "utf-8"})
            listed = await client.request("resourceList", {"channel": "ahp-root://", "uri": file_uri(folder)})
            read = await client.request("resourceRead", {"channel": "ahp-root://", "uri": note, "encoding": "utf-8",
                                                         "position": 1, "length": 3})
            resolved = await client.request("resourceResolve", {"channel": "ahp-root://", "uri": note})
            await client.request("resourceWrite", {"channel": "ahp-root://", "uri": note, "data": "changed",
                                                   "encoding": "utf-8", "ifMatch": resolved["etag"]})
            errors = []
            for params in ({"uri": note, "data": "x", "encoding": "utf-8", "ifMatch": resolved["etag"]},
                           {"uri": "file:///etc/hosts", "data": "x", "encoding": "utf-8"}):
                try:
                    await client.request("resourceWrite", {"channel": "ahp-root://", **params})
                except HomeRpcError as exc:
                    errors.append(exc.code)
            await client.request("resourceMkdir", {"channel": "ahp-root://", "uri": file_uri(folder / "sub")})
            await client.request("resourceMove", {"channel": "ahp-root://", "source": note, "destination": file_uri(folder / "sub" / "n.txt")})
            await client.request("resourceDelete", {"channel": "ahp-root://", "uri": file_uri(folder / "sub"), "recursive": True})
            await client.close()
            return listed, read, errors, sorted(p.name for p in folder.iterdir())

    listed, read, errors, left = run(scenario())
    assert {"name": "note.txt", "type": "file"} in listed["entries"]
    assert read == {"data": "ell", "encoding": "utf-8", "size": 5, "contentType": "text/plain"}
    assert errors == [-32011, -32009] and left == []


def test_attachments_are_sent_as_resources_and_read_back():
    png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")

    async def scenario():
        async with served() as (_host, home, url, token):
            client = await client_for(url, token)
            await client.subscribe(CHECK_CHAT)
            start = await client.request("x-saint-elmo/attachmentUploadStart", {"channel": CHECK_CHAT, "name": "dot.png", "byteLength": len(png)})
            await client.request("x-saint-elmo/attachmentUploadAppend", {"channel": CHECK_CHAT, "uploadId": start["uploadId"], "offset": 0,
                                                                        "contentBase64": base64.b64encode(png).decode()})
            stored = await client.request("x-saint-elmo/attachmentUploadCommit", {"channel": CHECK_CHAT, "uploadId": start["uploadId"]})
            (home.folder / "notes.txt").write_text("some notes")
            attachments = [
                {"type": "resource", "label": "dot.png", "displayKind": "image", "uri": file_uri(__import__("pathlib").Path(stored["path"])), "contentType": "image/png"},
                {"type": "resource", "label": "notes.txt", "displayKind": "document", "uri": file_uri(home.folder / "notes.txt")},
            ]
            await client.dispatch(CHECK_CHAT, turn_started("t1", "look", attachments=attachments))
            await client.wait_for(lambda c: completed_turns(c))
            back = await client.request("resourceRead", {"channel": "ahp-root://", "uri": attachments[0]["uri"], "encoding": "base64"})
            await client.close()
            return last_text(completed_turns(client)[0]), base64.b64decode(back["data"]), back.get("contentType")

    text, data, kind = run(scenario())
    assert f"dot.png ({len(png)} bytes)" in text and "notes.txt (10 bytes)" in text and data == png and kind == "image/png"


def test_start_a_chat_and_page_older_history():
    async def scenario():
        async with served() as (_host, home, url, token):
            client = await client_for(url, token)
            new = "ahp-session:/started-by-the-check"
            await client.request("createSession", {"channel": new, "provider": "fixture",
                                                   "workingDirectories": [file_uri(home.folder)], "config": {"effort": "high"}})
            listed = await client.request("listSessions", {"channel": "ahp-root://"})
            session = await client.subscribe(new)
            chat = await client.subscribe(session["defaultChat"])
            await client.request("disposeSession", {"channel": new})
            after = await client.request("listSessions", {"channel": "ahp-root://"})
            older = await client.subscribe(HISTORY_CHAT, view={"turns": 2})
            cursor = older["turnsNextCursor"]
            await client.request("fetchTurns", {"channel": HISTORY_CHAT, "cursor": cursor})
            await client.wait_for(lambda c: len(c.states[HISTORY_CHAT]["turns"]) == 4)
            adds = [n for n in client.notifications if n["method"] in ("root/sessionAdded", "root/sessionRemoved")]
            await client.close()
            return ([s["resource"] for s in listed["items"]], session["lifecycle"], chat["config"]["values"]["effort"],
                    [s["resource"] for s in after["items"]], cursor, client.states[HISTORY_CHAT], [n["method"] for n in adds])

    listed, lifecycle, effort, after, cursor, history, adds = run(scenario())
    assert "ahp-session:/started-by-the-check" in listed and "ahp-session:/started-by-the-check" not in after
    assert lifecycle == "ready" and effort == "high" and cursor == "before:3"
    assert [t["id"] for t in history["turns"]] == ["old-1", "old-2", "old-3", "old-4"] and history["turnsNextCursor"] == "before:1"
    assert adds == ["root/sessionAdded", "root/sessionRemoved"]


def test_full_mode_answers_validate_against_the_contract():
    async def scenario():
        async with served() as (_host, home, url, token):
            client = await client_for(url, token)
            await client.subscribe(CHECK_CHAT)
            (home.folder / "a.txt").write_text("needle here")
            answers = {}
            for method, params in [
                ("x-saint-elmo/workspaces", {"channel": "ahp-root://"}), ("x-saint-elmo/where", {"channel": CHECK_CHAT}),
                ("x-saint-elmo/outline", {"channel": HISTORY_CHAT}), ("x-saint-elmo/handoffContext", {"channel": HISTORY_CHAT}),
                ("x-saint-elmo/reveal", {"channel": CHECK_CHAT, "action": "show"}),
                ("x-saint-elmo/findPaths", {"channel": CHECK_CHAT, "query": "a.t"}),
                ("x-saint-elmo/search", {"channel": CHECK_CHAT, "query": "needle"}),
                ("x-saint-elmo/close", {"channel": HISTORY_CHAT, "stop": False}),
                ("x-saint-elmo/closed", {"channel": "ahp-root://"}),
                ("x-saint-elmo/reopen", {"channel": HISTORY_CHAT}),
                ("x-saint-elmo/queueResume", {"channel": CHECK_CHAT}),
            ]:
                answers[method] = (params, await client.request(method, params))
            try:
                await client.request("x-saint-elmo/gitStatus", {"channel": CHECK_CHAT})
            except HomeRpcError as exc:
                git = (exc.code, exc.data)
            listed = await client.request("listSessions", {"channel": "ahp-root://"})
            items = [e["action"] for e in client.envelopes if e["action"]["type"].startswith("x-saint-elmo/")]
            await client.close()
            return answers, git, listed, client.initialized

    answers, git, listed, initialized = run(scenario())
    checker = spec_schemas()
    requests = {}
    for n, (method, (params, result)) in enumerate(answers.items()):
        checker.check_frame(f"req {method}", {"jsonrpc": "2.0", "id": n, "method": method, "params": params}, requests)
        checker.check_frame(f"res {method}", {"jsonrpc": "2.0", "id": n, "result": result}, requests)
    checker.check_frame("listSessions", {"jsonrpc": "2.0", "id": 99, "method": "listSessions", "params": {"channel": "ahp-root://"}}, requests)
    checker.check_frame("listSessions result", {"jsonrpc": "2.0", "id": 99, "result": listed}, requests)
    checker.check_frame("initialize result", {"jsonrpc": "2.0", "id": 98, "method": "initialize", "params": {
        "channel": "ahp-root://", "protocolVersions": ["1.1.0"], "clientId": "x"}}, requests)
    checker.check_frame("initialize result", {"jsonrpc": "2.0", "id": 98, "result": initialized}, requests)
    assert checker.failures == []
    assert git == (-32601, {"kind": "saint-elmo/notOffered", "text": "The fixture's folder is not a git repository."})
    assert answers["x-saint-elmo/closed"][1]["closed"]["fixture"][0]["sessionId"] == "fixture-history"
    check = next(s for s in listed["items"] if s["resource"] == CHECK_SESSION)
    assert check["_meta"]["saint-elmo/check"] is True and check["_meta"]["saint-elmo/agentRef"]["id"] == "fixture-check"


def test_ahp_only_mode_has_no_extension_at_all():
    async def scenario():
        async with served("ahp") as (_host, _home, url, token):
            client = await client_for(url, token)
            state = await client.subscribe(CHECK_CHAT)
            try:
                await client.request("x-saint-elmo/where", {"channel": CHECK_CHAT})
            except HomeRpcError as exc:
                where = (exc.code, exc.data)
            listed = await client.request("listSessions", {"channel": "ahp-root://"})
            await client.dispatch(CHECK_CHAT, turn_started("t1", "hello"))
            await client.wait_for(lambda c: completed_turns(c))
            kinds = {e["action"]["type"] for e in client.envelopes}
            await client.close()
            return where, "_meta" in state, any("_meta" in s for s in listed["items"]), kinds, client.initialized

    where, chat_meta, summary_meta, kinds, initialized = run(scenario())
    assert where == (-32601, None) and not chat_meta and not summary_meta and "_meta" not in initialized
    assert not any(k.startswith("x-") for k in kinds)


def test_close_asks_first_while_the_chat_works():
    async def scenario():
        async with served(delta_ms=80) as (_host, _home, url, token):
            client = await client_for(url, token)
            await client.subscribe(HISTORY_CHAT)
            await client.dispatch(HISTORY_CHAT, turn_started("t1", "keep going"))
            await client.wait_for(lambda c: c.states[HISTORY_CHAT].get("activeTurn"))
            try:
                await client.request("x-saint-elmo/close", {"channel": HISTORY_CHAT, "stop": False})
            except HomeRpcError as exc:
                asked = (exc.code, exc.data["kind"])
            closed = await client.request("x-saint-elmo/close", {"channel": HISTORY_CHAT, "stop": True})
            await client.wait_for(lambda c: c.states[HISTORY_CHAT]["status"] & 64)
            await client.close()
            return asked, closed, client.states[HISTORY_CHAT]["turns"][-1]["state"]

    asked, closed, last = run(scenario())
    assert asked == (-32011, "saint-elmo/needsConfirm") and closed == {"ok": True, "sessionId": "fixture-history", "stopped": True}
    assert last == "cancelled"


def test_a_chat_in_the_apps_own_window_is_read_only_and_carries_on_here():
    """fixture-readonly: a chat the fixture app runs in its own window. Its bridge lists it read-only, with its old turns,
    and refuses a write in its own words (Fire shows them); continue carries it on in a chat the bridge runs, with
    its whole history, and leaves it as it was."""
    readonly = "ahp-chat:/fixture-readonly"

    async def scenario():
        async with served() as (_host, home, url, token):
            client = await client_for(url, token)
            listed = await client.request("listSessions", {"channel": "ahp-root://"})
            await client.subscribe(readonly)
            state = dict(client.states[readonly])
            seq = await client.dispatch(readonly, turn_started("t1", "hello"))
            await client.wait_for(lambda c: c.echo_of(seq))
            echo = client.echo_of(seq)[0]
            carried = await client.request("x-saint-elmo/continue", {"channel": readonly})
            copy = home.state(home.chats[carried["session"].replace("ahp-session:", "ahp-chat:")])
            after = len(home.state(home.chats[readonly])["turns"])
            await client.close()
            return listed, state, echo, carried, copy, after, home.prompts

    listed, state, echo, carried, copy, after, prompts = run(scenario())
    assert "ahp-session:/fixture-readonly" in [s["resource"] for s in listed["items"]]
    assert state["interactivity"] == "read-only" and len(state["turns"]) == 3
    assert echo["rejectionReason"] == "This chat runs in the fixture app's own window, so it's read-only here."
    assert prompts == [], "nothing reached the agent"
    assert [t["id"] for t in copy["turns"]] == [t["id"] for t in state["turns"]] and copy["interactivity"] == "full"
    assert after == 3 and carried["title"].endswith("(carried on)")
