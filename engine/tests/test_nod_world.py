"""Nod's live mirror and owner writes through the shared AHP client."""
import asyncio
from importlib.util import find_spec

from fire_engine.homes.chat import page_of
from fire_engine.homes.client import HomeClient
from fire_engine.app_catalogue import APPS
from fire_engine.world_home import chat_entities
from saint_elmo_kit.host import Host

THREAD = "0390e8ad-889b-4581-b39c-b8e1383c00b8"
TURN = "073bdc82-a7f8-4a94-b0d2-fb1fcbb63901"
MESSAGE = "be247928-800a-419e-901e-fcaef1cfda85"
CARD = "e5f64ed1-ac08-45c2-a0a2-aaec415bc4da"
APPROVAL = "1865f339-993b-49e3-bf23-c0203c062df6"
STAMP = "2026-11-26T14:37:00.000Z"


def test_world_offers_nod_commands_without_inventing_session_mutations():
    assert {"chats.send", "chats.stop", "chats.approve", "chats.history"} <= APPS["nod"].commands
    assert not {"chats.start", "chats.rename", "queue.move"} & APPS["nod"].commands


def test_nod_mirrors_native_ids_streams_and_card_and_binds_answer_to_the_card():
    assert find_spec("connections.nod") is not None, "the Nod connection has not been implemented"
    from connections.nod.bridge import NodBridge, profile

    class Native:
        state = {"threadId": THREAD, "configuration": {"model": "Nod model", "llmReady": True}, "messages": [
            {"id": MESSAGE, "turnId": TURN, "role": "user", "text": "Do the test", "createdAt": STAMP},
        ], "turns": [{"id": TURN, "source": "user", "status": "running", "createdAt": STAMP}]}
        calls = []

        async def state_read(self):
            return self.state

        async def request(self, method, path, body=None):
            self.calls.append((method, path, body))
            if path == "/api/messages":
                self.state["messages"][-1]["approval"]["state"] = "declined"
                return {"threadId": THREAD, "turnId": TURN, "messageId": MESSAGE}
            raise AssertionError((method, path))

    async def scenario():
        native = Native()
        host = Host(token="x", server_info={"name": "Nod test", "version": "0.9.8"}, profile=profile())
        bridge = NodBridge(host, native, "scratch")
        await bridge.refresh()
        url = await host.serve_tcp()
        client = HomeClient(url, "x")
        try:
            await client.connect()
            channel = bridge.channel
            await client.subscribe(channel)
            await bridge.event({"type": "delta", "threadId": THREAD, "turnId": TURN, "streamId": "draft", "text": "hello "})
            await bridge.event({"type": "delta", "threadId": THREAD, "turnId": TURN, "streamId": "draft", "text": "world"})
            await client.wait_for(lambda c: "hello world" in str(c.states[channel]), 2)
            native.state["turns"][0]["status"] = "waiting"
            native.state["messages"].append({"id": CARD, "turnId": TURN, "role": "assistant",
                                             "text": "", "createdAt": STAMP,
                                             "approval": {"id": APPROVAL, "state": "pending", "title": "Pause schedule",
                                                          "app": "Nod", "slug": "nod", "decline": "Keep running",
                                                          "fields": [{"label": "Schedule", "value": "Synthetic"}]}})
            await bridge.refresh()
            active = host.states[channel]["activeTurn"]
            assert active["id"] == TURN
            rows = chat_entities("nod", f"nod~{THREAD}", host.sessions[bridge.session], host.states[channel], 1)
            provider = next(r["entity"] for r in rows if r["ref"]["kind"] == "providerConversation")
            assert provider["nativeId"] == THREAD and provider["accountScope"] == "scratch"
            assert any(row["ref"]["id"] == MESSAGE for row in rows if row["ref"]["kind"] == "item")
            request = next(r["entity"] for r in rows if r["ref"]["kind"] == "request")
            assert request["id"] == request["item"] and APPROVAL in request["id"]
            assert [c["label"] for c in request["options"]] == ["Pause", "Keep running"]
            assert "Schedule: Synthetic" in request["detail"]
            action = {"type": "chat/toolCallConfirmed", "turnId": TURN, "toolCallId": APPROVAL, "approved": False,
                      "confirmed": "user-action", "selectedOptionId": "decline"}
            seq = await client.dispatch(channel, action)
            echo = await client.wait_for(lambda c: next(iter(c.echo_of(seq)), None), 2)
            assert "rejectionReason" not in echo
            assert len(native.calls) == 1
            assert native.calls[0][2]["replyToMessageId"] == CARD
            assert native.calls[0][2]["text"] == "Keep running"
            assert native.calls[0][2]["approvalAnswer"] == {"approvalId": APPROVAL, "approved": False}
            assert page_of(host.states[channel])["actionablePromptIds"] == []
            assert not host.states[channel].get("activeTurn"), "a resolved Nod card leaves a historical waiting turn"
            seq = await client.dispatch(channel, action)
            echo = await client.wait_for(lambda c: next(iter(c.echo_of(seq)), None), 2)
            assert "rejectionReason" in echo and len(native.calls) == 1
        finally:
            await client.close()
            await host.close()

    asyncio.run(scenario())


