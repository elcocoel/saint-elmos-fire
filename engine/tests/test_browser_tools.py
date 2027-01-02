"""What an agent hears from Fire's browser tools: an argument by another name, one that is wrong, what its action did, a file."""
import asyncio
import json
import time
from types import SimpleNamespace

from fire_engine import browser_mcp
from fire_engine.browser import pages


def helper(monkeypatch, tmp_path, *answers, said=None):
    """The helper answers these, one a call; ``asked`` keeps what it was given."""
    asked, left = [], list(answers)

    def run(argv, *, input, stdout, **_):
        asked.append((argv[3], json.loads(input)))
        stdout.write(json.dumps(left.pop(0)).encode())

    monkeypatch.setattr(browser_mcp, "subprocess", SimpleNamespace(run=run, TimeoutExpired=TimeoutError))
    monkeypatch.setattr(browser_mcp, "_ready", lambda _chat: {"folder": str(tmp_path), "helper": "helper", "sockets": str(tmp_path)})
    monkeypatch.setattr(browser_mcp.window_mcp, "own_chat", lambda: "chat")
    monkeypatch.setattr(browser_mcp.window_mcp, "_connection", lambda: ("http://127.0.0.1:1", {}))
    monkeypatch.setattr(browser_mcp.window_mcp, "post", lambda *_: said or {})
    return asked


def words(answer):
    return "\n".join(part["text"] for part in answer["content"])


def told(text, **more):
    return {"content": [{"type": "text", "text": text}], "isError": False, **more}


def test_an_argument_by_the_name_other_tools_give_it_is_taken(monkeypatch, tmp_path):
    asked = helper(monkeypatch, tmp_path, *[told("ok")] * 4)
    browser_mcp.call_tool("browser_fill", {"ref": "e4", "value": "Cygnet"})
    browser_mcp.call_tool("browser_select", {"ref": "e6", "value": "3"})
    browser_mcp.call_tool("browser_wait_for_text", {"text": "ready"})
    browser_mcp.call_tool("browser_click", {"selector": "#next", "ref": "e2"})
    assert [given for _tool, given in asked] == [{"selector": "e4", "text": "Cygnet"}, {"selector": "e6", "values": ["3"]},
                                                 {"text": "ready"}, {"selector": "#next", "ref": "e2"}]


def test_a_call_that_never_ran_says_so(monkeypatch, tmp_path):
    helper(monkeypatch, tmp_path, {"error": {"code": -32602, "message": "Unknown argument(s) for agent_browser_click: foo. Tool arguments: selector. Shared arguments every tool accepts: session."}})
    answer = browser_mcp.call_tool("browser_click", {"foo": "e2"})
    assert answer["isError"] and words(answer) == "Unknown argument(s) for browser_click: foo. Tool arguments: selector."


def test_an_action_says_what_changed_what_the_page_says_and_where_a_file_is(monkeypatch, tmp_path):
    helper(monkeypatch, tmp_path, told("Clicked e2\n\nobservation r7 unchanged\nnetwork: waited 101ms for 1 request(s)"), told("{\n  \"data\": {}}"),
           said={"words": ["Boat name is missing"], "files": [{"name": "a.csv", "path": "/there/a.csv"}, {"name": "b.zip", "path": None}]})
    assert words(browser_mcp.call_tool("browser_click", {"selector": "e2"})) == (
        "Clicked e2\n\nNo control was added, removed or given another value.\nThe page says: Boat name is missing\nDownloaded a.csv: /there/a.csv\nStill downloading b.zip.")
    assert words(browser_mcp.call_tool("browser_dialog_accept", {})).startswith("Done.")


