"""Codex's own "/" commands and skills in a chat connected directly: they are in the "/" list, and a sent one does what it does
in Codex's terminal. And what Codex says itself about a chat, as the notice every app's chats have for it. The fake sends what
codex-cli 0.180.0 sends."""

from __future__ import annotations

import asyncio
import subprocess

from test_codex_reasoning import OLD, _read
from test_codex_steer import _until_said
from test_connections import _log, _new_chat, root  # noqa: F401


async def _sent(lane, chat, words):
    """The rows a message adds once its turn is over: (kind or role, words)."""
    before = {item["itemId"] for item in (await lane.history(chat))["items"]}
    receipt = await lane.send(chat, words)
    assert receipt.ok, receipt.error
    for _ in range(150):
        page = await lane.history(chat)
        rows = [item["body"] for item in page["items"] if item["itemId"] not in before]
        if rows and not page["working"]:
            return [(row.get("presentation") or row.get("tone") or row.get("role"), row["text"] if row["kind"] == "status" else row["blocks"][0]["text"].strip())
                    for row in rows if row["kind"] in ("status", "message")]
        await asyncio.sleep(0.1)
    raise AssertionError(page)


def test_a_sent_command_does_what_it_does_in_codex(root):  # noqa: F811
    calls = root / "codex-calls.jsonl"

    async def use(homes, lane):
        chat, client = await _new_chat(homes, "codex", root), homes.connected("codex").link.client
        for one in (chat, OLD):
            listed = (await client.request("x-saint-elmo/composerPrompts", {"operation": "list", "target": one, "arguments": {}}))["commands"]
            names = [row["name"] for row in listed]
            assert {"compact", "review", "init", "plan", "diff", "status", "mcp", "ps", "stop", "rename", "goal", "count-notes"} == set(names)
        said = {words: await _sent(lane, chat, words) for words in (
            "/compact", "/review", "/review the words only", "/ps", "/stop", "/mcp", "/diff", "/rename", "/rename The notes", "/status",
            "/count-notes now", "/no-such-command", "/plan", "/plan and count", "/init")}
        return said

    said = _read(root, use, FAKE_LOG=str(calls))
    answers = {words: rows[1:] for words, rows in said.items()}
    assert all(rows[0] == ("user", words) for words, rows in said.items()), "the user's own words stay as they sent them"
    assert answers["/compact"] == [("compaction", "Context compacted")]
    review = [("notice", ">> Code review started: current changes <<"), ("notice", "<< Code review finished >>"), ("assistant", "One small thing.")]
    assert answers["/review"] == answers["/review the words only"] == review
    assert answers["/ps"] == [("notice", "No background terminals running.")]
    assert answers["/stop"] == [("notice", "Stopping all background terminals.")]
    assert answers["/mcp"] == [("notice", "No MCP servers configured.")]
    assert answers["/diff"] == [("notice", "`/diff` — not inside a git repository")]
    assert answers["/rename"] == [("warning", "Thread name cannot be empty.")] and answers["/rename The notes"] == []
    [(look, status)] = answers["/status"]
    assert look == "command-output" and "Model:" in status and "Thread name:  The notes" in status and "Plan" not in status
    assert answers["/no-such-command"] == [("assistant", "ok: /no-such-command")], "words Codex knows nothing of are words"
    assert answers["/plan"] == [] and answers["/plan and count"] == [("assistant", "ok: and count")]

    sent = [row for row in _log(calls) if "method" in row]
    of = lambda method: [row["params"] for row in sent if row["method"] == method]  # noqa: E731
    assert [one["target"] for one in of("review/start")] == [{"type": "uncommittedChanges"}, {"type": "custom", "instructions": "the words only"}]
    assert "The notes" in [one["name"] for one in of("thread/name/set")] and len(of("thread/backgroundTerminals/clean")) == 1
    skill, _, plan, init = of("turn/start")
    assert skill["input"] == [{"type": "text", "text": "$count-notes now"},
                              {"type": "skill", "name": "count-notes", "path": "/skills/count-notes/SKILL.md"}]
    assert plan["collaborationMode"]["mode"] == "plan" and init["input"][0]["text"].startswith("Generate a file named AGENTS.md")


def test_a_command_sent_while_codex_works_waits_for_its_turn(root):  # noqa: F811
    async def use(homes, lane):
        chat = await _new_chat(homes, "codex", root)
        assert (await lane.send(chat, "wait")).ok
        await _until_said(lane, chat, "Working.")
        assert (await lane.send(chat, "/ps")).ok
        for _ in range(50):
            if waiting := (await lane.history(chat))["queuedMessages"]:
                break
            await asyncio.sleep(0.1)
        assert (await lane.send(chat, "go on")).ok
        await _until_said(lane, chat, "Seen.")
        return [card["body"]["blocks"][0]["text"] for card in waiting]

    assert _read(root, use, FAKE_LOG=str(root / "codex-calls.jsonl")) == ["/ps"]
    assert [row["params"]["input"][0]["text"] for row in _log(root / "codex-calls.jsonl") if row.get("method") == "turn/steer"] == ["go on"]


