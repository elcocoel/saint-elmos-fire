"""Agents Orca runs in a terminal, as Fire's chats (fire_engine/terminal_agents.py)."""
import asyncio

from fire_engine import terminal_agents
from fire_engine.orca_chat import build_tree

WS = "repo-1::/tmp/repo"
TRANSCRIPT = "/tmp/home/.codex/sessions/2026/12/11/rollout-1.jsonl"


def agent_tab(state="done", handle="term_1", session=True, **extra):
    status = {"state": state, "prompt": "capital of france", "agentType": "codex", "updatedAt": 5,
              "mainAgent": {"state": state, "stateStartedAt": 4}}
    if session:
        status["providerSession"] = {"key": "session_id", "id": "s-1", "transcriptPath": TRANSCRIPT}
    return {"type": "terminal", "id": "t::l", "parentTabId": "t", "leafId": "l", "title": "Terminal",
            "launchAgent": "codex", "agentStatus": status, "viewMode": "terminal", "terminal": handle, **extra}


def snapshot(*tabs):
    return [{"worktree": WS, "tabs": list(tabs), "tabGroups": [{"id": "g", "tabOrder": [t["id"] for t in tabs]}]}]


def test_ids_name_the_terminal():
    assert terminal_agents.chat_id("term_1") == "agent:orca:term_1"
    assert terminal_agents.handle_of("agent:orca:term_1") == "term_1"
    assert terminal_agents.handle_of("agent:orca:") is None
    assert terminal_agents.handle_of("3f1c-structured") is None


def plain(**extra):
    """A terminal with no agent: Orca launched none and its hooks report none."""
    return {**agent_tab(), "launchAgent": None, "agentStatus": None, **extra}


def test_only_a_terminal_with_an_agent_is_one():
    assert terminal_agents.is_agent_tab(agent_tab())
    assert not terminal_agents.is_agent_tab(plain())  # a plain terminal
    assert not terminal_agents.is_agent_tab({**agent_tab(), "terminal": None})     # still pending its handle
    assert not terminal_agents.is_agent_tab({"type": "agent-session", "sessionId": "x"})


def test_the_tree_lists_a_terminal_agent_as_a_chat():
    worktrees = [{"id": WS, "repoId": "repo-1", "displayName": "main"}]
    repos = [{"id": "repo-1", "path": "/tmp/repo", "displayName": "repo"}]
    structured = {"type": "agent-session", "id": "agent-session:c-1", "sessionId": "c-1", "title": "Chat", "agent": "claude",
                  "chatStatus": {"state": "done"}}
    tree = build_tree(snapshot(agent_tab(state="working"), structured, plain(terminal="term_2")),
                      worktrees, repos)
    chats = {c["sessionId"]: c for p in tree["projects"] for w in p["workspaces"] for c in w["chats"]}
    assert set(chats) == {"agent:orca:term_1", "c-1"}  # the plain terminal is no chat
    agent = chats["agent:orca:term_1"]
    assert agent["agent"] == "codex" and agent["state"] == "working" and agent["title"] == "capital of france"
    assert agent["terminalAgent"] == {"home": "orca", "handle": "term_1", "viewMode": "terminal", "transcript": True,
                                      "sessionId": "s-1"}
    assert "terminalAgent" not in chats["c-1"]


def test_an_agent_typed_by_hand_is_one_by_orcas_detected_identity():
    # Orca's order (nativeChatAvailabilityAgent): the agent its hooks detected, else the one it launched.
    typed = {**agent_tab(handle="term_3"), "launchAgent": None}
    assert terminal_agents.is_agent_tab(typed) and terminal_agents.agent_of(typed) == "codex"
    assert terminal_agents.agent_of({**agent_tab(), "agentStatus": {"agentType": "claude"}}) == "claude"
    assert terminal_agents.agent_of({**agent_tab(), "agentStatus": None}) == "codex"
    # Orca offers "Continue in chat" only for an agent its chat view reads (NATIVE_CHAT_SUPPORTED_AGENT_LIST).
    assert not terminal_agents.is_agent_tab({**typed, "agentStatus": {"agentType": "gemini"}})
    assert not terminal_agents.is_agent_tab({**typed, "agentStatus": {"agentType": ""}})
    worktrees = [{"id": WS, "repoId": "repo-1", "displayName": "main"}]
    repos = [{"id": "repo-1", "path": "/tmp/repo", "displayName": "repo"}]
    tree = build_tree(snapshot(typed), worktrees, repos)
    chats = {c["sessionId"]: c for p in tree["projects"] for w in p["workspaces"] for c in w["chats"]}
    assert chats["agent:orca:term_3"]["agent"] == "codex"
    assert chats["agent:orca:term_3"]["terminalAgent"]["handle"] == "term_3"


