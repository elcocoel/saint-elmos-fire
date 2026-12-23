"""The Orca composer settings adapter uses the host's typed mutations."""

import json

import pytest

from fire_engine.orca_composer import permission_default, session_option_pick


@pytest.mark.parametrize(("launch", "legacy", "expected"), [
    ({"agentPermission": {"default": "full-access", "overrides": {"codex": "ask"}}}, "full-access", "ask"),
    ({"agentPermission": {"default": "own"}}, "full-access", "own"),
    ({"agentPermission": {"default": "accept-edits"}}, "full-access", "ask"),
    ({}, "full-access", "full-access"),
])
def test_permission_default(launch, legacy, expected):
    assert permission_default("codex", launch, legacy) == expected


def test_effort_default_adopts_the_selected_model():
    models = [{"id": "pick", "efforts": [{"value": "high"}]}]
    assert session_option_pick(models, "effort", "pick", "high") == {
        "modelId": "pick", "optionId": "effort", "value": "high",
    }
    with pytest.raises(ValueError):
        session_option_pick(models, "effort", "pick", "other")


# ── an item's full text: a diff's patch and an edit's input ─────────────────────────

class _Rpc:
    def __init__(self, items):
        self.items = items

    async def call(self, method, params, timeout_s=8.0):
        assert method == "agentSession.item"
        return {"ok": True, "result": {"item": self.items.get(params["itemId"])}}


def _client(items, home=False):
    from types import SimpleNamespace

    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from fire_engine import orca_composer

    app = FastAPI()
    lane = SimpleNamespace(_require_allowed=lambda session: None, _chat=SimpleNamespace(rpc=_Rpc(items)),
                           layers=SimpleNamespace(names_home=lambda session: home))
    app.state.lane = lane
    app.state.chat_voices = SimpleNamespace(state_root=__import__("pathlib").Path("/nonexistent"))
    orca_composer.mount(app)
    orca_composer.mount_item(app, lane)
    return TestClient(app)


PATCH = "--- a/x.py\n+++ b/x.py\n@@ -1 +1 @@\n-a\n+b\n"
ITEMS = {
    "d1": {"itemId": "d1", "body": {"kind": "diff", "path": "/r/x.py",
                                    "patch": {"head": PATCH, "byteLength": len(PATCH), "truncated": True}}},
    "e1": {"itemId": "e1", "body": {"kind": "tool-call", "name": "Edit",
                                    "input": {"file_path": "/r/x.py", "old_string": "a" * 3000, "new_string": "b"},
                                    "output": {"head": "ok", "truncated": False}}},
}


def test_item_reads_a_diffs_patch():
    answer = _client(ITEMS).get("/api/orca/composer/s/item", params={"itemId": "d1"})
    assert answer.json() == {"text": PATCH, "partial": True}


def test_item_reads_an_edits_whole_input_on_request():
    client = _client(ITEMS)
    full = client.get("/api/orca/composer/s/item", params={"itemId": "e1", "part": "input"}).json()
    assert full["partial"] is False and json.loads(full["text"])["old_string"] == "a" * 3000
    # Without the part, a call still answers with its output, as before.
    assert client.get("/api/orca/composer/s/item", params={"itemId": "e1"}).json() == {"text": "ok", "partial": False}
    assert client.get("/api/orca/composer/s/item", params={"itemId": "d1", "part": "input"}).status_code == 404
    assert client.get("/api/orca/composer/s/item", params={"itemId": "e1", "part": "other"}).status_code == 404
    assert _client(ITEMS, home=True).get("/api/orca/composer/s/item", params={"itemId": "e1", "part": "input"}).status_code == 404
