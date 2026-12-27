"""What a connected server (MCP) asks the user in a Claude Code or a Codex chat: a form, or a page to open. Both apps pass it
to Fire, each in its own request; the shared cards show it, and the server hears the user's answer, their no, or a cancel
when the turn stopped or the question was taken back. The shipped bridges run against the fake apps; no tokens, and nothing
opens on this computer."""

from __future__ import annotations

import asyncio
import json

import pytest

from test_acp_bridge import _done
from test_agent_cards import _asked, _item, _said, _talk
from test_connections import _until, root  # noqa: F401 - root is a fixture

APPS = ("claude-code", "codex")
FORM = {"type": "object", "required": ["name"], "properties": {
    "name": {"type": "string", "title": "Name"}, "size": {"type": "string", "enum": ["S", "M"]}, "gift": {"type": "boolean"}}}
MAIL = {**FORM, "properties": {**FORM["properties"], "mail": {"type": "string", "format": "email"}}}
HEARD = "server heard "
PAGE = "https://notes.example/sign-in"


def _form(app: str, schema=FORM, **more) -> str:
    """The message on which the fake app passes on a server's form, in the app's own request."""
    return "SERVER_ASKS " + json.dumps({"mode": "form", "message": "Who is it for?",
                                        "requested_schema" if app == "claude-code" else "requestedSchema": schema, **more})


def _link(app: str, **more) -> str:
    return "SERVER_ASKS " + json.dumps({"mode": "url", "message": "Sign in to Notes", "url": PAGE,
                                        "elicitation_id" if app == "claude-code" else "elicitationId": "e1", **more})


def _page(state: str):
    return lambda body: body["kind"] == "approval" and (body.get("subject") or {}).get("kind") == "url" and body["resolution"]["state"] == state


def _text(body: dict) -> str:
    mine = body["kind"] == "message" and body["role"] == "assistant"
    return "".join(block.get("text") or "" for block in body["blocks"]) if mine else ""


async def _heard(chats, chat, nth: int = 1) -> dict:
    """What the server heard back in turn ``nth``, once that turn is over."""
    page = await _done(chats, chat, nth)
    words = [text for text in (_text(i["body"]) for i in page["items"]) if HEARD in text]
    return {key: value for key, value in json.loads(words[nth - 1].split(HEARD, 1)[1]).items() if value is not None}


@pytest.mark.parametrize("app", APPS)
def test_a_servers_form_is_the_question_card_and_the_server_hears_the_answer(root, app):  # noqa: F811
    async def script(chats, chat, _homes):
        assert (await chats.send(chat, _form(app))).ok
        item = await _item(chats, chat, _asked("pending"), "the form")
        assert item["actionable"]
        name, size, gift = item["body"]["questions"]
        assert name["header"] == "Name" and (name["introduction"], name["question"]) == ("Who is it for?", "Name") and size["question"] == "size" and [o["label"] for o in size["options"]] == ["S", "M"]
        assert await chats.respond_question(chat, item["itemId"], item["revision"], [
            {"questionId": name["id"], "optionIds": [], "other": "Ada"}, {"questionId": size["id"], "optionIds": ["M"], "other": None},
            {"questionId": gift["id"], "optionIds": ["true"], "other": None}]) == {"ok": True}
        assert await _heard(chats, chat) == {"action": "accept", "content": {"name": "Ada", "size": "M", "gift": True}}
        # dismissed: a cancel, never a no the user didn't say
        assert (await chats.send(chat, _form(app))).ok
        item = await _item(chats, chat, _asked("pending"), "the second form")
        assert await chats.respond_question(chat, item["itemId"], item["revision"], None) == {"cancelled": True}
        assert await _heard(chats, chat, 2) == {"action": "cancel"}
        # what the server can do without may stay open, a choice too: it hears the rest
        assert (await chats.send(chat, _form(app, MAIL))).ok
        item = await _item(chats, chat, _asked("pending"), "the third form")
        assert [question.get("optional") for question in item["body"]["questions"]] == [None, True, True, True]
        assert await chats.respond_question(chat, item["itemId"], item["revision"], [
            {"questionId": "name", "optionIds": [], "other": "Ada"}, {"questionId": "size", "optionIds": []},
            {"questionId": "gift", "optionIds": []}, {"questionId": "mail", "optionIds": [], "other": ""}]) == {"ok": True}
        assert await _heard(chats, chat, 3) == {"action": "accept", "content": {"name": "Ada"}}

    _talk(root, app, script)