def test_native_messages_become_fires_items_turn_by_turn():
    messages = [
        {"id": "a:1", "role": "user", "blocks": [{"type": "text", "text": "capital of france"}], "timestamp": 10},
        {"id": "a:2", "role": "assistant", "blocks": [{"type": "text", "text": "Paris."},
                                                     {"type": "tool-call", "name": "shell", "input": {}}], "timestamp": 12},
        {"id": "a:3", "role": "user", "blocks": [{"type": "text", "text": "say alpha"}], "timestamp": 20},
        {"id": "a:4", "role": "assistant", "blocks": [{"type": "text", "text": "Alpha."}], "timestamp": 21},
    ]
    items = terminal_agents.items_of(messages, working=True)
    kinds = [(item["kind"], item.get("role")) for item in items]
    assert kinds == [("message", "user"), ("turn", None), ("message", "assistant"), ("tool-call", None),
                     ("message", "user"), ("turn", None), ("message", "assistant")]
    first_turn, last_turn = items[1], items[5]
    assert items[2]["turnItemId"] == first_turn["itemId"] and items[2]["text"] == "Paris."
    assert first_turn["turn"]["state"] == "completed" and first_turn["orca"]["body"]["completedAt"] == 12
    assert last_turn["turn"]["state"] == "running" and "completedAt" not in last_turn["orca"]["body"]
    assert len({item["itemId"] for item in items}) == len(items)
    assert terminal_agents.items_of(messages, working=False)[5]["turn"]["state"] == "completed"


def test_the_watch_reads_the_agents_own_transcript():
    calls = []
    reads = iter([
        [{"id": "a:1", "role": "user", "blocks": [{"type": "text", "text": "hi"}], "timestamp": 1}],
        [{"id": "a:1", "role": "user", "blocks": [{"type": "text", "text": "hi"}], "timestamp": 1},
         {"id": "a:2", "role": "assistant", "blocks": [{"type": "text", "text": "Hello."}], "timestamp": 2}],
    ])

    async def rpc(method, params):
        calls.append((method, params))
        return {"messages": next(reads)}

    async def snapshots():
        return snapshot(agent_tab())

    async def run():
        frames = terminal_agents.watch_frames("agent:orca:term_1", snapshots, rpc, poll_s=0)
        seen = []
        async for frame in frames:
            if frame is not None:
                seen.append(frame)
            if any(f.get("item", {}).get("text") == "Hello." for f in seen):
                break
        await frames.aclose()
        return seen

    seen = asyncio.run(run())
    assert calls[0] == ("nativeChat.readSession", {"agent": "codex", "sessionId": "s-1", "limit": terminal_agents.LIMIT,
                                                   "transcriptPath": TRANSCRIPT})
    assert seen[0]["event"] == "watch_snapshot" and [i["text"] for i in seen[0]["items"] if i["kind"] == "message"] == ["hi"]
    assert [f["item"]["kind"] for f in seen[1:]] == ["turn", "message"]  # the turn now ends with the answer
    assert seen[-1]["event"] == "watch_item" and seen[-1]["item"]["role"] == "assistant"


def test_the_watch_says_when_the_agent_has_ended():
    async def snapshots():
        return snapshot()

    async def run():
        frames = terminal_agents.watch_frames("agent:orca:term_1", snapshots, None, poll_s=0)
        return [frame async for frame in frames]

    assert asyncio.run(run()) == [{"event": "watch_error", "sessionId": "agent:orca:term_1",
                                   "error": "This terminal agent has ended."}]


def test_a_send_waits_for_the_turn_then_pastes_and_presses_enter(monkeypatch):
    """Step 2: the composer's and the voice's words go into the PTY once the agent is ready: a paste, then Enter."""
    monkeypatch.setattr(terminal_agents, "READY_POLL_S", 0)
    states = iter(["working", "working", "done"])
    calls = []

    async def snapshots():
        return snapshot(agent_tab(state=next(states)))

    async def rpc(method, params):
        calls.append((method, params))
        return {}

    asyncio.run(terminal_agents.send(rpc, snapshots, "term_1", "two\nlines"))
    # Both halves ask Orca to refuse them when no agent runs there or it asks for permission. An Orca too old to know
    # the field ignores it and answers without a verdict (here {}): the words go as they did.
    assert calls == [("terminal.send", {"terminal": "term_1", "text": "\x1b[200~two\nlines\x1b[201~",
                                        "requireAgentStatus": "sendable"}),
                     ("terminal.send", {"terminal": "term_1", "text": "\r", "requireAgentStatus": "sendable"})]


