"""A spoken turn carries the chips waiting in the composer. The staged set per chat (store paths
only, a send waiting while uploads are pending, bounded), the stage route, and the voice pipeline: a spoken turn
into a new or a running turn carries them and says ``attachments_consumed``; a refused send keeps them; dictation
and consent answers take none. Fake Orca chat; no Orca."""

from __future__ import annotations

import asyncio

import pytest

from conftest import THROWAWAY, run
from fire_engine.orca_chat import SendReceipt
from fire_engine.voice_staging import Boxes, StagedAttachments
from test_attachment_routes import ORIGIN, OTHER, UID, AttachChat, served, store  # noqa: F401 (fixtures)
from test_pipeline import Harness
from test_voice_origin import OTHER as SPOKEN, Origin


def test_the_staged_set_keeps_store_paths_once_in_order(store):
    staged = StagedAttachments()
    shot, notes = f"{store}/{UID}/shot.png", f"{store}/{UID}/notes.txt"
    kept = staged.stage(THROWAWAY, [shot, "/etc/hosts", notes, shot, 7], pending=1)
    assert kept == [shot, notes]
    assert staged.staged(THROWAWAY) == ([shot, notes], 1)
    assert staged.staged(OTHER) == ([], 0), "each chat its own"
    staged.consumed(THROWAWAY, [shot])
    assert staged.staged(THROWAWAY)[0] == [notes]


def test_a_spoken_turn_waits_for_pending_uploads_then_takes_them(store):
    shot, notes = f"{store}/{UID}/shot.png", f"{store}/{UID}/notes.txt"

    async def scenario():
        staged = StagedAttachments()
        assert await staged.take(THROWAWAY) == [], "nothing staged: no wait"
        staged.stage(THROWAWAY, [shot], pending=1)
        waiting = asyncio.create_task(staged.take(THROWAWAY, wait_s=5))
        await asyncio.sleep(0.05)
        early = waiting.done()
        staged.stage(THROWAWAY, [shot, notes], pending=0)  # the upload finished
        taken = await waiting
        staged.stage(THROWAWAY, [shot], pending=1)
        bounded = await staged.take(THROWAWAY, wait_s=0.05)  # still uploading at the bound: what has finished
        return early, taken, bounded

    early, taken, bounded = run(scenario())
    assert early is False
    assert taken == [shot, notes]
    assert bounded == [shot]


def test_the_wait_for_an_upload_counts_only_while_the_page_is_there(store, monkeypatch):
    """A phone that lost its signal, or was locked: its photo goes up by itself once it is back."""
    shot = f"{store}/{UID}/shot.png"
    monkeypatch.setattr("fire_engine.voice_staging.AWAY_POLL_S", 0.01, raising=False)

    async def scenario():
        there = False
        staged = StagedAttachments(here=lambda: there)
        staged.stage(THROWAWAY, [], pending=1)
        waiting = asyncio.create_task(staged.take(THROWAWAY, wait_s=0.1))
        await asyncio.sleep(0.3)
        away = waiting.done()
        there = True
        await asyncio.sleep(0.04)
        staged.stage(THROWAWAY, [shot], pending=0)
        taken = await waiting
        staged.stage(THROWAWAY, [shot], pending=1)
        return away, taken, await asyncio.wait_for(staged.take(THROWAWAY, wait_s=0.1), 2)

    away, taken, bounded = run(scenario())
    assert away is False and taken == [shot]
    assert bounded == [shot], "with the page there the bound is what it was"


def test_the_stage_route(served, store):
    client, chat, lane = served
    shot = f"{store}/{UID}/shot.png"
    ok = client.post(f"/api/chats/{THROWAWAY}/attachments/stage", json={"paths": [shot, "/etc/hosts"], "pending": 2}, headers=ORIGIN)
    assert ok.status_code == 200 and ok.json() == {"ok": True, "staged": [shot], "sent": []}
    assert client.post(f"/api/chats/{OTHER}/attachments/stage", json={"paths": []}, headers=ORIGIN).status_code == 403
    assert client.post(f"/api/chats/{THROWAWAY}/attachments/stage", json={"paths": "x"}, headers=ORIGIN).status_code == 400
    assert client.post(f"/api/chats/{THROWAWAY}/attachments/stage", json={"paths": []}).status_code == 403, "a POST needs this door's Origin"