@pytest.mark.parametrize("app", APPS)
def test_a_yes_or_no_a_server_wants_goes_back_as_one(root, app):  # noqa: F811
    async def script(chats, chat, _homes):
        for nth, picked in enumerate(("accept", "decline"), 1):
            assert (await chats.send(chat, _form(app, {"type": "object", "properties": {}}))).ok
            item = await _item(chats, chat, _asked("pending"), "the question")
            [question] = item["body"]["questions"]
            await chats.respond_question(chat, item["itemId"], item["revision"], [{"questionId": question["id"], "optionIds": [picked], "other": None}])
            assert (await _heard(chats, chat, nth))["action"] == picked

    _talk(root, app, script)


@pytest.mark.parametrize("app", APPS)
def test_a_servers_page_is_the_sign_in_card(root, app):  # noqa: F811
    async def script(chats, chat, _homes):
        for nth, (picked, heard) in enumerate((("decline", "decline"), ("open", "accept")), 1):
            assert (await chats.send(chat, _link(app))).ok
            item = await _item(chats, chat, _page("pending"), "the page's card")
            assert (item["body"]["title"], item["body"]["description"], item["body"]["subject"]) == (
                "Open this page?", "Sign in to Notes", {"kind": "url", "url": PAGE})
            await chats.respond_approval(chat, item["itemId"], item["revision"], picked)
            assert await _heard(chats, chat, nth) == {"action": heard}

    _talk(root, app, script)


def test_claude_code_says_when_the_user_is_through_with_a_page(root):  # noqa: F811
    async def script(chats, chat, _homes):
        assert (await chats.send(chat, _link("claude-code", finished=True))).ok
        item = await _item(chats, chat, _page("pending"), "the page's card")
        await chats.respond_approval(chat, item["itemId"], item["revision"], "open")
        done = await _item(chats, chat, lambda body: _page("resolved")(body) and "completedAt" in body["subject"], "that it is finished")
        assert done["itemId"] == item["itemId"]

    _talk(root, "claude-code", script)


@pytest.mark.parametrize("app", APPS)
def test_a_form_the_server_takes_back_closes_and_the_turn_goes_on(root, app):  # noqa: F811
    async def script(chats, chat, homes):
        assert (await chats.send(chat, _form(app, withdraw=True))).ok
        item = await _item(chats, chat, _asked("pending"), "the form")
        closed = await _item(chats, chat, _asked("resolved"), "the form taken back")
        assert closed["itemId"] == item["itemId"] and not closed["actionable"]
        await _item(chats, chat, _said("server heard nothing" if app == "claude-code" else "The server went on."), "the turn going on")

    _talk(root, app, script)


@pytest.mark.parametrize("app", APPS)
def test_stopping_the_turn_ends_a_servers_question(root, app):  # noqa: F811
    async def script(chats, chat, _homes):
        assert (await chats.send(chat, _form(app))).ok
        await _item(chats, chat, _asked("pending"), "the form")
        await chats.cancel(chat)
        assert not (await _item(chats, chat, _asked("resolved"), "the form ended"))["actionable"]
        log = root / "fake.jsonl"

        def cancelled():
            lines = [json.loads(line) for line in log.read_text().splitlines() if line.endswith("}")] if log.exists() else []
            answers = [m.get("response", {}).get("response") if app == "claude-code" else m.get("result") for m in lines]
            return any(isinstance(a, dict) and a.get("action") == "cancel" for a in answers)
        await _until(cancelled, 10, "the server's cancel")

    _talk(root, app, script, FAKE_LOG=str(root / "fake.jsonl"))


