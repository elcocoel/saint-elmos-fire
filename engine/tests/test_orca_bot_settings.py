"""The bot settings bridge (fire_engine/orca_bot_settings.py): what Fire sends to Orca, scoped to the bot the page shows,
and what it reads, with secrets dropped."""
import asyncio
import re
from pathlib import Path

import pytest

from fire_engine.orca_bot_settings import (OWNER_METHODS, OWNER_READS, SettingRefused, home_key, new_bot_models,
                                           read_new_bot, read_settings, scrub, shape_write)

BOT = {"id": "b1", "name": "Scout", "agent": "codex", "folder": "/home/u/.orca/bots/scout",
       "folderWorkspaceId": "fw1", "notifications": {"needsPermission": True, "taskComplete": True,
                                                    "couldNotFinish": True}}


def test_the_sidecar_sends_exactly_the_owner_methods():
    sidecar = (Path(__file__).resolve().parents[1] / "fire_engine" / "orca_live_sidecar.cjs").read_text()
    block = sidecar[sidecar.index("const ownerMethods = new Set(["):]
    block = block[:block.index("])")]
    assert set(re.findall(r"'([\w.]+)'", block)) == set(OWNER_METHODS)


def test_the_sidecar_reads_as_the_owner_only_the_owner_reads():
    sidecar = (Path(__file__).resolve().parents[1] / "fire_engine" / "orca_live_sidecar.cjs").read_text()
    block = sidecar[sidecar.index("const ownerReads = new Set(["):]
    block = block[:block.index("])")]
    assert set(re.findall(r"'([\w.]+)'", block)) == set(OWNER_READS)
    assert not set(OWNER_READS) & set(OWNER_METHODS)  # a read is never a page's owner write


def test_a_bot_write_is_pinned_to_the_routes_bot():
    assert shape_write("bots.update", {"updates": {"paused": True}}, BOT) == {"updates": {"paused": True}, "botId": "b1"}
    with pytest.raises(SettingRefused):
        shape_write("bots.update", {"botId": "other", "updates": {}}, BOT)
    with pytest.raises(SettingRefused):
        shape_write("bots.update", {"updates": {}}, None)


def test_methods_outside_the_list_are_never_sent():
    for method in ("bots.list", "settings.get", "files.delete", "bots.connectors", "terminal.send"):
        with pytest.raises(SettingRefused):
            shape_write(method, {}, BOT)


def test_mute_and_unread_name_only_the_bots_home():
    assert home_key(BOT) == "folder:fw1"
    assert shape_write("ui.setWorkspaceNotificationMuted", {"worktreeId": "folder:fw1", "muted": True}, BOT)
    with pytest.raises(SettingRefused):
        shape_write("ui.setWorkspaceNotificationMuted", {"worktreeId": "folder:other", "muted": True}, BOT)
    assert shape_write("folderWorkspace.update", {"folderWorkspaceId": "fw1", "updates": {"isUnread": True}}, BOT)
    with pytest.raises(SettingRefused):
        shape_write("folderWorkspace.update", {"folderWorkspaceId": "fw1", "updates": {"folderPath": "/"}}, BOT)


def test_files_are_only_the_bots_soul_and_memory():
    for path in ("SOUL.md", "MEMORY.md", "memory/people.md"):
        params = {"worktree": "id:folder:fw1", "relativePath": path, "content": "x"}
        assert shape_write("files.write", params, BOT) == {**params, "expectedExecutionHostId": "local"}
    for path in ("../SOUL.md", "memory/../../x.md", "/etc/passwd", "bot.json", "skills/x/SKILL.md", "memory/x.sh"):
        with pytest.raises(SettingRefused):
            shape_write("files.write", {"worktree": "id:folder:fw1", "relativePath": path, "content": "x"}, BOT)
    with pytest.raises(SettingRefused):  # another workspace
        shape_write("files.write", {"worktree": "id:folder:other", "relativePath": "SOUL.md", "content": "x"}, BOT)


def test_global_settings_are_only_the_bots_switches():
    assert shape_write("settings.update", {"botsEnabled": False}, None) == {"botsEnabled": False}
    with pytest.raises(SettingRefused):
        shape_write("settings.update", {"agentDefaultEnv": {}}, None)
    # Ask before removing access is each Orca window's own preference: Orca's settings.update refuses it.
    with pytest.raises(SettingRefused):
        shape_write("settings.update", {"skipRemoveAccessConfirm": True}, None)


def test_automations_and_chats_are_only_the_bots_own():
    bot = {**BOT, "chatSessionId": "home", "_automations": ["a1"], "_chats": ["home", "side"]}
    assert shape_write("automation.runNow", {"id": "a1"}, bot) == {"id": "a1"}
    with pytest.raises(SettingRefused):
        shape_write("automation.delete", {"id": "a2"}, bot)
    assert shape_write("agentSession.delete", {"sessionId": "side"}, bot) == {"sessionId": "side"}
    for session in ("home", "elsewhere"):  # never the live Home Chat, never another bot's chat
        with pytest.raises(SettingRefused):
            shape_write("agentSession.delete", {"sessionId": session}, bot)


