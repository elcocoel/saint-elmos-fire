"""MiniVoicePipeline: Fire's WebVoicePipeline, voice path only.

Re-implemented, keeping Fire's method names and order: handle_message,
_handle_audio, _handle_events, _queue_transcription, _transcribe_audio,
_transcription_worker, _finalize_and_send, _handle_text_input,
_consume_pending_control_interaction, _deliver_into_the_running_turn,
_flush_pending_speech, _discard_pending_speech, _send_state, _send_tts,
_send_media_bytes, _send_voice_id_status, _send_json.

Dropped (Fire infrastructure): tenant/principal/token, civic, control lane,
coordinator/admission, durable journal and speech commit, transcript persistence,
persona/flow, destinations, permission-mode, workspace, inference_source,
restart recovery, voice experiments/telemetry. The reasoner is replaced by the
selected Orca chat (ChatLane); speech of its replies is TurnSpeaker's job.

Integration-only pieces (Fire has no equivalent):
* the committed text goes to ``lane.submit`` (one ``agentSession.send``);
* consent is answered against the lane's parked Orca approval;
* "the running turn" is the selected chat's ``page.working``; a delivery into it
  is one more ``agentSession.send`` (Orca's own queue/steer semantics apply);
* ``enrolment_only``: the separate Voice ID setup socket Fire's dialog opens
  (``conversation_id`` ``new:voice-id-setup:*``) runs capture + Voice ID only.
* attachments A7: a spoken turn carries the chips staged in this chat's composer (``voice_staging.py``): they go
  with the words (running turn or new turn), and ``attachments_consumed`` tells the page they went.
* live words: while a segment is spoken, its audio so far is heard again (``_live_tick``) and drawn as the line's
  tentative tail (the partial's ``tentative``); only the settled pass's words are ever sent.
"""

from __future__ import annotations

import asyncio
import logging
import time
import uuid
from contextlib import nullcontext
from functools import partial
from typing import Awaitable, Callable

import numpy as np

from fire_engine.boxes.said import why
from fire_engine.stacks.base import NOT_HEARD, SOUND_LOST
from fire_engine import speech_numbers, talk_over
from fire_engine.lane import ChatLane
from fire_engine.orca_chat import SendReceipt
from fire_engine.resources import run_locked
from fire_engine.playback_generation import (
    _cancel_tts,
    _detach_transport,
    _resolve_tts_generation,
    _sequence_fault,
    _transport_detached,
    _tts_cancelled,
    _voice_stop_source,
)
from fire_engine.turn_speaker import TurnSpeaker
from fire_engine.voice_floor import wait_for_the_floor
from fire_engine.voice_held import ONE_WORD, HeldWords, joined_message
from fire_engine.voice_steer import is_steer, spoken_steer
from fire_engine.voice_helpers import (
    EXIT_PHRASES,
    VOICE_DEDUP_WINDOW_S,
    VOICE_MEDIA_CHUNK_BYTES,
    VOICE_MEDIA_INLINE_LIMIT_BYTES,
    _clean_transcript,
    _consent_voice_choice,
    _decode_float32_audio,
    _dispatch_suppressed,
    _encode_audio,
    _json_payload_size,
    _json_text,
)
from voice.audio_buffer import split_audio_into_chunks
from voice.config import CHUNK_SIZE, MIN_SEGMENT_DURATION, SAMPLE_RATE
from voice.pipeline import PipelineEvent, SpeechDetector, SpeechState
from voice.speech_pipelines import resolve_speech_pipeline

logger = logging.getLogger(__name__)

#: One uuid per server process, stamped on every ``state`` frame.
PROCESS_INCARNATION = uuid.uuid4().hex
#: Fire: transport.WS_MAX_SIZE_BYTES (1 MiB), the voice socket's frame cap.
VOICE_WS_PAYLOAD_LIMIT_BYTES = 1 * 1024 * 1024
MAX_TRANSCRIPTION_QUEUE_SIZE = 32
#: What the page says when a stretch of an utterance couldn't be heard.
PART_UNHEARD = "Not sent: part wasn’t heard. See the message box"
PART_UNHEARD_DICTATED = "Part wasn’t heard"
NOTHING_HEARD = "Didn’t catch that"
#: What the page says when a file that failed to upload holds spoken words.
FILE_FAILED = "Not sent: a file didn’t upload"
#: And when a file is still uploading once the wait for it is over.
FILE_UPLOADING = "Not sent: a file is still uploading"
#: Prefix of the conversation id Fire's VoiceEnrollmentDialog dials.
ENROLMENT_CONVERSATION_PREFIX = "new:voice-id-setup:"
NOT_SELECTED = "This chat isn’t open any more"
#: Live words (``_live_tick``): the first pass this far into a segment; then a pass waits for both LIVE_FLOOR_S since
#: the last one started and LIVE_BACKOFF times its length since it ended (the recogniser busy at most a third of the
#: time); a pass longer than LIVE_GIVE_UP_S ends live passes for its segment, whose words then come at the pause.
LIVE_FIRST_S = 0.5
LIVE_FLOOR_S = 0.5
LIVE_BACKOFF = 2.0
LIVE_GIVE_UP_S = 1.5

SendJson = Callable[[dict], Awaitable[None]]


# ── the two shared decisions (module-level, as Fire's deliver_into_the_running_turn) ──


#: The one-time allow and deny of each agent's approval, in Orca's own ids (stablyai/orca @ ccd4592): OpenCode (ACP)
#: once / reject, Claude allow / deny, Codex accept / decline. Codex's ``cancel`` ("Stop", it ends the turn) is the
#: no only where a request offers no decline. Session-wide ids (always, allowForSession, acceptForSession) are never
#: here: voice can never choose them (Fire); voice used to send OpenCode's ids alone.
VOICE_ALLOW_ONCE = ("once", "allow", "accept")
VOICE_DENY = ("reject", "deny", "decline", "cancel")


#: What an ACP app itself says each of its choices is, whatever id it gave it (``acpKind``, homes/chat.py). A choice that
#: holds for longer (``allow_always``, ``reject_always``) is never here.
VOICE_ACP_KIND = {"once": "allow_once", "deny": "reject_once"}


def voice_option(options, choice: str) -> str | None:
    """The request's own option id for a spoken ``once`` or ``deny``, or None when it offers none. Where the app says what
    its choices are, that decides alone: exactly one must be it. Else the ids above do."""
    said = [option for option in options or () if isinstance(option, dict) and option.get("acpKind")]
    if said:
        fits = [option["id"] for option in said if option["acpKind"] == VOICE_ACP_KIND[choice if choice == "once" else "deny"]]
        return str(fits[0]) if len(fits) == 1 else None
    ids = [str(option.get("id")) for option in options or () if isinstance(option, dict)]
    for wanted in VOICE_ALLOW_ONCE if choice == "once" else VOICE_DENY:
        if wanted in ids:
            return wanted
    return None


async def consume_pending_control_interaction(lane: ChatLane, text: str, *, session_id: str | None = None) -> dict | None:
    """Answer a chat's parked approval from one committed text.

    Fire's ``_consume_pending_control_interaction`` with the
    parked consent read from the Orca lane: exact-phrase allowlist
    (``approval_language``); ``once`` -> the request's one-time allow, ``deny`` ->
    its deny (``voice_option``: by the app's own ACP kind, else by id); voice can never
    choose ``always``. ``session_id``: the chat whose approval it is (a voice socket's own chat, selected or not);
    None is the selected chat. Returns Fire's notice dict, or None when nothing is parked. Notices are text only, as
    in Fire; ``delivered`` says whether the words answered the request (False: asked again, or refused).
    """
    if session_id is None or (lane.selected is not None and lane.selected.session_id == session_id):
        pending_consent = lane.pending_approval()
        answer = lane.answer_approval
    else:
        try:
            parked = await lane.pending_approvals_in(session_id)
        except Exception:  # noqa: BLE001 - an unreadable chat has nothing parked here; the words go on as words
            logger.warning("[voice] approvals of %s unreadable", session_id, exc_info=True)
            parked = []
        pending_consent = parked[0] if parked else None
        answer = partial(lane.answer_approval_in, session_id)
    choice = _consent_voice_choice(text) if pending_consent else None
    if pending_consent:
        if choice is None:
            return {
                "type": "notice",
                "level": "info",
                "code": "consent",
                "delivered": False,
                "reason": "Approval open",
                "text": "Say yes or no",
            }
        option = voice_option(pending_consent.options, choice)
        if option is None:
            return {
                "type": "notice",
                "level": "info",
                "code": "consent",
                "delivered": False,
                "reason": "Answer on the card",
                "text": "Answer on the card",
            }
        try:
            answered = await answer(pending_consent.item_id, option)
        except Exception as exc:
            return {
                "type": "notice",
                "level": "error",
                "code": "consent",
                "delivered": False,
                "text": why(exc, "Answer not sent"),
            }
        if answered:
            return {
                "type": "notice",
                "level": "info",
                "code": "consent",
                "delivered": True,
                "text": "Denied." if choice == "deny" else "Approved.",
            }
        return {
            "type": "notice",
            "level": "info",
            "code": "consent",
            "delivered": False,
            "reason": "Already answered",
            "text": "That consent is already being answered.",
        }
    return None