@pytest.mark.parametrize("app", APPS)
def test_a_form_the_card_cannot_hold_is_cancelled_and_nothing_is_guessed(root, app):  # noqa: F811
    async def script(chats, chat, _homes):
        assert (await chats.send(chat, _form(app, {"type": "object", "properties": {"where": {"type": "object"}}}))).ok
        assert await _heard(chats, chat) == {"action": "cancel"}
        assert not [i for i in (await chats.history(chat))["items"] if i["body"]["kind"] in ("question", "approval")]

    _talk(root, app, script)


# ── Codex: may it run a server's tool? The same request as a server's form ──────────────────────────────────────

ASKS_TOOL = {"mode": "form", "message": 'Allow the notes MCP server to run tool "ask"?', "requestedSchema": {"type": "object", "properties": {}},
             "_meta": {"codex_approval_kind": "mcp_tool_call", "persist": ["session", "always"], "tool_name": "ask", "tool_params": {"about": "notes"}}}


def test_codex_asks_before_it_runs_a_servers_tool_and_hears_how_long_the_yes_lasts(root):  # noqa: F811
    async def script(chats, chat, _homes):
        heard = [("accept", {"action": "accept", "content": {}}), ("decline", {"action": "decline"}),
                 ("acceptForSession", {"action": "accept", "content": {}, "_meta": {"persist": "session"}}),
                 ("acceptAlways", {"action": "accept", "content": {}, "_meta": {"persist": "always"}})]
        for nth, (picked, answer) in enumerate(heard, 1):
            assert (await chats.send(chat, "SERVER_ASKS " + json.dumps(ASKS_TOOL))).ok
            item = await _item(chats, chat, lambda b: b["kind"] == "approval" and b["resolution"]["state"] == "pending", "the approval")
            assert item["body"]["title"] == "Use ask from Notes?" and json.loads(item["body"]["detail"]) == {"about": "notes"}
            assert [o["label"] for o in item["body"]["options"]] == [
                "Allow", "Allow for session", "Always allow", "Deny", "Deny and stop"]
            await chats.respond_approval(chat, item["itemId"], item["revision"], picked)
            assert await _heard(chats, chat, nth) == answer
        rows = [i for i in (await chats.history(chat))["items"] if i["body"]["kind"] == "tool-call"]
        assert len(rows) == len(heard), "each call is one row: the approval stands on it"

    _talk(root, "codex", script)


def test_codex_a_helpers_question_shows_in_the_chat_that_started_it(root):  # noqa: F811
    async def script(chats, chat, _homes):
        assert (await chats.send(chat, _form("codex", {"type": "object", "properties": {}}, helper="helper-thread"))).ok
        item = await _item(chats, chat, _asked("pending"), "the helper's question")
        [question] = item["body"]["questions"]
        await chats.respond_question(chat, item["itemId"], item["revision"], [{"questionId": question["id"], "optionIds": ["accept"], "other": None}])
        assert (await _heard(chats, chat))["action"] == "accept"

    _talk(root, "codex", script)


# ── Codex: what a helper agent asks, in the chat that started it ────────────────────────────────────────────────

HELPER = "helper-thread"
COMMAND = {"method": "item/commandExecution/requestApproval", "itemId": "c1", "command": "touch notes.md", "reason": "Write the notes",
           "availableDecisions": ["accept", "acceptForSession", "cancel"]}
