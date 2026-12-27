"""A chat whose app waits for the network says so. An app that tries its request again reports it in its own way; its bridge
says it in one shape (saint_elmo_kit/retry.py), and the chat's page carries the status item Orca writes for a retry, so the
panel shows the notice it already has. The reports here are the ones the real apps sent with their model out of reach
(Codex 0.179.0, Claude Code 2.1.354, OpenCode 2.3.2, Gemini CLI 0.74.1, Copilot 1.0.129)."""
from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from fire_engine.acp_home import AcpHome
from fire_engine.homes.chat import HomesChat, page_of
from fire_engine.homes.supervisor import Homes
from saint_elmo_kit.retry import RETRY, retry_part
from test_acp_table import ROWS, acp_agents
from test_connections import Library, _new_chat, _program, _shipped, _until, _with_env, root  # noqa: F401

CONNECTIONS = Path(__file__).resolve().parents[1] / "connections"
REFUSED = "ECONNREFUSED: Unable to connect. Is the computer able to access the url?"
OPENCODE = [{"sessionUpdate": "session_info_update", "_meta": {"opencode/retry": told}} for told in (
    {"attempt": 2, "nextRetryAt": "2026-01-01T00:00:01Z", "error": {"type": "provider.transport", "message": REFUSED}}, None,
    {"attempt": 3, "nextRetryAt": "2026-01-01T00:00:05Z", "error": {"type": "provider.transport", "message": REFUSED}})]
COPILOT = [{"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text":
            "Info: Connection to the API or proxy was refused (ECONNREFUSED). Retrying..."}}] * 2


def _bridge(monkeypatch, home: str):
    """That app's bridge, as its own process imports it."""
    for name in [name for name, module in list(sys.modules.items())
                 if str(getattr(module, "__file__", None) or "").startswith(str(CONNECTIONS))]:
        monkeypatch.delitem(sys.modules, name)
    monkeypatch.syspath_prepend(str(CONNECTIONS / home))
    import bridge
    return bridge


def _notices(page: dict) -> list[dict]:
    return [item for item in page["items"] if item["body"].get("failure", {}).get("kind") == "providerRetrying"]


def _wait_out(root, home: str, fake: str, env: dict) -> tuple[dict, dict]:  # noqa: F811
    """A turn with the network away, then back: the page while it waits, and once it has ended."""
    library, network = Library(root, shipped=_shipped(home, _program(root, ROWS.get(home, {}).get("programs", [home])[0], fake))), root / "network"

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.05)
        await homes.start()
        try:
            assert library.connect(home)[0] == 200
            _with_env(root, home, HOME=str(root), **{key: value.replace("NETWORK", str(network)) for key, value in env.items()})
            await _until(lambda: homes.connected(home), 30, "connected")
            lane, chat = HomesChat(object(), homes), f"{home}~wait"
            if home == "codex":
                chat = await _new_chat(homes, home, root)
            else:
                await homes.connected(home).link.client.request(
                    "createSession", {"channel": "ahp-session:/wait", "workingDirectories": [root.resolve().as_uri()]})
            assert (await lane.send(chat, "hello")).ok

            async def page_when(ready):
                async with asyncio.timeout(20):
                    while not ready(page := await lane.history(chat, 30)):
                        await asyncio.sleep(0.05)
                return page

            waiting = await page_when(_notices)
            await asyncio.sleep(0.3)  # the rest of what it says meanwhile
            waiting = await lane.history(chat, 30)
            network.touch()
            return waiting, await page_when(lambda page: not page["working"])
        finally:
            await homes.close()

    return asyncio.run(asyncio.wait_for(run(), 90))


@pytest.mark.parametrize("home, fake, env, failure", [
    ("codex", "fake_codex.py", {"FAKE_CODEX_NETWORK": "NETWORK"},
     {"detail": {"text": "Reconnecting... waiting for network", "audience": "person"},
      "retry": {"cause": "Connection failed: error sending request"}}),
    ("opencode", "fake_acp.py", {"FAKE_ACP_NETWORK": "NETWORK", "FAKE_ACP_RETRIES": json.dumps(OPENCODE)},
     {"detail": {"text": REFUSED, "audience": "person"}, "retry": {"attempt": 3}}),
    ("copilot", "fake_acp.py", {"FAKE_ACP_NETWORK": "NETWORK", "FAKE_ACP_RETRIES": json.dumps(COPILOT),
                                "FAKE_ACP_ARGV": json.dumps(["--no-auto-update", *ROWS["copilot"]["launch"]])},
     {"detail": {"text": "Connection to the API or proxy was refused (ECONNREFUSED)", "audience": "person"}}),
])
def test_a_chat_that_waits_for_the_network_says_so_until_the_answer_is_there(root, monkeypatch, home, fake, env, failure):  # noqa: F811
    monkeypatch.setenv(acp_agents.TRY_ENV, home)
    waiting, ended = _wait_out(root, home, fake, env)
    assert waiting["working"] is True
    [notice] = _notices(waiting)  # one row says the latest, however often it tries
    assert notice["body"]["kind"] == "status" and notice["body"]["tone"] == "warning"
    assert notice["body"]["failure"] == {"kind": "providerRetrying", "app": {"codex": "Codex", "opencode": "OpenCode",
                                                                             "copilot": "GitHub Copilot"}[home], **failure}
    assert notice["turnScope"]["turnItemId"] == waiting["latestTurn"]["itemId"]
    assert _notices(ended) == []
    said = [block["text"] for item in ended["items"] if item["body"].get("role") == "assistant" for block in item["body"]["blocks"]]
    assert len(said) == 1 and "hello" in said[0] and "etrying" not in said[0]