def test_nod_work_usage_keeps_tokens_and_dollars_out_of_rate_limit_windows():
    from connections.nod.projection import inventory_rows

    class Native:
        async def request(self, method, path):
            assert (method, path) == ("GET", "/api/usage/work")
            return {"lanes": {"chat": {"input": 10, "output": 5, "cacheRead": 2, "cacheWrite": 0,
                                       "agentUsd": 0.001, "otherUsd": 0, "models": ["local model"]}}}

    result = asyncio.run(inventory_rows(Native(), {}, "scratch", {"workUsage"}))
    assert result["rows"] == [{
        "kind": "workUsage", "id": "lane:chat",
        "fields": {"name": "Chat", "scope": "lane", "inputTokens": 10, "outputTokens": 5,
                   "cacheReadTokens": 2, "cacheWriteTokens": 0, "agentUsd": 0.001, "otherUsd": 0,
                   "models": ["local model"]},
    }]


def test_apps_group_native_variants_and_preserve_catalogue_state_without_credentials():
    from connections.nod.apps import app_rows

    groups = app_rows([
        {"slug": "notes_mcp", "name": "Notes MCP", "connectionId": "retained", "status": "connected"},
        {"slug": "notes", "name": "Notes", "connectionId": "active", "status": "connected", "accessToken": "secret"},
    ], [
        {"slug": "notes", "name": "Notes", "description": "A notebook", "categories": ["Productivity"]},
        {"slug": "mail", "name": "Mail", "status": "not_configured"},
    ])
    assert [(ident, fields["group"], fields["connectionCount"]) for ident, fields in groups] == [
        ("nod~app/notes", "Connected", 2), ("nod~app/mail", "More", 0),
    ]
    assert groups[0][1]["categories"] == ["Productivity"]
    assert groups[1][1]["status"] == "Sign-in unavailable"
    assert "secret" not in repr(groups)


def test_nods_chat_is_in_the_chat_panel():
    import json
    from pathlib import Path

    sections = json.loads((Path(__file__).resolve().parents[1] / "connections/nod/sections.json").read_text())
    assert [(row["id"], row["view"]) for row in sections if row["id"] == "chat"] == [("chat", "workspace-tree")]


def test_nod_schedule_projection_preserves_order_details_and_revision():
    from connections.nod.scheduled import schedule_rows

    common = {"title": "Route review", "kind": "recurring", "cron": "0 9 * * 1-5",
              "prompt": "Read the scratch trail notes.", "timeZone": "UTC", "revision": 7}
    rows = schedule_rows([
        {**common, "id": "inactive", "enabled": False},
        {**common, "id": "later", "enabled": True, "nextRun": "2026-11-30T09:00:00Z"},
        {**common, "id": "earlier", "enabled": True, "nextRun": "2026-11-27T09:00:00Z"},
    ])
    assert [ident for ident, _ in rows] == ["earlier", "later", "inactive"]
    assert rows[0][1]["scheduleLabel"] == "Every weekday at 09:00"
    assert rows[0][1]["prompt"] == common["prompt"]
    assert rows[0][1]["revision"] == 7
    assert rows[-1][1]["state"] == "Paused"


def test_nod_schedules_load_when_the_optional_model_label_is_unavailable():
    from connections.nod.native import NodError
    from connections.nod.projection import inventory_rows

    class Native:
        async def request(self, method, path):
            assert method == "GET"
            if path == "/api/models":
                raise NodError("Route not found.", 404)
            assert path == "/api/schedules"
            return [{"id": TURN, "title": "Review notes", "prompt": "Review the notes.",
                     "enabled": True, "nextRun": STAMP, "revision": 1,
                     "kind": "recurring", "cron": "0 9 * * *", "timeZone": "UTC"}]

    result = asyncio.run(inventory_rows(Native(), {}, "scratch", {"automation"}))
    assert [row["fields"]["name"] for row in result["rows"]] == ["Review notes"]
    assert result["unavailable"] == []