EDIT = {"method": "item/fileChange/requestApproval", "itemId": "f1", "edit": "/work/notes.md"}
GRANT = {"method": "item/permissions/requestApproval", "itemId": "p1", "reason": "Reach the web", "permissions": {"network": {"enabled": True}}}
TOOL = {**ASKS_TOOL}
#: when a helper asks: while the chat's own turn runs, just before that turn ends, and after it
WHEN = ({}, {"over": True}, {"late": True})
KINDS = ((COMMAND, "accept", {"decision": "accept"}), (COMMAND, "decline", {"decision": "decline"}), (EDIT, "accept", {"decision": "accept"}),
         (EDIT, "decline", {"decision": "decline"}), (GRANT, "session", {"permissions": GRANT["permissions"], "scope": "session"}),
         (GRANT, "decline", {"permissions": {}, "scope": "turn"}), (TOOL, "accept", {"action": "accept", "content": {}, "_meta": None}))


def _approving(state: str):
    return lambda body: body["kind"] == "approval" and body["resolution"]["state"] == state


def _answers(root) -> list[dict]:
    """What Codex got back for its requests so far."""
    lines = [json.loads(line) for line in (root / "fake.jsonl").read_text().splitlines()] if (root / "fake.jsonl").exists() else []
    return [m.get("result") or m.get("error") for m in lines if "method" not in m and isinstance(m.get("id"), int) and m["id"] >= 10000]


def _at(path: str, access: str) -> dict:
    return {"path": {"type": "path", "path": path}, "access": access}


#: What Codex asks for -> what the card says of it.
MORE_ACCESS = {
    "the network only": ({"network": {"enabled": True}, "fileSystem": None}, "Internet"),
    "folders only": ({"network": {"enabled": False}, "fileSystem": {"read": ["/work/my notes"], "write": ["/work/out", "/work/b.md"], "entries": []}},
                     "Read /work/my notes\nChange /work/out\nChange /work/b.md"),
    "both, each folder named twice": (
        {"network": {"enabled": True}, "fileSystem": {"read": ["/a"], "write": None, "entries": [
            _at("/a", "read"), _at("/b", "write"), _at("/b/keys", "deny"), {"path": {"type": "glob_pattern", "pattern": "/a/**/*.env"}, "access": "read"},
            {"path": {"type": "special", "value": {"kind": "root"}}, "access": "write"}]}},
        "Internet\nRead /a\nChange /b\nNo access to /b/keys\nRead /a/**/*.env\nChange everything"),
    "a path that would pass for another line": ({"fileSystem": {"read": ["/a\nInternet"], "write": None}}, 'Read "/a\\nInternet"'),
    "shapes Fire doesn't know": (
        {"network": {"enabled": True, "hosts": ["a.example"]}, "camera": False, "screen": None, "fileSystem": {"read": ["/a", 7], "run": ["/bin"], "entries": [
            _at("/c", "own"), {**_at("/d", "read"), "until": 5}, {"path": {"type": "special", "value": {"kind": "minimal"}}, "access": "read"}]}},
        ("Internet\nRead /a", {"network": {"hosts": ["a.example"]}, "camera": False, "fileSystem": {"read": [7], "run": ["/bin"], "entries": [
            _at("/c", "own"), {**_at("/d", "read"), "until": 5}, {"path": {"type": "special", "value": {"kind": "minimal"}}, "access": "read"}]}})),
    "a shape Fire knows nothing of": ({"network": "all"}, ("", {"network": "all"})),
}


def test_codex_more_access_says_in_plain_words_all_that_is_asked_for(root):  # noqa: F811
    async def script(chats, chat, _homes):
        for nth, (case, (permissions, shown)) in enumerate(MORE_ACCESS.items(), 1):
            assert (await chats.send(chat, "SERVER_ASKS " + json.dumps({**GRANT, "permissions": permissions}))).ok
            item = await _item(chats, chat, _approving("pending"), case)
            body = item["body"]
            words, unknown = shown if isinstance(shown, tuple) else (shown, None)
            if unknown:  # as it came, on a line of its own under the words
                *lines, last = body["detail"].split("\n")
                assert ("\n".join(lines), json.loads(last)) == (words, unknown), case
            else:
                assert body["detail"] == words, case
            assert (body["title"], [o["id"] for o in body["options"]]) == ("More access?", ["turn", "session", "decline"])
            await chats.respond_approval(chat, item["itemId"], item["revision"], "turn")
            await _until(lambda: len(_answers(root)) == nth, 10, "Codex's answer")
            assert _answers(root)[-1] == {"permissions": permissions, "scope": "turn"}, "what goes back is what Codex asked for"
            await _idle(chats, chat)

    _talk(root, "codex", script, FAKE_LOG=str(root / "fake.jsonl"))