def test_gemini_says_it_as_a_thought_and_its_other_thoughts_stay(monkeypatch):
    retry_in = _bridge(monkeypatch, "gemini-cli").GeminiHome.retry_in
    thought = {"sessionUpdate": "agent_thought_chunk"}
    part = retry_in(thought, "[Retry 2/3] exception TypeError: fetch failed sending request. Retrying in 12s...")
    assert part["_meta"][RETRY] == {"attempt": 2, "maxRetries": 3, "words": "exception TypeError: fetch failed sending request"}
    assert retry_in(thought, "I could try [Retry 2/3] again. Retrying in 12s... maybe") is None
    assert retry_in({"sessionUpdate": "agent_message_chunk"}, "[Retry 2/3] x. Retrying in 12s...") is None


def test_copilots_reply_is_never_taken_for_a_retry(monkeypatch):
    retry_in = _bridge(monkeypatch, "copilot").CopilotHome.retry_in
    reply = {"sessionUpdate": "agent_message_chunk"}
    for said in ("Info: ", "It says: Info: x. Retrying...", "Info: a\nb. Retrying...", "Info: x. Retrying... and then",
                 "Info: Disk is nearly full.", None):
        assert retry_in(reply, said) is None


@pytest.mark.parametrize("said, facts", [
    ("Request failed due to a transient API error. Retrying...", {"words": "Request failed due to a transient API error"}),
    ("The conversation exceeded the model's context limit. Compacting history and retrying...",
     {"words": "The conversation exceeded the model's context limit"}),
    ("Flex capacity is unavailable. Retrying on the standard tier...", {"words": "Flex capacity is unavailable"}),
    ("Flex capacity is unavailable. Retrying in 12 seconds...", {"words": "Flex capacity is unavailable"}),
    ("Reconnecting · attempt 2", {"attempt": 2, "words": "Reconnecting"}),
])
def test_every_way_copilot_says_it_tries_again_is_the_notice_not_its_reply(monkeypatch, said, facts):
    """Its own words for it, from Copilot 1.0.129."""
    part = _bridge(monkeypatch, "copilot").CopilotHome.retry_in({"sessionUpdate": "agent_message_chunk"}, f"Info: {said}")
    assert part["_meta"][RETRY] == facts


@pytest.mark.parametrize("said, facts", [
    ({"attempt": 3, "max_retries": 10, "error_status": None, "error": "unknown"}, {"attempt": 3, "maxRetries": 10}),
    ({"attempt": 1, "max_retries": 10, "error_status": 529, "error": "overloaded_error"},
     {"attempt": 1, "maxRetries": 10, "status": 529, "cause": "Last error: HTTP 529 overloaded error"}),
])
def test_claude_codes_api_retry(monkeypatch, tmp_path, said, facts):
    bridge = _bridge(monkeypatch, "claude-code")
    from claude_cli import parse_message
    from saint_elmo_kit.host import Host
    host = Host(token="fixture", server_info={"name": "fixture", "version": "1"})
    adapter = bridge.ClaudeCodeHome(host, "claude-code", tmp_path, None, "2.1.354")
    chat = bridge.Chat("talk", "Scratch", tmp_path, "00000000-0000-4000-8000-000000000001", {}, check=True)
    adapter.add_chat(chat)
    message = {"type": "system", "subtype": "api_retry", "retry_delay_ms": 591, "session_id": "s", **said}
    adapter._on_message(chat, parse_message(message))
    assert not host.states[chat.chat].get("activeTurn"), "outside a turn it starts none"
    host.emit(chat.chat, {"type": "chat/turnStarted", "turnId": "t", "startedAt": "2026-01-01T00:00:00Z", "message": {"text": "Hi"}})
    chat.turn = bridge.Turn("t", 0)
    adapter._on_message(chat, parse_message({**message, "parent_tool_use_id": "toolu_1"}))  # a helper's own
    adapter._on_message(chat, parse_message(message))
    [notice] = _notices(page_of(host.states[chat.chat]))
    assert notice["body"]["failure"] == {"kind": "providerRetrying", "retry": facts}


