// Lifted from: Saint Elmo Systems
// Mode: shim
// Modifications:
//   1. Fire's voice binding is lifted block by block; with the helpers they call.
//      Inside them, ONLY these were deleted: realm checks (one constant realm, always
//      current), applyChunk / turnProjection / unwitnessed-marking calls,
//      refreshVoiceWorkspaceHoldings, the permission and inference overrides (null),
//      startConnectionDiagnostics.
//   1b. Audio replay: Fire's speech recovery is lifted back: the reader
//      bound per chat and recovery on selection, after the session's own
//      redial and after every new socket. The
//      engine serves Fire's speech routes, worked out from Orca's history.
//   2. Where a lifted block asked `turnProjection` for the live turn, it asks the Orca
//      mirror instead (`liveTurnAddress`): the selected chat is working, and its open
//      turn item is the turn. `acknowledgeFacet` keeps turnProjection.acknowledge's
//      outcome rule (no address -> 'no_live_turn', else 'applied').
//   3. Every other field is companion data: Orca chats as runtime-door agents, the
//      transcript from the companion's SSE mirror of Orca history (orca-transcript.ts),
//      the consent card from SSE `hermes consent`, typed turns through session.sendText
//      when a voice socket is live and POST /api/turn otherwise, in-memory drafts,
//      no permission options, no model selector data.
//   4. One voice session at a time (decision D3): when the selected chat changes while
//      listening, the session is ended and started again on the new chat. This
//      replaces Fire's warm hand-off effect.
//   5. A test-only `createSession` prop (default: Fire's createAudioSession), so the
//      consent / stop / send paths can be unit-tested with a fake AudioSession.
//   6. Voice state carries over a D3 chat change. Fire's
//      warm hand-off kept the session listening, so its mutes never reset; D3's
//      stop+start would reset them (the shared mic unmutes when its last session lets
//      go). So a D3 restart skips the mute reset, and every new session gets the
//      operator's mic mute and output mute before its mic attaches. A deliberate stop
//      still starts the next session clean, as in Fire, now with the manual output
//      mute's ref cleared too.
//   7. The heard rows drawn are `liveHeardRows` (Fire v0.1): an utterance the engine
//      dropped (its empty final, or no final before the next utterance) leaves the
//      transcript at once instead of staying under every later row.
//   8. Toggling Voice ID while listening leaves the session as it is (Fire ends it: its engine fixes the gate per
//      socket). The engine applies the setting to the open socket and says on it what is in force, so the reply
//      being spoken, the microphone and the mutes go on. Ending and reopening the session stopped the reply for good
//      and let go of the microphone, which on an iPhone or iPad moves the whole device's sound.
//   9. A Stop sent before the chat's turn item exists (`orca:<chat>`, seen with Codex) is answered by
//      the terminal of the turn item that arrives after it (Fire v0.1).
//  10. Orca's queue (Q1.3: queue like Orca, with its Steer): the selected chat's
//      queued cards from the SSE `chat_queue` frame (`selectedQueue`), and the card's actions through
//      the engine's queue routes (`sendQueued`, `deleteQueued`, `resumeQueue`); a failure is said in
//      the attention row.
//  11. Orca's alternate send (Q1.4: Cmd/Ctrl+Enter while the agent works steers at once instead of
//      queueing): the page's host hook marks the keypress (`markAlternateSend`, for that one event),
//      and the composer's own steer (`steerMessage`) then goes as `POST /api/turn {steer: true}`, also
//      while a voice socket is live (the engine routes it to that socket's typed path).
//  12. A spoken utterance that became Orca's queued card shows once, as the card (Q1.5): its heard row
//      is hidden from the moment a waiting card holds the same words, and stays hidden until Orca's
//      own user row settles it (`queuedHeardRows`). 13 Dec: the card is then the words' only copy, so the hidden row
//      leaves the chat's heard rows (a deleted card's words were never sent; nothing of them stays to be drawn).
//  13. Attachments, Orca's way (attachments plan A4): a send may be attachments alone; on the HTTP path the
//      paths go with the words (`postTurn(text, fetch, false, paths)`); the voice socket keeps Fire's
//      `sendText(text, images)`. A send pressed while this chat's files still upload waits for them (bounded: Orca
//      disables Send, and Fire's Send can't be disabled from outside) and takes the ones that finished meanwhile out
//      of the visible draft into the send, back into it if the send fails; if an upload fails, nothing is sent,
//      and its chip, which stays, holds every send (the alternate one too) until it uploads or is removed.
//      `addDraftAttachment(chatId, …)` puts a stored file into that chat's draft, whichever chat is selected;
//      `removeDraftAttachment(path)` takes one out of the selected chat's draft (the host's chips, ComposerAttachments).
//  14. A spoken turn carries the chips (attachments plan A7): the host stages each chat's chips with the engine
//      (voice_staging.py); when a spoken turn took them the engine says `attachments_consumed` on this chat's voice
//      socket, and the voice session's wire adapter (Fire's own seam, `wire.decodeInbound`) takes those files out of
//      that chat's draft, as a typed send takes its own. Every other inbound frame passes through unchanged.
//  15. A speech pipeline picked while listening opens the voice again on it (in D3's one-session
//      form; the open session used to stay on the old pipeline until a reload). The session
//      ends and opens on the selected chat with the new pipeline, keeping the mutes (D3's relisten marker); with
//      voice off the choice applies the next time voice starts, as in Fire.
//  16. Select the next voice mode immediately and finish any pending input in its original mode.
//  17. Orca's dictation shortcut uses a transient capture posture on the same Fire microphone.
//  18. The drafts live in a small store outside the window's state (src/draft-store.ts;
//      each keystroke re-rendered the whole window). `useSwitchBoardWindow` is the window's view model: it
//      writes the store (`setSelectedDraft`, the attachment moves) and hands it out as `drafts` with the selected
//      chat's `draftScope`, without the draft itself, so typing renders only what reads it. `useSwitchBoardVM` is
//      that view model with `selectedDraft` read from the store, the shape Fire's composer binds to.
//  19. The phone's voice comes back with its route (src/phone-voice-recovery.ts).
//      In Fire's phone app only (the web view's FirePhone marker, iPhone and iPad): while the session redials, the
//      attention row says "Reconnecting…"; when it gives up, the voice stays on with that line, the page asks the door
//      until it answers, and the same conversation opens again (a new socket, the operator's mutes; nothing captured
//      in between is sent). A Stop, voice off, another start, a chat change, a door that refuses the phone, or the page
//      going away ends the wait. Everywhere else a lost voice ends as before.
//  20. Voice input keeps every word (9 Dec). (a) An utterance belongs to the pane it began in until it ends: a chat
//      change while the person is still talking (or a released hold is still being heard) waits for that utterance's
//      final on the old chat's session, which sends it there (D3's stop used to discard it: Fire's abortMic on
//      navigation); then the voice moves. No timer ends the wait, however long the person talks: only the turn
//      ending, a cancelled hold, voice off or the session's socket gone. (b) The
//      switch keeps capture: mic-bus `bridgeMic` holds the mic and keeps its frames from the old session's release
//      (or, when a chat change waits, from the utterance's end, `speech_end`) until the new session's mic is
//      attached, then hands them over first (never in Push-to-Talk). (c) The heard
//      row has a life (orca-transcript.ts HeardTurn): listening (each partial is the whole utterance so far, so the
//      line grows in place), sending, sent (the engine's `utterance` frame, read by the wire adapter), answered, or
//      unsent with why; a session that ends mid-utterance leaves its row Not sent; a final no Orca row matches within
//      HEARD_UNMATCHED_MS is Not sent; Not sent rows offer Send here (`sendHeard`, POST /api/turn {resend}) and Copy.
//      (d) A row settles against its own chat's items in the same render that brings Orca's row, which keeps the heard
//      row's React key (`renderKey`): the line becomes the sent message in place. A resolved row stays where it was
//      resolved instead of under every later row. (e) Any pane's chat's heard rows (`heardRowsFor`, `forgetHeard`) for
//      a watched pane (ChatFloor). (f) A voice socket's notices and errors are said in that socket's chat; typed words
//      the engine refuses on the socket (named by a correlation key) come back to their draft; a dictation final for a
//      pane no longer in front goes to that pane's draft.
//  21. A one-word reply joins the next spoken message (9 Dec). The engine holds a lone word back in conversation mode
//      (`held` on its Not sent outcome): its row offers Send alone (`sendHeard` names it, POST /api/turn {resend, held}).
//      Unless it is pressed, the next spoken message in that chat takes the word in front; the engine's `held_joined`
//      frame takes the waiting rows away as that utterance's row shows the joined words, in one change
//      (`joinHeldRows`). A socket that opens redraws the words waiting in its chat (`again`) only where none is drawn.
//  22. Unsent words live only at the live edge (12 Dec). Every way words fail to go out is the same Not sent row: an
//      engine outcome, the mic muted mid-sentence (`toggleMicMuted` asks the engine to end the utterance, POST
//      /api/heard {mute}: muting stops the frames, so it would otherwise never end), the session ending, a final Orca
//      never matched, a line still listening HEARD_STALL_MS after the engine's `speech_end` (`noteSpeechFor`). Its
//      words wait by the engine's key (`key`); the row is drawn last, never pinned into history. The page's own Not
//      sent rows wait in the engine too ({wait}). Send names every row's key; Discard (`discardHeard`) removes the row
//      and the engine's copy ({discard}), as does a late Orca row settling one. A typed message (and the alternate
//      send) takes the chat's waiting rows in front (`sendJoined`, `joinedMessage`): one sending row drawn as they
//      leave, POST /api/turn {joins}; refused, they come back as they were.
//  23. Live words: an operator partial's `tentative` (the end of its words that may still change) is read by the wire
//      adapter and carried on the listening row (`heard.tentative`), for the transcript's lighter tail. Any later
//      partial without one, or the final, draws the row without it. Dictation reads the same tail (`tailOf`) for the
//      message box (modification 28).
//  24. A message being spoken stays with the chat it began in, in every door (13 Dec). Losing the voice focus (another
//      window of this door clicked, the page hidden, another door's page holding the engine's mic lease) used to
//      discard it: the focus loss detached the mic with abortMic. Now, while an utterance is open (20's
//      `utteranceOpen`), the detach waits: the mic stays with the message until it ends, sent to the chat it began
//      in, and only then lets go (abortMic, with nothing left to discard); focus back before that changes nothing.
//      Across doors the engine's lease waits the same way (fire_engine/lease.py).
//  25. Dictated words reach one message box, once (16 Dec). Every partial and the final name the whole utterance so
//      far, so a ledger (src/dictation-claims.ts) keeps what a composer wrote and let go of (sent, edited, or its pane
//      left) and only the words after it are handed on: to the composer, or, once the utterance's own composer is gone,
//      to the end of its chat's draft, partial by partial. A capture that ends with no final clears the preview too
//      (`reset`, after its session was let go): it used to stay and fill the box of every pane opened next. The
//      composer asks what a final still brings as it writes it (`untaken`): a key pressed since it came lets go of words.
//  26. 20's one rule in every speaking mode (16 Dec): the pane's change waits for the open utterance, then `switchNow`.
//      (a) A chat the voice was on is found again after it is left, listed or not: the page reads the list once, so
//      leaving a chat started later found no session, took its utterance for ended and discarded it. (b) The Dictate
//      shortcut waits too (it stopped the voice at once, discarding); its voice then ends instead of moving. (c) In
//      dictation nobody waits for the turn to end (seconds, up to the engine's quiet limit): a pause within
//      LAST_WORD_MS of the click is the end of the sentence, so the engine is asked to hear out what it has (`flush`).
//      An open conversation never does this: there it would send half a message. (d) A Push-to-Talk hold whose composer
//      leaves with its pane still ends at its release (useComposerController).
//  27. Words the engine will not send by itself (its `utterance` outcome `draft`: part of them wasn't heard, a terminal
//      agent can't take them, a file beside them didn't upload):
//      their row leaves and they go, once, to the end of their own chat's draft, with the reason in that chat's
//      attention row until they are sent (voice opening again there clears only its own errors). Dictation's words are there already, so its frame brings the reason alone.
//  28. Live words in the message box (17 Dec). The ledger (src/dictation-claims.ts) is told each partial's tail and
//      hands it on with the words (`dictationClaims.tentative`): the composer draws that end lighter and rewrites it
//      until the pause. A tail that was no words is taken out again. A guess is never added to the draft of a pane that
//      was left: the one its composer leaves there is replaced by its settled words (`withLeftover`).
//  29. The first words (24 Dec). The page says it listens from the press on; the line to the engine opens up to a second
//      later (longer on an engine just started). The session keeps what its microphone hears meanwhile and sends it
//      first (conversation-session.ts, `keepFirstWords`). Never Push to Talk, a chat switch (20's handoff keeps those) or
//      a conversation opening again after a lost line (19); voice off, a mute, another mode or another chat drop it.
//  30. A hold right after a finished dictation (24 Dec). Tapping a dictation finished turns the voice off once the engine
//      has the last words; on a slow line that came in the middle of a Push-to-Talk hold begun meanwhile and cancelled it.
//      The hold now takes the line over: sent, the voice stays as after any hold; cancelled, it goes off then.
//  31. The same with Push to Talk as the chosen mode and the dictation started by its shortcut (24 Dec). The mode is
//      still dictation until the last words are in, and a hold begun meanwhile never started (let go, it muted the
//      microphone). It now waits, as a hold whose line is opening does, and starts once the mode is Push to Talk again.
//  32. A microphone that is refused, missing or in use (26 Dec) says so and what to do (src/microphone-failure.ts), never
//      the browser's own words, which stay behind the line's Copy.
//  33. A chat whose app hasn't answered yet (27 Dec). `selectOrcaChat` answers true for it, so whoever asked can ask again
//      (Fire: lane-follows-pane.ts). An app's refusal is still shown and never retried.
//      No answer yet is said over the chat (its pane's "Not live"), not a second time in the message box's place.
//  34. A chat is labelled with its app's name (26 Dec): an app's id can differ from its name ("cursor" is Grok Build).
//  35. No program words over the composer (27 Dec). The read of what a chat has said (src/missed-speech.ts) is asked again
//      while the chat's app is still starting, says one plain line only after that, and takes it back once a read gets
//      through; any other failure that is only the browser's name for it shows its plain line (src/failure-details.ts).
//  36. Its lines are two to five words (27 Dec).
//  37. Play under an answer to typed words (1 Jan). With no voice session in the chat nothing read its speech again after
//      it was opened, so an answer that came while it stayed open had no Play. It is read once more as the answer ends.
//  38. The voice at work (30 Dec): `voiceWorking` is true from the engine's `speech_end` until its next state frame (it
//      sends none while it hears the last words out), and while a spoken answer waits for its voice to load
//      (`voice_loading`). The pane shows its working light for it.
'use client';

import type { DraftCompositionTarget } from '../../../src/draft-composition-target';
import {
  askRoute,
  browserRouteWake,
  createRouteWatch,
  inPhoneShell,
  VOICE_RECONNECTING,
  type RouteWatch,
} from '../../../src/phone-voice-recovery';
import { createDraftStore, useWithSelectedDraft } from '../../../src/draft-store';
import { createDictationLedger, withLeftover, type DictationClaims, type Leftover } from '../../../src/dictation-claims';
import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from 'react';
import type { AgentEndpoint, AgentProfile, AgentView, Turn } from '@/lib/domain/types';
import {
  EMPTY_SESSION_RUNTIME_STATE,
  clearTurnScoped,
  projectSessionRuntime,
  type SessionRuntimeState,
} from '@/lib/domain/session-runtime-state';
import {
  createAudioSession,
  deriveWsUrl,
  type AgentLiveState,
  type AudioSession,
  type VoiceIdStatus,
} from '@/lib/voice/audio-session';
import {
  INACTIVE_VOICE_ID_GATE_PORT,
  INACTIVE_VOICE_SIGNAL_PORT,
} from '@/lib/voice/voice-signal';
import {
  bargePlayback,
  bindConversationSpeechTransport,
  dropAllFloor,
  grantFloorTo,
  recoverConversationSpeech,
  setFocusedConversation,
  stopPlayback,
  subscribeFloorObservers,
} from '@/lib/voice/floor-arbiter';
import { createSpeechTransport } from '@/lib/voice/speech-transport';
import { subscribeAskedToHear } from '@/shared/voice-web/playback-authority';
import { useMessageSpeechPlayback } from '@/lib/voice/use-message-speech-playback';
import { voiceCloseNotice } from '@/lib/voice/voice-close-notice';
import { describeError } from '@/lib/errors';
import { failureLine } from '../../../src/failure-details';
import { microphoneFailure } from '../../../src/microphone-failure';
import { createMissedSpeechReader, MISSED_SPEECH } from '../../../src/missed-speech';
import { voiceSubprotocols } from '@/lib/voice/edge-ws';
import {
  fireConversationRuntime,
  type SelectionLease,
} from '@/lib/voice/conversation-runtime';
import { useBabelToken } from '@/lib/auth/babel-token';
import { useVoicePreferences } from '@/lib/voice/voice-preferences';
import {
  createConversationVoiceControls,
  type ConversationVoiceControls,
} from '@/lib/voice/conversation-voice-controls';
import { setVoiceIdEnabled } from '@/lib/voice/voice-id-settings';
import { createRealmClock, type WorkspaceRealm } from '@/viewmodels/workspace-generation';
import {
  cancelTurn,
  readCancelDispatch,
  type CancelDispatchOutcome,
} from '@/usecases/cancelTurn';
import type {
  ControlAcknowledgement,
  ControlEffect,
  ConversationIdentity,
  TurnAddress,
  TurnTerminal,
} from '@/usecases/operatorIntent';
import { sessionScopeFromKey, sessionScopeKey } from '@/lib/sessions/session-scope';
import type { FireComposerDraft, FireSessionSummary } from '@/lib/workspace/fire-workspace-cache';
import { failedUploads, waitForPending } from '@elmo/composer-voice/orca/components/native-chat/attachments/chips/native-chat-pending-attachment-cache';
import {
  NO_DISMISSED_ATTENTION,
  dismissAttention,
  projectSelectedAttention,
  pruneDismissedAttention,
  type DismissedAttention,
} from '@/lib/domain/dismissed-attention';
import {
  withoutPendingInteraction,
  withPendingInteractionError,
} from '@/lib/interactions/interaction-state';
import type { ProjectedPendingConsent } from '@/lib/interactions/pending-interaction-read';
import {
  isTerminalInteractionResponseError,
  postInteractionResponse,
  terminalInteractionResponseMessage,
} from '@/lib/interactions/interaction-response';
import {
  EMPTY_CHAT_QUEUE,
  heardAction,
  listChats,
  postTurn,
  queueAction,
  resendSpoken,
  selectChat,
  subscribeCompanionEvents,
  type ChatQueue,
  type CompanionEvent,
  type HermesConsent,
  type HermesNotice,
  type ItemView,
  type OrcaChat,
} from '@elmo/orca-client/companion-api';
import { agentOf } from '@elmo/orca-client/offers';
import { agentName } from '@elmo/orca-client/orca-tree';
import {
  discardHeardRow,
  endHeardRows,
  heardKeyOf,
  joinedMessage,
  joinHeldRows,
  speechEndedRows,
  speechStartedRows,
  waitingRows,
  keyedRows,
  pinHeardRows,
  expireHeardRows,
  heardOf,
  latestSequence,
  latestTurnItemId,
  matchHeardRows,
  nextHeardExpiry,
  openTurnItemId,
  placeHeardRows,
  queuedHeardRows,
  orcaTranscript,
  resolvedHeard,
  withHeard,
  turnTerminal,
  type HeardTurn,
} from '@elmo/transcript/orca-transcript';
import { bridgeMic, type MicBridge } from '@/shared/voice-web/mic-bus';