def refusing_orca(monkeypatch, answers, host="darwin"):
    """An OrcaChat whose Orca answers each terminal.send with the next of ``answers`` (a result, or an error frame)."""
    from fire_engine.orca_chat import OrcaChat

    monkeypatch.setattr(terminal_agents, "READY_POLL_S", 0)
    sent = []

    class Rpc:
        async def call(self, method, params, timeout_s=8.0):
            if method == "session.tabs.listAll":
                return {"ok": True, "result": {"snapshots": snapshot(agent_tab())}}
            if method == "status.get":
                return {"ok": True, "result": {"capabilities": [], "hostPlatform": host}}
            assert method == "terminal.send"
            sent.append(params["text"])
            answer = answers[len(sent) - 1]
            return answer if "ok" in answer else {"ok": True, "result": {"send": answer}}

    return OrcaChat(Rpc()), sent


def test_enter_waits_for_the_paste_as_long_as_the_system_orca_runs_on_needs():
    """Orca's numbers: 64 bytes a millisecond into Windows' console after half a second, 4096 elsewhere after 50 ms."""
    wait = lambda *said: round(terminal_agents.paste_and_wait(*said)[1] * 1000)
    long = "x" * 6388  # 6400 bytes with the paste's own marks
    for system in ("darwin", "linux"):
        assert (wait("go on", "claude", system), wait(long, "claude", system), wait(long, "codex", system)) == (51, 52, 52)
    assert (wait("go on", "claude", "win32"), wait(long, "claude", "win32")) == (501, 600)
    # Codex reads the paste key by key there: 3 ms each, and never more than 20 s
    assert (wait("go on", "codex", "win32"), wait(long, "codex", "win32")) == (516, 19764)
    assert wait("x" * 9000, "codex", "win32") == 20_000
    assert wait("a\nb\r\nc", "antigravity", "darwin") == 51 + 3 * 45


def test_the_words_cannot_end_the_paste_and_windows_gets_returns():
    sneaky = "one\r\ntwo\n\x1b[201~\rthree"
    assert terminal_agents.paste_and_wait(sneaky, "codex", "linux")[0] == "\x1b[200~one\r\ntwo\n\u241b[201~\rthree\x1b[201~"
    assert terminal_agents.paste_and_wait(sneaky, "codex", "win32")[0] == "\x1b[200~one\rtwo\r\u241b[201~\rthree\x1b[201~"


def test_a_system_nobody_named_takes_this_machines_numbers(monkeypatch):
    from fire_engine import platform_data
    monkeypatch.setattr(platform_data, "node_platform", lambda: "win32")
    assert platform_data.terminal_paste(None) == platform_data.terminal_paste("freebsd") == platform_data.terminal_paste("win32")
    assert platform_data.terminal_paste("darwin")["settleMs"] == 50


def test_a_message_to_an_orca_on_windows_is_entered_after_the_paste_is_in(monkeypatch):
    """The whole send, through OrcaChat: Orca says where it runs, and Enter waits what that system needs."""
    slept = []

    async def sleep(seconds):
        slept.append(seconds)

    for host, waited in (("win32", 0.516), ("darwin", 0.051), ("linux", 0.051)):
        chat, sent = refusing_orca(monkeypatch, [{"accepted": True}, {"accepted": True}], host)
        monkeypatch.setattr(terminal_agents.asyncio, "sleep", sleep)
        assert asyncio.run(chat.send("agent:orca:term_1", "go on")).ok
        assert sent == ["\x1b[200~go on\x1b[201~", "\r"] and slept.pop() == waited and not slept