def _acp_retries(home, *said) -> list[dict]:
    """What that bridge puts in the running turn for these updates, as the shared bridge reads them."""
    chat = SimpleNamespace(run=None, history=None, channel="c")
    this, told = object.__new__(home), []
    this.__dict__.update(by_vendor={("", "s"): chat}, dialect={}, host=SimpleNamespace(states={"c": {"activeTurn": {"id": "t"}}}))
    this.app_title = lambda *_: None
    this.emit = lambda _chat, _kind, _turn, part: told.append(part["_meta"][RETRY])
    for update in said:
        AcpHome.update(this, SimpleNamespace(key="", dialect={}), update)
    return told


def test_opencodes_own_server_says_it_as_its_acp_does(monkeypatch):
    """What its server sends (session.retry.scheduled), the form its own ACP is made from."""
    monkeypatch.syspath_prepend(str(CONNECTIONS / "opencode"))
    import server_client

    async def run():
        client, said = server_client.ServerClient("opencode"), []
        client.on_update = said.append
        thread = server_client.Thread(client, "s", "/")
        for name, data in (("step.started", {"assistantMessageID": "m"}),
                           ("retry.scheduled", {"assistantMessageID": "m", "attempt": 2, "at": 1, "error": {"type": "provider.transport", "message": REFUSED}})):
            await thread._hear(name, data, {})
        return said
    assert _acp_retries(AcpHome, *asyncio.run(run())) == [{"attempt": 2, "words": REFUSED}]


def test_hermes_says_it_in_its_status_line(monkeypatch):
    bridge = _bridge(monkeypatch, "hermes")
    import gateway_client
    import live_chats
    client, said = gateway_client.HermesClient(), []
    client.on_update = said.append
    chat = gateway_client.Attached("s", epoch="e", followed=True)
    for text in ("(ᵔᴥᵔ) pondering...", "⏳ waiting on provider — retrying in 5s (attempt 1/3)",
                 "⏳ rate limited — resets in ~13m, retrying in 60s (attempt 2/3)", "", None):
        client.take(chat, {"type": "thinking.delta", "payload": {"text": text}})
    assert issubclass(bridge.HermesHome, live_chats.GatewayChats)
    assert _acp_retries(live_chats.GatewayChats, *said) == [{"attempt": 1, "maxRetries": 3, "words": "Waiting on provider"},
                                                           {"attempt": 2, "maxRetries": 3, "words": "Rate limited — resets in ~13m"}]


def test_pis_auto_retry(monkeypatch):
    bridge = _bridge(monkeypatch, "pi")

    async def run():
        home, said = object.__new__(bridge.PiHome), []
        home.emit = lambda _chat, kind, _turn, **data: said.append((kind, data["part"]["_meta"][RETRY]))
        rpc = SimpleNamespace(events=asyncio.Queue())
        for event in [{"type": "agent_start"}, {"type": "auto_retry_start", "attempt": 1, "maxAttempts": 3, "delayMs": 2000,
                                                "errorMessage": "Connection error."},
                      {"type": "auto_retry_end", "success": True, "attempt": 1}, {"type": "agent_settled", "aborted": False},
                      {"type": "fire/promptReply", "running": False}]:
            rpc.events.put_nowait(event)
        await asyncio.wait_for(home.turn_events(None, "turn", rpc), 1)
        assert said == [("responsePart", {"attempt": 1, "maxRetries": 3, "words": "Connection error."})]

    asyncio.run(run())


def test_the_row_goes_on_until_the_app_does_something_else():
    def page(*parts, ended=False):
        turn = {"id": "t", "startedAt": "2026-01-01T00:00:00Z", "message": {"text": "Hi"}, "responseParts": list(parts)}
        return page_of({"turns": [{**turn, "state": "complete", "duration": 1}]} if ended else {"activeTurn": turn})

    first, second = (retry_part("No network", attempt=n) for n in (1, 2))
    text = {"kind": "markdown", "id": "p", "content": "Hello"}
    [one], [latest] = _notices(page(first)), _notices(page(first, second))
    assert one["itemId"] == latest["itemId"] and one["revision"] != latest["revision"]
    assert latest["body"]["failure"]["retry"] == {"attempt": 2}
    assert len(_notices(page(first, text, second))) == 2  # the page draws one row a turn, the latest
    assert _notices(page(first, ended=True)) == []
    plain = {"kind": "systemNotification", "content": "A note"}
    assert [i["body"]["kind"] for i in page(plain)["items"]] == ["turn", "message"], "any other notification stays as it was"


def test_what_an_app_did_not_say_is_left_out():
    assert retry_part() == {"kind": "systemNotification", "content": "Retrying.", "_meta": {RETRY: {}}}
    assert retry_part({"no": "words"}, attempt=True, limit=3, status="503")["_meta"][RETRY] == {}
    assert retry_part("Again", attempt=4, limit=3, cause="Again")["_meta"][RETRY] == {"attempt": 4, "words": "Again"}
