"""TurnSpeaker: lane events -> hermes text frames + speech for the one conversation socket.

Re-implements the speaking half of Fire's ``_think_and_speak`` with Orca lane events in place of ``think_stream`` chunks:

* A turn is spoken only if its ``TurnStarted`` arrived while this socket was open,
  for this socket's chat, while that chat is the selection ("posture, not
  transport": turns started from Orca's own composer count too).
* ``TurnStarted`` opens a playback generation G (``_begin_tts_generation``) and
  records it on the pipeline (``_active_tts_generation``); G is passed explicitly
  on every speak.
* ``AssistantText`` -> ``hermes {type:'text', delta}`` at once. Fire had one
  reasoner text stream per turn; here the turn's assistant items are that stream,
  in order, with ``"\\n\\n"`` between items.
  - Local Kokoro (phrase streaming): ONE ``SpeechPhraseStream`` per turn is fed
    that stream and releases phrases ; ``finish()`` runs at
    ``TurnEnded``.
  - Non-streaming (Realtime): the whole answer is spoken ONCE at ``TurnEnded``:
    the turn's assistant message texts joined with ``"\\n\\n"``.
* ``TurnEnded`` -> ``hermes {type:'done'}`` and ``output_end`` (always, even for a
  silenced turn: the client retires its Stop control on it).
* One message, one run of phrases: the stream is finished when a
  message ends (its ``AssistantItemDone``, or the next message's first words), so a message's last
  words are spoken then, not run into the next message's first sentence after the tool call between
  them, and no phrase holds two messages. Fire had one message per turn, so this never came up there.

Approvals are never spoken: Fire showed them as a text card only.

Orca's quiet marker (``NO_REPLY``, ``fire_engine.bot_quiet_result``) is never said, as the page never draws it: a
phrase that is only the marker says nothing (it keeps its name in the speech log, so replay's names stay the live ones),
a report before it is said without it, and a turn's answer is its last message that is more than the marker.

Speech identity (audio replay): each phrase of a
phrase-streaming turn is named ``<turnId>#<index>`` with a sequence derived from the turn item's
Orca sequence (``fire_engine.speech_log``). Before a phrase is rendered, the speech log records where
it ended in the turn's text and the voice it is spoken in (Fire's commit before transmit, keeping
boundaries where Fire keeps audio); its media frames then carry ``speechId``, ``speechSequence`` and
``turnId``, and ``messageId``, the assistant message the phrase is from (per-message Replay; the speech
list names the same one). Without a speech log on the pipeline, or for a turn the lane has no item for (synthetic
turns), phrases carry only their generation, as before.

Never over the person: a phrase's audio waits while the user has the floor, mid-utterance
or still being transcribed, whether the turn answers them or not (``voice_floor.py``, at ``_send_tts``). The one
speech task keeps the order: the phrases and the turn's ``done`` behind a held phrase wait with it.

Only speech-carrying work is serialised, on one task. Stop frames are handled on
the socket's receive loop and move the watermark; queued phrases of a stopped
generation are skipped by ``_send_tts``. ``interrupt`` also cancels the speech job
in flight (Fire's ``_cancel_tts_task``).
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass, field

from fire_engine.bot_quiet_result import is_quiet_bot_result, quiet_bot_result_text
from fire_engine.visual_directives import without_visual_lines
from fire_engine.lane import (
    AssistantItemDone,
    AssistantText,
    ChatSelected,
    TurnEnded,
    TurnStarted,
)
from fire_engine.playback_generation import _begin_tts_generation
from fire_engine.speech_log import (
    Cut,
    ItemSpan,
    cut_after,
    item_spans,
    listed_phrases,
    message_at,
    message_bounds,
    phrase_hash,
    speech_id,
    speech_sequence,
)

logger = logging.getLogger(__name__)

ITEM_SEPARATOR = "\n\n"
#: Fire ``_cancel_tts_task``: wait this long for the cancelled task to settle.
CANCEL_SETTLE_S = 0.5


@dataclass
class _SpokenTurn:
    turn_item_id: str
    session_id: str
    generation: int
    stream: object | None = None                  # SpeechPhraseStream (phrase-streaming stacks)
    last_item_id: str | None = None               # the assistant item the stream last carried
    texts: dict = field(default_factory=dict)     # assistant itemId -> text (non-streaming stacks)
    fed: str = ""                                 # the text fed to the stream so far (phrase-streaming stacks)
    cursor: int = 0                               # where the last released phrase ended in ``fed``
    next_index: int = 0                           # the next phrase's index in the turn
    cuts_ok: bool = True                          # False once a phrase could not be located: no identity after it
    items: list = field(default_factory=list)     # each assistant message's ItemSpan in ``fed`` (end unused), in order


@dataclass(frozen=True)
class _Job:
    kind: str  # "say" | "end" | "output_end"
    text: str = ""
    generation: int = 0
    terminal: str | None = None
    reason: str | None = None
    session_id: str = ""  # the chat this phrase belongs to (voice per chat)
    turn_id: str = ""     # speech identity: the turn, the phrase's index in it, and where it ended in
    index: int = -1       # the turn's text (index -1: this phrase has no identity)
    end: int = -1
    voice: str | None = None  # the voice to speak in (a replayed phrase's first voice); None = the chat's
    turn_sequence: int | None = None  # the turn item's Orca sequence when known up front (speak on select)
    message_id: str | None = None     # the assistant message the phrase is from (per-message Replay)


class TurnSpeaker:
    def __init__(self, pipeline, lane_queue: asyncio.Queue, *, lane, conversation_id: str) -> None:
        self._pipeline = pipeline
        self._queue = lane_queue
        self._lane = lane
        self._conversation_id = conversation_id
        self._turns: dict[str, _SpokenTurn] = {}
        self._speech: asyncio.Queue[_Job] = asyncio.Queue()
        self._handling = False
        self._event_task: asyncio.Task | None = None
        self._speech_task: asyncio.Task | None = None
        self._current_say: asyncio.Task | None = None
        #: turns another door logged differently: their later phrases would name other text
        self._unnamed_turns: set[tuple[str, str]] = set()
        #: settled turns' answers (turn id -> its last assistant message): after the settle only the answer is spoken;
        #: commentary not yet spoken is logged, not rendered, and keeps its Play in "Worked for…"
        self._answers: dict[str, str] = {}
        #: a reply already being written as this socket opens: its text so far, read in the same step as the lane
        #: subscription, so every queued event continues it (spoken from ``start``, ``_adopt_running_turn``)
        self._running = self._read_running_turn()

    # ── lifecycle ──────────────────────────────────────────────────────────

    def start(self) -> None:
        self._adopt_running_turn()
        self._event_task = asyncio.create_task(self._event_loop(), name="fire-turn-events")
        self._speech_task = asyncio.create_task(self._speech_loop(), name="fire-turn-speech")

    async def stop(self) -> None:
        self._lane.unsubscribe(self._queue)
        for task in (self._current_say, self._event_task, self._speech_task):
            if task is not None:
                task.cancel()
                try:
                    await task
                except (asyncio.CancelledError, Exception):
                    pass

    async def idle(self) -> None:
        """Wait until queued lane events and the speech jobs they produced are done (tests)."""
        while not self._queue.empty() or self._handling:
            await asyncio.sleep(0.005)
        await self._speech.join()

    async def cancel_current(self) -> None:
        """Cancel the speech job in flight and let it settle (Fire ``_cancel_tts_task``)."""
        task = self._current_say
        if task is None or task.done():
            return
        task.cancel()
        try:
            await asyncio.wait_for(asyncio.shield(task), timeout=CANCEL_SETTLE_S)
        except (asyncio.CancelledError, asyncio.TimeoutError):
            pass

    # ── lane events ────────────────────────────────────────────────────────

    def _speaks(self, session_id: str) -> bool:
        chat = self._lane.selected
        return session_id == self._conversation_id and chat is not None and chat.session_id == session_id

    async def _event_loop(self) -> None:
        while True:
            event = await self._queue.get()
            self._handling = True
            try:
                await self._on_event(event)
            except Exception:
                logger.exception("turn speaker: event %s failed", type(event).__name__)
            finally:
                self._handling = False

    def _say(self, turn: _SpokenTurn, text: str, *, streamed: bool = True) -> None:
        index = end = -1
        message = None
        if streamed and turn.cuts_ok:
            located = cut_after(turn.fed, turn.cursor, text)
            if located is None:
                turn.cuts_ok = False
                logger.warning("turn speaker: phrase %d of turn %s not found in its text; no replay identity from here",
                               turn.next_index, turn.turn_item_id[-24:])
            else:
                index, end = turn.next_index, located
                message = message_at(turn.items, located - len(text))
                turn.cursor = located
                turn.next_index += 1
        self._speech.put_nowait(_Job("say", text=text, generation=turn.generation, session_id=turn.session_id,
                                     turn_id=turn.turn_item_id, index=index, end=end, message_id=message))

    def _phrase_stream(self):
        """The splitter for a turn: the speaking session's own (a voice that needs other pieces), else Fire's."""
        own = getattr(self._pipeline._stack_session, "phrase_stream", None)
        if callable(own):
            return own()
        from fire_engine.speech_text import SpeechPhraseStream

        return SpeechPhraseStream()

    @staticmethod
    def _answer(turn: _SpokenTurn) -> str | None:
        """A phrase-streaming turn's answer: its last message that is more than Orca's quiet marker, else its last."""
        spans = turn.items
        for at in range(len(spans) - 1, -1, -1):
            end = spans[at + 1].start - len(ITEM_SEPARATOR) if at + 1 < len(spans) else len(turn.fed)
            if not is_quiet_bot_result(turn.fed[spans[at].start:end]):
                return spans[at].item_id
        return turn.last_item_id

    def _finish_message(self, turn: _SpokenTurn) -> None:
        """A message ended: say what the splitter still holds of it (one message, one run of phrases)."""
        if turn.stream is not None:
            for phrase in turn.stream.finish():
                self._say(turn, phrase)

    async def _on_event(self, event) -> None:
        streaming = bool(getattr(self._pipeline._stack_session, "phrase_streaming", True))
        if isinstance(event, ChatSelected):
            # The old chat's work keeps running, but its turns are no longer ours to speak.
            for _ in self._turns:
                self._speech.put_nowait(_Job("output_end"))
            self._turns.clear()
            return
        if isinstance(event, TurnStarted):
            if not self._speaks(event.session_id) or event.turn_item_id in self._turns:
                return
            generation = _begin_tts_generation(self._pipeline)
            self._pipeline._active_tts_generation = generation
            turn = _SpokenTurn(event.turn_item_id, event.session_id, generation)
            if streaming:
                turn.stream = self._phrase_stream()
            self._turns[event.turn_item_id] = turn
            logger.info("turn speaker: speaking turn %s in generation %d", event.turn_item_id[-24:], generation)
            return
        if isinstance(event, AssistantText):
            turn = self._turns.get(event.turn_item_id)
            if turn is None or not event.delta:
                return
            piece = event.delta
            next_message = turn.last_item_id is not None and turn.last_item_id != event.item_id
            if next_message:
                piece = ITEM_SEPARATOR + piece
                self._finish_message(turn)  # its done may not have come: the next message's words end it
            if turn.last_item_id != event.item_id:
                start = len(turn.fed) + (len(ITEM_SEPARATOR) if next_message else 0)
                turn.items.append(ItemSpan(event.item_id, start, -1))
            turn.last_item_id = event.item_id
            await self._pipeline._send_json({"event": "hermes", "data": {"type": "text", "delta": piece}})
            if turn.stream is not None:
                turn.fed += piece
                for phrase in turn.stream.feed(piece):
                    self._say(turn, phrase)
            else:
                turn.texts[event.item_id] = event.text
            return
        if isinstance(event, AssistantItemDone):
            turn = self._turns.get(event.turn_item_id)
            if turn is not None and turn.stream is None:
                turn.texts[event.item_id] = event.text
            elif turn is not None and event.item_id == turn.last_item_id:
                self._finish_message(turn)  # its last words now, not after the tool call that follows
            return
        if isinstance(event, TurnEnded):
            turn = self._turns.pop(event.turn_item_id, None)
            if turn is None:
                return
            if turn.stream is not None:
                if turn.last_item_id is not None:
                    answer = self._answer(turn)
                    self._answers[turn.turn_item_id] = answer
                    # The page drops what it holds of the commentary too; the phrase sounding finishes.
                    await self._pipeline._send_json({"event": "turn_settled", "turnId": turn.turn_item_id,
                                                      "messageId": answer})
                for phrase in turn.stream.finish():
                    self._say(turn, phrase)
            else:
                # Spoken at the end of the turn: only the answer, the turn's last message.
                answer = next((t for t in reversed(list(turn.texts.values()))
                               if t and t.strip() and not is_quiet_bot_result(t)), "").strip()
                if answer:
                    self._say(turn, answer, streamed=False)
            self._speech.put_nowait(_Job("end", terminal=event.state, reason=event.outcome))
            return

    # ── a reply already being written ──────────────────

    def _read_running_turn(self):
        read = getattr(self._lane, "open_turn_texts", None)
        if read is None or not self._speaks(self._conversation_id):
            return None
        return read(self._conversation_id)

    def _adopt_running_turn(self) -> None:
        """Speak the reply that was being written when this socket opened (a page reload mid-reply, voice turned
        on, a chat selected mid-reply). Its ``TurnStarted`` came before this socket, so it used to go unspoken.

        The turn is taken up where the speech log says the last socket's speech ended (its last phrase's end in
        the turn's text): phrases the log holds are not spoken again, and the rest follow, named as they would
        have been. No text frames for what is already written: the page shows it.
        """
        running, self._running = self._running, None
        if running is None:
            return
        turn_id, texts = running
        if turn_id in self._turns:
            return
        generation = _begin_tts_generation(self._pipeline)
        self._pipeline._active_tts_generation = generation
        turn = _SpokenTurn(turn_id, self._conversation_id, generation)
        self._turns[turn_id] = turn
        written = [(item_id, text) for item_id, text in texts if text]
        if not bool(getattr(self._pipeline._stack_session, "phrase_streaming", True)):
            turn.texts = dict(written)  # spoken whole at TurnEnded, as a live turn on this stack
            logger.info("turn speaker: taking up turn %s already running (generation %d)", turn_id[-24:], generation)
            return
        turn.stream = self._phrase_stream()
        # The text as the live socket was fed it: the items in order, "\n\n" between them.
        turn.fed = ITEM_SEPARATOR.join(text for _, text in written)
        spans = item_spans(written)
        turn.items = list(spans)
        turn.last_item_id = written[-1][0] if written else None
        log = getattr(self._pipeline, "speech_log", None)
        cuts = log.turn_cuts(self._conversation_id, turn_id) if log is not None else []
        if cuts:
            turn.cursor = min(max(c.end for c in cuts), len(turn.fed))
            turn.next_index = max(c.index for c in cuts) + 1
        logger.info("turn speaker: taking up turn %s already running from offset %d, phrase %d (generation %d)",
                    turn_id[-24:], turn.cursor, turn.next_index, generation)
        # Fed as the live socket fed it: the splitter is finished at the end of every message already over.
        at = turn.cursor
        for bound in [b for b in message_bounds(spans) if b > at]:
            for phrase in turn.stream.feed(turn.fed[at:bound]) + turn.stream.finish():
                self._say(turn, phrase)
            at = bound
        for phrase in turn.stream.feed(turn.fed[at:]):
            self._say(turn, phrase)

    # ── speak on select (audio replay R2) ──────────────────────────────────

    def speak_turn(self, turn) -> int:
        """Speak an ended turn from history as a live turn: Fire's queued audio, played on select.

        ``turn`` is a ``speech_log.HistoryTurn`` of this socket's chat. Its phrases are the ones
        replay offers (logged ones as they were spoken, then the canonical split), each named as
        replay names it, in the chat's current voice, under a new playback generation.
        No text frames: the reply is already on the page. Returns the number of phrases queued.
        """
        log = getattr(self._pipeline, "speech_log", None)
        cuts = log.turn_cuts(self._conversation_id, turn.turn_id) if log is not None else []
        generation = _begin_tts_generation(self._pipeline)
        self._pipeline._active_tts_generation = generation
        cursor, queued = 0, 0
        phrases = listed_phrases(turn, cuts)
        answer = phrases[-1].message if phrases else None  # only the answer: the commentary is folded on the page
        for phrase in phrases:
            end = cut_after(turn.text, cursor, phrase.text)
            if end is None:
                break
            cursor = end
            if answer is not None and phrase.message != answer:
                continue
            self._speech.put_nowait(_Job("say", text=phrase.text, generation=generation, session_id=self._conversation_id,
                                         turn_id=turn.turn_id, index=phrase.index, end=end,
                                         turn_sequence=turn.sequence, message_id=phrase.message))
            queued += 1
        self._speech.put_nowait(_Job("output_end"))
        logger.info("turn speaker: speaking unheard turn %s on select (%d phrase(s), generation %d)",
                    turn.turn_id[-24:], queued, generation)
        return queued

    # ── speech identity ────────────────────────────────────────────────────

    def _commit(self, job: _Job, voice: str | None) -> dict | None:
        """Log the phrase before it is rendered; answer its identity for the media frames, or None.

        Fire commits the rendered audio before transmit; here the log keeps the
        phrase's end offset, hash and voice, so the phrase can be rendered again later. It is
        written whether the phrase is then sent, stopped, held back by the mic lease or cut off by
        a socket change.
        """
        log = getattr(self._pipeline, "speech_log", None)
        if log is None or job.index < 0 or not job.turn_id or (job.session_id, job.turn_id) in self._unnamed_turns:
            return None
        turn_sequence = job.turn_sequence if job.turn_sequence is not None else self._lane.turn_sequence(job.turn_id)
        if turn_sequence is None:
            return None
        from voice.speaker import DEFAULT_VOICE_ID, resolve_voice_id

        # The voice the stack will speak it in: the chat's voice store knows its engine's rule (Kokoro's
        # resolve_voice_id, as before; the Chatterbox box keeps chatterbox:<Name> ids, fire_engine.chatterbox).
        resolve = getattr(getattr(self._pipeline, "chat_voices", None), "resolve", None)
        spoken = resolve(voice) if resolve is not None else resolve_voice_id(voice or DEFAULT_VOICE_ID)
        cut = Cut(job.turn_id, job.index, job.end, phrase_hash(job.text), spoken)
        if not log.record(job.session_id, cut):
            existing = log.cut(job.session_id, job.turn_id, job.index)
            if existing is None or existing.hash != cut.hash:
                # Another door spoke this phrase differently first: the name belongs to its phrase,
                # and the rest of this turn's names would point at other text too.
                self._unnamed_turns.add((job.session_id, job.turn_id))
                logger.info("turn speaker: phrase %d of turn %s was logged differently; spoken without identity",
                            job.index, job.turn_id[-24:])
                return None
        identity = {
            "speech_id": speech_id(job.turn_id, job.index),
            "speech_sequence": speech_sequence(turn_sequence, job.index),
            "turn_id": job.turn_id,
        }
        if job.message_id:
            identity["message_id"] = job.message_id
        return identity

    # ── the one speech task ────────────────────────────────────────────────

    async def _speech_loop(self) -> None:
        while True:
            job = await self._speech.get()
            try:
                if job.kind == "say":
                    # Voice per chat, read per phrase: a change applies from the next phrase.
                    voices = getattr(self._pipeline, "chat_voices", None)
                    voice = job.voice or (voices.get(job.session_id) if voices is not None else None)
                    if voice == "":  # Fire has no voice for the chat's language (fire_engine/chat_speech.py): text only
                        logger.info("turn speaker: phrase %d of turn %s not spoken: no voice for the chat's language",
                                    job.index, job.turn_id[-24:])
                        continue
                    identity = self._commit(job, voice)
                    answer = self._answers.get(job.turn_id)
                    if answer is not None and job.message_id is not None and job.message_id != answer:
                        logger.info("turn speaker: commentary phrase %d of turn %s not spoken: the turn settled",
                                    job.index, job.turn_id[-24:])
                        continue
                    words = quiet_bot_result_text(without_visual_lines(job.text))
                    if not words.strip():
                        logger.info("turn speaker: phrase %d of turn %s has no spoken words",
                                    job.index, job.turn_id[-24:])
                        continue
                    self._current_say = asyncio.create_task(
                        self._pipeline._send_tts(words, generation=job.generation, voice_id=voice, identity=identity)
                    )
                    await asyncio.wait({self._current_say})
                    if not self._current_say.cancelled() and self._current_say.exception() is not None:
                        logger.error("turn speaker: speech job failed: %r", self._current_say.exception())
                elif job.kind == "end":
                    await self._pipeline._send_json(
                        {"event": "hermes", "data": {"type": "done", "terminal": job.terminal, "reason": job.reason}}
                    )
                    await self._pipeline._send_json({"event": "output_end"})
                elif job.kind == "output_end":
                    await self._pipeline._send_json({"event": "output_end"})
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("turn speaker: speech job failed")
            finally:
                self._current_say = None
                self._speech.task_done()
