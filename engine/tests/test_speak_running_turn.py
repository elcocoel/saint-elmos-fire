"""A reply already being written when the voice session opens is spoken.

A page reload mid-reply closes the voice socket and opens a new one. The new socket's turn speaker never saw the
turn's ``TurnStarted``, so it used to skip the whole rest of the reply. Now it takes the turn up where the speech
log says the last socket's speech ended. A chat selected while it is already replying is followed the same way.

The pages are the recorded OpenCode turn (``fixtures/pages-plain.json``): the reply grows over pages 4-6 and
ends at page 7, two phrases.
"""

from __future__ import annotations

from conftest import THROWAWAY, FakeOrcaChat, FakeResources, FakeStack, FakeStackSession, load_fixture, run
from fire_engine.lane import AssistantText, ChatLane, TurnEnded, TurnStarted
from fire_engine.speech_log import SpeechLog
from fire_engine.voice_id_controller import VoiceIdController
from fire_engine.voice_pipeline import MiniVoicePipeline

PAGES = [p["page"] for p in load_fixture("pages-plain.json")["pages"]]
FIRST = "A mutex is a synchronization primitive that allows only one thread or process to access a shared resource at a time."
SECOND = "A thread must lock it before using the resource and unlock it when done, so others block until it's free."


async def selected_at(page: int) -> ChatLane:
    lane = ChatLane(FakeOrcaChat([PAGES[page]]), allowed={THROWAWAY})
    await lane.select(THROWAWAY)
    await lane.close()  # the test applies the pages itself
    return lane


class Socket:
    """One voice socket on the lane: the pipeline the app builds when a page opens voice."""

    def __init__(self, lane: ChatLane, log: SpeechLog) -> None:
        self.frames: list[dict] = []
        self.session = FakeStackSession()

        async def send(payload):
            self.frames.append(payload)

        self.pipeline = MiniVoicePipeline(
            send, lane=lane, resources=FakeResources(), voice_id=VoiceIdController(send_json=send),
            conversation_id=THROWAWAY, stack=FakeStack(session=self.session), stack_session=self.session,
        )
        self.pipeline.speech_log = log  # the app sets it after construction, as here

    async def __aenter__(self):
        await self.pipeline.start()
        return self

    async def __aexit__(self, *exc):
        await self.pipeline.shutdown()

    async def idle(self) -> None:
        await self.pipeline.turn_speaker.idle()

    def spoken(self) -> list[str]:
        return [text for text, _ in self.session.spoken]

    def deltas(self) -> str:
        return "".join(f["data"]["delta"] for f in self.frames
                       if f.get("event") == "hermes" and f["data"].get("type") == "text")


def apply(lane: ChatLane, pages: range) -> None:
    for t in pages:
        lane.apply_page(PAGES[t], now=float(t))


def test_a_reload_mid_reply_speaks_the_rest_of_it_once(tmp_path):
    async def scenario():
        log = SpeechLog(tmp_path)
        lane = await selected_at(1)
        async with Socket(lane, log) as before:
            apply(lane, range(2, 7))   # the reply is being written: its first sentence is spoken
            await before.idle()
        # The page reloads: that socket is gone, a new one opens while the reply is still being written.
        async with Socket(lane, log) as after:
            apply(lane, range(7, 8))   # the reply ends
            await after.idle()
        return before, after, log

    before, after, log = run(scenario())
    assert before.spoken() == [FIRST]
    assert after.spoken() == [SECOND], "the rest of the reply was not spoken after the reload"
    assert after.deltas() == ", so others block until it's free."  # only the text written since it opened
    assert [f for f in after.frames if f.get("event") == "output_end"]  # the turn ends on the new page
    turn = next(iter(log.cuts(THROWAWAY)))
    assert [c.index for c in log.turn_cuts(THROWAWAY, turn)] == [0, 1]  # one name per phrase, no repeat


def test_a_chat_selected_mid_reply_speaks_it(tmp_path):
    async def scenario():
        lane = await selected_at(4)    # the reply's first words are already written
        async with Socket(lane, SpeechLog(tmp_path)) as socket:
            apply(lane, range(5, 8))
            await socket.idle()
        return socket

    socket = run(scenario())
    assert socket.spoken() == [FIRST, SECOND], "a reply running when its chat was selected was not spoken"


def test_the_lane_follows_a_turn_running_at_selection():
    async def scenario():
        lane = await selected_at(4)
        queue = lane.subscribe()
        apply(lane, range(5, 8))
        events = []
        while not queue.empty():
            events.append(queue.get_nowait())
        return lane, events

    lane, events = run(scenario())
    assert not [e for e in events if isinstance(e, TurnStarted)]  # it began before: not a new turn
    grown = "".join(e.delta for e in events if isinstance(e, AssistantText))
    assert grown == FIRST[len("A mutex is a synchronization primitive that allows"):] + " " + SECOND
    assert [(e.state, e.outcome) for e in events if isinstance(e, TurnEnded)] == [("completed", "success")]


def test_the_open_turn_s_text_so_far():
    async def scenario():
        lane = await selected_at(4)
        return lane.open_turn_texts(THROWAWAY), lane.open_turn_texts("opencode_other")

    (turn_id, texts), other = run(scenario())
    assert turn_id == PAGES[4]["latestTurn"]["itemId"]
    assert [t for _, t in texts] == ["\n\nA mutex is a synchronization primitive that allows"]
    assert other is None


def test_an_idle_chat_has_no_open_turn(tmp_path):
    async def scenario():
        lane = await selected_at(0)
        async with Socket(lane, SpeechLog(tmp_path)) as socket:
            await socket.idle()
        return lane, socket

    lane, socket = run(scenario())
    assert lane.open_turn_texts(THROWAWAY) is None
    assert socket.spoken() == []


def test_an_unheard_reply_spoken_on_select_uses_the_chats_current_voice(tmp_path):
    # Replay always speaks in the chat's current voice; the voice a phrase was first spoken in
    # (the speech log's ``v``) decides nothing, so a removed voice box costs no reply its sound.
    from fire_engine.chat_voices import ChatVoices
    from fire_engine.speech_log import Cut, HistoryTurn, phrase_hash

    async def scenario():
        log = SpeechLog(tmp_path)
        log.record(THROWAWAY, Cut("t1", 0, 4, phrase_hash("One."), "bf_emma"))
        voices = ChatVoices(tmp_path)
        voices.set(THROWAWAY, "am_eric")
        lane = await selected_at(0)
        async with Socket(lane, log) as socket:
            socket.pipeline.chat_voices = voices
            socket.pipeline.turn_speaker.speak_turn(HistoryTurn("t1", 40, "One. Two.", True))
            await socket.idle()
        return socket

    socket = run(scenario())
    assert socket.spoken() == ["One.", "Two."]
    assert socket.session.voices == ["am_eric", "am_eric"], "a replayed phrase spoke in its first voice"
