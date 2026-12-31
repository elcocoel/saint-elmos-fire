"""The charts and small pages an app's tool gives back: the one form (saint_elmo_kit/pages.py), Orca's rows in it, and the
address Hermes opens beside a chat. No app runs here."""

from __future__ import annotations

import asyncio

import pytest

from fire_engine.connections import LIBRARY_DIR
from fire_engine.orca_chat import orca_passthrough
from saint_elmo_kit import pages
from saint_elmo_kit.host import RpcError

URI = "ui://garden/beds"
REPLY = {"contents": [{"uri": URI, "mimeType": "text/html; profile=mcp-app", "text": "<p>Beds</p>",
                       "_meta": {"ui": {"csp": {"connectDomains": ["https://example.com", "http://127.0.0.1:8848", "http://2130706433", "https://*"],
                                                "frameDomains": ["https://example.com"]}}}}]}


def store(tmp_path, asked):
    async def read(record, uri):
        asked.append(("read", record["server"], uri))
        return REPLY

    async def call(record, tool, given, confirmed):
        asked.append(("call", record["server"], tool, given))
        if tool == "water" and not confirmed:
            raise pages.Asks
        return {"content": [{"type": "text", "text": "done"}], "secret": 1}
    return pages.Pages(tmp_path, read, call)


def test_a_page_is_read_once_and_kept_for_the_old_chat(tmp_path):
    asked = []
    kept = store(tmp_path, asked)
    record = kept.keep("one", "garden", "show", URI, {"title": "Mine"}, {"content": [{"type": "text", "text": "shown"}]})
    assert pages.in_result(pages.of_result(record)) == record.as_uri()
    for _ in range(2):
        said = asyncio.run(kept.answer("one", record, {}))
    assert asked == [("read", "garden", URI)]
    assert said["html"] == "<p>Beds</p>" and said["input"] == {"title": "Mine"} and said["result"]["content"][0]["text"] == "shown"
    assert said["csp"] == {"connectDomains": ["https://example.com"]}  # never this machine, never everything, no frames
    with pytest.raises(RpcError):
        asyncio.run(kept.answer("another", record, {}))


def test_a_pages_button_asks_its_own_server_and_the_user_first(tmp_path):
    asked = []
    kept = store(tmp_path, asked)
    record = kept.keep("one", "garden", "show", URI, {}, {}, REPLY)
    ask = {"name": "water", "arguments": {"bed": "Beans"}}
    assert asyncio.run(kept.answer("one", record, {"call": ask})) == {"confirm": {"tool": "water"}}
    said = asyncio.run(kept.answer("one", record, {"call": {**ask, "confirmed": True, "server": "another"}}))
    assert said == {"value": {"content": [{"type": "text", "text": "done"}]}}
    assert {row[1] for row in asked} == {"garden"}


def test_only_a_page_of_the_standard_is_kept(tmp_path):
    kept = store(tmp_path, [])
    assert kept.keep("one", "garden", "show", "https://example.com", {}, {}) is None
    assert pages.document({"contents": [{"uri": URI, "mimeType": "text/html", "text": "<p>"}]}, URI) is None


def test_orcas_row_names_its_page_and_not_where_orca_keeps_it():
    def body(path):
        return orca_passthrough({"itemId": "t1", "body": {"kind": "tool-call", "name": "show", "mcpApp": {
            "snapshotPath": path, "documentPath": "/kept/page.html", "server": "Garden", "prefersBorder": True}}})["body"]
    page = body("/kept/one.json")["page"]
    assert (page["id"], page["server"]) == ("t1", "Garden")
    assert "mcpApp" not in body("/kept/one.json") and "/kept" not in str(page)
    assert body("/kept/two.json")["page"]["version"] != page["version"]


def test_a_page_hermes_opens_is_a_link_once_a_turn(monkeypatch):
    monkeypatch.syspath_prepend(str(LIBRARY_DIR / "hermes"))
    import gateway_client

    client, shown = gateway_client.HermesClient(), []
    client.attached["one"] = gateway_client.Attached("one", epoch="e", followed=True)
    client.on_update = lambda update: shown.append(update["update"]["content"]["text"])
    for number, url in enumerate(("https://example.com/a", "https://example.com/a", "/a/file.html", "javascript:alert(1)", "http://localhost:3000/"), 1):
        client.event({"type": "preview.open", "session_id": "one", "replay_epoch": "e", "seq": number, "payload": {"url": url, "label": ""}})
    client.event({"type": "preview.close", "session_id": "one", "replay_epoch": "e", "seq": 9, "payload": {"url": ""}})
    assert shown == ["<https://example.com/a>", "<http://localhost:3000/>"]