async def deliver_into_the_running_turn(
    lane: ChatLane,
    text: str,
    *,
    origin: str,
    submit: Callable[..., Awaitable[SendReceipt]] | None = None,
    attachments: list | None = None,
) -> dict | None:
    """Words spoken or typed while the selected chat is working.

    ``None``: nothing is running; these words open a turn. Otherwise exactly one
    ``agentSession.send`` (Orca's own queue/steer semantics apply), never retried
    and never a cancel, and Fire's ``steer`` notice saying what happened.
    ``attachments``: Orca store paths that go with the words.
    """
    if not lane.working or not (text.strip() or attachments):
        return None
    send = submit or (lambda t, o, **kw: lane.submit(t, origin=o, **kw))
    receipt = await (send(text, origin, attachments=attachments) if attachments else send(text, origin))
    if not receipt.ok:
        detail = f"Not delivered — {receipt.error or 'Orca refused the send'}"
        return {
            "type": "notice",
            "level": "warn",
            "code": "steer",
            "delivered": False,
            "text": f"{detail}: {text}",
            **({"messageBox": receipt.error} if receipt.to_message_box else {}),
        }
    said = "Sent to the running turn"
    return {
        "type": "notice",
        "level": "info",
        "code": "steer",
        "delivered": True,
        "text": f"{said}: {text}",
    }


class LateSend:
    """Forwarder handed to a stack session / voice-ID controller before the pipeline exists."""

    def __init__(self) -> None:
        self.target: Callable[[dict], Awaitable[bool]] | None = None

    async def __call__(self, payload: dict) -> bool:
        if self.target is None:
            return False
        return await self.target(payload)


