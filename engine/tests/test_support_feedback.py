import hashlib
import json
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from fire_engine.support_feedback import endpoint, mount


def support(tmp_path, *, fail=False):
    calls = []
    app = FastAPI()
    app.state.lane = SimpleNamespace(allowed=None)
    app.state.chat_voices = SimpleNamespace(state_root=tmp_path)

    def transport(destination, payload, method="POST"):
        calls.append((destination, payload, method))
        if fail:
            raise OSError("scratch transport failed")
        return "SCRATCH-42"

    mount(app, destination="https://support.invalid/fire", transport=transport)
    return TestClient(app), calls


def test_diagnostics_freezes_reviews_and_deletes_only_the_confirmed_reference(tmp_path):
    client, calls = support(tmp_path)
    route = "/api/help/diagnostics"
    assert client.get(route).json() == {"report": None, "destination": "https://support.invalid/fire"}
    assert client.post(route, json={"action": "create"}).status_code == 422
    assert client.post(route, headers={"Authorization": "Bearer agent"},
                       json={"action": "create", "confirmed": True}).status_code == 403
    result = client.post(route, json={"action": "create", "confirmed": True}).json()["report"]
    file = tmp_path / "support" / "diagnostics.json"
    assert file.stat().st_mode & 0o777 == 0o600
    assert hashlib.sha256(file.read_bytes()).hexdigest() == result["revision"]
    assert json.loads(result["contents"])["application"] == "Fire"
    assert "home" not in json.loads(result["contents"])
    assert client.post(route, json={"action": "discard", "revision": "stale", "confirmed": True}).status_code == 409
    request = {"kind": "diagnostics", "message": "Scratch diagnostics", "diagnosticRevision": result["revision"]}
    reviewed = client.post("/api/help/feedback/review", json=request).json()
    assert reviewed["payload"]["attachments"] == [{"name": result["name"], "contents": result["contents"]}]
    assert reviewed["destination"] == "https://support.invalid/fire"
    assert calls == []
    assert client.post("/api/help/feedback/send", json={"id": reviewed["id"], "confirmed": False}).status_code == 422
    response = client.post("/api/help/feedback/send", json={"id": reviewed["id"], "confirmed": True})
    assert response.json() == {"sent": True, "reference": "SCRATCH-42"}
    assert calls == [("https://support.invalid/fire", reviewed["payload"], "POST")]
    sent = client.get(route).json()["report"]
    assert sent["reference"] == "SCRATCH-42"
    assert sent["status"] == "sent"
    assert client.post("/api/help/feedback/send", json={"id": reviewed["id"], "confirmed": True}).status_code == 409
    assert client.post(route, json={"action": "delete", "confirmed": True, "revision": sent["revision"]}).status_code == 200
    assert calls[-1] == ("https://support.invalid/fire", {"reference": "SCRATCH-42"}, "DELETE")
    assert not file.exists()


def test_feedback_rejects_extra_destinations_and_retains_an_ambiguous_file(tmp_path):
    client, calls = support(tmp_path, fail=True)
    review = "/api/help/feedback/review"
    send = "/api/help/feedback/send"
    body = {"kind": "crash", "message": "Scratch crash\nDetails as typed.", "reference": "TEST-1",
            "attachments": [{"name": "scratch.txt", "contents": "Reviewed\ntext."}]}
    assert client.post(review, json={**body, "destination": "https://other.invalid/"}).status_code == 409
    assert client.post(review, json={**body, "attachments": [{"name": "../private.txt", "contents": "x"}]}).status_code == 409
    draft = client.post(review, json=body).json()
    assert draft["payload"] == body
    assert client.post(send, json={"id": draft["id"], "confirmed": True}).status_code == 502
    assert client.post(send, json={"id": draft["id"], "confirmed": True}).status_code == 409
    assert len(calls) == 1


def test_diagnostics_discard_invalidates_frozen_attachments(tmp_path):
    client, calls = support(tmp_path)
    route = "/api/help/diagnostics"
    file = client.post(route, json={"action": "create", "confirmed": True}).json()["report"]
    draft = client.post("/api/help/feedback/review", json={
        "kind": "feedback", "message": "Scratch note", "diagnosticRevision": file["revision"],
    }).json()
    assert client.post(route, json={"action": "discard", "confirmed": True, "revision": file["revision"]}).status_code == 200
    assert client.post("/api/help/feedback/send", json={"id": draft["id"], "confirmed": True}).status_code == 409
    assert calls == []


def test_feedback_requires_the_configured_https_destination():
    assert endpoint("https://support.invalid/fire") == "https://support.invalid/fire"
    for url in ("http://support.invalid/fire", "https://name:user@support.invalid/fire",
                "https://support.invalid:0/fire", "https://support.invalid/fire?destination=elsewhere"):
        assert endpoint(url) is None


def test_only_reviewed_attachment_bytes_are_delivered(tmp_path):
    client, calls = support(tmp_path)
    review = "/api/help/feedback/review"
    encoded = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1kAAAAASUVORK5CYII="
    image = {"name": "scratch.png", "mediaType": "image/png", "base64": encoded}
    text = {"name": "scratch.txt", "contents": "\ufeffA"}
    body = {"kind": "feedback", "message": "Scratch attachments", "attachments": [image, text]}
    assert client.post(review, json={**body, "attachments": [{**image, "mediaType": "image/svg+xml"}]}).status_code == 409
    assert client.post(review, json={**body, "attachments": [{**image, "base64": "invalid"}]}).status_code == 409
    assert client.post(review, content=b" " * (768 * 1024 + 1)).status_code == 413
    draft = client.post(review, json=body).json()
    assert draft["payload"]["attachments"] == [image, text]
    assert calls == []
    result = client.post("/api/help/feedback/send", json={"id": draft["id"], "confirmed": True})
    assert result.status_code == 200
    assert calls[0][1]["attachments"] == [image, text]
    assert calls[0][1]["attachments"][1]["contents"].encode("utf-8") == b"\xef\xbb\xbfA"