def test_group_rooms_and_new_bots_need_no_bot():
    assert shape_write("bots.groups.create", {"name": "Crew", "botIds": ["b1"]}, None) == {"name": "Crew", "botIds": ["b1"]}


def test_secrets_never_leave_the_engine():
    record = {"slackApps": [{"teamId": "T1", "botToken": "xoxb", "signingSecret": "s"}], "agentDefaultEnv": {"A": "1"},
              "name": "Scout"}
    assert scrub(record) == {"slackApps": [{"teamId": "T1"}], "name": "Scout"}


def test_read_settings_joins_orcas_reads():
    answers = {
        "bots.list": {"bots": [BOT], "botsEnabled": True},
        "ui.get": {"ui": {"notificationsMutedByWorktree": {"folder:fw1": True}}},
        "settings.get": {"settings": {"nativeChatPermissionMode": "auto", "agentDefaultEnv": {"K": "v"}}},
        "bots.tidyUp.get": {"tidyUp": {"setting": {"on": True, "every": "night", "at": "03:00"}}},
        "bots.access.list": {"requests": [{"botId": "b1", "id": "r1"}, {"botId": "b2", "id": "r2"}]},
    }

    async def call(method, params):
        if method not in answers:
            raise RuntimeError("no")
        return answers[method]

    got = asyncio.run(read_settings(call, "b1"))
    assert got["muted"] is True and got["homeKey"] == "folder:fw1"
    assert got["permissionSettings"] == {"nativeChatPermissionMode": "auto"}
    assert got["global"] == {"botsEnabled": True}
    assert got["tidyUp"]["setting"]["every"] == "night"
    assert [row["id"] for row in got["access"]] == ["r1"]
    assert got["tools"] is None
    assert "agentDefaultEnv" not in str(got)
    assert asyncio.run(read_settings(call, "nope")) is None


def test_read_new_bot_is_what_orcas_new_bot_reads():
    answers = {
        "bots.list": {"bots": [BOT], "botsEnabled": True},
        "bots.agentChoices": {"agents": ["claude", "codex", 3], "defaultAgent": "codex", "unavailable": {"pi": "missing"},
                              "newChatAgents": ["codex"]},
        "settings.get": {"settings": {"agentPermissionDefault": "ask", "slackBotToken": "x", "botsEnabled": True}},
        "project.list": {"projects": [{"id": "repo:r1", "displayName": "repo", "badgeColor": "#737373",
                                       "sourceRepoIds": ["r1"], "createdAt": 1}, {"displayName": "no id"}]},
        "repo.list": {"repos": [{"id": "r1", "path": "/home/u/repo", "connectionId": None, "hookSettings": {}}]},
    }

    async def call(method, params):
        if method not in answers:
            raise RuntimeError("no")
        return answers[method]

    got = asyncio.run(read_new_bot(call, "linux"))
    assert got["agentChoices"] == {"agents": ["claude", "codex"], "defaultAgent": "codex", "unavailable": {"pi": "missing"}}
    assert got["hostPlatform"] == "linux" and got["botsEnabled"] is True
    assert got["permissionSettings"] == {"agentPermissionDefault": "ask"}
    assert got["projects"] == [{"id": "repo:r1", "displayName": "repo", "badgeColor": "#737373", "sourceRepoIds": ["r1"]}]
    assert got["repos"] == [{"id": "r1", "connectionId": None}]  # where it runs, never its path
    assert "Token" not in str(got) and "/home/u" not in str(got)

    async def silent(method, params):
        raise RuntimeError("down")

    empty = asyncio.run(read_new_bot(silent, "darwin"))
    assert empty["agentChoices"] is None and empty["projects"] == [] and empty["botsEnabled"] is True


def test_new_bot_models_needs_no_workspace():
    sent = []

    async def call(method, params):
        sent.append((method, params))
        return {"models": [{"id": "opus", "label": "Opus", "isDefault": True, "supportsFastMode": True,
                            "declaredDefaultEffort": "high", "efforts": [{"value": "high", "label": "High"}, {}]},
                           {"label": "no id"}]}

    got = asyncio.run(new_bot_models(call, "claude"))
    assert sent == [("agentSession.modelCatalog", {"agent": "claude", "waitForListing": True})]
    assert got == {"agent": "claude", "models": [{"id": "opus", "label": "Opus", "isDefault": True,
                                                  "efforts": [{"value": "high", "label": "High"}],
                                                  "defaultEffort": "high", "supportsFastMode": True}]}