class MiniVoicePipeline:
    def __init__(
        self,
        send_json: SendJson,
        *,
        lane: ChatLane,
        resources,
        voice_id,
        conversation_id: str,
        stack=None,
        stack_session=None,
        enrolment_only: bool = False,
        dictation_only: bool = False,
        speech_pipeline_id: str | None = None,
    ) -> None:
        self._send = send_json
        self._lane = lane
        self.resources = resources
        self._voice_id = voice_id
        self._conversation_id = conversation_id
        self._stack = stack
        self._stack_session = stack_session
        self._enrolment_only = bool(enrolment_only)
        self._dictation_only = dictation_only
        spec = resolve_speech_pipeline(stack.fire_recipe if stack is not None else speech_pipeline_id)
        self._speech_pipeline = spec
        stack_intake = spec.intake
        # The recipe's own components and Voice ID strategy.
        self.detector = SpeechDetector(
            text_provider=lambda: self._accumulated_text,
            profile="one_to_one",
            intake=stack_intake,
            components=spec.components,
            voice_id_strategy=spec.voice_id_strategy,
        )
        #: What the end of turn model's answers took together since the last cut (speech_numbers.py).
        self._asked_s = 0.0
        self._clock_asks(self.detector.eou)
        # The recipe's text processors, on iff it lists any.
        self._text_processors = spec.text_processors
        self._polish_enabled = bool(stack_intake["polish"]["enabled"])
        self._dispatch_manual = dictation_only  # dictation: finals go to the composer, no turn
        self._dispatch_on_flush = False    # push-to-talk: only `flush` dispatches
        self._transcription_queue: asyncio.Queue = asyncio.Queue(maxsize=MAX_TRANSCRIPTION_QUEUE_SIZE)
        # For speech_numbers.py: when each queued segment was cut, the last one heard, and the one whose answer is awaited
        # (with its chat and the playback generation before it).
        self._cut_at: dict[int, float] = {}
        self._last_heard: speech_numbers.Heard | None = None
        self._unanswered: tuple[speech_numbers.Heard, str | None, int] | None = None
        #: More numbers of the same kind: the sentence answered now with its playback generation, when the last segment was
        #: cut, when and by what its turn was taken as over with the asks it took, and what Voice ID's look took.
        self._answering: tuple[speech_numbers.Heard, int] | None = None
        self._last_cut: float | None = None
        self._turn_ended: tuple[float, str, int | None, float | None] | None = None
        self._id_s: float | None = None
        self._accumulated_text = ""
        self._voice_input_key: str | None = None
        self._is_accumulating = False
        self._transcription_task: asyncio.Task | None = None
        #: Settled passes running now (the transcription worker): no live pass starts meanwhile.
        self._settling = 0
        # Live words (``_live_tick``): the tentative tail, the segment being spoken, and the live passes' cadence. The
        # epoch moves at every cut, turn end, flush and discard: a pass begun before lands nowhere.
        self._live_tail = ""
        self._live_epoch = 0
        self._live_task: asyncio.Task | None = None
        self._live_segment_started: float | None = None
        self._live_passes = 0
        self._live_slow = False
        self._live_last_start = 0.0
        self._live_last_end = 0.0
        self._live_last_took = 0.0
        #: The utterance whose row a partial drew (Push to Talk draws one only now that its words are live).
        self._drawn_key: str | None = None
        #: A stretch of this utterance failed to transcribe or found the queue full: its words are never sent by
        #: themselves; what was heard goes to the chat's message box (``_leave_in_message_box``).
        self._part_unheard = False
        self._clock = time.monotonic
        # Playback generations: owned by the turn, never cleared.
        self._tts_generation = 0
        self._tts_cancelled_generation = -1
        self._active_tts_generation = 0
        # The page's mute of Fire's voice (``output_mute``): a reply muted at any moment is not rendered to its end
        # (its phrases are logged, so the page offers Play); the next reply speaks again once unmuted.
        self._output_muted = False
        self._muted_generations: set[int] = set()
        self._transport_detached = False
        self._last_voice_text: str | None = None
        self._last_voice_time = 0.0
        self._last_voice_segment_id: int | None = None
        self._last_audio_sequence: int | None = None
        self._sequence_fault_armed = True
        self._shut_down = False
        # The user's floor (``voice_floor.py``): when the last mic frame reached the detector,
        # and whether an utterance's words are still being transcribed. Speech is never sent over the person.
        self._heard_at: float | None = None
        self._finalizing = 0
        #: (correlationKey, words, dictated) of an utterance this socket closed in the middle of (``shutdown``), or None
        self.unsent_at_close: tuple[str, str, bool] | None = None
        #: The door's hand for an utterance's outcome this socket could no longer carry (``_resolve``), set by the app
        self.relay_outcome: Callable[[dict, "MiniVoicePipeline"], None] | None = None
        # VOICE ID: installed once, at construction.
        self._voice_id.install_gate(self.detector)
        self._lane_queue: asyncio.Queue | None = None
        self.turn_speaker: TurnSpeaker | None = None
        #: voice per chat (``ChatVoices``), set by the app; None speaks the default voice
        self.chat_voices = None
        #: the engine's speech log (``fire_engine.speech_log.SpeechLog``), set by the app; None = no replay identity
        self.speech_log = None
        #: A7: the chips staged for this chat (``voice_staging.StagedAttachments``), set by the app; None = words only
        self.staged_attachments = None
        #: One-word replies held back, per chat (``voice_held.py``): the door's store, set by the app, so a word waits
        #: across the chat's sockets; this socket's own until then.
        self.held_words = HeldWords()
        #: The voice picker: the chat's language now (``chat_speech.ChatSpeech.language_for``), set by the
        #: app and read per segment and per phrase; None (or English) names no language, exactly as before.
        self.speech_language = None
        if not (self._enrolment_only or self._dictation_only):
            self._lane_queue = lane.subscribe()
            self.turn_speaker = TurnSpeaker(self, self._lane_queue, lane=lane, conversation_id=conversation_id)

    @property
    def conversation_id(self) -> str:
        return self._conversation_id

    @property
    def enrolment_only(self) -> bool:
        return self._enrolment_only

    @property
    def shut_down(self) -> bool:
        return self._shut_down

    @property
    def hearing(self) -> bool:
        """in the middle of a message, from its first sound until it is sent, held or discarded: the detector
        is past quiet (its pauses too), its last words are still being heard, or a Push-to-Talk hold has words. The mic
        lease does not pass to another door meanwhile (``lease.py``)."""
        if self._shut_down or self._enrolment_only:
            return False
        return (self.detector.state is not SpeechState.QUIET or self._finalizing > 0
                or not self._transcription_queue.empty() or (self._dispatch_on_flush and bool(self._accumulated_text)))

    @property
    def stack_id(self) -> str | None:
        return getattr(self._stack, "id", None)

    def _other_language(self) -> str | None:
        """The chat's language when it is not English (only then is it named to the ears and the voice)."""
        language = self.speech_language() if self.speech_language is not None else None
        return language if language and language != "en" else None

    async def swap_stack(self, stack, session) -> None:
        """Hear and speak through another box from now on, keeping this socket, its capture and every mute (the voice
        picker: a chat's language picks the ears, its voice the engine). Only between boxes of the same Fire recipe;
        a segment or phrase already under way finishes on the old one."""
        if getattr(stack, "fire_recipe", None) != self._speech_pipeline.id:
            raise ValueError(f"{getattr(stack, 'id', stack)!r} does not run this socket's recipe {self._speech_pipeline.id!r}")
        old, self._stack, self._stack_session = self._stack_session, stack, session
        if old is not None and old is not session:
            try:
                await old.close()
            except Exception:
                logger.exception("stack session close failed")
        logger.info("voice pipeline: now on %s (the same socket, capture and mutes)", getattr(stack, "id", stack))

    async def start(self) -> None:
        self._transcription_task = asyncio.create_task(self._transcription_worker())
        if self.turn_speaker is not None:
            self.turn_speaker.start()
        await self._send_state()
        logger.info(
            "voice pipeline started (pipeline=%s%s)",
            self._speech_pipeline.id, ", enrolment only" if self._enrolment_only else "",
        )

    async def shutdown(self) -> None:
        # A socket closing is a detach, not a stop: the transport detaches and the Orca turn keeps
        # running. Fire flushed captured-but-not-posted speech here, which sent half an utterance early when a
        # connection dropped mid-sentence. Now what was heard is transcribed and kept unsent (``unsent_at_close``):
        # the door hands it to this chat's next socket, where its row stays Not sent with its whole words.
        if self._shut_down:
            return
        self._shut_down = True
        try:
            self.unsent_at_close = await self._hold_pending_speech("socket closed mid-utterance")
            if self._part_unheard and self.unsent_at_close is not None and self.relay_outcome is not None:
                # Part of it wasn't heard: the door's next socket puts the words in the message box (dictation's own
                # final does; this says so), never in front of a later message.
                key, text, dictated = self.unsent_at_close
                self.relay_outcome(self._draft_frame(key, text), self)
                if not dictated:
                    self.unsent_at_close = None
            if self.unsent_at_close is not None and not self.unsent_at_close[2]:
                # the words wait from now on, so a typed message sent before the chat's next socket opens can
                # take them in front (that socket still draws them, ``deliver_unsent``).
                key, text, _ = self.unsent_at_close
                self.held_words.hold(self._conversation_id, key, text, "Connection lost")
        except Exception:
            logger.exception("voice pipeline: keeping the pending speech on shutdown failed")
        _detach_transport(self)
        if self._transcription_task is not None:
            self._transcription_task.cancel()
            try:
                await self._transcription_task
            except asyncio.CancelledError:
                pass
        if self.turn_speaker is not None:
            await self.turn_speaker.stop()
        if self._stack_session is not None:
            try:
                await self._stack_session.close()
            except Exception:
                logger.exception("stack session close failed")
        logger.info("voice pipeline shutdown")

    # ── stop speech (server-initiated) ─────────────────────────────────────

    async def stop_speech(self, source: str = "operator") -> None:
        """Stop the generation speaking now (chat switch, /api/cancel); the work keeps running."""
        _cancel_tts(self, source)
        if self._stack_session is not None:
            await self._stack_session.cancel_speech()
        await self._send_json({"event": "stop", "target": "playback"})

    # ── inbound ────────────────────────────────────────────────────────────

    async def handle_message(self, payload: dict) -> None:
        event = payload.get("event")

        if event == "credential":
            # Fire's no-renewer reply: definitive, not an auth loss.
            await self._send_json({"event": "credential_rejected", "code": "credential_unrenewable"})
            return

        if event == "start":
            self.detector.start_listening()
            await self._send_state()
            await self._send_voice_id_status()
        elif event == "stop":
            if payload.get("target") == "playback":
                # BARGE-IN (speech only): mute the mouth, leave the mind running. An agent Orca runs
                # in a terminal also hears Esc, as its CLI is interrupted (lane.barge).
                source = _voice_stop_source(payload.get("source"))
                if self._answering is not None and source in ("barge", "operator"):
                    self._answering[0].stop(source)
                _cancel_tts(self, source)
                if self._stack_session is not None:
                    await self._stack_session.cancel_speech()
                if source == "barge" and hasattr(self._lane, "barge"):
                    await self._lane.barge()
            else:
                self.detector.stop_listening()
            await self._send_state()
        elif event == "media":
            await self._note_audio_sequence(payload.get("sequence"))
            await self._handle_audio(payload.get("audio"))
        elif event == "flush":
            if not self._enrolment_only:
                await self._flush_pending_speech()
            self._detector_quiet()
            await self._voice_id.hold_ended(sent=self._dispatch_on_flush)
            if self._dispatch_on_flush:
                self._heard_at = None  # the hold ended: a reply held for it may go (``voice_floor.py``)
            await self._send_state()
            flush_id = str(payload.get("id") or "").strip()
            receipt = {"event": "flush_complete"}
            if flush_id:
                receipt["id"] = flush_id
            await self._send_json(receipt)
        elif event == "discard":
            await self._discard_pending_speech()
            self._detector_quiet()
            await self._voice_id.hold_ended(sent=False)
            if self._dispatch_on_flush:
                self._heard_at = None
            await self._send_state()
        elif event == "dispatch":
            # "manual" = dictation; "release" = Push to Talk; "auto" = conversation.
            # Fire gates microphone media on this acknowledgement.
            mode = str(payload.get("mode") or "").strip()
            if self._dictation_only:
                mode = "manual"
            if mode in ("auto", "manual", "release"):
                self._dispatch_manual = mode == "manual"
                self._dispatch_on_flush = mode == "release"
                logger.info("[voice] dispatch mode -> %s", mode)
                await self._send_json({"event": "dispatch_state", "mode": mode})
        elif event == "output_mute":
            self._output_muted = payload.get("muted") is True
            if self._output_muted and self._tts_generation > 0:
                self._muted_generations.add(self._tts_generation)
            logger.info("[voice] output mute -> %s", self._output_muted)
        elif event == "text_input":
            if self._enrolment_only or self._dictation_only:
                return
            text = str(payload.get("text") or "").strip()
            raw_images = payload.get("images")
            images = list(raw_images) if isinstance(raw_images, (list, tuple)) else []
            correlation_key = payload.get("correlationKey")
            if text or images:
                await self._handle_text_input(
                    text,
                    images=images,
                    correlation_key=correlation_key if isinstance(correlation_key, str) else None,
                    steer=payload.get("steer") is True,
                )
        elif event in ("enroll_start", "enroll_finish", "enroll_cancel", "enroll_clear"):
            await self._voice_id.handle(event)
        elif event == "interrupt":
            # The Orca turn is untouched: in Fire too, reasoning
            # cancellation is the explicit cancel rail (POST /api/cancel).
            logger.info("Client sent interrupt")
            _cancel_tts(self, "interrupt")
            if self.turn_speaker is not None:
                await self.turn_speaker.cancel_current()
            if self._stack_session is not None:
                await self._stack_session.cancel_speech()
            await self._send_state()
        elif event == "transport_diagnostic":
            logger.info(
                "voice client transport stage=%s id=%s expected=%s received=%s missing=%s "
                "bytes=%s duration_ms=%s parse_failures=%s parse_failure_bytes=%s",
                str(payload.get("stage") or "unknown")[:32],
                str(payload.get("id") or "-")[:64],
                payload.get("expected_chunks"),
                payload.get("received_indices"),
                payload.get("missing_indices"),
                payload.get("received_bytes"),
                payload.get("duration_ms"),
                payload.get("parse_failure_count"),
                payload.get("parse_failure_bytes"),
            )
        elif event == "talk_over":
            talk_over.note(self, payload)  # one log line, nothing else
            if payload.get("at") == "floor" and self._answering is not None:
                self._answering[0].sounding(time.monotonic())
        else:
            # permission / model / effort / inference_source / operator_origin /
            # workspace: Fire-runtime posture with no Orca equivalent; carried nowhere.
            logger.debug("[voice] ignored client frame event=%s", event)

    async def _note_audio_sequence(self, seq: object) -> None:
        prev = self._last_audio_sequence
        emit, self._last_audio_sequence, self._sequence_fault_armed = _sequence_fault(
            seq, prev, self._sequence_fault_armed,
        )
        if emit:
            detail = f"audio frame sequence discontinuity: expected {prev + 1}, got {seq}"
            await self._send_json({"event": "pipeline_fault", "stage": "decode", "detail": SOUND_LOST, "recoverable": True})
            logger.warning("voice pipeline_fault stage=decode detail=%s", detail)

    async def _handle_audio(self, audio_data: str | None) -> None:
        if not audio_data:
            return
        audio = _decode_float32_audio(audio_data)
        if audio is None:
            detail = "audio frame failed base64/float32 decode; segment dropped"
            await self._send_json({"event": "pipeline_fault", "stage": "decode", "detail": SOUND_LOST, "recoverable": True})
            logger.warning("voice pipeline_fault stage=decode detail=%s", detail)
            return
        if len(audio) == 0:
            return
        if self._voice_id.consumes_audio(audio):
            await self._voice_id.enrolment_heard()
            return  # enrolment capture bypasses the VAD/turn pipeline
        self._heard_at = time.monotonic()  # the floor: the detector's state is fresh
        for chunk in split_audio_into_chunks(audio, CHUNK_SIZE):
            events = self.detector.process_chunk(chunk)
            if PipelineEvent.SPEECH_END in events:
                # The detection went back to quiet with this chunk: the next sentence is heard fresh. What it remembered
                # of a long one kept it from a short first word seconds later. Here and not once the words are sent, when
                # the user may be speaking again. The lead-in stays: the next word may already have begun in it.
                self.detector.vad.reset()
            self._voice_id.watch(held=self._dispatch_on_flush)
            if events:
                await self._handle_events(events)
        await self._voice_id.tell()
        self._live_tick()
        await self._send_state()

    async def _handle_events(self, events: list[str]) -> None:
        if self._enrolment_only:
            # The setup socket has no stack to hear with and no chat to speak to:
            # only the detector's own verdicts cross it.
            for event in events:
                if event in (PipelineEvent.SPEECH_START, PipelineEvent.SPEECH_END):
                    await self._send_json({"event": event})
            return

        if PipelineEvent.SPEECH_START in events:
            self._id_s = self._voice_id_took()
            if not self._is_accumulating:
                self._voice_input_key = f"voice-input:{uuid.uuid4()}"
                self._part_unheard = False
            self._is_accumulating = True
            # A Push-to-Talk hold can contain natural pauses: keep the prior text.
            if not self._dispatch_on_flush:
                self._accumulated_text = ""
            self._live_new_segment()

        for event in events:
            if event == PipelineEvent.TRANSCRIBE:
                # The cut: a live pass of the segment just cut lands nowhere; its settled pass replaces the tail.
                self._live_new_segment()
                await self._queue_transcription()
            elif event == PipelineEvent.RESPOND:
                self._turn_ended = time.monotonic(), self._ended_by(), *self._asks()
                self._live_stop()
                if self._dispatch_on_flush:
                    await self._transcription_queue.join()
                else:
                    await self._finalize_and_send()
            elif event in (PipelineEvent.SPEECH_START, PipelineEvent.SPEECH_END):
                if event == PipelineEvent.SPEECH_END:
                    # The page starts a listening row's stall clock here: no live pass lands after it.
                    self._live_stop()
                await self._send_json({"event": event})

    def _voice_id_took(self) -> float | None:
        """What Voice ID's last look took, in seconds, as its gate clocks it; None without Voice ID."""
        try:
            return self.detector.speaker_gate.telemetry()["encode_ms"] / 1000 or None
        except (AttributeError, KeyError, TypeError):
            return None

    def _ended_by(self) -> str:
        """What took the turn as over, read from what the detector keeps for its own log line."""
        sure = getattr(self.detector, "_eou_last_conf", None)
        return (speech_numbers.BY_MODEL if sure is not None and sure > self.detector._eou_confidence
                else speech_numbers.BY_WAIT)

    def _clock_asks(self, eou) -> None:
        """Reads the clock around each ask of the end of turn model; the ask and its answer stay as they are."""
        detect = eou.detect

        def clocked() -> dict:
            if not self.detector._eou_asks:  # the first since the cut: the detector counts it after its answer
                self._asked_s = 0.0
            began = time.perf_counter()  # the other clock moves in steps of 0.016 on Windows
            try:
                return detect()
            finally:
                self._asked_s += time.perf_counter() - began
        eou.detect = clocked

    def _asks(self) -> tuple[int | None, float | None]:
        """How often the model was asked since the last cut, as the detector counts it, and what one ask took on average."""
        if not self.detector.eou.available:
            return None, None
        asks = self.detector._eou_asks
        return asks, self._asked_s / asks if asks else None

    async def _queue_transcription(self) -> None:
        segment = self.detector.current_segment
        if segment is None or len(segment) < SAMPLE_RATE * MIN_SEGMENT_DURATION:
            if self._live_tail:
                # Too short to be heard (as today): the words its live pass drew are not the user's message.
                self._live_tail = ""
                if self._voice_input_key:
                    await self._send_partial(self._voice_input_key)
            return
        self.detector.segment_count += 1
        try:
            self._transcription_queue.put_nowait((self.detector.segment_count, segment, self._voice_input_key))
            self._cut_at[self.detector.segment_count] = self._last_cut = time.monotonic()
        except asyncio.QueueFull:
            logger.warning("Transcription queue full")
            self._part_unheard = True
        self.detector.current_segment = None

    async def _transcribe_audio(self, audio: np.ndarray) -> str:
        language = self._other_language()
        if language:
            return await self._stack_session.transcribe(audio, SAMPLE_RATE, language=language)
        return await self._stack_session.transcribe(audio, SAMPLE_RATE)

    async def _transcription_worker(self) -> None:
        while True:
            segment_id, audio, input_key = await self._transcription_queue.get()
            cut_at = self._cut_at.pop(segment_id, None)
            self._settling += 1
            try:
                stt_start = time.monotonic()
                try:
                    text = await self._transcribe_audio(audio)
                except Exception:
                    if input_key == self._voice_input_key:
                        self._part_unheard = True
                    raise
                finally:
                    self._settling -= 1
                if input_key != self._voice_input_key:
                    continue
                stt_latency = time.monotonic() - stt_start
                cut_at = stt_start if cut_at is None else cut_at
                self._last_heard = speech_numbers.note_heard(speech_numbers.Heard(
                    len(audio) / SAMPLE_RATE, stt_start - cut_at, stt_latency, cut_at, self._id_s,
                    talk_over.speaking_mode(self)), self.stack_id)
                self._id_s = None  # it let the message in once, at its first sound
                await self._send_json({"event": "metrics", "metrics": {"stt": {"latency": stt_latency}}})
                # The settled pass replaces the tail its segment's live passes drew (no live pass ran since the cut).
                had_tail, self._live_tail = bool(self._live_tail), ""
                if text and text.strip():
                    logger.info("STT #%d (%.2fs): %s", segment_id, stt_latency, text)
                    if self._is_accumulating:
                        if self._accumulated_text:
                            self._accumulated_text += " " + text.strip()
                        else:
                            self._accumulated_text = text.strip()
                        # The whole utterance so far, never this segment alone: the page's line grows in place
                        # instead of each pause replacing the words before it. Push to Talk too, now its words are live.
                        await self._send_partial(input_key)
                elif had_tail and self._is_accumulating:
                    await self._send_partial(input_key)  # its live words were no words after all
            except Exception:
                logger.exception("Transcription error")
                if self._dispatch_manual and self._live_tail and input_key == self._voice_input_key:
                    # The message box must not take the next segment's words for these, which no settled pass will name.
                    self._live_tail = ""
                    await self._send_partial(input_key)
                detail = "transcription failed for one segment; utterance may be incomplete"
                try:
                    await self._send_json({"event": "pipeline_fault", "stage": "stt", "detail": NOT_HEARD, "recoverable": True})
                except Exception:
                    pass
                logger.warning("voice pipeline_fault stage=%s detail=%s", "stt", detail)
            finally:
                self._transcription_queue.task_done()

    # ── live words: the tentative tail while the user speaks ─────────────────

    async def _send_partial(self, input_key: str) -> None:
        """The line so far: the settled words, and after them (the segments' own join) the tail of the segment being
        spoken, named in ``tentative``, the only part that may still change. A page that ignores it shows the line.
        In dictation an empty line is said too, when the tail it drew was no words after all: those words are in the
        message box, where the user could send them (a spoken row goes at the utterance's end, with its empty final)."""
        tail = self._live_tail
        text = f"{self._accumulated_text} {tail}" if self._accumulated_text and tail else self._accumulated_text or tail
        if not text and not (self._dispatch_manual and self._drawn_key == input_key):
            return
        frame = {"event": "text", "role": "user", "text": text, "partial": True, "correlationKey": input_key}
        if tail:
            frame["tentative"] = tail
        if await self._send_json(frame):
            self._drawn_key = input_key

    def _live_new_segment(self) -> None:
        """A segment begins (speech starts, or the last one was cut): a live pass still running lands nowhere."""
        self._live_epoch += 1
        self._live_segment_started = self._clock()
        self._live_passes = 0
        self._live_slow = False

    def _live_stop(self) -> None:
        """The utterance ended, or was flushed, discarded or dropped: no live pass starts, and none running lands."""
        self._live_epoch += 1
        self._live_segment_started = None
        self._live_tail = ""

    def _live_tick(self) -> None:
        """After each audio frame: start a live pass of the segment being spoken when one is due. Display only, never
        awaited: it never holds up the audio, the detector or the turn's end. A session that declared ``streams`` would
        be fed here instead; none does yet."""
        if self._live_task is not None and not self._live_task.done():
            return
        if self._enrolment_only or self._live_slow or self._live_segment_started is None:
            return
        if not (self._is_accumulating and self._voice_input_key and self.detector.is_listening):
            return
        if self.detector.state not in (SpeechState.STARTING, SpeechState.SPEAKING):
            return  # STOPPING: the segment is already cut, and its settled pass is the one that counts
        live = getattr(self._stack_session, "transcribe_live", None)
        if live is None or self._settling or not self._transcription_queue.empty():
            return
        lock = getattr(self.resources, "mlx_lock", None)
        if lock is not None and lock.locked():
            return
        now = self._clock()
        if self._live_passes == 0:
            if now - self._live_segment_started < LIVE_FIRST_S:
                return
        elif now - self._live_last_start < LIVE_FLOOR_S or now - self._live_last_end < LIVE_BACKOFF * self._live_last_took:
            return
        chunks = getattr(self.detector.buffer, "active_segment", None)
        if not isinstance(chunks, list) or not chunks:
            return
        audio = np.concatenate(chunks)  # a copy: the detector's buffer is only read
        self._live_task = asyncio.create_task(self._live_pass(live, audio, self._live_epoch, self._voice_input_key))

    async def _live_pass(self, live, audio: np.ndarray, epoch: int, input_key: str) -> None:
        started = self._clock()
        try:
            language = self._other_language()
            text = await (live(audio, SAMPLE_RATE, language=language) if language else live(audio, SAMPLE_RATE))
        except Exception:
            logger.warning("[voice] a live pass failed; this segment's words come at the pause", exc_info=True)
            if epoch == self._live_epoch:
                self._live_slow = True
            return
        if text is None:
            return  # skipped: the MLX lock was taken, or these ears give no live words
        ended = self._clock()
        self._live_last_start, self._live_last_end, self._live_last_took = started, ended, ended - started
        if epoch != self._live_epoch:
            logger.debug("[voice] live pass dropped: its segment was cut (%.2fs)", ended - started)
            return
        self._live_passes += 1
        if ended - started > LIVE_GIVE_UP_S:
            self._live_slow = True
            logger.info("[voice] live pass took %.2fs on %.1fs of audio: this segment's words come at the pause",
                        ended - started, len(audio) / SAMPLE_RATE)
        if input_key != self._voice_input_key or not self._is_accumulating:
            return
        tail = text.strip()
        if tail == self._live_tail:
            return
        self._live_tail = tail
        await self._send_partial(input_key)

    # ── the committed utterance ───────────────────────────────────────────

    def _selected_here(self) -> bool:
        """Is this socket's own chat the one the lane has selected?"""
        selected = self._lane.selected
        return selected is not None and selected.session_id == self._conversation_id

    async def _consume_pending_control_interaction(self, text: str) -> dict | None:
        return await consume_pending_control_interaction(self._lane, text, session_id=self._conversation_id)

    async def _deliver_into_the_running_turn(self, text: str, *, origin: str, attachments: list | None = None) -> dict | None:
        # ``lane.working`` is the selected chat's. Once another pane was clicked this socket's chat is not that one,
        # and its words take the ordinary send (Orca's own semantics for a running turn apply there).
        if not self._selected_here():
            return None
        return await deliver_into_the_running_turn(self._lane, text, origin=origin, submit=self._submit,
                                                   attachments=attachments)

    async def _submit(self, text: str, origin: str, *, queue: bool = False,
                      attachments: list | None = None) -> SendReceipt:
        """One ``agentSession.send`` into THIS socket's chat, selected or not: an utterance belongs to the pane it
        began in, even when another pane was clicked before it ended."""
        if not self._selected_here():
            logger.info("[voice] %s words go to this socket's own chat %s (the lane is on another)",
                        origin, self._conversation_id)
        if attachments:
            return await self._lane.submit_to(self._conversation_id, text, origin=origin, queue=queue,
                                              attachments=attachments)
        return await self._lane.submit_to(self._conversation_id, text, origin=origin, queue=queue)

    async def _final(self, input_key: str, text: str) -> None:
        """The utterance's final words, for the row its partials drew (or a new one)."""
        await self._send_json({
            "event": "text",
            "role": "user",
            "text": text,
            "complete": True,
            "correlationKey": input_key,
        })

    async def _resolve(self, input_key: str, outcome: str, text: str, *, reason: str | None = None,
                       queued: bool = False, held: bool = False) -> None:
        """What became of one utterance whose final the page drew: ``sent``, ``answered`` (an approval, the close
        question or a spoken steer; ``reason`` is the notice's words) or ``unsent`` (``reason``: why). The row
        becomes the sent message, the answer, or a Not sent row; never silent. every Not sent waits at the live
        edge for the next message in this chat, which takes it in front (``voice_held.py``), unless the user sends or
        discards it first. ``held``: a one-word reply, whose row shows no reason. Dictation's words are the composer's
        and get none."""
        if self._dispatch_manual:
            return
        if outcome == "unsent":
            self.held_words.hold(self._conversation_id, input_key, text, reason)
        frame = {"event": "utterance", "correlationKey": input_key, "chat": self._conversation_id,
                 "outcome": outcome, "text": text}
        if reason:
            frame["reason"] = reason
        if queued:
            frame["queued"] = True
        if held:
            frame["held"] = True
        await self._send_outcome(frame)

    def _draft_frame(self, input_key: str, text: str, reason: str | None = None) -> dict:
        """The outcome ``draft``: ``text`` goes into the chat's message box, with ``reason`` said there. Dictation's
        words are in that box already (its final), so its frame carries none. No ``reason``: part of it, or all of it,
        wasn't heard."""
        if reason:
            pass
        elif not text:
            reason = NOTHING_HEARD
        elif self._dispatch_manual:
            text, reason = "", PART_UNHEARD_DICTATED
        else:
            reason = PART_UNHEARD
        return {"event": "utterance", "correlationKey": input_key, "chat": self._conversation_id,
                "outcome": "draft", "text": text, "reason": reason}

    async def _leave_in_message_box(self, input_key: str, text: str, reason: str | None = None) -> None:
        """An utterance that must not go by itself: a stretch of it wasn't heard, or ``reason`` (a terminal agent that
        can't take it, a file in the message box that isn't uploaded). Nothing is sent, answered or kept to go with a later message. The words are the user's to
        finish in the message box."""
        self._part_unheard = False
        frame = self._draft_frame(input_key, text, reason)
        logger.warning("[voice] %d chars left in the message box: %s", len(text), frame["reason"])
        await self._send_outcome(frame)

    async def _send_outcome(self, frame: dict) -> None:
        if not await self._send_json(frame) and self.relay_outcome is not None:
            # The page moved the voice to another chat as this utterance ended, so its socket closed before the send
            # came back: the door's current (or next) conversation socket carries the outcome; the page resolves the
            # row by `chat`, whichever socket brings it.
            self.relay_outcome(frame, self)

    async def _answered(self, input_key: str, text: str, notice: dict) -> None:
        """A control utterance (an approval's yes or no, the close question's answer, a spoken steer, words into the
        running turn): its final, Fire's notice, and its outcome; Not sent with why when it answered nothing."""
        await self._final(input_key, text)
        if notice.get("messageBox"):
            await self._leave_in_message_box(input_key, text, str(notice["messageBox"]))
            return
        await self._send_json({"event": "hermes", "data": notice})
        if notice.get("delivered") is False:
            await self._resolve(input_key, "unsent", text, reason=str(notice.get("reason") or notice.get("text") or ""))
        elif notice.get("code") == "steer" and not is_steer(text):
            # Words delivered into the running turn: Orca records them as the user's message.
            await self._resolve(input_key, "sent", text)
        else:
            await self._resolve(input_key, "answered", text, reason=str(notice.get("text") or ""))

    async def _finalize_and_send(self) -> None:
        self._live_stop()
        # The floor: the utterance has ended, but its last words are still being heard; no speech starts meanwhile.
        self._finalizing += 1
        try:
            await self._transcription_queue.join()
        finally:
            self._finalizing -= 1
        ended, self._turn_ended = self._turn_ended, None
        if ended is not None and self._last_heard is not None and self._last_heard.cut_at == self._last_cut:
            self._last_heard.ended(*ended)  # numbers for the report (speech_numbers.py), read by nothing here
        self._is_accumulating = False

        if not self._accumulated_text:
            if self._voice_input_key and self._drawn_key == self._voice_input_key:
                # Only live words were drawn, and the settled pass heard none: the row goes (an empty final).
                await self._final(self._voice_input_key, "")
            if self._part_unheard:
                await self._leave_in_message_box(self._voice_input_key or "", "")
            return

        input_key = self._voice_input_key or f"voice-input:{uuid.uuid4()}"
        raw_text = self._accumulated_text.strip()
        self._accumulated_text = ""

        # Consent is control authority, never generation: deterministic cleanup
        # first, before the optional processors can rewrite meaning.
        control_text = _clean_transcript(raw_text)
        if self._part_unheard and not self._dispatch_manual:
            await self._final(input_key, control_text)
            await self._leave_in_message_box(input_key, control_text)
            return
        # As Orca does: while Orca queues follow-ups (its own setting, on by default)
        # speech into a running turn is an ordinary utterance, sent with Orca's queue-if-active: the turn keeps
        # running and the words wait as Orca's queued card. Only with the setting off do they steer (Fire's step).
        queues = True if self._dictation_only else await self._lane.queues_follow_ups()
        if not self._dispatch_manual:
            # The spoken Steer (``voice_steer.py``): "steer", "steer it" or "steer that" while a card
            # is queued steers the first card, as its button does. A pending approval comes first (inside).
            # While the page asks "Stop the running agent and close?", a spoken yes or
            # no answers it (fire_engine/close_ask.py), before anything else; only this mic path can.
            from fire_engine.close_ask import consume_spoken_close

            steer_notice = await consume_spoken_close(self._lane, control_text)
            if steer_notice is None:
                steer_notice = await spoken_steer(self._lane, self._conversation_id, control_text)
            if steer_notice is not None:
                await self._answered(input_key, control_text, steer_notice)
                return

            # While an approval waits, words that aren't its yes or no stay with the user: Not sent, never lost.
            control_notice = await self._consume_pending_control_interaction(control_text)
            if control_notice is not None:
                await self._answered(input_key, control_text, control_notice)
                return

            # Speech into a running turn, through the runtime's own operation.
            # A7: words into a running turn take the chips now; any other turn takes them just before its send,
            # after its final words are on the page (an upload still running delays the send, never the words).
            into_turn = not queues and self._selected_here() and self._lane.working
            if into_turn:
                async with self._one_spoken_turn():
                    staged = await self._staged_for_spoken_turn()
                    if missing := self._file_missing():
                        await self._final(input_key, control_text)
                        await self._leave_in_message_box(input_key, control_text, missing)
                        return
                    # the one-word replies waiting in this chat go in front of these words (``voice_held.py``).
                    held = self.held_words.take(self._conversation_id)
                    spoken = joined_message((words for _, words in held), control_text) if held else control_text
                    steer_notice = await self._deliver_into_the_running_turn(
                        spoken, origin="voice", attachments=staged or None)
                    if steer_notice is not None:
                        if staged and steer_notice.get("delivered"):
                            await self._attachments_consumed(staged, input_key)
                        await self._held_joined(input_key, spoken, held)
                        await self._answered(input_key, spoken, steer_notice)
                        return
                    self.held_words.restore(self._conversation_id, held)  # nothing was running after all: they wait on

        if self._polish_enabled:
            from voice.polisher import apply_processors

            text = await run_locked(self.resources.mlx_lock, partial(apply_processors, raw_text, self._text_processors))
        else:
            text = control_text

        if raw_text != text:
            logger.debug("Cleaned: '%s' -> '%s'", raw_text, text)

        # Dictation keeps the STT hygiene filters OFF; the dedup guard stays on.
        lower = text.lower().rstrip(".!?,")
        if not self._dispatch_manual:
            if lower in EXIT_PHRASES:
                logger.info("Exit phrase detected")
                await self._end_dropped_utterance(input_key, text, "Voice off")
                self.detector.stop_listening()
                await self._send_json({"event": "stop", "target": "listening"})
                return

            # A held Push-to-Talk "yes" is a message the person chose to send; only open-mic speech is held back
            # (a lone "Um", "Yeah." or "You." is mostly noise). It is not lost: its row stays Not sent, one press
            # from going.
            if len(lower.split()) <= 1 and not self._dispatch_on_flush:
                # it waits for the next spoken message in this chat, which takes it in front (``voice_held.py``).
                logger.info("[voice] one word held back, not sent: %s", text)
                self.held_words.hold(self._conversation_id, input_key, text, ONE_WORD)
                await self._end_dropped_utterance(input_key, text, ONE_WORD, held=True)
                return

        now = time.monotonic()
        segment_id = self.detector.segment_count
        if _dispatch_suppressed(
            text=text,
            segment_id=segment_id,
            last_text=self._last_voice_text,
            last_segment_id=self._last_voice_segment_id,
            last_time=self._last_voice_time,
            now=now,
            # The near-text window is the open mic's echo guard (our own reply re-heard). A held Push-to-Talk message
            # can carry no echo (the press stops the reply) and each release sends once, so only the same segment
            # sent twice is a duplicate there: a person repeating themselves on purpose is never dropped.
            window_s=0.0 if self._dispatch_on_flush else VOICE_DEDUP_WINDOW_S,
        ):
            logger.info(
                "[voice] suppressed double-dispatch (seg=%s, %.2fs after %r): %r",
                segment_id, now - self._last_voice_time, self._last_voice_text, text,
            )
            await self._end_dropped_utterance(input_key, text, "Repeat")
            return
        self._last_voice_text = text
        self._last_voice_time = now
        self._last_voice_segment_id = segment_id

        if not self._dispatch_manual:
            # the one-word replies waiting in this chat go in front of this message (``voice_held.py``).
            held = self.held_words.take(self._conversation_id)
            if held:
                text = joined_message((words for _, words in held), text)
                await self._held_joined(input_key, text, held)
        await self._final(input_key, text)
        if self._dispatch_manual:
            # Dictation: the final transcript above IS the product; the composer's
            # explicit Send arrives as text_input.
            logger.info("[voice] dictated (manual dispatch): %s", text)
            if self._part_unheard:
                await self._leave_in_message_box(input_key, text)
            return
        # THE BOUNDARY IS CROSSED HERE: one agentSession.send into this socket's own chat (the pane it began in).
        # A7: with the chips staged in this chat's composer, as a typed send carries its own.
        async with self._one_spoken_turn():
            staged = await self._staged_for_spoken_turn()
            if missing := self._file_missing():
                await self._leave_in_message_box(input_key, text, missing)
                return
            if self._last_heard is not None:
                self._unanswered = (self._last_heard, self._conversation_id, self._tts_generation)
                self._last_heard.sent_at = time.monotonic()
            receipt = await self._submit(text, "voice", queue=queues, attachments=staged or None)
            if receipt.ok and staged:
                await self._attachments_consumed(staged, input_key)
            if not receipt.ok and receipt.to_message_box:
                await self._leave_in_message_box(input_key, text, receipt.error)
                return
            if not receipt.ok:
                # Its row stays, Not sent with Orca's reason, one press from going again (never only a log line).
                logger.warning("[voice] spoken message not sent (%s): %s", receipt.error, text)
                await self._resolve(input_key, "unsent", text, reason=str(receipt.error or "Not sent"))
                return
            await self._resolve(input_key, "sent", text, queued=bool(receipt.queued))

    def _one_spoken_turn(self):
        """This chat's spoken turns go one after another, also when its voice connected anew while one still waits for
        a file (``voice_staging.py``)."""
        if self.staged_attachments is None or self._enrolment_only:
            return nullcontext()
        return self.staged_attachments.in_turn(self._conversation_id)

    async def _staged_for_spoken_turn(self) -> list[str]:
        """A7: the store paths staged for this chat (waiting while some still upload), or none."""
        if self.staged_attachments is None or self._enrolment_only:
            return []
        return await self.staged_attachments.take(self._conversation_id)

    def _file_missing(self) -> str | None:
        """Why this chat's spoken turn can't go yet, or None: a file in its message box didn't upload, or is still
        uploading after the wait for it. No spoken turn goes without it."""
        if self.staged_attachments is None or self._enrolment_only:
            return None
        if self.staged_attachments.failed(self._conversation_id) > 0:
            return FILE_FAILED
        return FILE_UPLOADING if self.staged_attachments.staged(self._conversation_id)[1] > 0 else None

    async def _attachments_consumed(self, paths: list[str], input_key: str) -> None:
        """A7: the spoken turn carried them; the page clears those chips."""
        self.staged_attachments.consumed(self._conversation_id, paths)
        logger.info("[voice] spoken turn carried %d attachment(s)", len(paths))
        await self._send_json({"event": "attachments_consumed", "paths": list(paths), "correlationKey": input_key})

    async def _held_joined(self, input_key: str, text: str, held: list[tuple[str, str]]) -> None:
        """one-word replies held back in this chat went in front of this utterance's words (``text``, the
        joined message). One frame: the page takes their Not sent rows away as this row shows the joined words, so
        neither flashes nor shows twice."""
        if not held:
            return
        logger.info("[voice] %d held word(s) go in front of this message", len(held))
        await self._send_outcome({"event": "held_joined", "correlationKey": input_key, "chat": self._conversation_id,
                                  "text": text, "held": [key for key, _ in held]})

    async def deliver_held(self) -> None:
        """The words waiting in this chat, for the page this socket opened for (a reload, or another device, never
        drew them): Not sent rows at the live edge, with their reason, drawn only where the page has none."""
        if self._dispatch_manual or self._enrolment_only:
            return
        for key, text in self.held_words.waiting(self._conversation_id):
            reason = self.held_words.reason(key)
            frame = {"event": "utterance", "correlationKey": key, "chat": self._conversation_id,
                     "outcome": "unsent", "text": text}
            if reason:
                frame["reason"] = reason
            if reason == ONE_WORD:
                frame["held"] = True
            frame["again"] = True
            await self._send_json(frame)

    async def _end_dropped_utterance(self, input_key: str, text: str, reason: str, *, held: bool = False) -> None:
        """An utterance held back on purpose (one word, an exit phrase, a repeat). In conversation mode its partials
        were already drawn as a spoken row: its final words and ``unsent`` with ``reason`` resolve that row in place as
        Not sent, never a flash that vanishes. Push to Talk holds nothing back but a repeated segment, and resolves only a row its partials drew;
        dictation's words are the composer's and get none."""
        if self._dispatch_manual or (self._dispatch_on_flush and self._drawn_key != input_key):
            return
        await self._final(input_key, text)
        await self._resolve(input_key, "unsent", text, reason=reason, held=held)

    async def _handle_text_input(self, text: str, *, images=None, correlation_key: str | None = None,
                                 steer: bool = False) -> dict:
        """A typed turn arriving over the voice socket.

        Typed text is exact: no polish, exit phrases, single-word filter or dedup,
        and no echo of the user's text. The reply comes back spoken because the
        session is live. Returns the outcome so POST /api/turn can answer with it.
        """
        control_notice = await self._consume_pending_control_interaction(text)
        if control_notice is not None:
            if control_notice.get("delivered") is False:
                # Typed words that answer nothing while an approval waits are not taken: the page says why and
                # gives them back to the composer (they used to vanish behind "Say yes or no").
                error = {"type": "error", "message": str(control_notice.get("text") or "")}
                if correlation_key:
                    error["correlationKey"] = correlation_key
                await self._send_json({"event": "hermes", "data": error})
                return {"ok": False, "error": error["message"], "notice": control_notice}
            await self._send_json({"event": "hermes", "data": control_notice})
            return {"ok": True, "notice": control_notice}
        # Fire's ``images`` field, now any file in Orca's store, goes with the words as
        # Orca's composer sends it (``OrcaChat.send``: image-ref, or @path). Fire refused them here.
        attachments = list(images) if images else None
        # Queued like Orca's plain send unless Orca's setting is off, or this is its alternate
        # (Cmd/Ctrl+Enter, ``steer``), which goes into the running turn at once.
        queues = not steer and await self._lane.queues_follow_ups()
        if not queues:
            steer_notice = await self._deliver_into_the_running_turn(text, origin="typed", attachments=attachments)
            if steer_notice is not None:
                await self._send_json({"event": "hermes", "data": steer_notice})
                return {"ok": bool(steer_notice.get("delivered")), "notice": steer_notice}
        self._unanswered = None  # what is spoken next answers this
        logger.info("[voice] typed turn: %s%s", text, f" (+{len(attachments)} attachments)" if attachments else "")
        receipt = await self._submit(text, "typed", queue=queues, attachments=attachments)
        if not receipt.ok:
            message = receipt.error if receipt.worded else f"The message was not sent: {receipt.error}"
            # The page names its typed send (``correlationKey``) so it can say this in that chat and give the words
            # back to its composer: a typed send over the voice socket is never taken as sent just for leaving.
            error = {"type": "error", "message": message}
            if correlation_key:
                error["correlationKey"] = correlation_key
            await self._send_json({"event": "hermes", "data": error})
            return {"ok": False, "error": receipt.error}
        return {"ok": True, "userItemId": receipt.user_item_id, **({"queued": receipt.queued} if receipt.queued else {})}

    def _detector_quiet(self) -> None:
        """The utterance was ended by hand (a flush, a discard, a mute), not by the quiet after it: the next one starts
        clean. The detector's lead-in still held this one's first words, and its smoothed level was still speech, so a
        second hold straight after opened at once with them in front."""
        self.detector.reset_to_quiet()
        self.detector.buffer.get_segment()
        self.detector.buffer.pre_buffer.clear()
        self.detector.vad.reset()

    async def _flush_pending_speech(self) -> None:
        # A release mid-sentence (Push to Talk: a long held message was lost). The detector cuts a
        # segment only at a pause, so the words after the last pause are still in its buffer: cut them here, or
        # they never reach the ears. A hold spoken without a pause was dropped whole.
        # In a pause there are none: what it holds is the silence since the cut, and the ears make words up from silence.
        self._live_stop()
        pause = (self.detector.state is SpeechState.STOPPING
                 and self.detector.vad.smoothed_prob < self.detector._vad_stop)
        if self.detector.current_segment is None and self.detector.state is not SpeechState.QUIET and not pause:
            self.detector.current_segment = self.detector.buffer.get_segment()
        if not self._is_accumulating and self._transcription_queue.empty() and not self._accumulated_text:
            self.detector.current_segment = None
            return
        if self.detector.current_segment is not None:
            await self._queue_transcription()
        self.detector.current_segment = None
        await self._finalize_and_send()

    async def _hold_pending_speech(self, why: str) -> tuple[str, str, bool] | None:
        """The socket closed mid-utterance (a dropped connection, a reload, another socket replacing it), or the mic
        was muted mid-sentence (``hold_heard``): the words heard so far, the ones after the last pause too,
        transcribed and kept, never sent (E). None when nothing was being said."""
        if self._enrolment_only:
            return None
        self._live_stop()
        if self.detector.current_segment is None and self.detector.state is not SpeechState.QUIET:
            self.detector.current_segment = self.detector.buffer.get_segment()
        if not self._is_accumulating and self._transcription_queue.empty() and not self._accumulated_text:
            self.detector.current_segment = None
            return None
        if self.detector.current_segment is not None:
            await self._queue_transcription()
        self.detector.current_segment = None
        await self._transcription_queue.join()
        self._is_accumulating = False
        text = _clean_transcript(self._accumulated_text.strip())
        self._accumulated_text = ""
        if not text:
            return None
        key = self._voice_input_key or f"voice-input:{uuid.uuid4()}"
        logger.info("[voice] %s: %d chars kept unsent for chat %s", why, len(text), self._conversation_id)
        return key, text, self._dispatch_manual

    async def deliver_unsent(self, input_key: str, text: str, *, dictated: bool) -> None:
        """An utterance this chat's previous socket closed in the middle of: its whole words for the row the page drew
        (dictation: for the composer), and, spoken, Not sent: the connection was lost before it ended. Its words wait
        for the next message (the previous socket held them as it closed)."""
        await self._final(input_key, text)
        if not dictated:
            self.held_words.hold(self._conversation_id, input_key, text, "Connection lost")
            frame = {"event": "utterance", "correlationKey": input_key, "chat": self._conversation_id,
                     "outcome": "unsent", "text": text, "reason": "Connection lost"}
            await self._send_json(frame)

    async def hold_heard(self) -> None:
        """the mic was muted mid-sentence. Muting stops the frames, so the detector would wait in the middle of
        the utterance until the mic opens again and then send the old words late. Instead the utterance ends now: its
        words, the ones after the last pause too, wait at the live edge (Not sent, Send or Discard) for the next message
        in this chat, and the detector is quiet, so speech after the mute opens again is a new utterance. Push to Talk
        sends what its hold heard at release, and dictation's words are the composer's: neither changes."""
        if self._enrolment_only or self._dispatch_manual or self._dispatch_on_flush:
            return
        held = await self._hold_pending_speech("mic muted mid-utterance")
        self._detector_quiet()
        await self._voice_id.hold_ended(sent=False)
        await self._send_state()
        if self._part_unheard:
            await self._leave_in_message_box(*(held[:2] if held else (self._voice_input_key or "", "")))
            return
        if held is None:
            return
        key, text, _ = held
        # The outcome carries the whole words: the row shows them as it resolves (no final before it, which would draw
        # the row as sending for a moment).
        await self._resolve(key, "unsent", text)

    async def _discard_pending_speech(self) -> None:
        self._live_stop()
        self.detector.current_segment = None
        self.detector.buffer.get_segment()  # the words of an aborted hold never open the next one
        if not self._is_accumulating and self._transcription_queue.empty() and not self._accumulated_text:
            return
        await self._transcription_queue.join()
        self._is_accumulating = False
        self._part_unheard = False
        discarded = self._accumulated_text
        self._accumulated_text = ""
        if discarded:
            # The page asked for it: a Push-to-Talk hold it cancelled, or voice it stopped (its own Not sent row keeps
            # the words it drew). A click on another pane no longer discards: the utterance finishes where it began.
            logger.info("[voice] capture discarded by the page (cancelled hold or voice stopped): %d chars, no turn "
                        "created (chat %s)", len(discarded), self._conversation_id)

    # ── outbound ───────────────────────────────────────────────────────────

    async def _send_state(self) -> None:
        state = self.detector.get_state()
        await self._send_json({"event": "state", "incarnation": PROCESS_INCARNATION, **state})

    async def _send_tts(self, text: str, *, generation: int | None = None, voice_id: str | None = None,
                        identity: dict | None = None) -> bool:
        """Speak one phrase under its own generation (checks: before render, after
        render and per media chunk).

        ``identity`` (``speech_id``, ``speech_sequence``, ``turn_id``) is the phrase's replay
        identity, already committed to the speech log by the turn speaker; it rides the phrase's
        media frames. A phrase that is stopped or detached before it is sent stays recoverable.
        """
        generation = _resolve_tts_generation(self, generation)
        if self._output_muted and generation > 0:
            self._muted_generations.add(generation)
        if self._muted(generation) or _tts_cancelled(self, generation) or _transport_detached(self):
            if identity:
                self._log_withheld(generation, identity)
            else:
                logger.info("voice speech phrase skipped generation=%s reason=stopped", generation)
            return False
        if self._unanswered is not None and generation > self._unanswered[2]:
            self._unanswered[0].agent_began(time.monotonic())
        # Voice per chat: only the voice argument is added, and only when a chat chose one; the language only when the
        # chat's is not English (the voice picker).
        voice = {"voice_id": voice_id} if voice_id else {}
        language = self._other_language()
        if language:
            voice["language"] = language
        transmit = self._send_media_cb
        if identity:
            async def transmit(audio_bytes: bytes, mime: str, generation: int) -> bool:
                return await self._send_media_bytes(mime=mime, audio_bytes=audio_bytes, generation=generation, **identity)

        waits = getattr(self.resources, "voice_loading", lambda: False)()

        async def loaded() -> None:
            nonlocal waits
            if waits:
                waits = False
                await self._send_json({"event": "voice_loading", "on": False})

        async def send_media(audio_bytes: bytes, mime: str, generation: int) -> bool:
            await loaded()
            # Never over the person (``voice_floor.py``): rendered as soon as it was ready, the
            # phrase's audio waits while the user has the floor, then goes; the phrases behind it follow in order.
            await wait_for_the_floor(self, generation)
            if self._muted(generation) or _tts_cancelled(self, generation) or _transport_detached(self):
                return False  # stopped or muted while held: withheld like any stopped phrase
            return await transmit(audio_bytes, mime, generation)

        if waits:  # the page shows that Fire is at work until there is something to hear
            await self._send_json({"event": "voice_loading", "on": True})
        try:
            sent = await self._stack_session.speak(
                text,
                generation=generation,
                send_media=send_media,
                cancelled=lambda: self._muted(generation) or _tts_cancelled(self, generation) or _transport_detached(self),
                **voice,
            )
        finally:
            await loaded()
        if sent and self._unanswered is not None:
            asked, chat, before = self._unanswered
            if generation > before and chat == self._conversation_id:
                self._unanswered = None
                asked.answered(time.monotonic())
                self._answering = asked, generation
        elif sent and self._answering is not None and self._answering[1] == generation:
            self._answering[0].more = True
        if not sent and identity:
            self._log_withheld(generation, identity)
        return sent

    def _muted(self, generation: int) -> bool:
        return generation in self._muted_generations

    def _log_withheld(self, generation: int, identity: dict) -> None:
        # Fire's line: silence with a stated reason and a recoverable artifact.
        withheld = (
            "muted" if self._muted(generation)
            else "cancelled" if _tts_cancelled(self, generation)
            else "detached" if _transport_detached(self)
            else "unsent"
        )
        logger.info(
            "voice speech withheld generation=%d speech=%s reason=%s recoverable=%s",
            generation, identity.get("speech_id"), withheld, "true",
        )

    async def _send_media_cb(self, audio_bytes: bytes, mime: str, generation: int) -> bool:
        return await self._send_media_bytes(mime=mime, audio_bytes=audio_bytes, generation=generation)

    async def _send_media_bytes(self, *, mime: str, audio_bytes: bytes, generation: int | None = None,
                                speech_id: str | None = None, speech_sequence: int | None = None,
                                turn_id: str | None = None, message_id: str | None = None) -> bool:
        """Fire's transfer: inline <= 512 KiB, else 256 KiB chunks.

        ``generation`` rides every media frame. ``speechId``, ``speechSequence`` and ``turnId``
        ride them too when the phrase has a replay identity (derived from Orca's
        history, see ``fire_engine.speech_log``): the sequence is the page's dedupe key, so a phrase
        heard live and the same phrase recovered later are one item. ``messageId``, the assistant
        message the phrase is from, rides with them (per-message Replay).
        """
        generation = _resolve_tts_generation(self, generation)
        identity: dict = {"generation": generation}
        if speech_id is not None:
            identity["speechId"] = speech_id
        if speech_sequence is not None:
            identity["speechSequence"] = speech_sequence
        if turn_id is not None:
            identity["turnId"] = turn_id
        if message_id is not None:
            identity["messageId"] = message_id
        payload = {"event": "media", "mime": mime, "audio": _encode_audio(audio_bytes), "index": 0, **identity}
        if _json_payload_size(payload) <= VOICE_MEDIA_INLINE_LIMIT_BYTES:
            sent = await self._send_json(payload)
            logger.info("voice media inline bytes=%d generation=%d sent=%s", len(audio_bytes), generation, sent)
            return sent

        media_id = uuid.uuid4().hex
        total_chunks = (len(audio_bytes) + VOICE_MEDIA_CHUNK_BYTES - 1) // VOICE_MEDIA_CHUNK_BYTES
        if not await self._send_json({
            "event": "media_start", "id": media_id, "mime": mime,
            "bytes": len(audio_bytes), "chunks": total_chunks, **identity,
        }):
            return False
        for index, start in enumerate(range(0, len(audio_bytes), VOICE_MEDIA_CHUNK_BYTES)):
            if _tts_cancelled(self, generation):
                logger.info("voice media transfer cancelled index=%d/%d id=%s", index, total_chunks, media_id)
                return False
            chunk = audio_bytes[start:start + VOICE_MEDIA_CHUNK_BYTES]
            if not await self._send_json({"event": "media_chunk", "id": media_id, "index": index, "audio": _encode_audio(chunk)}):
                return False
        return await self._send_json({
            "event": "media_end", "id": media_id, "mime": mime,
            "bytes": len(audio_bytes), "chunks": total_chunks, **identity,
        })

    async def voice_id_changed(self) -> None:
        """Voice ID was turned on or off (``PUT /api/voice-id``): this conversation goes on with the new setting."""
        if not self._shut_down:
            await self._voice_id.apply_setting()

    async def _send_voice_id_status(self) -> None:
        await self._send_json({"event": "voice_id", **self._voice_id.status()})

    async def _send_json(self, payload: dict) -> bool:
        if self._transport_detached:
            return False
        try:
            text = _json_text(payload)
            size = len(text.encode("utf-8"))
            if size > VOICE_WS_PAYLOAD_LIMIT_BYTES:
                event = payload.get("event", "unknown")
                logger.warning("Dropping oversized voice websocket payload event=%s bytes=%d", event, size)
                if event != "progress":
                    await self._send({
                        "event": "progress",
                        "kind": "transport",
                        "text": f"Omitted oversized {event} payload from voice stream.",
                    })
                return False
            await self._send(payload)
            return True
        except Exception:
            logger.info("voice frame undelivered event=%s", payload.get("event", "unknown"))
            return False