def test_nod_channels_keep_native_shelf_order_and_only_safe_setup_fields():
    from connections.nod.channels import channel_rows

    live = [{"provider": "telegram", "status": "configured", "available": True, "lastMessageAt": None}]
    settings = [{"provider": "telegram", "enabled": True, "mode": "polling", "accountName": "Scratch Bot",
                 "accountHandle": "@scratch_bot", "allowedUserId": "hidden-account-id",
                 "pairedUsername": "scratch_user", "botToken": "hidden-token"}]
    rows = channel_rows(live, settings, "scratch")
    assert [(ident, row["group"]) for ident, row in rows] == [
        ("telegram", "Your channels"), ("whatsapp", "More"),
    ]
    assert rows[0][1]["status"] == "Connected"
    assert rows[0][1]["allowedAccountHandle"] == "@scratch_user"
    assert "hidden-" not in repr(rows)
    assert [row["group"] for _, row in channel_rows([], [], "scratch")] == ["Available", "Available"]


def test_nod_usage_preserves_native_budget_and_statement_order():
    from connections.nod.usage import usage_rows

    trust = {"month": {"start": "2026-11-01T00:00:00.000Z", "spentUsd": 0, "forecastUsd": 0,
                       "backgroundUsd": 0, "daily": [0], "unpriced": True},
             "limit": None, "preparation": {"monthlyUsd": 5, "spentUsd": 0},
             "entries": [{"id": "turn-one", "title": "Review the trail notes", "at": STAMP, "source": "chat",
                          "channel": "web", "pricing": "unpriced", "costUsd": None,
                          "models": [{"model": "test-model", "provider": "compatible", "billing": "api"}],
                          "actions": [{"label": "Read the notes"}]}]}
    rows = list(usage_rows(trust, {}, {}, {}))
    assert [name for name, _ in rows] == ["overview", "activity:turn-one"]
    assert rows[0][1]["metrics"][1]["display"] == "No monthly limit"
    assert rows[0][1]["metrics"][0] == {"id": "spent", "name": "API spending in November", "value": 0, "unit": "USD"}
    assert rows[0][1]["activity"] == [{"date": "2026-11-01", "count": 0}] and rows[0][1]["activityUnit"] == "USD"
    assert rows[1][1]["metrics"][1]["display"] == "test-model"
    assert rows[1][1]["metrics"][1]["machineValue"] is True
    assert rows[1][1]["metrics"][-1]["display"] == "Read the notes"


def test_nod_limit_and_work_take_fires_shape():
    from connections.nod.usage import counted, plan_limits, usage_rows

    month = {"start": "2026-11-01T00:00:00.000Z", "timeZone": "Europe/Lisbon", "days": 30, "spentUsd": 5, "daily": [5]}
    assert plan_limits({"month": month, "limit": None}) is None
    found = plan_limits({"month": month, "limit": {"monthlyUsd": 20, "reached": False}})
    assert (found["provider"], found["name"], found["session"], found["weekly"]) == ("nod", "Nod", None, None)
    assert found["monthly"] == {"usedPercent": 25.0, "windowMinutes": 43200, "resetsAt": 1796083200000, "resetDescription": None}
    work = {"input": 2, "output": 1, "agentUsd": 0, "otherUsd": 0, "models": ["local"], "pricingSignatures": [None]}
    assert counted(work) == {"inputTokens": 2, "outputTokens": 1, "otherUsd": 0}
    assert counted({**work, "pricingSignatures": ["known"]})["agentUsd"] == 0
    rows = dict(usage_rows(None, {"lanes": {"chat": work, "schedule": work}}, {}, {}))
    assert list(rows) == ["totals", "lanes:chat", "lanes:schedule"]
    assert {item["id"]: item["value"] for item in rows["totals"]["metrics"]} == {
        "tokens": 6, "inputTokens": 4, "outputTokens": 2, "otherUsd": 0}