def test_a_box_is_told_what_has_gone_until_it_lets_go_and_a_rewind_may_bring_it_back(store):
    shot = f"{store}/{UID}/shot.png"
    told = []
    boxes = Boxes(on_gone=told.append)
    phone, mac = StagedAttachments(boxes, "phone"), StagedAttachments(boxes, "fire")
    phone.stage(THROWAWAY, [shot], page="iphone")
    assert mac.staged(THROWAWAY) == ([shot], 0)
    mac.consumed(THROWAWAY, [shot])
    assert told == ["phone"]
    for _ in range(2):  # the answer can be lost on its way: it is said until the box no longer holds it
        assert phone.stage(THROWAWAY, [shot], page="iphone") == [] and phone.gone(THROWAWAY, "iphone") == [shot]
    assert mac.staged(THROWAWAY) == ([], 0)
    phone.stage(THROWAWAY, [], page="iphone")
    assert boxes.by_chat == {}, "an empty box is not kept"
    phone.stage(THROWAWAY, [shot], page="iphone")  # a rewind puts the message's picture back
    assert mac.staged(THROWAWAY) == ([shot], 0) and phone.gone(THROWAWAY, "iphone") == []


def test_a_picture_in_another_apps_chat_is_staged_as_its_own_store_has_it(served, monkeypatch):
    client, _, lane = served

    class Layers:
        names_home = staticmethod(lambda chat: chat == THROWAWAY)
        is_stored = staticmethod(lambda chat, path: path == "/its/own/store/shot.png")

    monkeypatch.setattr(lane, "layers", Layers(), raising=False)
    answer = client.post(f"/api/chats/{THROWAWAY}/attachments/stage", headers=ORIGIN,
                         json={"paths": ["/its/own/store/shot.png", "/etc/hosts"], "pending": 0})
    assert answer.json()["staged"] == ["/its/own/store/shot.png"]


def _consumed(h):
    return [f for f in h.frames if f.get("event") == "attachments_consumed"]


def test_a_spoken_turn_carries_the_staged_chips_and_says_so(store):
    shot = f"{store}/{UID}/shot.png"

    async def scenario():
        async with Harness() as h:
            h.chat.__class__ = AttachChat
            h.chat.attached = []
            h.pipeline.staged_attachments = StagedAttachments()
            h.pipeline.staged_attachments.stage(THROWAWAY, [shot])
            await h.say("what colour is this square")
            first = (list(h.chat.attached), _consumed(h), h.pipeline.staged_attachments.staged(THROWAWAY))
            await h.say("and now without anything")
            return first, list(h.chat.attached)

    (attached, consumed, left), after = run(scenario())
    assert attached == [[shot]]
    assert consumed == [{"event": "attachments_consumed", "paths": [shot], "correlationKey": "voice-input:test"}]
    assert left == ([], 0)
    assert after == [[shot], None], "consumed chips don't go twice"


def test_a_refused_spoken_send_keeps_the_chips(store):
    shot = f"{store}/{UID}/shot.png"

    async def scenario():
        async with Harness() as h:
            h.chat.__class__ = AttachChat
            h.chat.attached = []

            async def refuse(session_id, text, *, queue=False, attachments=None):
                h.chat.attached.append(attachments)
                return SendReceipt(ok=False, client_operation_id="", user_item_id="", error="Orca said no")

            h.chat.send = refuse
            h.pipeline.staged_attachments = StagedAttachments()
            h.pipeline.staged_attachments.stage(THROWAWAY, [shot])
            await h.say("what colour is this square")
            return h.chat.attached, _consumed(h), h.pipeline.staged_attachments.staged(THROWAWAY)

    attached, consumed, left = run(scenario())
    assert attached == [[shot]]
    assert consumed == []
    assert left == ([shot], 0)


def test_dictation_takes_no_chips(store):
    shot = f"{store}/{UID}/shot.png"

    async def scenario():
        async with Harness() as h:
            h.chat.__class__ = AttachChat
            h.chat.attached = []
            h.pipeline.staged_attachments = StagedAttachments()
            h.pipeline.staged_attachments.stage(THROWAWAY, [shot])
            h.pipeline._dispatch_manual = True  # dictation: the words go to the composer, nothing is sent
            await h.say("dictated words for the box")
            return h.chat.attached, _consumed(h), h.pipeline.staged_attachments.staged(THROWAWAY)

    attached, consumed, left = run(scenario())
    assert attached == [] and consumed == [] and left == ([shot], 0)


def test_speech_into_a_running_turn_carries_them_too(store):
    shot = f"{store}/{UID}/shot.png"

    async def scenario():
        async with Harness(page={"items": [], "working": True, "fence": 2}) as h:
            h.chat.__class__ = AttachChat
            h.chat.attached = []
            h.chat.queue_setting = False  # Orca's queue-if-active off: speech steers the running turn
            h.pipeline.staged_attachments = StagedAttachments()
            h.pipeline.staged_attachments.stage(THROWAWAY, [shot])
            await h.say("look at this one as well")
            return h.chat.attached, _consumed(h)

    attached, consumed = run(scenario())
    assert attached == [[shot]]
    assert [c["paths"] for c in consumed] == [[shot]]


