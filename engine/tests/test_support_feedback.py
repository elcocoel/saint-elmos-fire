"""The report's exchange (fire_engine/support_feedback.py): opened and sent by the person alone, exactly as it was shown,
once, to one address; nothing of it is kept."""
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from fire_engine import support_feedback
from fire_engine.support_feedback import RELEASED, endpoint, inbox, mount

INBOX, REPORT = "https://support.invalid/fire", "/api/help/report"
AGENT = {"Authorization": "Bearer agent"}


def support(tmp_path, *, fail=False, destination=INBOX):
    calls, reads = [], []
    app = FastAPI()
    app.state.lane = SimpleNamespace(allowed=None)
    app.state.chat_voices = SimpleNamespace(state_root=tmp_path)

    def transport(address, payload):
        calls.append((address, payload))
        if fail:
            raise OSError("scratch transport failed")

    async def facts(_app, browser=None):
        reads.append(browser)
        return {"format": 3, "createdAt": f"2026-12-29T10:0{len(reads)}Z"}

    mount(app, destination=destination, transport=transport, facts=facts)
    return TestClient(app), calls, reads


def test_the_person_sends_what_was_shown_once_and_nothing_is_kept(tmp_path):
    client, calls, reads = support(tmp_path)
    assert reads == []  # nothing read before it is opened
    opened = client.post(REPORT, json={"microphone": "granted"}).json()
    assert reads == ["granted"] and opened["destination"] == INBOX and calls == []
    assert opened["report"].startswith("# Fire report\n\n- **Made:** 2026-12-29 10:01 UTC\n")
    client.get("/api/help/facts")  # an agent reads newer facts: what the person was shown is what goes
    said = {"id": opened["id"], "message": "Speech is slow", "confirmed": True}
    assert client.post(f"{REPORT}/send", json={**said, "confirmed": False}).status_code == 422
    assert client.post(f"{REPORT}/send", json={**said, "facts": {"more": 1}}).status_code == 422
    assert client.post(f"{REPORT}/send", json=said).json() == {"sent": True}
    assert calls == [(INBOX, {"message": "Speech is slow\n\n" + opened["report"], "facts": {"format": 3}})]
    assert client.post(f"{REPORT}/send", json=said).status_code == 409 and len(calls) == 1
    assert list(tmp_path.iterdir()) == []


def test_where_to_answer_goes_only_when_it_is_filled_in(tmp_path):
    client, calls, _ = support(tmp_path)

    def send(**fields):
        return client.post(f"{REPORT}/send", json={"id": client.post(REPORT).json()["id"], "message": "Broken", "confirmed": True, **fields})
    assert send(answerTo="  ").status_code == 200 and "answerTo" not in calls[-1][1]
    assert send(answerTo=" me@example.com ").status_code == 200 and calls[-1][1]["answerTo"] == "me@example.com"
    assert send(answerTo="me").json() == {"detail": "Check the email"}
    assert send(message=" ").json() == {"detail": "Say what happened"} and send(message="x" * 8001).status_code == 409
    assert len(calls) == 2


def test_an_agent_reads_the_facts_and_nothing_else(tmp_path):
    client, calls, _ = support(tmp_path)
    assert client.get("/api/help/facts", headers=AGENT).json() == {"facts": {"format": 3, "createdAt": "2026-12-29T10:01Z"}}
    opened = client.post(REPORT).json()
    assert client.post(REPORT, headers=AGENT).status_code == 403
    assert client.post(f"{REPORT}/send", headers=AGENT, json={"id": opened["id"], "message": "x", "confirmed": True}).status_code == 403
    assert calls == []


def test_an_answer_that_never_came_is_not_tried_again_by_itself(tmp_path):
    client, calls, _ = support(tmp_path, fail=True)
    said = {"id": client.post(REPORT).json()["id"], "message": "x", "confirmed": True}
    assert client.post(f"{REPORT}/send", json=said).json() == {"detail": "Maybe not sent"}
    assert client.post(f"{REPORT}/send", json=said).status_code == 409 and len(calls) == 1


def test_a_report_goes_nowhere_without_an_inbox(tmp_path, monkeypatch):
    monkeypatch.delenv("FIRE_FEEDBACK_URL", raising=False)
    client, calls, _ = support(tmp_path, destination=None)
    opened = client.post(REPORT).json()
    assert opened["destination"] is None and opened["report"]
    assert client.post(f"{REPORT}/send", json={"id": opened["id"], "message": "x", "confirmed": True}).status_code == 409 and calls == []


def test_only_an_installed_release_has_the_real_address(tmp_path, monkeypatch):
    installed = {"FIRE_PAYLOAD_VERSION": "abc"}
    assert inbox({}) is None and inbox(installed) is None  # this checkout, whatever its environment says
    monkeypatch.setattr(support_feedback, "RELEASE", tmp_path / "release.json")
    support_feedback.RELEASE.write_text("{}")
    assert inbox({}) is None and inbox(installed) == RELEASED == endpoint(RELEASED)
    assert inbox({**installed, "FIRE_FEEDBACK_URL": INBOX}) == INBOX and inbox({**installed, "FIRE_FEEDBACK_URL": ""}) is None


@pytest.mark.parametrize("status", [200, 202, 204])
def test_only_a_200_is_sent(monkeypatch, status):
    class Answer:
        def __enter__(self): return self
        def __exit__(self, *_): return None
    Answer.status = status
    monkeypatch.setattr(support_feedback, "build_opener", lambda *_: SimpleNamespace(open=lambda *_, **__: Answer()))
    if status == 200:
        support_feedback.send_feedback(INBOX, {})
    else:
        with pytest.raises(OSError):
            support_feedback.send_feedback(INBOX, {})


@pytest.mark.parametrize("address", ["http://support.invalid/fire", "https://support.invalid", "https://user:key@support.invalid/x",
                                     "https://support.invalid/x?key=1", "https://support.invalid/x#y", "https:// support.invalid/x", "", None])
def test_only_a_plain_https_address_is_an_inbox(address):
    assert endpoint(address) is None and endpoint(INBOX) == INBOX
