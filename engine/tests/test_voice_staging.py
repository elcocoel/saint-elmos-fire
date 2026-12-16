"""A spoken turn carries the chips waiting in the composer. The staged set per chat (store paths
only, a send waiting while uploads are pending, bounded), the stage route, and the voice pipeline: a spoken turn
into a new or a running turn carries them and says ``attachments_consumed``; a refused send keeps them; dictation
and consent answers take none. Fake Orca chat; no Orca."""

from __future__ import annotations

import asyncio

from conftest import THROWAWAY, run
from fire_engine.orca_chat import SendReceipt
from fire_engine.voice_staging import StagedAttachments
from test_attachment_routes import ORIGIN, OTHER, UID, AttachChat, served, store  # noqa: F401 (fixtures)
from test_pipeline import Harness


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


def test_the_stage_route(served, store):
    client, chat, lane = served
    shot = f"{store}/{UID}/shot.png"
    ok = client.post(f"/api/chats/{THROWAWAY}/attachments/stage", json={"paths": [shot, "/etc/hosts"], "pending": 2}, headers=ORIGIN)
    assert ok.status_code == 200 and ok.json() == {"ok": True, "staged": [shot]}
    assert client.post(f"/api/chats/{OTHER}/attachments/stage", json={"paths": []}, headers=ORIGIN).status_code == 403
    assert client.post(f"/api/chats/{THROWAWAY}/attachments/stage", json={"paths": "x"}, headers=ORIGIN).status_code == 400
    assert client.post(f"/api/chats/{THROWAWAY}/attachments/stage", json={"paths": []}).status_code == 403, "a POST needs this door's Origin"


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