def test_an_upload_still_running_delays_the_send_never_the_words(store):
    shot, notes = f"{store}/{UID}/shot.png", f"{store}/{UID}/notes.txt"

    async def scenario():
        async with Harness() as h:
            h.chat.__class__ = AttachChat
            h.chat.attached = []
            h.pipeline.staged_attachments = StagedAttachments()
            h.pipeline.staged_attachments.stage(THROWAWAY, [shot], pending=1)
            speaking = asyncio.create_task(h.say("what colour are these two"))
            await asyncio.sleep(0.1)
            finals = [f for f in h.frames if f.get("event") == "text" and f.get("complete")]
            sent_while_uploading = list(h.chat.attached)
            h.pipeline.staged_attachments.stage(THROWAWAY, [shot, notes], pending=0)  # the upload lands
            await speaking
            return finals, sent_while_uploading, list(h.chat.attached)

    finals, sent_while_uploading, attached = run(scenario())
    assert [f["text"] for f in finals] == ["what colour are these two"], "the words are on the page at once"
    assert sent_while_uploading == [], "the send waits for the upload"
    assert attached == [[shot, notes]], "then goes with both"


@pytest.mark.parametrize("queues", [True, False], ids=["into a new turn", "into a running turn"])
def test_spoken_words_never_go_without_a_file_that_did_not_upload(store, queues):
    shot = f"{store}/{UID}/shot.png"

    async def scenario():
        async with Harness(page={"items": [], "working": not queues, "fence": 2}) as h:
            h.chat.__class__ = AttachChat
            h.chat.attached = []
            h.chat.queue_setting = queues
            staged = h.pipeline.staged_attachments = StagedAttachments()
            staged.stage(THROWAWAY, [], pending=1)
            speaking = asyncio.create_task(h.say("what colour is this square"))
            await asyncio.sleep(0.05)
            staged.stage(THROWAWAY, [], pending=0, failed=1)  # the upload they waited for failed
            await speaking
            held = list(h.chat.attached)
            staged.stage(THROWAWAY, [shot])  # Retry brought it up
            await h.say("now with the picture")
            return h, held

    h, held = run(scenario())
    assert held == [], "nothing goes without the file"
    boxed = [f for f in h.events("utterance") if f["outcome"] == "draft"]
    assert [(f["text"], f["reason"]) for f in boxed] == [
        ("what colour is this square", "A file didn't upload, so your message was not sent. Retry it or remove it to send.")]
    assert h.chat.attached == [[shot]]


def test_the_stage_route_takes_the_failed_count(served):  # noqa: F811
    client, *_ = served
    assert client.post(f"/api/chats/{THROWAWAY}/attachments/stage", json={"paths": [], "pending": 0, "failed": 1},
                       headers=ORIGIN).json() == {"ok": True, "staged": [], "sent": []}


class Impatient(StagedAttachments):
    """The store with a short bound, so the wait for an upload ends at once."""

    async def take(self, chat, *, wait_s=0.05):
        return await super().take(chat, wait_s=wait_s)


STILL_UPLOADING = "A file is still uploading, so your message was not sent. Send it when the file is ready."


@pytest.mark.parametrize("queues", [True, False], ids=["into a new turn", "into a running turn"])
def test_spoken_words_never_go_without_a_file_still_uploading_at_the_bound(store, queues):
    shot = f"{store}/{UID}/shot.png"

    async def scenario():
        async with Harness(page={"items": [], "working": not queues, "fence": 2}) as h:
            h.chat.__class__ = AttachChat
            h.chat.attached = []
            h.chat.queue_setting = queues
            staged = h.pipeline.staged_attachments = Impatient()
            staged.stage(THROWAWAY, [shot], pending=1)
            await h.say("what colour are these two")
            return h, staged.staged(THROWAWAY)

    h, left = run(scenario())
    assert h.chat.attached == [] and h.chat.sent == [], "nothing goes without the file"
    assert [(f["outcome"], f["chat"], f["text"], f["reason"]) for f in h.events("utterance")] == [
        ("draft", THROWAWAY, "what colour are these two", STILL_UPLOADING)]
    assert left == ([shot], 1), "the files stay in the message box"


def test_words_held_by_an_upload_stay_with_the_chat_they_were_spoken_into(store):
    """The user is in another chat by the time the wait ends."""
    async def scenario():
        async with Origin({}) as o:  # the voice began in SPOKEN; the chat in view is THROWAWAY
            staged = o.pipeline.staged_attachments = Impatient()
            staged.stage(SPOKEN, [], pending=1)
            await o.say("what colour is this square")
            return o

    o = run(scenario())
    assert o.chat.sent == []
    assert [(f["outcome"], f["chat"], f["text"]) for f in o.frames if f.get("event") == "utterance"] == [
        ("draft", SPOKEN, "what colour is this square")]