def test_codex_a_command_shows_the_access_it_asks_for_in_the_same_words(root):  # noqa: F811
    cases = {**{case: MORE_ACCESS[case] for case in ("the network only", "folders only", "shapes Fire doesn't know", "a shape Fire knows nothing of")},
             "nothing more": ({"network": None, "fileSystem": None}, None)}

    async def script(chats, chat, _homes):
        for nth, (case, (permissions, shown)) in enumerate(cases.items(), 1):
            assert (await chats.send(chat, "SERVER_ASKS " + json.dumps({**COMMAND, "additionalPermissions": permissions}))).ok
            item = await _item(chats, chat, _approving("pending"), case)
            body = item["body"]
            if shown is None:
                assert body["detail"] == COMMAND["command"]
            else:
                given = json.loads(body["detail"])
                assert list(given) == ["command", "More access"] and given["command"] == COMMAND["command"], case
                words, unknown = shown if isinstance(shown, tuple) else (shown, None)
                if unknown:
                    *lines, last = given["More access"].split("\n")
                    assert ("\n".join(lines), json.loads(last)) == (words, unknown), case
                else:
                    assert given["More access"] == words, case
            assert (body["title"], [o["id"] for o in body["options"]]) == ("Run this?", ["accept", "acceptForSession", "cancel"])
            await chats.respond_approval(chat, item["itemId"], item["revision"], "accept")
            await _until(lambda: len(_answers(root)) == nth, 10, "Codex's answer")
            assert _answers(root)[-1] == {"decision": "accept"}
            await _idle(chats, chat)

    _talk(root, "codex", script, FAKE_LOG=str(root / "fake.jsonl"))


def test_codex_a_file_request_names_the_folder_its_yes_opens(root):  # noqa: F811
    asked = {**EDIT, "reason": "Keep the notes together"}

    async def script(chats, chat, _homes):
        bodies = []
        for nth, more in enumerate(({"grantRoot": "/work/my notes"}, {}, {"grantRoot": None}), 1):
            assert (await chats.send(chat, "SERVER_ASKS " + json.dumps({**asked, "itemId": f"f{nth}", **more}))).ok
            item = await _item(chats, chat, _approving("pending"), f"the request {nth}")
            bodies.append(item["body"])
            await chats.respond_approval(chat, item["itemId"], item["revision"], "acceptForSession")
            await _until(lambda: len(_answers(root)) == nth, 10, "Codex's answer")
            assert _answers(root)[-1] == {"decision": "acceptForSession"}
            await _idle(chats, chat)
        assert (await chats.send(chat, "SERVER_ASKS " + json.dumps({**asked, "itemId": "f4", "edit": None, "grantRoot": "/work/my notes"}))).ok
        unseen = (await _item(chats, chat, _approving("pending"), "a request whose changes Codex didn't send"))["body"]
        assert (json.loads(unseen["detail"]), unseen["decisionReason"]) == ({"More access": "Change /work/my notes"}, "Keep the notes together")
        folder, without, none = bodies
        assert json.loads(folder["detail"]) == {"More access": "Change /work/my notes"}
        assert without["detail"] is None and none["detail"] is None, "without a folder the card stays as it was"
        for body in bodies:
            assert (body["title"], body["decisionReason"]) == ("Change this file?", "Keep the notes together")
            assert body["changes"] == without["changes"] and "+new" in body["changes"][0]["patch"]["head"]
            assert body["options"] == without["options"]
        assert [o["id"] for o in without["options"]] == ["accept", "acceptForSession", "decline", "cancel"]

    _talk(root, "codex", script, FAKE_LOG=str(root / "fake.jsonl"))