def test_a_date_field_is_one_field_and_what_a_field_offers_is_said(monkeypatch, tmp_path):
    helper(monkeypatch, tmp_path, told(
        'Clicked e3\n\nobservation r5 full\n- heading "Trip" [level=1, ref=e1]\n- spinbutton "Dag Dag" [ref=e13]: 14\n- spinbutton "Måned Måned" [ref=e14]: 3\n'
        '- spinbutton "År År" [ref=e15]: 2027\n- button "Vis kalender Vis kalender" [ref=e7]\n- spinbutton "Guests" [ref=e8]: 2\n- spinbutton "Rooms" [ref=e9]: 1\n- button "Next" [ref=e2]'),
        said={"offers": ["Netherlands", "New Zealand"]})
    assert words(browser_mcp.call_tool("browser_click", {"selector": "e3"})) == (
        'Clicked e3\n\n- heading "Trip" [level=1, ref=e1]\n- date or time field [ref=e13]: 14 3 2027 (fill it whole: 2027-01-31, 14:30)\n'
        '- spinbutton "Guests" [ref=e8]: 2\n- spinbutton "Rooms" [ref=e9]: 1\n- button "Next" [ref=e2]\n'
        "The field offers, to click ([role=option]): Netherlands | New Zealand")


def test_a_page_it_is_new_on_comes_with_its_text_or_its_length(monkeypatch, tmp_path):
    for said, heard in (({"text": "20% off", "size": 7}, "The page reads:\n20% off"), ({"text": None, "size": 91000}, "The page has 91,000 characters of text too: browser_get_text.")):
        helper(monkeypatch, tmp_path, told("Prices\n\nobservation r1 full\n- heading \"Prices\""), said=said)
        assert words(browser_mcp.call_tool("browser_open", {"url": "http://a.test"})) == f'Prices\n\n- heading "Prices"\n{heard}'


def test_a_long_page_is_cut_and_says_how_to_read_on(monkeypatch, tmp_path):
    page = "\n".join(f"line {number}" for number in range(5000))
    asked = helper(monkeypatch, tmp_path, *[told(page)] * 3)
    whole = words(browser_mcp.call_tool("browser_get_text", {}))
    assert len(whole) < browser_mcp.MOST + 200 and whole.endswith("Use find for the lines with a word, or selector for a part.")
    assert words(browser_mcp.call_tool("browser_get_text", {"find": "LINE 4321"})) == "line 4320\nline 4321\nline 4322"
    assert "No line" in words(browser_mcp.call_tool("browser_get_text", {"find": "zebra"}))
    assert asked[0][1] == {"selector": "body"} == asked[1][1]


def test_every_tool_takes_what_its_list_says():
    for tool in browser_mcp.tools():
        takes = tool["inputSchema"]
        assert set(takes.get("required") or []) <= set(takes["properties"]), tool["name"]


def test_an_agent_hears_of_a_file_its_own_call_began_under_its_own_name_and_of_no_other(tmp_path):
    async def run():
        browser = pages.Browser(tmp_path)
        (tmp_path / "downloads").mkdir()
        mine, other = pages.ChatPage(browser, "mine"), pages.ChatPage(browser, "other")
        mine.targets, other.targets, browser.chats = ["A"], ["B"], {"mine": mine, "other": other}

        def begin(guid, name, frame):
            (tmp_path / "downloads" / guid).write_text(name)
            browser._event("Browser.downloadWillBegin", {"guid": guid, "frameId": frame, "suggestedFilename": name}, None)

        def end(guid, state="completed"):
            browser._event("Browser.downloadProgress", {"guid": guid, "state": state}, None)

        begin("11111111-a", "old.csv", "A"), end("11111111-a")
        browser.downloads["11111111-a"]["began"] -= 60  # the person's own, a minute ago
        begin("22222222-b", "../report.csv", "A"), begin("33333333-c", "theirs.csv", "B"), end("33333333-c")
        begin("44444444-d", "stopped.csv", "A"), end("44444444-d", "canceled")
        asyncio.get_running_loop().call_later(0.1, end, "22222222-b")
        files = (await mine.said(1, False))["files"]
        assert files == [{"name": "report.csv", "path": str(tmp_path / "downloads" / "22222222" / "report.csv")}]
        assert browser.downloaded("22222222-b")[0].read_text() == "../report.csv"
        browser.downloads["22222222-b"]["began"] = time.monotonic() - 60
        assert (await mine.said(1, False))["files"] == []

    asyncio.run(run())