def test_nod_settings_allowlist_excludes_credentials_and_revision_guards_writes():
    from connections.nod.settings import SettingsCommands, settings_scope
    from saint_elmo_kit.host import RpcError

    class Native:
        data = {"/api/session": {"settings": {"theme": "system", "accessToken": "omit-token"}},
                "/api/preferences": {"hourCycle": "auto", "localFilesEnabled": False, "rules": "omit-private-rule"},
                "/api/models": {"connections": [{"label": "Scratch model", "keyEnding": "omit-key"}]},
                "/api/memory": {"saving": True, "sensitive": False, "notes": [{"text": "omit-note"}]}}
        writes = []

        async def request(self, method, path, body=None):
            if method == "PATCH":
                self.writes.append((path, body))
                self.data[path].update(body)
            return self.data.get(path)

    async def scenario():
        native = Native()
        initial = await settings_scope(lambda path: native.request("GET", path))
        assert "omit-" not in repr(initial)
        assert initial["values"]["localFilesEnabled"]["state"] == "read-only"
        commands = SettingsCommands(native)
        params = {"target": "nod~account", "operation": "update",
                  "arguments": {"revision": initial["revision"], "changes": {"hourCycle": "h23"}}}
        assert await commands.handle(None, params) == {"saved": True}
        try:
            await commands.handle(None, params)
        except RpcError as exc:
            assert exc.data["status"] == 409
        else:
            raise AssertionError("an outdated Nod revision accepted a write")
        assert native.writes == [("/api/preferences", {"hourCycle": "h23"})]

    asyncio.run(scenario())


def test_nod_scheduled_task_uses_native_finished_rule_and_hosted_chat():
    from connections.nod.scheduled import task_fields

    common = {"id": MESSAGE, "title": "Check trail access", "createdAt": STAMP, "now": "Check the gate",
              "messageId": CARD, "waitingFor": [{"who": "Ranger", "via": "Email"}]}
    failed = task_fields({**common, "status": "failed"}, THREAD)
    done = task_fields({**common, "status": "done", "result": "The gate is open.", "closedAt": STAMP}, THREAD)
    assert failed["group"] == "Open tasks" and failed["statusLabel"] == "Failed"
    assert failed["chat"] == f"nod~{THREAD}"
    assert failed["waitingFor"] == ["Ranger · Email"]
    assert done["group"] == "Finished" and done["result"] == "The gate is open."


def test_nod_scheduled_actions_open_the_existing_chat_with_native_openings():
    from connections.nod.bridge import NodBridge

    class Native:
        calls = []

        async def state_read(self):
            return {"threadId": THREAD, "configuration": {"llmReady": True}, "messages": [], "turns": []}

        async def request(self, method, path, body):
            self.calls.append((method, path, body))
            return {"threadId": THREAD, "turnId": TURN, "messageId": MESSAGE}

    async def scenario():
        native = Native()
        host = Host(token="x", server_info={"name": "Nod test", "version": "0.9.8"})
        NodBridge(host, native, "scratch")
        handler = host.requests["x-saint-elmo/ask"]
        for opening, text in (
            ("schedule", "Help me create a schedule. Ask me one question at a time to work out what to do and when."),
            ("rules", "Show my rules"),
        ):
            assert await handler(None, {"operation": "open", "target": None, "arguments": {"opening": opening}}) == {
                "chat": f"nod~{THREAD}",
            }
            method, path, body = native.calls[-1]
            assert (method, path) == ("POST", "/api/messages")
            assert body["threadId"] == THREAD and body["text"] == text
        assert len({call[2]["clientMessageId"] for call in native.calls}) == 2

    asyncio.run(scenario())


def test_nod_rules_still_project_the_owner_preferences_without_write_commands():
    from connections.nod.projection import inventory_rows

    class Native:
        async def request(self, method, path):
            assert (method, path) == ("GET", "/api/preferences")
            return {"rules": "- Ask before sending.\n  This applies to any account.\n- Keep replies short.\n"}

    rows = asyncio.run(inventory_rows(Native(), {}, "scratch", {"instructionRule"}))["rows"]
    assert [row["fields"]["text"] for row in rows] == [
        "Ask before sending.\n  This applies to any account.",
        "Keep replies short.",
    ]
    assert not {"settings.nod.createRule", "settings.nod.editRule", "settings.nod.deleteRule",
                "automations.nod.create", "automations.nod.forecast"} & APPS["nod"].commands


def test_nod_schedule_timing_translates_calendar_values_and_rejects_clock_changes():
    import pytest

    from connections.nod.timing import timing_input
    from saint_elmo_kit.host import RpcError

    assert timing_input({"frequency": "monthly", "monthDay": "31", "timeZone": "Europe/Lisbon", "time": "09:00"}) == {
        "cron": "0 9 31 * *", "timeZone": "Europe/Lisbon",
    }
    assert timing_input({"frequency": "custom", "timeZone": "Europe/Lisbon"}) == {"timeZone": "Europe/Lisbon"}
    once = {"frequency": "once", "timeZone": "Europe/Lisbon", "time": "01:30"}
    with pytest.raises(RpcError, match="does not occur"):
        timing_input({**once, "date": "2026-03-29"})
    with pytest.raises(RpcError, match="occurs twice"):
        timing_input({**once, "date": "2026-10-25"})