export type SessionSummary = FireSessionSummary;

type TranscriptMap = Record<string, Turn[]>;
type ActiveSessionMap = Record<AgentEndpoint, string>;

/** How long a Stop waits for the turn's terminal before saying `accepted`. */
const TURN_TERMINAL_WITNESS_MS = 8_000;
/** Modification 20: the longest the frames kept across a D3 switch wait for the new session's mic; then dropped. */
const HANDOFF_BRIDGE_MS = 20_000;
/** Modification 26: the engine hears a pause this long after the last word at most (its detector smooths). */
const LAST_WORD_MS = 700;
/** Modification 20: how many typed sends over a voice socket are remembered, so a refusal can give the words back. */
const TYPED_OVER_VOICE_KEPT = 20;

/** One realm for the life of the page: Fire's realm checks always pass here. */
const COMPANION_REALM: WorkspaceRealm = createRealmClock(null).current();

function newTurnId(): string {
  return `t_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function isFreshKey(key: string | null | undefined): boolean {
  return !key || key.startsWith('new:');
}

function voiceSessionKey(endpoint: string, sessionKey: string): string {
  return `${endpoint}::${sessionKey}`;
}

function endpointFromVoiceSessionKey(key: string): string {
  return key.split('::')[0] ?? key;
}

function optimisticTurnId(correlationKey: string): string {
  return `optimistic:${correlationKey}`;
}

/** An Orca chat as a Fire runtime door (decision D4). */
export function orcaChatEndpoint(sessionId: string, origin = window.location.origin): AgentEndpoint {
  return `${origin}/runtime-doors/${encodeURIComponent(sessionId)}`;
}

function orcaChatProfile(chat: OrcaChat): AgentProfile {
  const label = (chat.agent && agentName(agentOf(chat.sessionId, chat.agent))) || chat.title || chat.sessionId;
  return {
    id: chat.sessionId,
    label,
    monogram: label.slice(0, 2).toUpperCase(),
    capabilities: ['text', 'audio'],
  };
}

const EMPTY_DRAFT: FireComposerDraft = Object.freeze({ value: '', attachments: [] }) as FireComposerDraft;
/** Modification 13: how long a send waits for its chat's uploads to finish. */
const SEND_UPLOAD_WAIT_MS = 120_000;
const UPLOAD_STILL_RUNNING = 'Still uploading';
type DraftAttachment = FireComposerDraft['attachments'][number];
const EMPTY_TURNS: Turn[] = [];
const EMPTY_SESSION_SUMMARIES: SessionSummary[] = [];

/** The server's selected chat and its history, mirrored from GET /api/events. */
type LaneMirror = Readonly<{
  chat: OrcaChat | null;
  items: ReadonlyMap<string, ItemView>;
  working: boolean;
  actionable: readonly string[];
}>;

const EMPTY_LANE: LaneMirror = Object.freeze({
  chat: null,
  items: new Map<string, ItemView>(),
  working: false,
  actionable: [],
});

/** Notices reach this page on the voice socket AND on SSE; one fact is shown once. */
const NOTICE_ECHO_MS = 2_000;

type Props = {
  draftTarget?: DraftCompositionTarget;
  /** Fire's tab audio focus (useTabAudioFocus), as SwitchBoard passes it. */
  audioFocused?: boolean;
  visible?: boolean;
  /** Test seam only: the voice session factory. Production uses Fire's createAudioSession. */
  createSession?: typeof createAudioSession;
};

/** Modification 18: the window's view model, every field but the selected draft (read it from `drafts`). */
export function useSwitchBoardWindow({ audioFocused = true, visible = true, createSession = createAudioSession, draftTarget }: Props = {}) {
  const workspaceRealm = COMPANION_REALM;
  const {
    voiceMode: preferredVoiceMode,
    setVoiceMode: setVoiceModePreference,
    speechPipeline,
    setSpeechPipeline,
    registerEnrollmentPreparation,
  } = useVoicePreferences();
  const [shortcutDictation, setShortcutDictation] = useState(false);
  /** `held`, `due` (modification 30): a hold has taken this finished dictation's line; its own end of the voice came meanwhile. */
  const dictationShortcut = useRef<{ sessionKey: string; wasListening: boolean; finishing: boolean; held?: boolean; due?: boolean } | null>(null);
  const selectedVoiceMode = draftTarget || shortcutDictation ? 'dictation' : preferredVoiceMode;
  /** Modification 31: a hold waiting for the finished dictation before it, in the chat it was pressed in. */
  const waitingHold = useRef<{ sessionKey: string | undefined; settle: (started: boolean | Promise<boolean>) => void } | null>(null);

  // ── companion data: the Orca chats and the selected chat's mirror ─────────
  const [orcaChats, setOrcaChats] = useState<OrcaChat[]>([]);
  const [lane, setLane] = useState<LaneMirror>(EMPTY_LANE);
  // The mirror is written synchronously (SSE frames arrive in bursts, before a
  // render), so every reader sees the frame before it; `lane` renders it.
  const laneRef = useRef(lane);
  const commitLane = useCallback((next: LaneMirror) => {
    laneRef.current = next;
    setLane(next);
  }, []);
  /** This page chose a chat. Until it does the floor is empty (never remembered). */
  const [chosen, setChosen] = useState(false);
  // Modification 10: Orca's queued cards for the lane's chat (SSE `chat_queue`).
  const [laneQueue, setLaneQueue] = useState<{ sessionId: string | null; queue: ChatQueue }>(
    { sessionId: null, queue: EMPTY_CHAT_QUEUE },
  );
  const seenAtRef = useRef<Map<string, string>>(new Map());
  const [companionError, setCompanionError] = useState<string | null>(null);
  const [sendInFlight, setSendInFlight] = useState(false);
  const terminalWaitersRef = useRef<Set<() => void>>(new Set());

  const selectedChat = chosen ? lane.chat : null;
  const draftId = draftTarget?.id;
  const selectedEndpoint: AgentEndpoint = draftId ? orcaChatEndpoint(draftId)
    : selectedChat ? orcaChatEndpoint(selectedChat.sessionId) : '';

  const allChats = useMemo(() => {
    if (!selectedChat || orcaChats.some((chat) => chat.sessionId === selectedChat.sessionId)) return orcaChats;
    return [...orcaChats, selectedChat];
  }, [orcaChats, selectedChat]);
  // Modification 26: a selected chat stays listed once it is left.
  useEffect(() => {
    if (!selectedChat) return;
    setOrcaChats((prev) => prev.some((chat) => chat.sessionId === selectedChat.sessionId) ? prev : [...prev, selectedChat]);
  }, [selectedChat]);
  const activeSessionByEndpoint: ActiveSessionMap = useMemo(
    () => Object.fromEntries([
      ...allChats.map((chat) => [orcaChatEndpoint(chat.sessionId), chat.sessionId]),
      ...(draftId ? [[orcaChatEndpoint(draftId), draftId]] : []),
    ]),
    [allChats, draftId],
  );
  const profiles: Record<AgentEndpoint, AgentProfile> = useMemo(
    () => Object.fromEntries(allChats.map((chat) => [orcaChatEndpoint(chat.sessionId), orcaChatProfile(chat)])),
    [allChats],
  );
  const agentViews: AgentView[] = useMemo(
    () => allChats.map((chat) => {
      const endpoint = orcaChatEndpoint(chat.sessionId);
      return {
        endpoint,
        agentId: chat.sessionId,
        // Fire's defaultStateForNewAgent
        state: { kind: 'live', intent: 'intake' },
        source: 'remote-url',
        label: profiles[endpoint]?.label,
        profile: profiles[endpoint] ?? null,
      } satisfies AgentView;
    }),
    [allChats, profiles],
  );
  const selectedView = useMemo(
    () => agentViews.find((agent) => agent.endpoint === selectedEndpoint) ?? null,
    [agentViews, selectedEndpoint],
  );
  const activeSessionKey = activeSessionByEndpoint[selectedEndpoint] ?? '';

  // ── per-session floor mirrors ──────────────────────────────
  const [queuedAudio, setQueuedAudio] = useState<Record<AgentEndpoint, boolean>>({});
  const [queuedAudioBySession, setQueuedAudioBySession] = useState<Record<string, boolean>>({});
  const [interruptibleAudioBySession, setInterruptibleAudioBySession] = useState<
    Record<string, boolean>
  >({});
  const queuedVoiceKeysRef = useRef<Set<string>>(new Set());
  const [floorHolder, setFloorHolder] = useState<AgentEndpoint | null>(null);
  const conversationOf = useCallback(
    (endpoint: AgentEndpoint, sessionKey: string): ConversationIdentity =>
      ({ endpoint, conversationId: sessionKey }),
    [],
  );
  const selectedEndpointRef = useRef<AgentEndpoint>('');
  const viewedSessionKeyRef = useRef<string>('');
  selectedEndpointRef.current = selectedEndpoint;
  viewedSessionKeyRef.current = activeSessionKey;

  // ── runtime notices, errors, dismissal ───────────────
  const [runtimeBySession, setRuntimeBySession] = useState<Record<string, SessionRuntimeState>>({});
  const [errorBySession, setErrorBySession] = useState<Record<string, string | null>>({});
  const [voiceTransportBySession, setVoiceTransportBySession] = useState<Record<string, string>>({});
  const setVoiceTransportNotice = useCallback(
    (endpoint: AgentEndpoint, sessionKey: string, message: string | null) => {
      if (!endpoint || !sessionKey) return;
      const key = sessionScopeKey(endpoint, sessionKey);
      setVoiceTransportBySession((prev) => {
        if (message === null) {
          if (!(key in prev)) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        }
        if (prev[key] === message) return prev;
        return { ...prev, [key]: message };
      });
    },
    [],
  );
  const [dismissedAttention, setDismissedAttention] = useState<DismissedAttention>(
    NO_DISMISSED_ATTENTION,
  );
  const setSessionError = useCallback(
    (endpoint: AgentEndpoint, sessionKey: string, message: string | null) => {
      if (!endpoint || !sessionKey) return;
      const key = sessionScopeKey(endpoint, sessionKey);
      setErrorBySession((prev) => {
        if ((prev[key] ?? null) === message) return prev;
        if (message === null) {
          const next = { ...prev };
          delete next[key];
          return next;
        }
        return { ...prev, [key]: message };
      });
    },
    [],
  );
  /** Modification 35: a chat's speech read, again while its app starts; its line leaves when a read gets through. */
  const missedSpeechRef = useRef<ReturnType<typeof createMissedSpeechReader> | null>(null);
  missedSpeechRef.current ??= createMissedSpeechReader((error) => describeError(error, 'no reason given'));
  useEffect(() => () => missedSpeechRef.current?.stop(), []);
  const readMissedSpeech = useCallback((endpoint: AgentEndpoint, sessionKey: string) => {
    const conversationKey = voiceSessionKey(endpoint, sessionKey);
    const scope = sessionScopeKey(endpoint, sessionKey);
    missedSpeechRef.current?.read(
      conversationKey,
      () => recoverConversationSpeech(createSpeechTransport(endpoint), conversationKey, sessionKey),
      (line) => {
        if (line !== null) { setSessionError(endpoint, sessionKey, line); return; }
        setErrorBySession((prev) => {
          if (prev[scope] !== MISSED_SPEECH) return prev;
          const { [scope]: _, ...rest } = prev;
          return rest;
        });
      },
    );
  }, [setSessionError]);
  /** Modification 32: what a session said of its microphone; the error its start ends on is the same one, raw. */
  const microphoneSaidRef = useRef(new WeakMap<object, string>());
  /** Modification 27: why a chat's message box holds words nobody typed, until they are sent or the row is dismissed. */
  const [leftWordsBySession, setLeftWordsBySession] = useState<Record<string, string>>({});
  const noteLeftWords = useCallback((scope: string, reason: string | null) => setLeftWordsBySession((prev) => {
    if ((prev[scope] ?? null) === reason) return prev;
    const { [scope]: _, ...rest } = prev;
    return reason ? { ...rest, [scope]: reason } : rest;
  }), []);
  useEffect(() => {
    setDismissedAttention((prev) => pruneDismissedAttention(
      prev,
      (scope) => (errorBySession[scope] ?? null) !== null
        || (voiceTransportBySession[scope] ?? null) !== null
        || scope in leftWordsBySession,
    ));
  }, [errorBySession, leftWordsBySession, voiceTransportBySession]);
  const noteSessionEvent = useCallback(
    (
      endpoint: AgentEndpoint,
      sessionKey: string,
      notice: { level: 'info' | 'warn'; code?: string; text: string },
    ) => {
      if (!endpoint || !sessionKey) return;
      const key = sessionScopeKey(endpoint, sessionKey);
      setRuntimeBySession((prev) => ({
        ...prev,
        [key]: projectSessionRuntime(prev[key] ?? EMPTY_SESSION_RUNTIME_STATE, { type: 'notice', ...notice }),
      }));
    },
    [],
  );
  // A companion `hermes notice` (consent answer, mid-turn delivery, send refusal,
  // Orca unreachable). Errors take the attention row; the rest are session notices.
  const lastNoticeRef = useRef<{ key: string; at: number } | null>(null);
  const noteCompanionNotice = useCallback((notice: HermesNotice, scope?: { endpoint: AgentEndpoint; sessionKey: string }) => {
    const key = `${notice.level}\u0000${notice.code ?? ''}\u0000${notice.text}`;
    const now = Date.now();
    const last = lastNoticeRef.current;
    if (last && last.key === key && now - last.at < NOTICE_ECHO_MS) return;
    lastNoticeRef.current = { key, at: now };
    // Modification 20: a voice socket's notice belongs to that socket's chat (the pane the words began in), which
    // may no longer be the selected one; SSE notices are the selected chat's.
    const chat = laneRef.current.chat;
    const endpoint = scope?.endpoint ?? (chat ? orcaChatEndpoint(chat.sessionId) : '');
    const sessionKey = scope?.sessionKey ?? chat?.sessionId ?? '';
    if (notice.level === 'error') {
      if (endpoint && sessionKey) setSessionError(endpoint, sessionKey, notice.text);
      else setCompanionError(notice.text);
      return;
    }
    noteSessionEvent(endpoint, sessionKey, {
      level: notice.level === 'warn' ? 'warn' : 'info',
      ...(notice.code ? { code: notice.code } : {}),
      text: notice.text,
    });
  }, [noteSessionEvent, setSessionError]);

  // ── consent (Fire's state; card from SSE `hermes consent`) ───────────
  const [pendingConsentBySession, setPendingConsentBySession] = useState<
    Record<string, ProjectedPendingConsent>
  >({});

  // ── the mirror: one EventSource('/api/events') ────────────────────────────
  const onCompanionEvent = useCallback((event: CompanionEvent) => {
    const now = new Date().toISOString();
    const seen = seenAtRef.current;
    switch (event.event) {
      case 'chat_selected': {
        const chat = event.chat ?? null;
        const items = new Map<string, ItemView>();
        for (const item of event.items ?? []) {
          if (!item?.itemId) continue;
          if (!seen.has(item.itemId)) seen.set(item.itemId, now);
          items.set(item.itemId, item);
        }
        commitLane({ chat, items, working: false, actionable: [] });
        setPendingConsentBySession({});
        setLaneQueue({ sessionId: chat?.sessionId ?? null, queue: EMPTY_CHAT_QUEUE });
        return;
      }
      case 'chat_queue': {
        // Modification 10: the history page's own queue fields, raw, once per change.
        const chat = laneRef.current.chat;
        if (!chat || chat.sessionId !== event.sessionId) return;
        setLaneQueue({
          sessionId: chat.sessionId,
          queue: {
            queuedMessages: Array.isArray(event.queuedMessages) ? event.queuedMessages : [],
            queuePause: event.queuePause ?? null,
            nextQueuedMessageId: event.nextQueuedMessageId ?? null,
          },
        });
        return;
      }
      case 'chat_item': {
        const item = event.item;
        if (!item?.itemId) return;
        const prev = laneRef.current;
        if (!prev.chat || prev.chat.sessionId !== event.sessionId) return;
        if (!seen.has(item.itemId)) seen.set(item.itemId, now);
        const items = new Map(prev.items);
        items.set(item.itemId, item);
        commitLane({ ...prev, items });
        for (const wake of terminalWaitersRef.current) wake();
        return;
      }
      case 'chat_state': {
        const actionable = [...(event.actionablePromptIds ?? [])];
        const prev = laneRef.current;
        if (!prev.chat || prev.chat.sessionId !== event.sessionId) return;
        commitLane({ ...prev, working: !!event.working, actionable });
        // An approval answered anywhere (here, by voice, or in Orca's own UI)
        // leaves `actionablePromptIds`, and its card goes with it.
        setPendingConsentBySession((prev) => {
          const kept = Object.entries(prev).filter(([, consent]) => actionable.includes(consent.requestId));
          return kept.length === Object.keys(prev).length ? prev : Object.fromEntries(kept);
        });
        for (const wake of terminalWaitersRef.current) wake();
        return;
      }
      case 'hermes': {
        const data = event.data as Partial<HermesConsent & HermesNotice> & { type?: string };
        if (data?.type === 'consent' && typeof data.requestId === 'string') {
          const chat = laneRef.current.chat;
          if (!chat) return;
          const endpoint = orcaChatEndpoint(chat.sessionId);
          const consent: ProjectedPendingConsent = {
            requestId: data.requestId,
            command: String(data.command ?? ''),
            description: String(data.description || data.command || ''),
            options: (data.options ?? []).map((option) => ({ value: option.value, label: option.label })),
            endpoint,
          };
          setPendingConsentBySession({ [sessionScopeKey(endpoint, chat.sessionId)]: consent });
          return;
        }
        if (data?.type === 'notice' && typeof data.text === 'string') {
          noteCompanionNotice(data as HermesNotice);
        }
        return;
      }
    }
  }, [commitLane, noteCompanionNotice]);
  const onCompanionEventRef = useRef(onCompanionEvent);
  onCompanionEventRef.current = onCompanionEvent;
  useEffect(() => subscribeCompanionEvents((event) => onCompanionEventRef.current(event)), []);

  const refreshOrcaChats = useCallback(async () => {
    try {
      const listed = await listChats();
      setOrcaChats((prev) => [
        ...listed.chats, ...prev.filter((chat) => !listed.chats.some(({ sessionId }) => sessionId === chat.sessionId)),
      ]);
      setCompanionError((current) => (current?.startsWith(ORCA_CHATS_UNAVAILABLE) ? null : current));
    } catch (error) {
      setCompanionError(`${ORCA_CHATS_UNAVAILABLE} ${failureLine(error, '')}`.trim());
    }
  }, []);
  useEffect(() => { void refreshOrcaChats(); }, [refreshOrcaChats]);

  /** The chat picker's choice: POST /api/chats/select. A refusal is shown, never retried. True: its app hasn't
   *  answered yet (modification 33). */
  const selectOrcaChat = useCallback(async (sessionId: string): Promise<boolean> => {
    if (!sessionId) return false;
    const result = await selectChat(sessionId);
    if (!result.ok) {
      const unanswered = result.status === 504;
      setCompanionError(unanswered ? null : result.error);
      return unanswered;
    }
    setCompanionError(null);
    setChosen(true);
    const prev = laneRef.current;
    commitLane(prev.chat?.sessionId === result.chat.sessionId
      ? { ...prev, chat: result.chat }
      : { chat: result.chat, items: new Map(), working: false, actionable: [] });
    return false;
  }, [commitLane]);

  // The Orca turn running now, as a Fire turn address (replaces turnProjection).
  // Modification 9: a working chat with no open turn item yet (Codex's can arrive after `working`) gets the
  // address `orca:<chat>`; the turn items held at that moment are kept, so the terminal read below can name
  // the turn item that arrives after it.
  const syntheticTurnBaselineRef = useRef<{ sessionId: string; turnIds: ReadonlySet<string> } | null>(null);
  const liveTurnAddress = useCallback(
    (conversation: ConversationIdentity): TurnAddress | null => {
      const current = laneRef.current;
      if (!current.chat || !current.working) return null;
      if (conversation.conversationId !== current.chat.sessionId) return null;
      const items = [...current.items.values()];
      const open = openTurnItemId(items);
      if (!open) {
        syntheticTurnBaselineRef.current = {
          sessionId: current.chat.sessionId,
          turnIds: new Set(items.filter((item) => item.kind === 'turn').map((item) => item.itemId)),
        };
      }
      return Object.freeze({
        conversation,
        turnId: open ?? `orca:${current.chat.sessionId}`,
        destination: 'single-reasoner' as const,
        encoding: 'typed' as const,
      });
    },
    [],
  );
  /** turnProjection.acknowledge's outcome rule. */
  const acknowledgeFacet = useCallback(
    (
      facet: ControlAcknowledgement['facet'],
      conversation: ConversationIdentity,
      result: { effects?: readonly ControlEffect[]; detail?: string },
    ): ControlAcknowledgement => {
      const address = liveTurnAddress(conversation);
      return Object.freeze({
        facet,
        conversation,
        address,
        outcome: address === null ? 'no_live_turn' as const : 'applied' as const,
        effects: Object.freeze([...(result.effects ?? [])] as ControlEffect[]),
        detail: result.detail ?? (address === null
          ? `no live turn in ${conversation.conversationId} to ${facet}`
          : `${facet} ${address.turnId}`),
      }) as ControlAcknowledgement;
    },
    [liveTurnAddress],
  );

  // ── voice session state + THE conversation control plane ──
  const [isListening, setIsListening] = useState(false);
  const [agentLiveState, setAgentLiveState] = useState<AgentLiveState | null>(null);
  const [micMuted, setMicMuted] = useState(false);
  const [outputMuted, setOutputMuted] = useState(false);
  const [voiceIdStatus, setVoiceIdStatus] = useState<VoiceIdStatus | null>(null);
  const [dictationPreview, setDictationPreview] = useState<string | null>(null);
  const [dictationFinal, setDictationFinal] = useState<{ id: number; text: string; utterance: string } | null>(
    null
  );
  const [dictationUtterance, setDictationUtterance] = useState('');
  const [dictationTentative, setDictationTentative] = useState('');
  // Ticks when a committed utterance is answered; here, at commit.
  const [voiceCommitSettledAt, setVoiceCommitSettledAt] = useState(0);
  const voiceCommitSeqRef = useRef(0);
  const settleVoiceCommit = useCallback(() => {
    voiceCommitSeqRef.current += 1;
    setVoiceCommitSettledAt(voiceCommitSeqRef.current);
  }, []);
  // The spoken operator rows (Fire's `transcripts` map, holding only those here).
  const [transcripts, setTranscripts] = useState<TranscriptMap>({});

  const isListeningRef = useRef(false);
  isListeningRef.current = isListening;
  const micMutedRef = useRef(false); // modification 6: read when a new session starts
  micMutedRef.current = micMuted;
  const activeSessionRef = useRef<() => AudioSession | null>(() => null);
  const openCaptureRef = useRef<() => Promise<boolean>>(() => Promise.resolve(false));
  const endCaptureRef = useRef<() => void>(() => {});
  type VoiceScope = { endpoint: AgentEndpoint; sessionKey: string; realm: WorkspaceRealm; session?: AudioSession; correlationKey?: string; turnId?: string };
  const onOperatorSegmentRef = useRef<(text: string, final: boolean, scope: VoiceScope) => void>(
    () => {},
  );
  const onOperatorCommitRef = useRef<(scope: VoiceScope) => void>(() => {});
  /** Modification 23: the tail each utterance's latest partial named, by its correlation key, until its row draws it. */
  const tentativeRef = useRef(new Map<string, { text: string; tentative: string }>());
  /** The tail this very partial named (the wire adapter read it), once; none for a final. */
  const tailOf = useCallback((key: string | undefined, text: string, complete = false): string | undefined => {
    const live = key ? tentativeRef.current.get(key) : undefined;
    if (key && (complete || live?.text === text)) tentativeRef.current.delete(key);
    return !complete && live?.text === text ? live.tentative : undefined;
  }, []);
  // A released hold or continuous utterance owns its final until the old mode consumes it.
  // The preference can move ahead of the session during this interval.
  const [voiceMode, setAppliedVoiceMode] = useState(selectedVoiceMode);
  const [finalizingSession, setFinalizingSession] = useState<AudioSession | null>(null);
  // Modification 38: the sessions whose last words are being heard out, and whose answer waits for its voice.
  const [hearingOut, setHearingOut] = useState<AudioSession | null>(null);
  const [voiceLoading, setVoiceLoading] = useState<AudioSession | null>(null);
  type ReleasedHold = { session: AudioSession; flushId?: string; settle: (committed: boolean) => void };
  const releasedHold = useRef<ReleasedHold | null>(null);
  const finishCapture = useCallback((session: AudioSession, committed = false) => {
    setFinalizingSession(current => current === session ? null : current);
    const hold = releasedHold.current;
    if (hold?.session === session) {
      releasedHold.current = null;
      hold.settle(committed);
    }
  }, []);
  /** Modification 20: a dictation final into its own chat's draft (set once the drafts exist, below). */
  const dictateIntoRef = useRef<(left: Leftover) => void>(() => {});
  // Modification 25: the words each utterance's composers let go of.
  const [dictationLedger] = useState(createDictationLedger);
  const captionUtteranceRef = useRef('');
  /** The utterance has no composer (any more): what its chat's draft lacks goes there. */
  const leaveDictation = useCallback((utterance: string, tail = '') => {
    const left = dictationLedger.leave(utterance, tail);
    if (left?.rest || left?.left) dictateIntoRef.current(left);
    if (captionUtteranceRef.current === utterance) setDictationPreview(null);
  }, [dictationLedger]);
  const dictationClaims = useMemo<DictationClaims>(() => ({
    utterance: dictationUtterance,
    tentative: dictationTentative,
    take: (utterance, shown, tail, gone) => {
      const { rest, tentative } = dictationLedger.take(utterance, shown, tail);
      if (gone) leaveDictation(utterance, tail);
      else if (captionUtteranceRef.current === utterance) {
        setDictationPreview(rest || null);
        setDictationTentative(tentative);
      }
    },
    untaken: dictationLedger.untaken,
    yieldsToHold: () => waitingHold.current !== null
      || (!draftTarget && preferredVoiceMode === 'push-to-talk' && dictationShortcut.current?.finishing === true),
  }), [dictationLedger, dictationTentative, dictationUtterance, draftTarget, leaveDictation, preferredVoiceMode]);
  const voiceControlsRef = useRef<ConversationVoiceControls | null>(null);
  if (!voiceControlsRef.current) {
    voiceControlsRef.current = createConversationVoiceControls({
      initialVoiceMode: voiceMode,
      onVoiceMode: setAppliedVoiceMode,
      session: () => activeSessionRef.current(),
      live: () => isListeningRef.current,
      routable: () => fireConversationRuntime().audioFocused(),
      openCapture: () => openCaptureRef.current(),
      endCapture: () => endCaptureRef.current(),
      onSegment: ({ text, final }, scope) => {
        if (scope) onOperatorSegmentRef.current(text, final, scope as VoiceScope);
      },
      onCommit: (_utterance, scope) => {
        if (scope) onOperatorCommitRef.current(scope as VoiceScope);
      },
      onCaptionPreview: (text, scope) => {
        // Modification 25: nothing is being captioned any more, whoever still owns the line: `reset` says it after the
        // session was let go.
        if (text === null) {
          setDictationPreview(null);
          setDictationTentative('');
          return;
        }
        if (!ownsCaptionLine(scope as VoiceScope | undefined)) return;
        const voice = scope as VoiceScope;
        const utterance = voice.correlationKey ?? '';
        const { rest, tentative, gone } = dictationLedger.hear(
          utterance, sessionScopeKey(voice.endpoint, voice.sessionKey), text, tailOf(voice.correlationKey, text));
        captionUtteranceRef.current = utterance;
        // Modification 20: dictation that began in a pane no longer in front is that pane's; the composer in front
        // shows none of it.
        if (gone || voice.sessionKey !== viewedSessionKeyRef.current) {
          leaveDictation(utterance);
          return;
        }
        setDictationUtterance(utterance);
        setDictationPreview(rest); // '': the words the composer may show were none after all
        setDictationTentative(tentative);
      },
      onCaptionFinal: (final, scope) => {
        if (!ownsCaptionLine(scope as VoiceScope | undefined)) return;
        const voice = scope as VoiceScope;
        const utterance = voice.correlationKey ?? '';
        const { rest, gone } = dictationLedger.hear(utterance, sessionScopeKey(voice.endpoint, voice.sessionKey), final.text);
        if (gone || voice.sessionKey !== viewedSessionKeyRef.current) leaveDictation(utterance);
        else setDictationFinal({ id: final.id, text: rest, utterance }); // '': as above
        tailOf(utterance, '', true);
        if (!utterance) dictationLedger.forget(utterance); // unnamed: the next one is another
      },
    });
  }
  const voiceControls = voiceControlsRef.current;
  const sessionsRef = useRef<Map<string, AudioSession>>(new Map());
  const voiceRealmsRef = useRef<WeakMap<AudioSession, WorkspaceRealm>>(new WeakMap());
  const voiceControlBindingsRef = useRef<WeakMap<AudioSession, () => void>>(new WeakMap());
  const voiceUiRealmRef = useRef<WorkspaceRealm | null>(null);
  const releaseVoiceSession = useCallback((session: AudioSession) => {
    finishCapture(session);
    voiceControlBindingsRef.current.get(session)?.();
    voiceControlBindingsRef.current.delete(session);
    session.stop();
  }, [finishCapture]);
  const retireVoiceSession = useCallback((session: AudioSession) => {
    for (const [key, registered] of sessionsRef.current) {
      if (registered === session) sessionsRef.current.delete(key);
    }
    releaseVoiceSession(session);
  }, [releaseVoiceSession]);
  // Modification 19: the phone's interrupted conversation. `session` is the one redialling, null once it gave up and
  // the page waits on `watch` for the door; `attempt` is the capture attempt it belongs to (any start or stop since
  // supersedes it); `lost` is what the row says if the wait ends without the route.
  const phoneShell = useMemo(() => inPhoneShell(), []);
  const voiceRecoveryRef = useRef<{
    endpoint: AgentEndpoint;
    sessionKey: string;
    session: AudioSession | null;
    attempt: number;
    watch: RouteWatch | null;
    lost: string | null;
  } | null>(null);
  /** Opens the held conversation again (beginCaptureAttempt, set below); `resumingRef` is that session until it opens. */
  const resumeCaptureRef = useRef<(attempt: number) => Promise<boolean>>(() => Promise.resolve(false));
  const resumingRef = useRef<{ session: AudioSession; endpoint: AgentEndpoint; sessionKey: string } | null>(null);
  /** A wait, or a reopening not yet open: ended, with its "Reconnecting…" line. */
  const cancelVoiceRecovery = useCallback(() => {
    const recovery = voiceRecoveryRef.current;
    const reopening = resumingRef.current;
    voiceRecoveryRef.current = null;
    resumingRef.current = null;
    recovery?.watch?.stop();
    for (const scope of [recovery, reopening]) {
      if (scope) setVoiceTransportNotice(scope.endpoint, scope.sessionKey, null);
    }
  }, [setVoiceTransportNotice]);
  /** Something is waiting for the route or reopening after it. */
  const voiceRecovering = useCallback(() => voiceRecoveryRef.current !== null || resumingRef.current !== null, []);
  /** The session is gone and the voice stays on: wait for the door, then open the same conversation again. */
  const holdForRoute = useCallback((endpoint: AgentEndpoint, sessionKey: string, attempt: number, lost: string | null) => {
    voiceRecoveryRef.current?.watch?.stop();
    const recovery = { endpoint, sessionKey, session: null, attempt, watch: null as RouteWatch | null, lost };
    voiceRecoveryRef.current = recovery;
    setVoiceTransportNotice(endpoint, sessionKey, VOICE_RECONNECTING);
    recovery.watch = createRouteWatch({
      ask: () => askRoute(),
      wake: browserRouteWake,
      onUp: () => {
        if (voiceRecoveryRef.current !== recovery) return;
        // Someone already acted (a start, a stop): theirs stands, and this wait is simply over.
        if (!isListeningRef.current || captureAttemptRef.current !== attempt) {
          cancelVoiceRecovery();
          return;
        }
        // The voice moved on while the route was away (another chat selected, another conversation owns the
        // microphone route): this conversation does not take it back. The voice ends, as a Stop would end it.
        const owner = fireConversationRuntime().ownerKey();
        if (selectedEndpointRef.current !== endpoint || viewedSessionKeyRef.current !== sessionKey
            || (owner !== null && owner !== voiceSessionKey(endpoint, sessionKey))) {
          endCaptureRef.current();
          return;
        }
        voiceRecoveryRef.current = null;
        void resumeCaptureRef.current(++captureAttemptRef.current);
      },
      onRevoked: () => {
        if (voiceRecoveryRef.current !== recovery) return;
        // The door no longer knows this phone: the voice ends as a lost connection always ended.
        endCaptureRef.current();
        setVoiceTransportNotice(endpoint, sessionKey, lost);
      },
    });
  }, [cancelVoiceRecovery, setVoiceTransportNotice]);
  const speakTargetRef = useRef<AgentEndpoint | null>(null);
  const [speakTarget, setSpeakTarget] = useState<AgentEndpoint | null>(null);
  const runtime = fireConversationRuntime();
  const baseLeaseRef = useRef<SelectionLease | null>(null);
  // Modification 24: a message being spoken keeps the mic when the page loses the voice focus (set below, once the
  // utterance's state exists), and the session whose mic waits for its message to end.
  const utteranceOpenRef = useRef<(session: AudioSession | undefined) => boolean>(() => false);
  const detachAfterUtteranceRef = useRef<{ session: AudioSession } | null>(null);
  const voiceSourceForKey = useCallback(
    (endpoint: AgentEndpoint, sessionKey: string) => ({
      attach: () => {
        const session = sessionsRef.current.get(voiceSessionKey(endpoint, sessionKey));
        // Modification 24: the focus came back before the message ended: its mic never let go.
        if (session && detachAfterUtteranceRef.current?.session === session) {
          detachAfterUtteranceRef.current = null;
          return;
        }
        if (session && voiceControls.micAttachAllowed()) void session.attachMic();
      },
      detach: () => {
        const session = sessionsRef.current.get(voiceSessionKey(endpoint, sessionKey));
        if (!session) return;
        // Modification 24: the focus went (another window of this door, the page hidden, another door's lease) in the
        // middle of a message: the mic stays with it until it ends in the chat it began in, then lets go.
        if (!runtime.audioFocused() && utteranceOpenRef.current(session)) {
          detachAfterUtteranceRef.current = { session };
          return;
        }
        session.abortMic();
      },
    }),
    [runtime, voiceControls],
  );
  const baseClaimKeyRef = useRef<string | null>(null);
  const claimBaseSelection = useCallback(
    (endpoint: AgentEndpoint, sessionKey: string) => {
      const key = voiceSessionKey(endpoint, sessionKey);
      if (baseClaimKeyRef.current === key && baseLeaseRef.current) return;
      baseClaimKeyRef.current = key;
      baseLeaseRef.current = runtime.claimBase(key, voiceSourceForKey(endpoint, sessionKey));
    },
    [runtime, voiceSourceForKey],
  );
  const ownsSharedVoiceSlots = useCallback(
    (session: AudioSession, endpoint: AgentEndpoint, conversationId: string): boolean => {
      const key = voiceSessionKey(endpoint, conversationId);
      if (baseClaimKeyRef.current !== key) return false;
      return sessionsRef.current.get(key) === session;
    },
    [],
  );
  const ownsCaptionLine = useCallback(
    (scope: VoiceScope | undefined): boolean =>
      !!scope?.session && ownsSharedVoiceSlots(scope.session, scope.endpoint, scope.sessionKey),
    [ownsSharedVoiceSlots],
  );
  const getBabelToken = useBabelToken();

  const setSpeakTargetBoth = useCallback((ep: AgentEndpoint | null) => {
    speakTargetRef.current = ep;
    setSpeakTarget(ep);
  }, []);

  // The realm departure: here the page itself is the realm.
  useEffect(() => {
    const realm = workspaceRealm;
    return () => {
      const departing = new Set<AudioSession>();
      for (const [key, session] of sessionsRef.current) {
        if (voiceRealmsRef.current.get(session) !== realm) continue;
        if (sessionsRef.current.get(key) === session) sessionsRef.current.delete(key);
        departing.add(session);
      }
      departing.forEach(releaseVoiceSession);
      if (baseLeaseRef.current) {
        runtime.release(baseLeaseRef.current);
        baseLeaseRef.current = null;
      }
      if (voiceUiRealmRef.current === realm) {
        voiceUiRealmRef.current = null;
        speakTargetRef.current = null;
        voiceControls.reset();
        queuedVoiceKeysRef.current.clear();
        dropAllFloor();
      }
    };
  }, [releaseVoiceSession, workspaceRealm]);

  const activeSession = useCallback(
    (): AudioSession | undefined => {
      const endpoint = speakTargetRef.current;
      if (!endpoint) return undefined;
      const sessionKey = activeSessionByEndpoint[endpoint];
      return sessionKey ? sessionsRef.current.get(voiceSessionKey(endpoint, sessionKey)) : undefined;
    },
    [activeSessionByEndpoint]
  );
  activeSessionRef.current = () => activeSession() ?? null;
  const micAttachAllowed = useCallback(
    () => voiceControls.micAttachAllowed(),
    [voiceControls]
  );

  // ── floor observers ───────────────────────────────────────
  useEffect(() => {
    const unsubscribeFloor = subscribeFloorObservers({
      onFloorChange: (key) => setFloorHolder(key ? endpointFromVoiceSessionKey(key) : null),
      onQueueChange: (key, hasItems) => {
        if (hasItems) queuedVoiceKeysRef.current.add(key);
        else queuedVoiceKeysRef.current.delete(key);
        const endpoint = endpointFromVoiceSessionKey(key);
        const sessionKey = key.slice(endpoint.length + 2);
        const sessionScope = sessionScopeKey(endpoint, sessionKey);
        setQueuedAudioBySession((prev) =>
          prev[sessionScope] === hasItems ? prev : { ...prev, [sessionScope]: hasItems }
        );
        const endpointHasQueue = Array.from(queuedVoiceKeysRef.current).some(
          (queuedKey) => endpointFromVoiceSessionKey(queuedKey) === endpoint
        );
        setQueuedAudio((prev) =>
          prev[endpoint] === endpointHasQueue ? prev : { ...prev, [endpoint]: endpointHasQueue }
        );
      },
      onOutputTurnChange: (key, active) => {
        const endpoint = endpointFromVoiceSessionKey(key);
        const sessionKey = key.slice(endpoint.length + 2);
        const scope = sessionScopeKey(endpoint, sessionKey);
        setInterruptibleAudioBySession((prev) => {
          if (active) return prev[scope] ? prev : { ...prev, [scope]: true };
          if (!(scope in prev)) return prev;
          const next = { ...prev };
          delete next[scope];
          return next;
        });
      },
    });
    return unsubscribeFloor;
  }, []);

  // Selecting is the floor grant.
  useEffect(() => {
    const key = activeSessionByEndpoint[selectedEndpoint];
    if (
      selectedEndpoint
      && key
      && runtime.ownerKey() === voiceSessionKey(selectedEndpoint, key)
    ) {
      grantFloorTo(voiceSessionKey(selectedEndpoint, key));
    }
  }, [activeSessionByEndpoint, selectedEndpoint, runtime]);

  // ── nameDoorFocus ─────────────────────────────────────────
  const nameDoorFocus = useCallback(() => {
    if (!visible) {
      setFocusedConversation(null);
      return;
    }
    const sessionKey = activeSessionByEndpoint[selectedEndpoint];
    const viewed =
      selectedEndpoint && sessionKey ? voiceSessionKey(selectedEndpoint, sessionKey) : null;
    setFocusedConversation(runtime.ownerKey() ?? viewed);
  }, [activeSessionByEndpoint, runtime, selectedEndpoint, visible]);
  useEffect(() => {
    nameDoorFocus();
    return () => setFocusedConversation(null);
  }, [nameDoorFocus]);

  // ── the speech reader per chat, recovery on selection ──────
  /**
   * Bind the durable speech reader to THIS CONVERSATION, not to the selection.
   *
   * It used to be one application-global default built from `selectedEndpoint`,
   * so a Replay pressed on a background conversation's message fetched its
   * bytes through whichever agent the operator happened to be looking at — a
   * read routed by the viewport rather than by the thing being read. The
   * authority hands the fetcher the ITEM, and the item names its conversation;
   * a room has bound per conversation from the start, and this is the same
   * rule stated for a 1:1. The shared package still owns cursor, dedupe and
   * admission; this hands it the door's routes.
   */
  useEffect(() => {
    const sessionKey = activeSessionByEndpoint[selectedEndpoint];
    if (!selectedEndpoint || !sessionKey) return;
    const conversationKey = voiceSessionKey(selectedEndpoint, sessionKey);
    bindConversationSpeechTransport(conversationKey, createSpeechTransport(selectedEndpoint));
    return () => bindConversationSpeechTransport(conversationKey, null);
  }, [activeSessionByEndpoint, selectedEndpoint]);

  // RECOVER WHAT THE WIRE COULD NOT DELIVER.
  //
  // Every reply is committed to the durable session-event log before a byte goes
  // on the wire, so a socket replaced mid-turn — the exact failure —
  // costs latency, never speech. Safe on every selection and every rebind:
  // admission is idempotent on the authority's own `sequence`, so a segment
  // already heard live is skipped rather than played twice.
  useEffect(() => {
    const sessionKey = activeSessionByEndpoint[selectedEndpoint];
    if (!selectedEndpoint || !sessionKey || sessionKey.startsWith('new:')) return;
    const conversationKey = voiceSessionKey(selectedEndpoint, sessionKey);
    readMissedSpeech(selectedEndpoint, sessionKey);
    return () => missedSpeechRef.current?.stop(conversationKey);
  }, [activeSessionByEndpoint, selectedEndpoint, readMissedSpeech]);
  // Modification 37: the same read as an answer ends here with no voice session, whose own end of output reads it.
  const answeringRef = useRef<string | null>(null);
  useEffect(() => {
    const sessionKey = lane.chat?.sessionId ?? null;
    const ended = !lane.working && sessionKey !== null && answeringRef.current === sessionKey;
    answeringRef.current = lane.working ? sessionKey : null;
    if (!ended || selectedEndpoint !== orcaChatEndpoint(sessionKey)) return;
    if (sessionsRef.current.has(voiceSessionKey(selectedEndpoint, sessionKey))) return;
    readMissedSpeech(selectedEndpoint, sessionKey);
  }, [lane.chat, lane.working, readMissedSpeech, selectedEndpoint]);

  // ── control facets and their acknowledgement ──────────────
  const stopConversationOutput = useCallback(
    (
      facet: 'barge-in' | 'stop-output',
      conversation: ConversationIdentity,
      reach: boolean,
    ): ControlAcknowledgement => {
      const address = liveTurnAddress(conversation);
      const target = address?.conversation ?? conversation;
      const endpoint = target.endpoint ?? '';
      const sessionKey = target.conversationId;
      const effects: ControlEffect[] = [];
      if (sessionKey) {
        const playbackKey = voiceSessionKey(endpoint, sessionKey);
        if (facet === 'barge-in') bargePlayback(playbackKey);
        else stopPlayback(playbackKey, 'operator');
        effects.push('playback_dropped');
        effects.push('synthesis_suppressed');
        if (reach) sessionsRef.current.get(playbackKey)?.interrupt();
      }
      return acknowledgeFacet(facet, conversation, { effects });
    },
    [acknowledgeFacet, liveTurnAddress],
  );
  const bargeInRef = useRef<(conversation: ConversationIdentity) => ControlAcknowledgement>(
    () => ({
      facet: 'barge-in',
      conversation: { endpoint: null, conversationId: '' },
      address: null,
      outcome: 'no_live_turn',
      effects: [],
      detail: 'no authority bound yet',
    }) as unknown as ControlAcknowledgement,
  );
  bargeInRef.current = (conversation: ConversationIdentity) =>
    stopConversationOutput('barge-in', conversation, false);
  const reportAcknowledgement = useCallback(
    (ack: ControlAcknowledgement): ControlAcknowledgement => {
      const endpoint = ack.address?.conversation.endpoint ?? ack.conversation.endpoint;
      const sessionKey =
        ack.address?.conversation.conversationId ?? ack.conversation.conversationId;
      if (!endpoint || !sessionKey) return ack;
      const droppedAudio = ack.effects.includes('playback_dropped');
      const endedReasoning = ack.effects.includes('reasoning_cancelled');
      const text =
        ack.outcome === 'no_live_turn'
          ? droppedAudio
            ? 'Speech stopped'
            : 'Nothing was running'
          : ack.outcome === 'accepted'
            ? 'Stopping…'
            : endedReasoning
              ? 'Stopped'
              : 'Speech stopped. Still working';
      noteSessionEvent(endpoint, sessionKey, {
        level: ack.outcome === 'no_live_turn' ? 'warn' : 'info',
        code: ack.outcome === 'no_live_turn' ? 'no_live_turn' : ack.facet,
        text,
      });
      return ack;
    },
    [noteSessionEvent],
  );
  const interruptAgent = useCallback(
    (endpoint: AgentEndpoint): ControlAcknowledgement =>
      reportAcknowledgement(
        stopConversationOutput('stop-output', conversationOf(endpoint, activeSessionByEndpoint[endpoint] ?? ''), true),
      ),
    [activeSessionByEndpoint, conversationOf, reportAcknowledgement, stopConversationOutput]
  );

  // The durable terminal of the stopped turn, read from the Orca mirror (Fire reads
  // its own durable record here), inside Fire's 8 s witness budget.
  const readTurnTerminal = useCallback(
    (address: TurnAddress): Promise<TurnTerminal | null> => new Promise((resolve) => {
      const waiters = terminalWaitersRef.current;
      const check = () => {
        const current = laneRef.current;
        if (current.chat?.sessionId !== address.conversation.conversationId) return finish(null);
        const items = [...current.items.values()];
        // Modification 9: `orca:<chat>` is answered by the newest turn item that arrived after the Stop.
        let turnId = address.turnId;
        const baseline = syntheticTurnBaselineRef.current;
        if (turnId.startsWith('orca:') && baseline?.sessionId === address.conversation.conversationId) {
          const arrived = items
            .filter((item) => item.kind === 'turn' && !baseline.turnIds.has(item.itemId))
            .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
          turnId = arrived.at(-1)?.itemId ?? turnId;
        }
        const terminal = turnTerminal(items, turnId);
        if (terminal) return finish(terminal);
        if (address.turnId.startsWith('orca:') && !current.working) return finish(null);
      };
      const budget = setTimeout(() => finish(null), TURN_TERMINAL_WITNESS_MS);
      function finish(terminal: TurnTerminal | null) {
        clearTimeout(budget);
        waiters.delete(check);
        resolve(terminal);
      }
      waiters.add(check);
      check();
    }),
    [],
  );

  // ── interruptSession and stopSelectedTurn ─────────────────────────────────
  const interruptSession = useCallback(
    async (
      endpoint: AgentEndpoint,
      requestedSessionKey: string,
    ): Promise<ControlAcknowledgement> => {
      const requested = conversationOf(endpoint, requestedSessionKey);
      const projection = {
        // The Orca mirror is the record; nothing is projected locally.
        releaseEnded: () => {},
        projectTerminal: () => {},
      } as unknown as Parameters<typeof cancelTurn>[0];
      return cancelTurn(projection, requested, {
        resolveAddress: liveTurnAddress,
        dropLocalOutput: (address) => {
          const playbackKey = voiceSessionKey(endpoint, address.conversation.conversationId);
          stopPlayback(playbackKey, 'operator');
          sessionsRef.current.get(playbackKey)?.interrupt();
        },
        requestCancellation: async (address): Promise<CancelDispatchOutcome> => {
          try {
            const response = await fetch('/api/cancel', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                endpoint,
                conversationId: address.conversation.conversationId,
                turnId: address.turnId,
              }),
            });
            const body = await response.json().catch(() => null);
            return readCancelDispatch(response.status, body);
          } catch (cause) {
            return { kind: 'unknown', detail: describeError(cause) };
          }
        },
        witnessDurableTerminal: (address) => readTurnTerminal(address),
        retireLocalTransport: (address) => {
          const scope = sessionScopeKey(endpoint, address.conversation.conversationId);
          setPendingConsentBySession((prev) => {
            if (!(scope in prev)) return prev;
            const next = { ...prev };
            delete next[scope];
            return next;
          });
        },
      });
    },
    [conversationOf, liveTurnAddress, readTurnTerminal],
  );
  const selectedStopScope = sessionScopeKey(selectedEndpoint, activeSessionKey);
  const [stoppingTurnScope, setStoppingTurnScope] = useState<string | null>(null);
  const stopSelectedTurn = useCallback(async (): Promise<ControlAcknowledgement> => {
    // Modification 19: a Stop while the phone's voice waits for its route also ends the wait; nothing comes back.
    if (voiceRecovering()) endCaptureRef.current();
    const endpoint = selectedEndpoint;
    const sessionKey = activeSessionKey;
    const scope = sessionScopeKey(endpoint, sessionKey);
    setStoppingTurnScope(scope);
    try {
      return reportAcknowledgement(await interruptSession(endpoint, sessionKey));
    } finally {
      setStoppingTurnScope((current) => current === scope ? null : current);
    }
  }, [activeSessionKey, interruptSession, reportAcknowledgement, selectedEndpoint, voiceRecovering]);

  // ── interruptFloor (STOP-SPEAKING) ────────────────────────
  const interruptFloor = useCallback((): ControlAcknowledgement => {
    if (voiceRecovering()) endCaptureRef.current(); // modification 19, as stopSelectedTurn
    const selectedScope = sessionScopeKey(selectedEndpoint, activeSessionByEndpoint[selectedEndpoint] ?? '');
    const target = interruptibleAudioBySession[selectedScope] ? selectedEndpoint : floorHolder;
    if (!target) {
      dropAllFloor();
      activeSession()?.interrupt();
      return reportAcknowledgement(
        acknowledgeFacet(
          'stop-output',
          conversationOf(selectedEndpoint, activeSessionByEndpoint[selectedEndpoint] ?? ''),
          {
            effects: ['playback_dropped'],
            detail: 'no conversation held the floor; all playback dropped',
          },
        ),
      );
    }
    return interruptAgent(target);
  }, [
    activeSession,
    activeSessionByEndpoint,
    acknowledgeFacet,
    conversationOf,
    reportAcknowledgement,
    floorHolder,
    interruptAgent,
    interruptibleAudioBySession,
    selectedEndpoint,
    voiceRecovering,
  ]);

  // ── the spoken operator row ───────────────────────────────
  const upsertVoiceOperatorTurn = useCallback(
    (
      sessionKey: string,
      endpoint: AgentEndpoint,
      text: string,
      complete: boolean,
      _realm: WorkspaceRealm,
      identity: { correlationKey?: string; turnId?: string },
    ) => {
      if (complete && identity.turnId) return;
      const tentative = tailOf(identity.correlationKey, text, complete); // modification 23: only while the row is heard
      setTranscripts((prev) => {
        const scope = sessionScopeKey(endpoint, sessionKey);
        const existing = prev[scope] ?? [];
        const rowId = identity.correlationKey ? optimisticTurnId(identity.correlationKey) : undefined;
        const index = existing.findIndex((row) => row.speaker === 'operator' && (
          (rowId !== undefined && row.id === rowId)
          || (identity.turnId !== undefined && row.turnId === identity.turnId)
        ));
        const last = index === -1 ? undefined : existing[index];
        const optimistic = true;
        // Modification 20: the row's life (orca-transcript.ts HeardTurn). Each partial is the whole utterance so far,
        // so the line grows in place; the final waits for what became of it (the engine's `utterance` frame).
        const heard = complete
          ? { state: 'sending' as const, finishedAt: Date.now() }
          : { state: 'listening' as const, ...(tentative ? { tentative } : {}) };
        if (last) {
          return {
            ...prev,
            [scope]: [
              ...existing.slice(0, index),
              {
                ...last,
                content: text,
                complete: complete || last.complete,
                ...(identity.turnId ? { turnId: identity.turnId } : {}),
                pending: identity.turnId || last.pending === undefined ? undefined : optimistic,
                heard,
              } as HeardTurn,
              ...existing.slice(index + 1),
            ],
          };
        }
        const newTurn: HeardTurn = {
          id: rowId ?? newTurnId(),
          speaker: 'operator',
          content: text,
          createdAt: new Date().toISOString(),
          source: 'voice',
          complete: complete || undefined,
          pending: identity.turnId ? undefined : optimistic,
          ...(identity.turnId ? { turnId: identity.turnId } : {}),
          heard,
        };
        return { ...prev, [scope]: [...existing, newTurn] };
      });
    },
    []
  );
  onOperatorSegmentRef.current = (text, final, { endpoint, sessionKey, realm, ...identity }) => {
    upsertVoiceOperatorTurn(sessionKey, endpoint, text, final, realm, identity);
  };

  // ── Modification 20: what became of each utterance the page drew ─────────────
  /** Where a row resolved now stays: after the newest item of its chat, when the lane holds that chat. */
  const resolvedAfter = useCallback((chat: string): number | undefined => {
    const current = laneRef.current;
    return current.chat?.sessionId === chat ? latestSequence(current.items.values()) : undefined;
  }, []);
  /** Modification 27: an utterance whose words go to their chat's message box (set once the drafts exist, below). */
  const toMessageBoxRef = useRef<(chat: string, key: string, text: string, reason: string) => void>(() => {});
  /** The engine's `utterance` frame: sent (Orca took it), answered (an approval, the close question, a steer) or
   *  unsent with why. Its row becomes the sent message, the answer, or Not sent with Send here and Copy (modification
   *  21: a held one-word reply, `held`, with Send alone; `again`, one a socket redraws, only where none is drawn). */
  const resolveUtterance = useCallback((frame: Record<string, unknown>) => {
    const correlationKey = typeof frame.correlationKey === 'string' ? frame.correlationKey : '';
    const chat = typeof frame.chat === 'string' ? frame.chat : '';
    const outcome = frame.outcome;
    if (chat && outcome === 'draft') {
      toMessageBoxRef.current(chat, correlationKey, typeof frame.text === 'string' ? frame.text.trim() : '', String(frame.reason ?? ''));
      return;
    }
    if (!correlationKey || !chat || (outcome !== 'sent' && outcome !== 'answered' && outcome !== 'unsent')) return;
    const text = typeof frame.text === 'string' ? frame.text : '';
    const reason = typeof frame.reason === 'string' && frame.reason.trim() ? frame.reason.trim() : undefined;
    const held = outcome === 'unsent' && frame.held === true ? correlationKey : undefined;
    const scope = sessionScopeKey(orcaChatEndpoint(chat), chat);
    const rowId = optimisticTurnId(correlationKey);
    // Modification 22: an answer stays where it was resolved; Not sent words wait at the live edge, by their key.
    const after = outcome === 'answered' ? resolvedAfter(chat) : undefined;
    const heard: NonNullable<HeardTurn['heard']> = outcome === 'sent'
      ? { state: 'sent', finishedAt: Date.now(), ...(frame.queued === true ? { queued: true } : {}) }
      : outcome === 'unsent'
        ? { state: 'unsent', key: correlationKey, ...(reason ? { reason } : {}), ...(held ? { held } : {}) }
        : { state: outcome, ...(reason ? { reason } : {}), ...(after !== undefined ? { after } : {}) };
    setTranscripts((prev) => {
      const rows = prev[scope] ?? EMPTY_TURNS;
      if (outcome === 'unsent' && frame.again === true && rows.some((row) => row.id === rowId)) return prev;
      if (!rows.some((row) => row.id === rowId)) {
        // Words the page never drew (Push-to-Talk's final was missed, a socket closed): drawn now, resolved, unless
        // they went out (Orca's own row shows them).
        if (outcome === 'sent' || !text.trim()) return prev;
        const row: HeardTurn = {
          id: rowId, speaker: 'operator', content: text, createdAt: new Date().toISOString(), source: 'voice',
          complete: true, heard,
        };
        return { ...prev, [scope]: [...rows, row] };
      }
      const next = withHeard(rows, rowId, (row) => resolvedHeard({ ...row, content: text.trim() ? text : row.content }, heard));
      return next === rows ? prev : { ...prev, [scope]: next };
    });
  }, [resolvedAfter]);
  /** Modification 21: the engine's `held_joined`: the one-word replies waiting in a chat went in front of this
   *  utterance's words; their rows leave as its row shows the joined message, in one change. */
  const joinHeld = useCallback((frame: Record<string, unknown>) => {
    const correlationKey = typeof frame.correlationKey === 'string' ? frame.correlationKey : '';
    const chat = typeof frame.chat === 'string' ? frame.chat : '';
    const text = typeof frame.text === 'string' ? frame.text : '';
    const held = Array.isArray(frame.held) ? frame.held.filter((key): key is string => typeof key === 'string') : [];
    if (!correlationKey || !chat || !text.trim()) return;
    const scope = sessionScopeKey(orcaChatEndpoint(chat), chat);
    setTranscripts((prev) => {
      const rows = prev[scope] ?? EMPTY_TURNS;
      const next = joinHeldRows(rows, optimisticTurnId(correlationKey), text, held.map(optimisticTurnId));
      return next === rows ? prev : { ...prev, [scope]: next };
    });
  }, []);
  /** A session ended while a row was still being heard: Not sent, with `reason`, waiting at the live edge. */
  const endHeardFor = useCallback((endpoint: AgentEndpoint, sessionKey: string, reason: string) => {
    const scope = sessionScopeKey(endpoint, sessionKey);
    setTranscripts((prev) => {
      const rows = prev[scope];
      if (!rows) return prev;
      const next = endHeardRows(rows, reason);
      return next === rows ? prev : { ...prev, [scope]: next };
    });
  }, []);
  /** Modification 22: the engine's speech verdicts for a session's chat: after `speech_end` a row still listening waits
   *  HEARD_STALL_MS for its final (`speechEndedRows`); `speech_start` means it is being heard again. */
  const noteSpeechFor = useCallback((endpoint: AgentEndpoint, sessionKey: string, ended: boolean) => {
    const scope = sessionScopeKey(endpoint, sessionKey);
    setTranscripts((prev) => {
      const rows = prev[scope];
      if (!rows) return prev;
      const next = ended ? speechEndedRows(rows, Date.now()) : speechStartedRows(rows);
      return next === rows ? prev : { ...prev, [scope]: next };
    });
  }, []);
  /** Modification 20: typed words sent over a voice socket, by the key the engine names them with if it refuses. */
  const typedOverVoiceRef = useRef<Map<string, { endpoint: AgentEndpoint; sessionKey: string; text: string; paths: string[] }>>(new Map());
  /** Puts refused typed words back into their chat's draft (set once the drafts exist, below). */
  const giveBackTypedRef = useRef<(typed: { endpoint: AgentEndpoint; sessionKey: string; text: string; paths: string[] }) => void>(() => {});
  onOperatorCommitRef.current = () => {
    settleVoiceCommit();
  };

  // ── buildSession ──────────────────────────────────────────
  const buildSession = useCallback(
    (endpoint: AgentEndpoint, sessionKeyOverride?: string): AudioSession | null => {
      const realm = workspaceRealm;
      const profile = profiles[endpoint];
      const sessionKey = sessionKeyOverride ?? activeSessionByEndpoint[endpoint];
      if (sessionKey !== draftId && !profile?.capabilities.includes('audio')) return null;
      if (!sessionKey) return null;
      const wsUrl = deriveWsUrl(endpoint, sessionKey, speechPipeline);
      if (!wsUrl) return null;

      const sessionRef = { current: sessionKey };

      let socketOpen = false;
      let session: AudioSession;
      session = createSession(
        (dial) =>
          dial === 'redial' && isFreshKey(sessionRef.current)
            ? null
            : deriveWsUrl(endpoint, sessionRef.current, speechPipeline) || null,
        endpoint,
        () => voiceSessionKey(endpoint, sessionRef.current),
        {
        onText: (role, text, complete, identity) => {
          if (role === 'operator') {
            if (!ownsSharedVoiceSlots(session, endpoint, sessionRef.current)) return;
            if (!complete && voiceControls.voiceMode() !== 'push-to-talk') setFinalizingSession(session);
            voiceControls.observeSpeech(text, complete, {
              endpoint,
              sessionKey: sessionRef.current,
              realm,
              session,
              ...identity,
            });
            if (complete) finishCapture(session, Boolean(text.trim()));
            return;
          }
          // Assistant text is shown from the Orca mirror (the transcript), not
          // from the voice socket.
        },
        onState: (state) => {
          if (!ownsSharedVoiceSlots(session, endpoint, sessionRef.current)) return;
          setAgentLiveState(state);
          if (voiceControls.voiceMode() === 'push-to-talk') return;
          if (state === 'starting' || state === 'speaking' || state === 'stopping' || state === 'stop') {
            setFinalizingSession(session);
          } else if (state === 'quiet') {
            // The detector also returns to quiet for empty or rejected speech, with no final text.
            finishCapture(session);
          }
        },
        onProgress: (text) => {
          // Fire projected this through applyChunk into the session runtime's
          // progress line; the same reducer, called directly.
          const key = sessionScopeKey(endpoint, sessionRef.current);
          setRuntimeBySession((prev) => ({
            ...prev,
            [key]: projectSessionRuntime(prev[key] ?? EMPTY_SESSION_RUNTIME_STATE, { type: 'progress', description: text }),
          }));
        },
        // The companion's hermes lane: notices are shown; `text` / `done` are the
        // spoken reply, whose words the Orca mirror already shows.
        onEnvelopeEvent: (data) => {
          if (data?.type === 'notice' && typeof data.text === 'string') {
            noteCompanionNotice(data as unknown as HermesNotice, { endpoint, sessionKey: sessionRef.current });
            return;
          }
          // Modification 20 (B): the engine's refusal of words sent over this socket is said in this chat, and typed
          // words it names come back to their composer (they were taken as sent once they left the page).
          if (data?.type === 'error' && typeof data.message === 'string' && data.message.trim()) {
            const key = typeof data.correlationKey === 'string' ? data.correlationKey : '';
            const typed = key ? typedOverVoiceRef.current.get(key) : undefined;
            if (typed) typedOverVoiceRef.current.delete(key);
            setSessionError(typed?.endpoint ?? endpoint, typed?.sessionKey ?? sessionRef.current, data.message);
            if (typed) giveBackTypedRef.current(typed);
          }
        },
        onVoiceId: (status) => {
          if (status.error) setSessionError(endpoint, sessionRef.current, status.error);
          if (ownsSharedVoiceSlots(session, endpoint, sessionRef.current)) setVoiceIdStatus(status);
        },
        onError: (msg) => {
          const microphone = microphoneFailure(msg);
          if (microphone) microphoneSaidRef.current.set(session, microphone);
          setSessionError(endpoint, sessionRef.current, microphone ?? msg);
        },
        onBargeIn: () => {
          bargeInRef.current(conversationOf(endpoint, sessionRef.current));
        },
        // The session's own redial succeeded. Same session, new socket: the
        // connectivity notice no longer describes anything, and — exactly as on
        // every other transport bind below — speech the engine committed while
        // the wire was detached is recovered from the durable cursor.
        // What the engine logged and didn't send (muted, or commentary at the settle) comes back as history, with Play.
        onOutputEnd: () => {
          if (sessionRef.current.startsWith('new:')) return;
          readMissedSpeech(endpoint, sessionRef.current);
        },
        onTransportRestored: () => {
          if (voiceRecoveryRef.current?.session === session) voiceRecoveryRef.current = null; // modification 19
          setVoiceLoading((current) => current === session ? null : current); // modification 38: a new line tells it again
          setVoiceTransportNotice(endpoint, sessionRef.current, null);
          if (sessionRef.current.startsWith('new:')) return;
          readMissedSpeech(endpoint, sessionRef.current);
        },
        onClose: (observation) => {
          socketOpen = false;
          finishCapture(session);
          // Modification 20: words still being heard when the session ended stay, Not sent (the engine hands a
          // dropped socket's whole words to the chat's next socket, which resolves the same row).
          endHeardFor(endpoint, sessionRef.current, observation.deliberate ? 'Voice off' : 'Connection lost');
          const redialling = observation.recovery === 'redialling';
          if (!redialling) {
            voiceControlBindingsRef.current.get(session)?.();
            voiceControlBindingsRef.current.delete(session);
          }
          // Modification 19: on the phone a lost route is a wait, not an end, for the session that owns the voice.
          const lostCode = observation.code;
          const lost = !observation.deliberate && lostCode !== undefined && lostCode !== 1000 && lostCode !== 1005
            ? voiceCloseNotice(lostCode, observation.reason)
            : null;
          const ownKey = voiceSessionKey(endpoint, sessionRef.current);
          if (phoneShell && !observation.deliberate && sessionsRef.current.get(ownKey) === session) {
            if (redialling) {
              voiceRecoveryRef.current?.watch?.stop();
              voiceRecoveryRef.current = {
                endpoint, sessionKey: sessionRef.current, session, attempt: captureAttemptRef.current, watch: null, lost,
              };
              setVoiceTransportNotice(endpoint, sessionRef.current, VOICE_RECONNECTING);
              return;
            }
            // Its redials ran out, or the conversation opening again after a wait could not reach the door yet
            // (a refusal of the phone, 1008, is an end).
            const gaveUp = observation.recovery === 'abandoned';
            const reopenFailed = resumingRef.current?.session === session && lostCode !== 1008;
            if (gaveUp || reopenFailed) {
              const earlier = voiceRecoveryRef.current;
              sessionsRef.current.delete(ownKey);
              holdForRoute(
                endpoint,
                sessionRef.current,
                captureAttemptRef.current,
                earlier?.endpoint === endpoint && earlier.sessionKey === sessionRef.current ? earlier.lost ?? lost : lost,
              );
              return;
            }
          }
          if (voiceRecoveryRef.current?.session === session || resumingRef.current?.session === session) cancelVoiceRecovery();
          if (!observation.deliberate) {
            if (
              observation.code !== undefined
              && observation.code !== 1000
              && observation.code !== 1005
            ) {
              setVoiceTransportNotice(
                endpoint,
                sessionRef.current,
                voiceCloseNotice(observation.code, observation.reason),
              );
            }
          }
          if (redialling) return;
          const map = sessionsRef.current;
          const retiredKeys: string[] = [];
          for (const [key, s] of map) {
            if (s === session) {
              map.delete(key);
              retiredKeys.push(key);
            }
          }
          if (retiredKeys.length === 0) return;
          const speakTargetKey = baseClaimKeyRef.current;
          const retiredTheSpeakTarget = speakTargetKey === null
            ? speakTargetRef.current === endpoint
            : retiredKeys.includes(speakTargetKey);
          if (retiredTheSpeakTarget) setSpeakTargetBoth(null);
          if (map.size === 0) {
            setIsListening(false);
            setAgentLiveState(null);
          }
        },
        isFocused: () =>
          runtime.ownerKey() === voiceSessionKey(endpoint, sessionRef.current),
        },
        {
          getToken: getBabelToken,
          subprotocols: voiceSubprotocols,
          recoverTransport: true,
          wire: {
            encodeOutbound: (payload) => {
              const hold = releasedHold.current;
              if (socketOpen && hold?.session === session && payload.event === 'flush' && typeof payload.id === 'string') {
                hold.flushId = payload.id;
              }
              return payload;
            },
            decodeInbound: (payload) => {
              socketOpen = true;
              // Modification 38: the engine is at work on the words, or on the voice of the answer.
              const marks = (on: boolean) => (current: AudioSession | null) => on ? session : current === session ? null : current;
              if (payload.event === 'speech_end' || payload.event === 'speech_start' || payload.event === 'state') {
                setHearingOut(marks(payload.event === 'speech_end' && voiceControls.voiceMode() !== 'push-to-talk'));
              }
              if (payload.event === 'voice_loading' || payload.event === 'stop') setVoiceLoading(marks(payload.on === true));
              if (payload.event === 'voice_loading') return null;
              // Modification 22: the stall clock of a row still listening runs only once the engine says speech ended.
              if (payload.event === 'speech_end' || payload.event === 'speech_start') {
                noteSpeechFor(endpoint, sessionRef.current, payload.event === 'speech_end');
              }
              // Modification 23: live words. The session reads a text frame's words, not its tail: keep the tail
              // for the row this partial draws (`upsertVoiceOperatorTurn`), by its key.
              if (payload.event === 'text' && payload.complete !== true && typeof payload.correlationKey === 'string'
                  && typeof payload.tentative === 'string' && payload.tentative && typeof payload.text === 'string') {
                tentativeRef.current.set(payload.correlationKey, { text: payload.text, tentative: payload.tentative });
              }
              if (payload.event === 'flush_complete' && releasedHold.current?.session === session
                  && releasedHold.current.flushId === payload.id) finishCapture(session);
              if (payload.event === 'speech_end' && voiceControls.voiceMode() !== 'push-to-talk'
                  && ownsSharedVoiceSlots(session, endpoint, sessionRef.current)) {
                setFinalizingSession(session);
                // Modification 20: a chat change waits for this utterance, whose audio is now complete (its turn ended):
                // the mic moves to the handoff at once, so words said for the pane in front while the engine finishes
                // this one never start a new utterance on the old chat.
                if (switchAfterUtteranceRef.current?.session === session) holdHandoffBridgeRef.current();
              }
              // Modification 20: what became of an utterance (sent, answered, Not sent and why).
              if (payload.event === 'utterance') {
                resolveUtterance(payload);
                return null;
              }
              // Modification 21: held one-word replies went in front of this utterance's words.
              if (payload.event === 'held_joined') {
                joinHeld(payload);
                return null;
              }
              // Modification 14: the engine's word that a spoken turn carried this chat's chips.
              if (payload.event !== 'attachments_consumed') return payload;
              const paths = Array.isArray(payload.paths) ? payload.paths.filter((path): path is string => typeof path === 'string') : [];
              if (paths.length) draftFilesRef.current?.drop(sessionScopeKey(endpoint, sessionRef.current), paths.map((path) => ({ path, name: '' })));
              return null;
            },
          },
        }
      );
      voiceControlBindingsRef.current.set(session, voiceControls.registerSession(session));
      voiceControls.applyControls(session, {
        permissionMode: null,
        inferenceSourceIntent: null,
      });

      sessionsRef.current.set(voiceSessionKey(endpoint, sessionRef.current), session);
      voiceRealmsRef.current.set(session, realm);
      // Recovery is a TRANSPORT-BIND event, not a selection event. Rebuilding a
      // socket for the same selected session changes neither selectedEndpoint nor
      // activeSessionByEndpoint, so selection-only recovery could miss speech
      // committed while the old wire was detached. The shared authority makes
      // this safe on first bind and every replacement: durable sequence dedupe
      // admits each segment once.
      if (!sessionRef.current.startsWith('new:')) {
        readMissedSpeech(endpoint, sessionRef.current);
      }
      return session;
    },
    [activeSessionByEndpoint, cancelVoiceRecovery, conversationOf, createSession, draftId, endHeardFor, finishCapture, getBabelToken, holdForRoute, joinHeld, noteCompanionNotice, noteSpeechFor, ownsSharedVoiceSlots, phoneShell, profiles, readMissedSpeech, resolveUtterance, runtime, setSessionError, setSpeakTargetBoth, setVoiceTransportNotice, speechPipeline, voiceControls, workspaceRealm]
  );

  // ── capture attempt, startListening, stopListening ────────
  const captureAttemptRef = useRef(0);
  const captureOpenRef = useRef<Promise<boolean> | null>(null);

  // Modification 20: a D3 switch keeps capture. From the moment the old chat's session lets go of the shared mic
  // until the new chat's session has it, the mic stays held and its frames are kept (mic-bus bridgeMic); they go to
  // the new session first, so nothing said while its socket opens (0.3-8 s) is lost. Never in Push-to-Talk, whose
  // mic is open only while held.
  const handoffBridgeRef = useRef<{ bridge: MicBridge; timer: ReturnType<typeof setTimeout> } | null>(null);
  /** The D3 switch (set below), for a cancelled hold that a chat change was waiting for. */
  const switchNowRef = useRef<(target: AgentEndpoint) => void>(() => {});
  /** Takes the mic for the handoff (set below), for the end of an utterance a chat change was waiting for. */
  const holdHandoffBridgeRef = useRef<() => void>(() => {});
  const settleHandoffBridge = useCallback((attached: boolean) => {
    const held = handoffBridgeRef.current;
    if (!held) return;
    handoffBridgeRef.current = null;
    clearTimeout(held.timer);
    if (attached) held.bridge.replay();
    held.bridge.release();
  }, []);
  const holdHandoffBridge = useCallback(() => {
    if (handoffBridgeRef.current) return; // already holding (taken at the utterance's end): keep what it kept
    if (voiceControls.voiceMode() === 'push-to-talk') return;
    const bridge = bridgeMic();
    if (!bridge) return;
    handoffBridgeRef.current = { bridge, timer: setTimeout(() => settleHandoffBridge(false), HANDOFF_BRIDGE_MS) };
  }, [settleHandoffBridge, voiceControls]);
  holdHandoffBridgeRef.current = holdHandoffBridge;

  const beginCaptureAttempt = useCallback(async (attempt: number, resuming = false): Promise<boolean> => {
    const endpoint = selectedEndpoint;
    const sessionKey = activeSessionByEndpoint[endpoint];
    const session = buildSession(endpoint);
    if (!session) {
      setSessionError(endpoint, sessionKey, 'This agent has no voice');
      return false;
    }
    setSessionError(endpoint, sessionKey, null);
    // Modification 19: a conversation opening again after a wait keeps "Reconnecting…" until its socket is up.
    if (resuming) resumingRef.current = { session, endpoint, sessionKey };
    else setVoiceTransportNotice(endpoint, sessionKey, null);
    // Modification 6: the operator's mutes hold on the new session before its mic attaches.
    if (micMutedRef.current) session.setMicMuted(true);
    session.setOutputMuted(focusMutedRef.current || manualOutputMutedRef.current);
    session.setReplyMuted(manualOutputMutedRef.current);
    setSpeakTargetBoth(endpoint);
    if (sessionKey) claimBaseSelection(endpoint, sessionKey);
    voiceUiRealmRef.current = voiceRealmsRef.current.get(session) ?? null;
    setIsListening(true);
    setAgentLiveState('started');
    try {
      // Modification 29: a chat switch's own words are the handoff's; a line that was lost keeps none (modification 19).
      const keepFirstWords = resuming || handoffBridgeRef.current ? undefined : () => runtime.audioFocused();
      await session.start({ voiceMode: voiceControls.voiceMode(), keepFirstWords });
      if (resumingRef.current?.session === session) {
        resumingRef.current = null;
        if (attempt === captureAttemptRef.current) setVoiceTransportNotice(endpoint, sessionKey, null);
      }
      if (attempt !== captureAttemptRef.current) {
        retireVoiceSession(session); // a newer attempt takes the handoff's kept frames
        return false;
      }
      if (sessionKey && runtime.ownerKey() !== voiceSessionKey(endpoint, sessionKey)) {
        settleHandoffBridge(false);
        if (keepFirstWords) session.abortMic();
        return false;
      }
      if (!runtime.audioFocused()) {
        settleHandoffBridge(false);
        if (keepFirstWords) session.abortMic();
        return false;
      }
      const attached = micAttachAllowed() ? await session.attachMic() : false;
      settleHandoffBridge(attached); // modification 20: what was said while this socket opened goes first
      return attached;
    } catch (err) {
      if (resumingRef.current?.session === session) resumingRef.current = null;
      retireVoiceSession(session);
      if (attempt !== captureAttemptRef.current) return false;
      settleHandoffBridge(false);
      // Modification 19: the door was still out of reach; the page went back to waiting for it (onClose above).
      if (voiceRecoveryRef.current?.attempt === attempt && !voiceRecoveryRef.current.session) return false;
      setSessionError(
        endpoint,
        sessionKey,
        microphoneSaidRef.current.get(session) ?? failureLine(err, 'Voice didn’t start'),
      );
      if (sessionsRef.current.size === 0) {
        setIsListening(false);
        setAgentLiveState(null);
        setSpeakTargetBoth(null);
        voiceUiRealmRef.current = null;
      }
      return false;
    }
  }, [activeSessionByEndpoint, buildSession, claimBaseSelection, micAttachAllowed, retireVoiceSession, runtime, selectedEndpoint, setSessionError, setSpeakTargetBoth, setVoiceTransportNotice, settleHandoffBridge, voiceControls]);
  resumeCaptureRef.current = (attempt) => beginCaptureAttempt(attempt, true);

  const startListening = useCallback(async (): Promise<boolean> => {
    const pending = captureOpenRef.current;
    if (pending) return pending;
    if (isListening) return true;
    const open = beginCaptureAttempt(++captureAttemptRef.current);
    captureOpenRef.current = open;
    try {
      return await open;
    } finally {
      if (captureOpenRef.current === open) captureOpenRef.current = null;
    }
  }, [beginCaptureAttempt, isListening]);

  const stopListening = useCallback(() => {
    cancelVoiceRecovery(); // modification 19: voice off ends a wait for the route
    // Modification 20: voice off (not a D3 switch, which opens the next session) lets the kept frames go unsent.
    if (!relistenEndpointRef.current) settleHandoffBridge(false);
    switchAfterUtteranceRef.current = null;
    if (dictationShortcut.current) {
      dictationShortcut.current = null;
      setShortcutDictation(false);
    }
    captureAttemptRef.current += 1;
    const wasOpening = captureOpenRef.current !== null;
    captureOpenRef.current = null;
    if (!isListening && !wasOpening && sessionsRef.current.size === 0) return;
    const sessions = Array.from(new Set(sessionsRef.current.values()));
    sessionsRef.current.clear();
    voiceUiRealmRef.current = null;
    setIsListening(false);
    setAgentLiveState(null);
    setSpeakTargetBoth(null);
    if (baseLeaseRef.current) {
      runtime.release(baseLeaseRef.current);
      baseLeaseRef.current = null;
    }
    baseClaimKeyRef.current = null;
    nameDoorFocus();
    sessions.forEach(releaseVoiceSession);
  }, [cancelVoiceRecovery, isListening, nameDoorFocus, releaseVoiceSession, runtime, setSpeakTargetBoth, settleHandoffBridge]);
  openCaptureRef.current = startListening;
  endCaptureRef.current = stopListening;

  // ── Voice ID, mutes, modes, push-to-talk, audio focus ─────
  const toggleVoiceId = useCallback(async () => {
    if (!voiceIdStatus?.enrolled) return;
    try {
      const saved = await setVoiceIdEnabled(!voiceIdStatus.active);
      // Modification 8: while listening, the open session says what is in force (onVoiceId).
      if (!isListeningRef.current) setVoiceIdStatus(saved);
    } catch (error) {
      setSessionError(
        selectedEndpoint,
        activeSessionKey,
        failureLine(error, 'Voice ID didn’t change'),
      );
    }
  }, [activeSessionKey, selectedEndpoint, setSessionError, voiceIdStatus]);

  useEffect(
    () => registerEnrollmentPreparation(() => voiceControls.prepareForEnrollment()),
    [registerEnrollmentPreparation, voiceControls],
  );

  const focusMutedRef = useRef(false);
  const manualOutputMutedRef = useRef(false);
  // Two mutes: a tab out of focus only turns the volume down; the person's mute also stops the engine rendering.
  const applyOutputMute = useCallback(() => {
    const session = activeSession();
    session?.setOutputMuted(focusMutedRef.current || manualOutputMutedRef.current);
    session?.setReplyMuted(manualOutputMutedRef.current);
  }, [activeSession]);

  const toggleMicMuted = useCallback(() => {
    const endpoint = speakTargetRef.current;
    const chat = endpoint ? activeSessionByEndpoint[endpoint] : undefined;
    setMicMuted((prev) => {
      const next = !prev;
      activeSession()?.setMicMuted(next);
      return next;
    });
    // Modification 22: muting stops the frames, so the utterance being heard would never end (and would go out late,
    // once the mic opens again). The engine ends it now: its words wait at the live edge, Not sent.
    if (!micMutedRef.current && chat && !chat.startsWith('new:')) void heardAction(chat, 'mute').catch(() => {});
  }, [activeSession, activeSessionByEndpoint]);

  const toggleOutputMuted = useCallback(() => {
    setOutputMuted((prev) => {
      const next = !prev;
      manualOutputMutedRef.current = next;
      applyOutputMute();
      return next;
    });
  }, [applyOutputMute]);

  // Play on a reply while Fire's voice is muted: the user asked to hear it, so the voice unmutes.
  useEffect(() => subscribeAskedToHear(() => {
    if (!manualOutputMutedRef.current) return;
    manualOutputMutedRef.current = false;
    setOutputMuted(false);
    applyOutputMute();
  }), [applyOutputMute]);

  useEffect(() => {
    if (!isListening) {
      voiceControls.reset();
      // Modification 6: a D3 chat change keeps the operator's mutes for the session that opens next.
      if (relistenEndpointRef.current) return;
      setMicMuted(false);
      setOutputMuted(false);
      manualOutputMutedRef.current = false;
    }
  }, [isListening, voiceControls]);

  useEffect(() => {
    // Child composer effects consume the dictation final in the old mode on this render.
    if (!finalizingSession) voiceControls.setVoiceMode(selectedVoiceMode);
    const waiting = waitingHold.current; // modification 31
    if (!waiting || voiceControls.voiceMode() !== 'push-to-talk') return;
    waitingHold.current = null;
    waiting.settle(waiting.sessionKey === activeSessionKey && voiceControls.holdStart());
  }, [activeSessionKey, finalizingSession, selectedVoiceMode, voiceControls]);

  const pushToTalkHoldStart = useCallback((): boolean | Promise<boolean> => {
    // Modification 31: the dictation before this hold still has the line and the mode.
    if (voiceControls.voiceMode() === 'dictation' && dictationClaims.yieldsToHold()) {
      if (waitingHold.current) return false;
      if (dictationShortcut.current) dictationShortcut.current.held = true;
      return new Promise((settle) => { waitingHold.current = { sessionKey: activeSessionKey, settle }; });
    }
    const started = !releasedHold.current && voiceControls.holdStart();
    // Modification 30: a finished dictation still waiting for its line: that line is this hold's now.
    if (voiceControls.isHeld() && dictationShortcut.current?.finishing) dictationShortcut.current.held = true;
    return started;
  }, [activeSessionKey, dictationClaims, voiceControls]);
  const pushToTalkCommit = useCallback((): boolean | Promise<boolean> => {
    const session = activeSession();
    if (!session || !voiceControls.isHeld()) return false;
    if (dictationShortcut.current?.held) dictationShortcut.current = null; // modification 30: the voice stays, as after any hold
    setFinalizingSession(session);
    return new Promise(resolve => {
      const release: ReleasedHold = { session, settle: resolve };
      releasedHold.current = release;
      // A final settles a real utterance. A matching receipt with no final settles an empty one.
      // The transport's ten-second wait can expire while STT is still running on an open socket.
      async function flush() {
        try {
          const flushed = await voiceControls.holdCommit();
          if (releasedHold.current === release && (flushed || !release.flushId)) finishCapture(release.session);
        } catch {
          if (releasedHold.current === release) finishCapture(release.session);
        }
      }
      void flush();
    });
  }, [activeSession, finishCapture, voiceControls]);
  const pushToTalkAbort = useCallback(() => {
    waitingHold.current?.settle(false);
    waitingHold.current = null;
    voiceControls.holdAbort();
    // Modification 30: the dictation's own end of the voice, which waited for this hold, comes now (or when it is due).
    const finished = dictationShortcut.current;
    if (finished?.held) {
      finished.held = false;
      if (finished.due) {
        stopListening();
        return;
      }
    }
    // Modification 20: a cancelled hold was the utterance a chat change waited for; the voice moves now.
    if (switchAfterUtteranceRef.current) switchNowRef.current(selectedEndpointRef.current);
  }, [stopListening, voiceControls]);

  const toggleComposerDictation = useCallback(() => {
    if (!activeSessionKey || !runtime.audioFocused() || voiceControls.isHeld() || releasedHold.current) return false;
    const current = dictationShortcut.current;
    if (current) {
      if (current.finishing) return true;
      current.finishing = true;
      const session = activeSession();
      const finish = async () => {
        try {
          if (!session) stopListening(); // a second tap can cancel an opening microphone
          else await session.detachMic();
        } finally {
          if (dictationShortcut.current === current) {
            if (current.held && !current.wasListening) {
              current.due = true; // modification 31: this end of the voice waits for the hold too
            } else {
              dictationShortcut.current = null;
              if (!current.wasListening) stopListening();
            }
            setShortcutDictation(false);
          }
        }
      };
      void finish().catch(() => {});
      return true;
    }
    if (isListening && voiceControls.voiceMode() === 'dictation') {
      const session = activeSession();
      if (!session) return false;
      dictationShortcut.current = { sessionKey: activeSessionKey, wasListening: false, finishing: true };
      const current = dictationShortcut.current;
      void session.detachMic().catch(() => {}).finally(() => {
        if (dictationShortcut.current !== current) return;
        if (current.held) {
          current.due = true; // modification 30
          return;
        }
        dictationShortcut.current = null;
        stopListening();
      });
      return true;
    }
    if (micMuted) return false;
    const attempt = { sessionKey: activeSessionKey, wasListening: isListening, finishing: false };
    dictationShortcut.current = attempt;
    // Select the manual dispatch posture before opening so the handshake cannot feed a turn.
    voiceControls.setVoiceMode('dictation');
    setShortcutDictation(true);
    if (!isListening) {
      void startListening().then((started) => {
        if (started || dictationShortcut.current !== attempt) return;
        dictationShortcut.current = null;
        setShortcutDictation(false);
      });
    }
    return true;
  }, [activeSession, activeSessionKey, isListening, micMuted, runtime, startListening, stopListening, voiceControls]);

  useEffect(() => {
    const current = dictationShortcut.current;
    if (!current || current.sessionKey === activeSessionKey) return;
    // Modification 26: a sentence still being heard ends in the pane it began in first (the wait below, `switchNow`).
    if (utteranceOpenRef.current(activeSession())) return;
    dictationShortcut.current = null;
    setShortcutDictation(false);
    if (!current.wasListening) stopListening();
  }, [activeSessionKey, stopListening]);

  useEffect(() => {
    focusMutedRef.current = !audioFocused;
    runtime.setAudioFocused(audioFocused);
    applyOutputMute();
  }, [audioFocused, applyOutputMute, runtime]);

  useEffect(() => {
    if (!isListening) return;
    const target = speakTargetRef.current;
    if (!target) return;
    const sessionKey = activeSessionByEndpoint[target];
    if (sessionKey) claimBaseSelection(target, sessionKey);
  }, [isListening, activeSessionByEndpoint, speakTarget, claimBaseSelection]);

  // One voice session at a time (D3): a chat change while listening ends the
  // session on the old chat and starts it again on the new one.
  const relistenEndpointRef = useRef<AgentEndpoint | null>(null);
  // Modification 20: an utterance belongs to the pane it began in until it ends. A chat change while the person is
  // still talking (or a released hold is still being heard) waits for that utterance's final, on the old chat's
  // session, which then sends it to the old chat; only then does the voice move (the old session ending used to
  // discard the words). However long the person talks: no timer ends the wait, only the turn ending (its final, or
  // the detector back to quiet with nothing to say), a cancelled hold, voice off or the session's socket gone.
  const switchAfterUtteranceRef = useRef<{ session: AudioSession; since: number; flushed?: boolean } | null>(null);
  const utteranceOpen = useCallback((session: AudioSession | undefined): boolean =>
    !!session && (finalizingSession === session || releasedHold.current?.session === session
      || (voiceControls.isHeld() && voiceControls.voiceMode() === 'push-to-talk')),
  [finalizingSession, voiceControls]);
  utteranceOpenRef.current = utteranceOpen;
  // Modification 24: the message the focus loss waited for has ended (sent, held or discarded): its mic lets go now,
  // unless the focus came back meanwhile.
  useEffect(() => {
    const waiting = detachAfterUtteranceRef.current;
    if (!waiting || utteranceOpen(waiting.session)) return;
    detachAfterUtteranceRef.current = null;
    if (!runtime.audioFocused()) waiting.session.abortMic();
  }, [runtime, utteranceOpen]);
  const switchNow = useCallback((target: AgentEndpoint) => {
    switchAfterUtteranceRef.current = null;
    // Modification 26: a voice the Dictate shortcut opened ends with its pane; any other opens on the pane in front.
    if (!dictationShortcut.current || dictationShortcut.current.wasListening) {
      holdHandoffBridge();
      relistenEndpointRef.current = target || null;
    }
    stopListening();
  }, [holdHandoffBridge, stopListening]);
  switchNowRef.current = switchNow;
  useEffect(() => {
    if (!isListening) return;
    const target = selectedEndpoint;
    const old = speakTargetRef.current;
    if (!old || target === old) {
      const waited = switchAfterUtteranceRef.current;
      switchAfterUtteranceRef.current = null; // back on the pane it began in: nothing to move
      // The mic was already taken for the handoff (the utterance had ended): it comes back, with what it kept.
      if (waited && handoffBridgeRef.current) {
        void waited.session.attachMic().then((attached) => settleHandoffBridge(attached), () => settleHandoffBridge(false));
      }
      return;
    }
    const session = activeSession();
    if (utteranceOpen(session)) {
      if (switchAfterUtteranceRef.current?.session !== session) {
        switchAfterUtteranceRef.current = { session: session!, since: Date.now() };
      }
      const waiting = switchAfterUtteranceRef.current!;
      // Modification 26: dictation's sentence ended with the click; its final moves the voice, as any other.
      if (voiceControls.voiceMode() === 'dictation' && agentLiveState === 'stopping' && !waiting.flushed
          && Date.now() - waiting.since < LAST_WORD_MS) {
        waiting.flushed = true;
        holdHandoffBridge();
        if (!dictationShortcut.current?.finishing) void session!.detachMic().catch(() => false);
      }
      return;
    }
    switchNow(target);
  }, [activeSession, agentLiveState, finalizingSession, holdHandoffBridge, isListening, selectedEndpoint, settleHandoffBridge, switchNow, utteranceOpen, voiceControls]);
  useEffect(() => {
    const target = relistenEndpointRef.current;
    if (isListening || !target) return;
    // Modification 6: consumed at once, so a later click can never start the mic. The session
    // follows the chat selected now (a second quick switch lands on the newest one); with no
    // chat left the voice session is over, and the next one starts clean.
    relistenEndpointRef.current = null;
    if (selectedEndpoint) {
      void startListening();
      return;
    }
    setMicMuted(false);
    setOutputMuted(false);
    manualOutputMutedRef.current = false;
  }, [isListening, selectedEndpoint, startListening]);

  // Modification 15: a pipeline change needs a new socket. While listening, the session ends and
  // the D3 marker opens it again on the selected chat, now built with the new pipeline; voice off, nothing opens.
  const lastSpeechPipelineRef = useRef(speechPipeline);
  useEffect(() => {
    if (lastSpeechPipelineRef.current === speechPipeline) return;
    lastSpeechPipelineRef.current = speechPipeline;
    if (!isListeningRef.current || !selectedEndpoint) return;
    relistenEndpointRef.current = selectedEndpoint;
    stopListening();
  }, [speechPipeline, selectedEndpoint, stopListening]);

  // The page going away retires every socket (modification 19: and ends a wait for the route).
  useEffect(() => {
    const sessions = sessionsRef.current;
    return () => {
      cancelVoiceRecovery();
      sessions.forEach(releaseVoiceSession);
    };
  }, [cancelVoiceRecovery, releaseVoiceSession]);

  // ── typed input (Fire's rule: the live socket first, else HTTP) ───
  /** Modification 13: the drafts' drop/give, set once the drafts exist below (a send runs after render). */
  const draftFilesRef = useRef<{
    drop: (scope: string, files: readonly DraftAttachment[]) => void;
    give: (scope: string, files: readonly DraftAttachment[]) => void;
  } | null>(null);
  /** Modification 22: words waiting at the live edge of this chat (Not sent rows) go in front of a typed message, as
   *  one message, several in order (`joinedMessage`, the engine's own join). Their rows leave in the same render that
   *  draws the joined message (sending; Orca's row settles it in place), and the engine is told which words went
   *  (`joins`). Refused, the rows come back as they were. Over HTTP: the voice socket's typed frame cannot name them,
   *  and the engine takes a typed turn over HTTP the same way while the socket is live. */
  const sendJoined = async (endpoint: AgentEndpoint, sessionKey: string, scope: string, typed: string, paths: string[],
    waiting: readonly Turn[], steer: boolean, giveBack: () => void): Promise<boolean> => {
    const ids = waiting.map((row) => row.id);
    const joined = joinedMessage(waiting.map((row) => row.content), typed);
    const rowId = `typed:${newTurnId()}`;
    setTranscripts((prev) => {
      const rows = prev[scope] ?? EMPTY_TURNS;
      const next = joinHeldRows(rows, rowId, joined, ids, Date.now(), 'text');
      return next === rows ? prev : { ...prev, [scope]: next };
    });
    const putBack = () => setTranscripts((prev) => {
      const rows = prev[scope] ?? EMPTY_TURNS;
      const at = rows.findIndex((row) => row.id === rowId);
      const left = rows.filter((row) => row.id !== rowId && !ids.includes(row.id));
      const index = at === -1 ? left.length : at;
      return { ...prev, [scope]: [...left.slice(0, index), ...waiting, ...left.slice(index)] };
    });
    setSendInFlight(true);
    try {
      const result = await postTurn(joined, fetch, steer, paths.length ? paths : undefined, waiting.map(heardKeyOf));
      if (!result.ok) {
        putBack();
        giveBack();
        setSessionError(endpoint, sessionKey, result.error);
        return false;
      }
      setTranscripts((prev) => {
        const rows = prev[scope];
        if (!rows) return prev;
        const next = withHeard(rows, rowId, (row) => ({ ...row, heard: { state: 'sent', finishedAt: Date.now() } }) as HeardTurn);
        return next === rows ? prev : { ...prev, [scope]: next };
      });
      return true;
    } catch (error) {
      putBack();
      giveBack();
      setSessionError(endpoint, sessionKey, failureLine(error, 'Not sent'));
      return false;
    } finally {
      setSendInFlight(false);
    }
  };
  const sendJoinedRef = useRef(sendJoined);
  sendJoinedRef.current = sendJoined;
  const sendMessage = useCallback(
    async (content: string, attachments?: string[]): Promise<boolean> => {
      const endpoint = selectedEndpoint;
      const sessionKey = activeSessionByEndpoint[endpoint];
      const trimmed = content.trim();
      if (!sessionKey) return false;
      const sessionScope = sessionScopeKey(endpoint, sessionKey);
      // Modification 13: wait for this chat's uploads; the files that finish meanwhile go with this send.
      let paths = attachments ?? [];
      let arrived: DraftAttachment[] = [];
      const wait = await waitForPending(sessionKey, SEND_UPLOAD_WAIT_MS);
      if (wait.state === 'failed') return false; // the upload's own notice says why; the draft comes back
      if (wait.state === 'timeout') {
        setSessionError(endpoint, sessionKey, UPLOAD_STILL_RUNNING);
        return false;
      }
      // The files stored while it waited come from the wait itself (their draft update may not have rendered yet).
      arrived = wait.settled.filter((file) => !paths.includes(file.path)).map((file) => ({ ...file }));
      if (arrived.length) draftFilesRef.current?.drop(sessionScope, arrived);
      paths = [...paths, ...arrived.map((file) => file.path)];
      const giveBack = () => { if (arrived.length) draftFilesRef.current?.give(sessionScope, arrived); };
      if (!trimmed && paths.length === 0) return false;
      noteLeftWords(sessionScope, null);
      // A new turn starts, so turn-scoped state clears.
      setRuntimeBySession((prev) => ({
        ...prev,
        [sessionScope]: clearTurnScoped(prev[sessionScope] ?? EMPTY_SESSION_RUNTIME_STATE),
      }));
      // Modification 22: words waiting at this chat's live edge go in front.
      const waiting = waitingRows(transcriptsRef.current[sessionScope] ?? EMPTY_TURNS);
      if (waiting.length) return sendJoinedRef.current(endpoint, sessionKey, sessionScope, trimmed, paths, waiting, false, giveBack);
      const liveVoice = sessionsRef.current.get(voiceSessionKey(endpoint, sessionKey));
      // Modification 20 (B): the words are named, so a refusal on the socket brings them back to this chat's draft.
      const typedKey = `typed:${newTurnId()}`;
      if (liveVoice?.sendText(trimmed, paths.length ? paths : undefined, typedKey)) {
        const typed = typedOverVoiceRef.current;
        typed.set(typedKey, { endpoint, sessionKey, text: trimmed, paths });
        while (typed.size > TYPED_OVER_VOICE_KEPT) typed.delete(typed.keys().next().value!);
        return true;
      }
      setSendInFlight(true);
      try {
        const result = await postTurn(trimmed, fetch, false, paths);
        if (!result.ok) {
          giveBack();
          setSessionError(endpoint, sessionKey, result.error);
          return false;
        }
        return true;
      } catch (error) {
        giveBack();
        setSessionError(endpoint, sessionKey, failureLine(error, 'Not sent'));
        return false;
      } finally {
        setSendInFlight(false);
      }
    },
    [activeSessionByEndpoint, noteLeftWords, selectedEndpoint, setSessionError],
  );

  // ── Modification 11: Orca's alternate send (Cmd/Ctrl+Enter while the agent works) ──
  const alternateSendRef = useRef(false);
  /** The host hook's mark for the keypress being handled now; it lapses once that event is done. */
  const markAlternateSend = useCallback(() => {
    alternateSendRef.current = true;
    setTimeout(() => { alternateSendRef.current = false; }, 0);
  }, []);
  const steerMessage = useCallback(
    async (content: string, attachments?: string[]): Promise<boolean> => {
      const alternate = alternateSendRef.current;
      alternateSendRef.current = false;
      const endpoint = selectedEndpoint;
      const sessionKey = activeSessionByEndpoint[endpoint];
      const trimmed = content.trim();
      // Words with attachments keep the ordinary path: the engine's steer carries text only. So do words beside a file
      // that failed to upload, which that path holds.
      if (!alternate || attachments?.length || failedUploads(sessionKey ?? '') || !trimmed || !sessionKey) return sendMessage(content, attachments);
      const sessionScope = sessionScopeKey(endpoint, sessionKey);
      noteLeftWords(sessionScope, null);
      setRuntimeBySession((prev) => ({
        ...prev,
        [sessionScope]: clearTurnScoped(prev[sessionScope] ?? EMPTY_SESSION_RUNTIME_STATE),
      }));
      // Modification 22: words waiting at this chat's live edge go in front of the steer too.
      const waiting = waitingRows(transcriptsRef.current[sessionScope] ?? EMPTY_TURNS);
      if (waiting.length) return sendJoinedRef.current(endpoint, sessionKey, sessionScope, trimmed, [], waiting, true, () => {});
      setSendInFlight(true);
      try {
        const result = await postTurn(trimmed, fetch, true);
        if (!result.ok) {
          setSessionError(endpoint, sessionKey, result.error);
          return false;
        }
        return true;
      } catch (error) {
        setSessionError(endpoint, sessionKey, failureLine(error, 'Not sent'));
        return false;
      } finally {
        setSendInFlight(false);
      }
    },
    [activeSessionByEndpoint, noteLeftWords, selectedEndpoint, sendMessage, setSessionError],
  );

  // ── Modification 10: a queued card's Steer/Send and Delete, the queue's Resume ──
  const selectedQueue = selectedChat && laneQueue.sessionId === selectedChat.sessionId
    ? laneQueue.queue
    : EMPTY_CHAT_QUEUE;
  const queueWrite = useCallback(
    async (action: 'send' | 'delete' | 'resume', messageId?: string): Promise<boolean> => {
      const chat = laneRef.current.chat;
      if (!chat) return false;
      const endpoint = orcaChatEndpoint(chat.sessionId);
      try {
        const result = await queueAction(chat.sessionId, action, messageId);
        if (!result.ok) {
          setSessionError(endpoint, chat.sessionId, result.error);
          return false;
        }
        return true;
      } catch (error) {
        setSessionError(endpoint, chat.sessionId, failureLine(error, QUEUE_WRITE_FAILED[action]));
        return false;
      }
    },
    [setSessionError],
  );
  const sendQueued = useCallback((messageId: string) => queueWrite('send', messageId), [queueWrite]);
  const deleteQueued = useCallback((messageId: string) => queueWrite('delete', messageId), [queueWrite]);
  const resumeQueue = useCallback(() => queueWrite('resume'), [queueWrite]);

  // ── answerConsent ─────────────────────────────────────────
  const answerConsent = useCallback(
    async (choice: string) => {
      const endpoint = selectedEndpointRef.current;
      const sessionKey = viewedSessionKeyRef.current;
      const key = sessionScopeKey(endpoint, sessionKey);
      const pending = pendingConsentBySession[key];
      if (!pending) return;
      try {
        await postInteractionResponse('/api/consent', {
          endpoint: pending.endpoint,
          requestId: pending.requestId,
          choice,
          ...(isFreshKey(sessionKey) ? {} : { canonicalSessionId: sessionKey }),
        });
        setPendingConsentBySession((prev) => {
          if (prev[key]?.requestId !== pending.requestId) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
      } catch (err) {
        if (isTerminalInteractionResponseError(err)) {
          setPendingConsentBySession((prev) => withoutPendingInteraction(
            prev,
            key,
            pending.requestId,
          ));
          setSessionError(
            endpoint,
            sessionKey,
            terminalInteractionResponseMessage(
              err,
              'approval request',
              'Send a new message to continue.',
            ),
          );
          return;
        }
        setPendingConsentBySession((prev) => withPendingInteractionError(
          prev,
          key,
          pending.requestId,
          (err as Error).message,
        ));
        throw err;
      }
    },
    [pendingConsentBySession, setSessionError]
  );

  // ── the transcript: Orca's history plus the row Fire draws while it hears you
  const selectedScope = sessionScopeKey(selectedEndpoint, activeSessionKey);
  const laneItems = useMemo(() => [...lane.items.values()], [lane.items]);
  const orcaRows = useMemo(
    () => (selectedChat
      ? orcaTranscript(laneItems, selectedEndpoint, { working: lane.working, seenAt: seenAtRef.current })
      : EMPTY_TURNS),
    [laneItems, lane.working, selectedChat, selectedEndpoint],
  );
  // Modification 20: a heard row settles the moment Orca's own row for its words is here, in the same render (it was
  // an effect, so both were drawn for a frame), and only against its own chat's items. Orca's row keeps the heard
  // row's React key (`heardKeysRef`: Orca item id -> heard row id), so the line becomes the sent message in place.
  const heardKeysRef = useRef<Map<string, string>>(new Map());
  const pinnedHeardRef = useRef<Map<string, number>>(new Map());
  const selectedHeard = useMemo(() => {
    const matched = matchHeardRows(transcripts[selectedScope] ?? EMPTY_TURNS, laneItems, seenAtRef.current);
    for (const [itemId, rowId] of matched.matched) heardKeysRef.current.set(itemId, rowId);
    return matched;
  }, [transcripts, selectedScope, laneItems]);
  useEffect(() => {
    if (selectedHeard.matched.size === 0) return;
    const settled = new Set(selectedHeard.matched.values());
    forgetWaiting(selectedScope, settled);
    setTranscripts((prev) => {
      const rows = prev[selectedScope];
      const left = rows?.filter((row) => !settled.has(row.id));
      return !rows || left!.length === rows.length ? prev : { ...prev, [selectedScope]: left! };
    });
  }, [selectedHeard, selectedScope]);
  // Modification 7: an utterance with no words leaves at once (modification 20: one the engine held back stays, Not
  // sent). Modification 12: a spoken utterance Orca holds as a queued card shows once, as the card.
  const queuedHeardRef = useRef<Set<string>>(new Set());
  const heardRows = useMemo(
    () => pinHeardRows(queuedHeardRows(selectedHeard.kept, selectedQueue.queuedMessages, queuedHeardRef.current),
      laneItems, pinnedHeardRef.current),
    [selectedHeard, selectedQueue, laneItems],
  );
  // Modification 12 (13 Dec): the card is then the words' only copy: the hidden row leaves the chat's heard rows, so
  // a deleted card leaves nothing behind (a watched pane of the chat drew it again, "sending", for ever).
  useEffect(() => {
    const taken = queuedHeardRef.current;
    setTranscripts((prev) => {
      const rows = prev[selectedScope];
      const left = rows?.filter((row) => !taken.has(row.id));
      return !rows || left!.length === rows.length ? prev : { ...prev, [selectedScope]: left! };
    });
  }, [heardRows, selectedScope]);
  // Modification 22: a Not sent row the page made itself (its session ended, its timer ran out, its final never came)
  // waits in the engine too, so the next spoken message in its chat takes it in front like the engine's own.
  const registeredHeardRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const register = (scope: string, rows: readonly Turn[]) => {
      const chat = sessionScopeFromKey(scope)?.sessionId;
      if (!chat || chat.startsWith('new:')) return;
      for (const row of rows) {
        const heard = heardOf(row);
        if (heard?.state !== 'unsent' || !heard.local || !row.content.trim()) continue;
        const key = heardKeyOf(row);
        if (registeredHeardRef.current.has(key)) continue;
        registeredHeardRef.current.add(key);
        void heardAction(chat, 'wait', { key, text: row.content }).catch(() => {});
      }
    };
    for (const [scope, rows] of Object.entries(transcripts)) register(scope, rows);
    register(selectedScope, heardRows);
  }, [transcripts, heardRows, selectedScope]);
  // Modification 20: a finished row no Orca row matched within HEARD_UNMATCHED_MS says Not sent (in any chat; a
  // late Orca row still settles it). Modification 22: a line still listening HEARD_STALL_MS after its speech ended too.
  useEffect(() => {
    let next: number | null = null;
    for (const rows of Object.values(transcripts)) {
      const at = nextHeardExpiry(rows);
      if (at !== null && (next === null || at < next)) next = at;
    }
    if (next === null) return;
    const timer = setTimeout(() => {
      const now = Date.now();
      setTranscripts((prev) => {
        let changed = false;
        const out: TranscriptMap = {};
        for (const [scope, rows] of Object.entries(prev)) {
          const expired = expireHeardRows(rows, now);
          if (expired !== rows) changed = true;
          out[scope] = expired;
        }
        return changed ? out : prev;
      });
    }, Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [transcripts]);
  const transcriptsRef = useRef(transcripts);
  transcriptsRef.current = transcripts;
  /** Modification 22: rows that leave before their words went (Orca recorded them after all, Discard): the engine
   *  forgets the words it keeps for them, so they never go in front of a later message. */
  function forgetWaiting(scope: string, rowIds: ReadonlySet<string>) {
    const chat = sessionScopeFromKey(scope)?.sessionId;
    if (!chat) return;
    for (const row of transcriptsRef.current[scope] ?? EMPTY_TURNS) {
      if (!rowIds.has(row.id) || heardOf(row)?.state !== 'unsent') continue;
      void heardAction(chat, 'discard', { key: heardKeyOf(row) }).catch(() => {});
    }
  }
  /** A pane's chat's heard rows as they stand (a watched pane draws them against its own feed: ChatFloor). */
  const heardRowsFor = useCallback((sessionId: string): readonly Turn[] =>
    transcripts[sessionScopeKey(orcaChatEndpoint(sessionId), sessionId)] ?? EMPTY_TURNS, [transcripts]);
  /** Heard rows a watched pane saw Orca record: they leave (that pane draws Orca's row with their key). */
  const forgetHeard = useCallback((sessionId: string, rowIds: readonly string[]) => {
    if (rowIds.length === 0) return;
    const scope = sessionScopeKey(orcaChatEndpoint(sessionId), sessionId);
    const gone = new Set(rowIds);
    forgetWaiting(scope, gone);
    setTranscripts((prev) => {
      const rows = prev[scope];
      const left = rows?.filter((row) => !gone.has(row.id));
      return !rows || left!.length === rows.length ? prev : { ...prev, [scope]: left! };
    });
  }, []);
  /** A Not sent row's Send: its words go as one message into the chat of the pane that shows it. The row
   *  becomes the sending message and settles as Orca's row; refused, it stays Not sent with the new reason.
   *  Modification 21: a held one-word reply's Send names it, so it no longer waits for the next spoken message; one
   *  that already went in front of a message (on another page) leaves, nothing sent twice. Modification 22: every Not
   *  sent row waits, so every Send names its words (`held`, the engine's key). */
  const sendHeard = useCallback(async (sessionId: string, rowId: string): Promise<boolean> => {
    const scope = sessionScopeKey(orcaChatEndpoint(sessionId), sessionId);
    const row = (transcriptsRef.current[scope] ?? EMPTY_TURNS).find((candidate) => candidate.id === rowId);
    const text = row?.content.trim() ?? '';
    if (!row || !text) return false;
    const before = heardOf(row);
    const key = before?.state === 'unsent' ? heardKeyOf(row) : undefined;
    const update = (heard: HeardTurn['heard']) => setTranscripts((prev) => {
      const rows = prev[scope];
      if (!rows) return prev;
      const next = withHeard(rows, rowId, (current) => ({ ...current, complete: true, heard }) as HeardTurn);
      return next === rows ? prev : { ...prev, [scope]: next };
    });
    update({ state: 'sending', finishedAt: Date.now() });
    let result: Awaited<ReturnType<typeof resendSpoken>>;
    try {
      result = await resendSpoken(sessionId, text, key ? { held: key } : {});
    } catch (error) {
      result = { ok: false, error: failureLine(error, 'Not sent') };
    }
    if (!result.ok) {
      update({ state: 'unsent', reason: result.error, ...(key ? { key } : {}) });
      return false;
    }
    if (result.joined) {
      setTranscripts((prev) => {
        const rows = prev[scope];
        const left = rows?.filter((candidate) => candidate.id !== rowId);
        return !rows || left!.length === rows.length ? prev : { ...prev, [scope]: left! };
      });
      return true;
    }
    update({ state: 'sent', finishedAt: Date.now(), ...(result.queued ? { queued: true } : {}) });
    return true;
  }, []);
  /** Modification 22: a Not sent row's Discard: the row leaves at once, nothing stays behind, and the engine forgets
   *  its words, so they never go in front of a later message. */
  const discardHeard = useCallback(async (sessionId: string, rowId: string): Promise<boolean> => {
    const scope = sessionScopeKey(orcaChatEndpoint(sessionId), sessionId);
    const row = (transcriptsRef.current[scope] ?? EMPTY_TURNS).find((candidate) => candidate.id === rowId);
    if (!row || heardOf(row)?.state !== 'unsent') return false;
    setTranscripts((prev) => {
      const rows = prev[scope];
      if (!rows) return prev;
      const next = discardHeardRow(rows, rowId);
      return next === rows ? prev : { ...prev, [scope]: next };
    });
    try {
      return await heardAction(sessionId, 'discard', { key: heardKeyOf(row) });
    } catch {
      return false;
    }
  }, []);
  const selectedRuntime = runtimeBySession[selectedScope] ?? EMPTY_SESSION_RUNTIME_STATE;
  const selectedTranscript = useMemo(() => {
    // The turn's own agent row carries the session runtime, so the
    // transcript draws the turn's activity and notices under that reply.
    let rows = keyedRows(orcaRows, heardKeysRef.current); // modification 20: settled rows keep the heard row's key
    const turnId = selectedRuntime.turnId;
    if (turnId) {
      for (let index = rows.length - 1; index >= 0; index -= 1) {
        const row = rows[index];
        if (row.speaker === 'operator' || row.activity || row.turnId !== turnId) continue;
        rows = [...rows.slice(0, index), { ...row, runtime: selectedRuntime }, ...rows.slice(index + 1)];
        break;
      }
    }
    // Modification 20: a row still being heard or sent is drawn last; a resolved one stays where it was resolved.
    return placeHeardRows(rows, heardRows, laneItems);
  }, [heardRows, laneItems, orcaRows, selectedHeard, selectedRuntime]);

  // A new Orca turn clears the turn-scoped runtime and names it.
  const latestTurn = useMemo(() => latestTurnItemId(laneItems), [laneItems]);
  useEffect(() => {
    if (!latestTurn || !selectedEndpoint || !activeSessionKey) return;
    setRuntimeBySession((prev) => {
      const current = prev[selectedScope] ?? EMPTY_SESSION_RUNTIME_STATE;
      return current.turnId === latestTurn ? prev
        : { ...prev, [selectedScope]: { ...clearTurnScoped(current), turnId: latestTurn } };
    });
  }, [activeSessionKey, latestTurn, selectedEndpoint, selectedScope]);

  // ── drafts: in memory, per chat (not persisted); modification 18: in a store, not the window's state ──
  const [drafts] = useState(() => createDraftStore<FireComposerDraft>(EMPTY_DRAFT));
  const setSelectedDraft = useCallback(
    (action: SetStateAction<FireComposerDraft>) => {
      if (!activeSessionKey) return;
      drafts.update((prev) => {
        const current = prev[selectedScope] ?? EMPTY_DRAFT;
        const next = typeof action === 'function' ? action(current) : action;
        return next === current ? prev : { ...prev, [selectedScope]: next };
      });
    },
    [activeSessionKey, drafts, selectedScope],
  );
  /** The selected chat's draft as it is now, for a reader outside rendering (a send's check, a flush). */
  const readSelectedDraft = useCallback(() => drafts.selected(selectedScope), [drafts, selectedScope]);
  // Modification 13: a stored file into its chat's draft (the chat a pending upload was added to), and out of the
  // selected one; the send's take/give of files that finished while it waited.
  const addDraftAttachment = useCallback((chatId: string, file: DraftAttachment) => {
    const scope = sessionScopeKey(orcaChatEndpoint(chatId), chatId);
    drafts.update((prev) => {
      const current = prev[scope] ?? EMPTY_DRAFT;
      if (current.attachments.some((held) => held.path === file.path)) return prev;
      return { ...prev, [scope]: { ...current, attachments: [...current.attachments, { ...file }] } };
    });
  }, [drafts]);
  const removeDraftAttachment = useCallback((path: string) => {
    setSelectedDraft((current) =>
      current.attachments.some((file) => file.path === path)
        ? { ...current, attachments: current.attachments.filter((file) => file.path !== path) }
        : current);
  }, [setSelectedDraft]);
  // Modification 20: words that did not go where they were meant to come back to their chat's draft: typed words the
  // engine refused on the voice socket, and a dictation final that lands after another pane was clicked (it belongs
  // to the composer of the pane it began in, not the one in front now).
  const intoDraft = useCallback((scope: string, text: string, paths: readonly string[] = []) => {
    drafts.update((prev) => {
      const current = prev[scope] ?? EMPTY_DRAFT;
      const value = current.value.trim() ? `${current.value.replace(/\s+$/, '')} ${text}` : text;
      const files = paths.filter((path) => !current.attachments.some((held) => held.path === path))
        .map((path) => ({ path, name: path.split('/').pop() || path }));
      return { ...prev, [scope]: { ...current, value, attachments: [...current.attachments, ...files] } };
    });
  }, [drafts]);
  giveBackTypedRef.current = (typed) => intoDraft(sessionScopeKey(typed.endpoint, typed.sessionKey), typed.text, typed.paths);
  dictateIntoRef.current = (left) => drafts.update((prev) => {
    const current = prev[left.chat] ?? EMPTY_DRAFT;
    const value = withLeftover(current.value, left);
    return value === current.value ? prev : { ...prev, [left.chat]: { ...current, value } };
  });
  toMessageBoxRef.current = (chat, key, text, reason) => {
    const scope = sessionScopeKey(orcaChatEndpoint(chat), chat);
    const rowId = optimisticTurnId(key);
    if ((transcriptsRef.current[scope] ?? EMPTY_TURNS).some((row) => row.id === rowId)) {
      forgetWaiting(scope, new Set([rowId])); // its socket closed first: the row waits as Not sent, in the engine too
      setTranscripts((prev) => ({ ...prev, [scope]: (prev[scope] ?? EMPTY_TURNS).filter((row) => row.id !== rowId) }));
    }
    if (text) intoDraft(scope, text);
    noteLeftWords(scope, reason || null);
  };
  draftFilesRef.current = {
    // Queued after the stored file's own add (addDraftAttachment), so it lands and leaves in that order.
    drop: (scope, files) => {
      drafts.update((prev) => {
        const current = prev[scope];
        if (!current) return prev;
        const left = current.attachments.filter((file) => !files.some((taken) => taken.path === file.path));
        return left.length === current.attachments.length ? prev : { ...prev, [scope]: { ...current, attachments: left } };
      });
    },
    give: (scope, files) => {
      drafts.update((prev) => {
        const current = prev[scope] ?? EMPTY_DRAFT;
        const missing = files.filter((file) => !current.attachments.some((held) => held.path === file.path));
        return missing.length ? { ...prev, [scope]: { ...current, attachments: [...current.attachments, ...missing] } } : prev;
      });
    },
  };

  // ── what the attention row says ───────────────────────────
  const COMPANION_SCOPE = 'companion';
  const selectedInteractionScope = selectedEndpoint ? selectedScope : COMPANION_SCOPE;
  const selectedPendingConsent = pendingConsentBySession[selectedScope] ?? null;
  const selectedSessionError = (selectedEndpoint
    ? leftWordsBySession[selectedScope] ?? errorBySession[selectedScope] ?? voiceTransportBySession[selectedScope] ?? null
    : null) ?? companionError;
  const selectedAttention = projectSelectedAttention({
    scope: selectedInteractionScope,
    sessionError: selectedSessionError,
    widgetError: selectedPendingConsent?.error ?? null,
    dismissed: dismissedAttention,
  });
  const dismissSelectedError = useCallback(() => {
    setDismissedAttention((prev) => selectedSessionError === null
      ? prev
      : dismissAttention(prev, selectedInteractionScope, selectedSessionError));
  }, [selectedInteractionScope, selectedSessionError]);

  const selectedPlaybackConversationKey = voiceSessionKey(selectedEndpoint, activeSessionKey);
  const messageSpeech = useMessageSpeechPlayback(selectedPlaybackConversationKey);

  const selectedSupportsVoice = !!draftId || Boolean(selectedView?.profile?.capabilities.includes('audio'));
  const working = !draftTarget && !!selectedChat && lane.working;
  const noop = useCallback(() => {}, []);

  // Modification 38. A hold (Push to Talk) shows its sending on the ring already.
  const voiceInFront = speakTarget === selectedEndpoint ? activeSession() : undefined;
  const voiceAtWork = !!voiceInFront && (hearingOut === voiceInFront || (voiceLoading === voiceInFront && !outputMuted));

  return {
    // ── companion: the Orca chat picker ──
    orcaChats: allChats,
    selectedOrcaChatId: selectedChat?.sessionId ?? null,
    selectedOrcaChat: selectedChat,
    refreshOrcaChats,
    selectOrcaChat,

    agentViews,
    draftTarget,
    selectedView,
    selectedEndpoint,
    runtimeOpenRefusal: null,
    retryRuntimeOpen: noop,
    selectedTranscript,
    // Modification 20: any pane's chat's heard rows (a watched pane draws the words that began there), and the
    // Not sent row's Send here.
    heardRowsFor,
    forgetHeard,
    sendHeard,
    discardHeard,
    /** The connected chat's Orca items, with Orca's own fields (ItemView.orca): the transcript reads its row kinds from them (wave 2, Orca harvest item 3). */
    selectedOrcaItems: laneItems,
    selectedRowHolding: undefined,
    selectedDeviceNotices: [] as { code?: string | null; text: string }[],
    drafts,
    draftScope: selectedScope,
    readSelectedDraft,
    setSelectedDraft,
    addDraftAttachment,
    removeDraftAttachment,
    submissionRealm: workspaceRealm,
    submissionSession: activeSessionKey,
    creationReady: !!selectedView && !!activeSessionKey,
    pendingConsent: selectedPendingConsent,
    answerConsent,
    addWorkspaceFromComposer: noop,
    workspacePickerAvailable: false,
    sessionsForSelected: EMPTY_SESSION_SUMMARIES,
    hasEarlierTranscript: false,
    loadingEarlierTranscript: false,
    loadEarlierTranscript: noop,
    missionsForSelected: [],
    queuedAudioBySession,
    speechPlaybackByTurn: messageSpeech.speechPlaybackByTurn,
    playMessageSpeech: messageSpeech.play,
    pauseMessageSpeech: messageSpeech.pause,
    resumeMessageSpeech: messageSpeech.resume,
    skipMessageSpeech: messageSpeech.skip,
    viewedSessionId: activeSessionKey || null,
    conversationKey: selectedPlaybackConversationKey,
    freshSessionId: null,
    sendMessage: draftTarget?.send ?? sendMessage,
    resendUnwitnessedTurn: noop,
    dismissUnwitnessedTurn: noop,
    steerMessage,
    markAlternateSend,
    // Modification 10: Orca's queue for the selected chat, and its card actions.
    selectedQueue,
    sendQueued,
    deleteQueued,
    resumeQueue,
    sending: working || sendInFlight,
    voiceCommitSettledAt,
    liveState: working ? 'started' as const : null,
    steerTarget: working,
    stopTarget: working,
    stoppingTurn: stoppingTurnScope === selectedStopScope,
    stopSelectedTurn,
    queuedAudio,
    floorHolder,
    audioInterruptEndpoint: interruptibleAudioBySession[selectedInteractionScope]
      ? selectedEndpoint
      : null,
    interruptAgent,
    interruptSession,
    interruptFloor,
    error: selectedAttention.message,
    errorDismissible: selectedAttention.dismissible,
    dismissSelectedError,
    runtime: selectedRuntime,
    selectedModelId: undefined,
    selectedModelSubstitution: null,
    selectedTurnReceipt: null,
    setModelForSelected: noop,
    selectedInferenceSource: null,
    setInferenceSourceForSelected: noop,
    setEffortForSelected: noop,
    selectedPermissionMode: '',
    selectedPermissionOptions: [],
    setPermissionForSelected: noop,
    // voice
    selectedSupportsVoice,
    voiceSignal: activeSession()?.voiceSignal ?? INACTIVE_VOICE_SIGNAL_PORT,
    voiceIdGate: activeSession()?.voiceIdGate ?? INACTIVE_VOICE_ID_GATE_PORT,
    isListening,
    speakTarget,
    agentLiveState,
    /** Modification 38: the voice of the chat in front is at work on words said, or on loading the answer's voice. */
    voiceWorking: voiceAtWork,
    startListening,
    stopListening,
    micMuted,
    outputMuted,
    toggleMicMuted,
    toggleOutputMuted,
    voiceMode,
    selectedVoiceMode,
    setVoiceMode: setVoiceModePreference,
    speechPipeline,
    setSpeechPipeline,
    pushToTalkHoldStart,
    pushToTalkCommit,
    pushToTalkAbort,
    dictationPreview,
    dictationFinal,
    dictationClaims,
    shortcutDictation,
    toggleComposerDictation,
    voiceIdStatus,
    toggleVoiceId,
  };
}

/** Modification 18: the view model with the selected chat's draft, the shape Fire's composer binds to. Its host
 *  re-renders on every keystroke, so the window uses `useSwitchBoardWindow` and only the composer adds the draft. */
export function useSwitchBoardVM(props: Props = {}) {
  return useWithSelectedDraft(useSwitchBoardWindow(props));
}

const ORCA_CHATS_UNAVAILABLE = 'Orca’s chats didn’t load.';
/** Modification 10: what the attention row says when the engine could not be reached for a queue action. */
const QUEUE_WRITE_FAILED = {
  send: 'Not sent',
  delete: 'Not deleted',
  resume: 'Still paused',
} as const;