def test_words_orca_refuses_are_not_sent_and_the_reason_is_plain(monkeypatch):
    """The agent quit (a bare shell) or asks for permission: no Enter follows, and the send says why, so the words
    go back to the message box."""
    for reason, said in (("no-agent", "The agent has stopped, so your message was not sent."),
                         ("permission", "The agent is asking for permission, so your message was not sent."),
                         ("approval-unseen", "The agent may be asking for permission, so your message was not sent."),
                         (None, "The agent's terminal is not taking messages now, so your message was not sent.")):
        refusal = {"accepted": False, "bytesWritten": 0, **({"refusedReason": reason} if reason else {})}
        chat, sent = refusing_orca(monkeypatch, [refusal])
        receipt = asyncio.run(chat.send("agent:orca:term_1", "rm -rf build"))
        assert (receipt.ok, receipt.worded, receipt.to_message_box, receipt.error) == (False, True, True, said)
        assert sent == ["\x1b[200~rm -rf build\x1b[201~"]  # never the Enter


def test_an_enter_orca_refuses_says_the_words_are_in_the_terminal(monkeypatch):
    chat, sent = refusing_orca(monkeypatch, [{"accepted": True}, {"accepted": False, "refusedReason": "permission"}])
    receipt = asyncio.run(chat.send("agent:orca:term_1", "go on"))
    assert not receipt.ok and receipt.worded and receipt.to_message_box
    assert receipt.error == "The agent is asking for permission, so your message is typed in its terminal but not sent."
    assert sent[1] == "\r"


def test_an_orca_error_on_a_terminal_send_is_a_message_not_sent(monkeypatch):
    chat, _ = refusing_orca(monkeypatch, [{"ok": False, "error": {"code": "terminal_handle_stale", "message": "stale"}}])
    receipt = asyncio.run(chat.send("agent:orca:term_1", "go on"))
    assert (receipt.ok, receipt.error) == (False, "stale")


def test_with_no_status_the_agent_is_ready_once_its_terminal_is_quiet(monkeypatch):
    monkeypatch.setattr(terminal_agents, "READY_POLL_S", 0)
    tab = agent_tab()
    tab["agentStatus"] = {}
    now = [terminal_agents.time.time() * 1000]
    shown = iter([now[0], now[0] - 10_000])  # printed just now, then quiet for ten seconds

    async def snapshots():
        return snapshot(tab)

    async def rpc(method, params):
        assert method == "terminal.show"
        return {"terminal": {"lastOutputAt": next(shown)}}

    asyncio.run(terminal_agents.wait_ready(rpc, snapshots, "term_1"))


def test_a_send_to_an_agent_that_ended_says_so():
    async def snapshots():
        return snapshot()

    try:
        asyncio.run(terminal_agents.wait_ready(None, snapshots, "term_1"))
    except terminal_agents.AgentGone as exc:
        assert str(exc) == "This terminal agent has ended."
    else:
        raise AssertionError("an ended agent takes no words")


def test_orca_chat_routes_a_terminal_agent_to_its_pty_and_transcript(monkeypatch):
    """The lane follows a terminal agent as any chat (list, history, send, Stop) through OrcaChat."""
    from fire_engine.orca_chat import OrcaChat

    monkeypatch.setattr(terminal_agents, "READY_POLL_S", 0)
    calls = []

    class Rpc:
        async def call(self, method, params, timeout_s=8.0):
            calls.append((method, params))
            if method == "session.tabs.listAll":
                return {"ok": True, "result": {"snapshots": snapshot(agent_tab())}}
            if method == "nativeChat.readSession":
                return {"ok": True, "result": {"messages": [
                    {"id": "a:1", "role": "user", "blocks": [{"type": "text", "text": "hi"}], "timestamp": 1},
                    {"id": "a:2", "role": "assistant", "blocks": [{"type": "text", "text": "Hello."}], "timestamp": 2}]}}
            return {"ok": True, "result": {}}

    chat = OrcaChat(rpc=Rpc())

    async def run():
        listed = await chat.list_chats()
        page = await chat.history("agent:orca:term_1", 30)
        receipt = await chat.send("agent:orca:term_1", "say beta")
        stopped = await chat.cancel("agent:orca:term_1")
        return listed, page, receipt, stopped

    listed, page, receipt, stopped = asyncio.run(run())
    assert [(c.session_id, c.agent, c.worktree) for c in listed] == [("agent:orca:term_1", "codex", "/tmp/repo")]
    assert [i["body"]["kind"] for i in page["items"]] == ["message", "turn", "message"] and page["working"] is False
    assert page["items"][1]["revision"] == 1  # an ended turn's revision is up, so the lane sees it end
    assert receipt.ok and stopped == {"cancelled": True}
    sends = [p["text"] for m, p in calls if m == "terminal.send"]
    assert sends == ["\x1b[200~say beta\x1b[201~", "\r", "\x1b"]
    assert not any(m.startswith("agentSession.") for m, _ in calls)