@pytest.mark.parametrize("when", WHEN, ids=("running", "ending", "idle"))
def test_codex_a_helpers_approval_is_the_users_to_answer(root, when):  # noqa: F811
    async def script(chats, chat, _homes):
        for nth, (asked, picked, answer) in enumerate(KINDS, 1):
            assert (await chats.send(chat, "SERVER_ASKS " + json.dumps({**asked, **when, "helper": HELPER}))).ok
            item = await _item(chats, chat, _approving("pending"), f"the approval {nth}")
            body = item["body"]
            assert item["actionable"]
            if asked is COMMAND:
                assert (body["title"], body["detail"], body["decisionReason"]) == ("Run this?", "touch notes.md", "Write the notes")
                assert [o["label"] for o in body["options"]] == ["Allow", "Allow for session", "Deny"]
                assert [o["id"] for o in body["options"]] == ["accept", "acceptForSession", "decline"], \
                    "the yeses Codex offers, and a no the chat hears of"
            assert "cancel" not in [o["id"] for o in body["options"]], "the chat would wait on for a helper that is gone"
            if asked is EDIT:
                assert body["title"] == "Change this file?" and "+new" in body["changes"][0]["patch"]["head"]
            if asked is GRANT:
                assert (body["title"], body["decisionReason"], body["detail"]) == ("More access?", "Reach the web", "Internet")
                assert [o["label"] for o in body["options"]] == ["Allow for turn", "Allow for session", "Deny"]
            await chats.respond_approval(chat, item["itemId"], item["revision"], picked)
            await _until(lambda: len(_answers(root)) == nth, 10, "the helper's answer")
            assert _answers(root)[-1] == answer
            await _idle(chats, chat)
        page = await chats.history(chat)
        assert not [i for i in page["items"] if i["body"]["kind"] == "message" and i["body"]["role"] == "user" and not _words(i["body"])]

    _talk(root, "codex", script, FAKE_LOG=str(root / "fake.jsonl"))


def _words(body: dict) -> str:
    return "".join(block.get("text") or "" for block in body["blocks"])


async def _idle(chats, chat) -> dict:
    for _ in range(200):
        page = await chats.history(chat)
        if not page["working"] and not page["actionablePromptIds"]:
            return page
        await asyncio.sleep(0.05)
    raise AssertionError("the chat still works")


@pytest.mark.parametrize("when", WHEN[1:], ids=("ending", "idle"))
def test_codex_a_helpers_question_reaches_the_user_without_a_running_turn(root, when):  # noqa: F811
    async def script(chats, chat, _homes):
        assert (await chats.send(chat, _form("codex", {"type": "object", "properties": {}}, helper=HELPER, **when))).ok
        item = await _item(chats, chat, _asked("pending"), "the helper's question")
        [question] = item["body"]["questions"]
        await chats.respond_question(chat, item["itemId"], item["revision"], [{"questionId": question["id"], "optionIds": ["accept"], "other": None}])
        await _until(lambda: _answers(root), 10, "the helper's answer")
        assert _answers(root)[-1]["action"] == "accept"
        await _idle(chats, chat)  # and the chat goes on as ever
        assert (await chats.send(chat, "reply with exactly: Hello again.")).ok
        await _item(chats, chat, lambda b: "Hello again." in _text(b), "the next answer")

    _talk(root, "codex", script, FAKE_LOG=str(root / "fake.jsonl"))