def test_the_diff_has_what_is_staged_what_is_not_and_what_is_new(root):  # noqa: F811
    git = lambda *args: subprocess.run(["git", "-C", str(root), "-c", "user.name=T", "-c", "user.email=t@example.com", *args], check=True, capture_output=True)  # noqa: E731

    async def use(homes, lane):
        chat = await _new_chat(homes, "codex", root)
        (root / ".gitignore").write_text("*\n!one.md\n!two.md\n!.gitignore\n")
        (root / "one.md").write_text("one\n")
        git("init", "-q"), git("add", "one.md", ".gitignore"), git("commit", "-qm", "one")
        nothing = await _sent(lane, chat, "/diff")
        (root / "one.md").write_text("one more\n")
        git("add", "one.md")
        (root / "one.md").write_text("one more again\n")
        (root / "two.md").write_text("two\n")
        return nothing[1:], await _sent(lane, chat, "/diff")

    nothing, (_, (look, diff)) = _read(root, use)
    assert nothing == [("notice", "No changes detected.")]
    assert look == "command-output" and all(line in diff for line in ("+one more\n", "+one more again\n", "+two"))


def test_what_codex_says_itself_stays_in_the_chat(root):  # noqa: F811
    async def use(homes, lane):
        chat = await _new_chat(homes, "codex", root)
        return await _sent(lane, chat, "warn me")

    assert _read(root, use) == [("user", "warn me"), ("notice", "model rerouted: one -> two"), ("warning", "This was routed to two."),
                                ("assistant", "ok: warn me")], "in its own words, but not that its own review said yes"


async def _goal_rows(lane, chat, until):
    """The chat's rows once ``until`` is among them: (role or look, words, the goal the row carries)."""
    for _ in range(150):
        page = await lane.history(chat)
        rows = [(body.get("tone") or body.get("role"), body["text"] if body["kind"] == "status" else body["blocks"][0]["text"].strip() if body["blocks"] else "",
                 body.get("threadGoal")) for body in (item["body"] for item in page["items"]) if body["kind"] in ("status", "message")]
        if any(until in words for _, words, _ in rows):
            return [row for row in rows if row[1]], page
        await asyncio.sleep(0.1)
    raise AssertionError(rows)


def test_a_goal_shows_as_codex_has_it_with_the_turns_codex_runs_for_it(root):  # noqa: F811
    async def use(homes, lane):
        chat = await _new_chat(homes, "codex", root)
        assert await lane.goal(chat) == {"current": None}
        assert (await lane.send(chat, "/goal Count the notes")).ok
        rows, _ = await _goal_rows(lane, chat, "Goal complete")
        after = await lane.goal(chat)
        return rows, after, await _sent(lane, chat, "/goal"), await _sent(lane, chat, "/goal pause")

    rows, after, shown, _ = _read(root, use)
    goal = {"objective": "Count the notes", "status": "active"}
    assert rows[:3] == [("user", "/goal Count the notes", None), ("notice", "Goal active\nObjective: Count the notes", {"state": "set", "goal": goal}),
                        ("assistant", "Round one.", None)]
    assert rows[3:] == [("assistant", "Round two.", None), ("notice", "Goal complete\nObjective: Count the notes Time: 1m.", {"state": "cleared"})]
    assert after == {"current": None}, "a goal that is reached is over"
    [_, (look, words)] = shown
    assert look == "command-output" and "Status:" in words and "complete" in words and "1.02K" in words


def test_a_goal_that_runs_is_paused_and_cleared_at_once_and_takes_words(root):  # noqa: F811
    async def use(homes, lane):
        chat = await _new_chat(homes, "codex", root)
        with_goal = lane.change_goal
        try:
            await with_goal(chat, {"kind": "status", "status": "paused"})
        except Exception as exc:  # noqa: BLE001
            none = str(exc)
        await with_goal(chat, {"kind": "set", "objective": "wait for the notes"})
        await _goal_rows(lane, chat, "Working.")
        await with_goal(chat, {"kind": "status", "status": "paused"})
        paused, page = await _goal_rows(lane, chat, "Goal paused")
        assert (await lane.send(chat, "/goal resume")).ok
        await _goal_rows(lane, chat, "/goal resume")
        resumed = await lane.goal(chat)
        await with_goal(chat, {"kind": "clear"})
        cleared, _ = await _goal_rows(lane, chat, "Goal cleared")
        return none, paused[-1], page["working"], resumed, cleared[-1]

    none, paused, working, resumed, cleared = _read(root, use)
    goal = {"objective": "wait for the notes", "status": "paused"}
    assert none == "No goal is set. Use `/goal <objective>` to create one."
    assert paused == ("notice", "Goal paused\nObjective: wait for the notes", {"state": "set", "goal": goal}) and working
    assert resumed == {"current": {**goal, "status": "active"}}, "a command about the goal doesn't wait for the turn to end"
    assert cleared == ("notice", "Goal cleared", {"state": "cleared"})