def test_barge_in_sends_esc_to_a_terminal_agent_only():
    """Voice's barge-in: a terminal agent hears Esc in its PTY; a chat keeps working (only the speech stops)."""
    from fire_engine.lane import ChatLane, _Selection
    from fire_engine.orca_chat import ChatInfo

    cancelled = []

    class Chat:
        async def cancel(self, session_id):
            cancelled.append(session_id)
            return {"cancelled": True}

    lane = ChatLane(Chat(), allowed=None)
    info = dict(title="t", agent="codex", worktree="/tmp/repo", state="done", is_active=True)
    lane._sel = _Selection(chat=ChatInfo(session_id="agent:orca:term_1", **info))
    assert asyncio.run(lane.barge()) is True
    lane._sel = _Selection(chat=ChatInfo(session_id="c-1", **info))
    assert asyncio.run(lane.barge()) is False
    assert cancelled == ["agent:orca:term_1"]


def test_a_terminal_agents_options_are_its_clis_own_and_read_only():
    """The strip below its terminal: access and the model show what the CLI runs with; none can be changed."""
    from fire_engine.orca_chat import OptionRefused, OrcaChat

    tab = agent_tab()
    tab["agentStatus"]["model"] = "gpt-5-codex"
    launch = {"agentPermission": {"default": "ask", "overrides": {"codex": "full-access", "claude": "default"}}}

    class Rpc:
        async def call(self, method, params, timeout_s=8.0):
            if method == "session.tabs.listAll":
                return {"ok": True, "result": {"snapshots": snapshot(tab)}}
            if method == "settings.getAgentLaunch":
                return {"ok": True, "result": {"settings": launch}}
            return {"ok": True, "result": {}}

    chat = OrcaChat(rpc=Rpc())
    options = asyncio.run(chat.chat_options("agent:orca:term_1"))
    assert options["agent"] == "codex" and options["model"] == "gpt-5-codex" and options["modelEditable"] is False
    assert [m["id"] for m in options["models"]] == ["gpt-5-codex"] and options["effort"] is None
    assert options["permission"]["value"] == "full-access" and options["permission"]["editable"] is False
    assert options["permission"]["title"] == terminal_agents.KEPT
    assert {"value": "full-access", "label": "Full access"} in options["permission"]["choices"]
    try:
        asyncio.run(chat.set_chat_option("agent:orca:term_1", "model", "gpt-5"))
        raise AssertionError("a terminal agent's option changed")
    except OptionRefused as refused:
        assert str(refused) == terminal_agents.KEPT


def test_access_is_the_agents_own_else_orcas_default():
    launch = {"agentPermission": {"default": "ask", "overrides": {"codex": "full-access", "claude": "default", "pi": "bogus"}}}
    assert terminal_agents.access_of(launch, "codex") == "full-access"
    assert terminal_agents.access_of(launch, "claude") == "ask"  # "default" means Orca's default
    assert terminal_agents.access_of(launch, "pi") is None
    assert terminal_agents.access_of({}, "codex") is None
    view = terminal_agents.options_view(agent_tab(), None, ())
    assert view["permission"] is None and view["models"] == [] and view["model"] is None


def test_a_plus_row_opens_where_orcas_open_agents_as_says():
    """Orca 1.4.309's nativeChatPreferenceFor: the agent's own choice, else agentDefaultSurface (Terminal when unset)."""
    from fire_engine.handoff import default_surfaces

    def rpc(settings, ok=True):
        class Rpc:
            async def call(self, method, params, timeout_s=8.0):
                assert method == "settings.get"
                return {"ok": ok, "result": {"settings": settings}} if ok else {"ok": False, "error": {"code": "x"}}
        return Rpc()

    agents = ["codex", "claude"]
    assert asyncio.run(default_surfaces(rpc({}), agents)) == {"codex": "terminal", "claude": "terminal"}
    assert asyncio.run(default_surfaces(rpc({"agentDefaultSurface": "chat"}), agents)) == {"codex": "chat", "claude": "chat"}
    assert asyncio.run(default_surfaces(rpc({"agentDefaultSurface": "chat", "nativeChatProviders": {"codex": False}}), agents)) \
        == {"codex": "terminal", "claude": "chat"}
    assert asyncio.run(default_surfaces(rpc({"nativeChatProviders": {"claude": True}}), agents)) == {"codex": "terminal", "claude": "chat"}
    assert asyncio.run(default_surfaces(rpc({}, ok=False), agents)) == {}