@pytest.mark.parametrize("when", WHEN, ids=("running", "ending", "idle"))
def test_codex_stop_answers_a_helper_with_a_cancel(root, when):  # noqa: F811
    async def script(chats, chat, _homes):
        assert (await chats.send(chat, "SERVER_ASKS " + json.dumps({**COMMAND, **when, "helper": HELPER}))).ok
        await _item(chats, chat, _approving("pending"), "the approval")
        await chats.cancel(chat)
        await _until(lambda: _answers(root), 10, "the helper's cancel")
        assert _answers(root) == [{"decision": "cancel"}]
        page = await chats.history(chat)
        assert not page["actionablePromptIds"] and not page["working"]

    _talk(root, "codex", script, FAKE_LOG=str(root / "fake.jsonl"))


def test_codex_a_closed_helpers_approval_goes_and_nobody_said_no(root):  # noqa: F811
    async def script(chats, chat, _homes):
        assert (await chats.send(chat, "SERVER_ASKS " + json.dumps({**COMMAND, "late": True, "withdraw": "resolved", "helper": HELPER}))).ok
        await _item(chats, chat, _approving("pending"), "the approval")
        page = await _idle(chats, chat)
        assert not [i for i in page["items"] if i["body"]["kind"] == "approval"]
        assert _answers(root) == []

    _talk(root, "codex", script, FAKE_LOG=str(root / "fake.jsonl"))


def test_codex_a_message_sent_while_only_a_helper_asks_goes_next(root):  # noqa: F811
    async def script(chats, chat, _homes):
        assert (await chats.send(chat, "SERVER_ASKS " + json.dumps({**COMMAND, "late": True, "helper": HELPER}))).ok
        item = await _item(chats, chat, _approving("pending"), "the approval")
        assert (await chats.send(chat, "reply with exactly: Hello again.")).ok
        await chats.respond_approval(chat, item["itemId"], item["revision"], "accept")
        await _item(chats, chat, lambda b: "Hello again." in _text(b), "the next answer")
        assert _answers(root) == [{"decision": "accept"}]

    _talk(root, "codex", script, FAKE_LOG=str(root / "fake.jsonl"))


@pytest.mark.parametrize("when", WHEN, ids=("running", "ending", "idle"))
def test_codex_helpers_that_ask_at_once_each_get_their_own_answer(root, when):  # noqa: F811
    async def script(chats, chat, _homes):
        assert (await chats.send(chat, "SERVER_ASKS " + json.dumps({**COMMAND, **when, "helper": HELPER, "its_helper": "a-helpers-helper"}))).ok
        for _ in range(200):
            page = await chats.history(chat)
            if len(page["actionablePromptIds"]) == 2:
                break
            await asyncio.sleep(0.05)
        first, second = [i for i in page["items"] if _approving("pending")(i["body"])]
        await chats.respond_approval(chat, second["itemId"], second["revision"], "accept")
        await _until(lambda: _answers(root), 10, "the first answer")
        first = next(i for i in (await chats.history(chat))["items"] if i["itemId"] == first["itemId"])
        assert _approving("pending")(first["body"]), "the other still waits"
        await chats.respond_approval(chat, first["itemId"], first["revision"], "decline")
        await _until(lambda: len(_answers(root)) == 2, 10, "both answers")
        assert _answers(root) == [{"decision": "accept"}, {"decision": "decline"}]
        await _idle(chats, chat)

    _talk(root, "codex", script, FAKE_LOG=str(root / "fake.jsonl"))


def test_codex_what_codex_asks_by_itself_in_an_idle_chat_reaches_the_user(root):  # noqa: F811
    async def script(chats, chat, _homes):
        assert (await chats.send(chat, "SERVER_ASKS " + json.dumps({**COMMAND, "late": True}))).ok
        item = await _item(chats, chat, _approving("pending"), "the approval")
        await chats.respond_approval(chat, item["itemId"], item["revision"], "accept")
        await _until(lambda: _answers(root), 10, "the answer")
        assert _answers(root) == [{"decision": "accept"}]
        await _idle(chats, chat)

    _talk(root, "codex", script, FAKE_LOG=str(root / "fake.jsonl"))
