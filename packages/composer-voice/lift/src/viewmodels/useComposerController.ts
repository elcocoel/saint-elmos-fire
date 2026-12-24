// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

import {
  type ChangeEvent,
  type Dispatch,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type SetStateAction,
  type SyntheticEvent,
} from 'react';

import { agentDisplayLabel, type AgentView } from '@/lib/domain/types';
import type { ComposerTarget } from '@/shared/control-dock-widgets';
import type { AgentLiveState, SpeechPipeline, VoiceIdStatus, VoiceMode } from '@/lib/voice/audio-session';
import {
  abortHold,
  beginHold,
  canBeginPushToTalkHold,
  commitHold,
  confirmCapture,
  createPushToTalkHold,
} from '@/lib/voice/push-to-talk-hold';
import { derivePushToTalkPresentation } from '@/lib/voice/push-to-talk-presentation';
import { recordPushToTalkEvent } from '@/lib/voice/push-to-talk-telemetry';
import type { FireComposerDraft } from '@/lib/workspace/fire-workspace-cache';
import {
  createOwnerClaimRegistry,
  type WorkspaceRealm,
} from '@/viewmodels/workspace-generation';
import {
  chooseComposerSubmission,
  isComposerSubmitKey,
  submitComposerDraft,
  submitComposerSteer,
} from '@/viewmodels/composer-submit';
import {
  applyDictationTranscript,
  caretAfterRewrite,
  tailRangeAfterEdit,
  type ActiveDictationEdit,
  type ComposerSelection,
} from '@/viewmodels/composer-dictation';
import { isAtFoot } from '@/shared/web-ui/follow-the-foot';
import { touchLayout } from '@elmo/ui/client-platform';
import { drawTentative } from '../../../src/composer-tail';
import { DictationClaimsContext } from '../../../src/dictation-claims';

/** Live words wait this long after a key: they never write into what is being typed. The pause's words don't wait. */
const TYPING_MS = 1000;

export type ComposerAttachmentUpload = Readonly<{ path: string; name: string }>;
export type ComposerAttachmentUploader = (
  file: File,
  endpoint: string,
) => Promise<ComposerAttachmentUpload>;

async function uploadComposerAttachment(
  file: File,
  endpoint: string,
): Promise<ComposerAttachmentUpload> {
  const buf = await file.arrayBuffer();
  let binary = '';
  const bytes = new Uint8Array(buf);
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  const data = btoa(binary);
  const res = await fetch('/api/upload', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint, name: file.name || 'pasted.png', data }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || `Upload ${res.status}`);
  }
  const { path } = (await res.json()) as { path: string };
  return { path, name: file.name || path.split('/').pop() || 'image' };
}

export type ComposerControllerProps = {
  /**
   * What this dock composes to. Deliberately NOT an `AgentView`: the controller
   * needs an opaque scope id and an upload destination, nothing else, and
   * requiring an agent is the single fact that kept a room off this dock.
   */
  target: ComposerTarget;
  voiceAgent: AgentView | null;
  floorAgent: AgentView | null;
  sending: boolean;
  /**
   * Ticks when the engine ANSWERS a committed utterance — admitted or refused.
   * A push-to-talk hold settles on this rather than on a microphone detaching,
   * which is a transport outcome and never an admission. `0` means the surface
   * offers no voice commit at all.
   */
  voiceCommitSettledAt?: number;
  onSend: (content: string, attachments?: string[]) => boolean | Promise<boolean>;
  onSteer?: (content: string, attachments?: string[]) => boolean | Promise<boolean>;
  /**
   * An ENGINE-ISSUED turn exists in this conversation right now, so words typed
   * during it have somewhere real to be queued. Distinct from `sending`, which
   * also covers this door's own unanswered gesture — and a gesture authorizes
   * no control facet.
   */
  steerTarget: boolean;
  /**
   * The OUTPUT half. Absent only where nothing speaks aloud. A GROUP ROOM'S
   * POWERS ARE ADDITIVE — a room speaks through the shared floor arbiter's
   * FIFO, so it wires both of these exactly as a 1:1 does. (An earlier
   * version of this comment claimed a room "has no TTS queue"; that was an
   * unfinished door described as a design, and it kept the room mute at the
   * last hop while the whole queue sat built and unreached.)
   */
  onInterruptFloor?: () => void;
  voiceSupported: boolean;
  isListening: boolean;
  agentLiveState: AgentLiveState | null;
  onStartListening: () => void;
  onStopListening: () => void;
  micMuted: boolean;
  outputMuted: boolean;
  onToggleMicMuted: () => void;
  onToggleOutputMuted?: () => void;
  voiceMode: VoiceMode;
  onVoiceModeChange?: (mode: VoiceMode) => void;
  speechPipeline?: SpeechPipeline;
  onSpeechPipelineChange?: (pipeline: SpeechPipeline) => void;
  /**
   * Push-to-talk, all three halves together. Absent where the surface does not
   * offer the mode at all — stated once here rather than faked as three no-ops
   * that read, to the next person, as a wired capability.
   */
  onPushToTalkHoldStart?: () => boolean | Promise<boolean>;
  /** An intentional release: commit and dispatch. */
  onPushToTalkCommit?: () => boolean | Promise<boolean>;
  /** A cancellation: discard, never dispatch. */
  onPushToTalkAbort?: () => void;
  dictationPreview: string | null;
  dictationFinal: { id: number; text: string; utterance?: string } | null;
  voiceIdStatus: VoiceIdStatus | null;
  draft?: FireComposerDraft;
  onDraftChange?: Dispatch<SetStateAction<FireComposerDraft>>;
  submissionRealm?: WorkspaceRealm;
  submissionSession?: string;
  uploadAttachment?: ComposerAttachmentUploader;
};

function liveStateLabel(state: AgentLiveState | null): string {
  switch (state) {
    case 'speaking':
      return 'Speaking';
    case 'starting':
    case 'started':
      return 'Ready';
    case 'stopping':
    case 'stop':
      return 'Processing';
    case 'quiet':
      return 'Quiet';
    default:
      return '';
  }
}

function quotedContent(content: { value: string; attachments: readonly unknown[] }): string {
  const words = content.value.trim();
  return words
    ? `“${words.length > 120 ? `${words.slice(0, 119)}…` : words}”`
    : `${content.attachments.length} attachment${content.attachments.length === 1 ? '' : 's'}`;
}

/**
 * What the composer says about words held with their outcome unknown. They are
 * quoted so the person sees exactly which prompt is in doubt, and the sentence
 * says the one true thing: it may already have been sent, and this door is
 * checking before it offers those words again.
 */
export function heldGestureNotice(content: { value: string; attachments: readonly unknown[] }): string {
  return `${quotedContent(content)} may already have been sent — checking.`;
}

/**
 * Held words the canonical record never answered for (no answer in the bounded
 * wait, or an engine without the read). They are a draft again, carrying
 * their key; this says the one thing known — nothing confirmed them.
 */
export function unconfirmedGestureNotice(content: { value: string; attachments: readonly unknown[] }): string {
  return `Couldn’t confirm whether ${quotedContent(content)} was sent.`;
}

/**
 * Fire's composer interaction controller. The shared renderer consumes this
 * exact state machine: the canonical dock changes presentation, never attachment,
 * send, steering, dictation, keyboard, or push-to-talk behavior.
 */
export function useComposerController({
  target,
  voiceAgent,
  floorAgent,
  sending,
  voiceCommitSettledAt,
  onSend,
  onSteer,
  steerTarget,
  voiceSupported,
  isListening,
  agentLiveState,
  onStartListening,
  micMuted,
  onToggleMicMuted,
  voiceMode,
  onPushToTalkHoldStart,
  onPushToTalkCommit,
  onPushToTalkAbort,
  dictationPreview,
  dictationFinal,
  draft,
  onDraftChange,
  submissionRealm,
  submissionSession,
  uploadAttachment = uploadComposerAttachment,
}: ComposerControllerProps) {
  const voiceTargetLabel = voiceAgent ? agentDisplayLabel(voiceAgent) : null;
  const floorTargetLabel = floorAgent ? agentDisplayLabel(floorAgent) : null;
  const [localDraft, setLocalDraft] = useState<FireComposerDraft>({ value: '', attachments: [] });
  const value = draft?.value ?? localDraft.value;
  const attachments = draft?.attachments ?? localDraft.attachments;
  const pendingSubmission = draft?.pendingSubmission ?? localDraft.pendingSubmission;
  // Words that left with their outcome unknown (a page killed mid-send, a lost
  // answer): shown for what they are while the canonical record is asked.
  const awaitingOutcome = !!pendingSubmission
    && (draft?.pendingOutcome ?? localDraft.pendingOutcome) === 'unknown';
  const resend = draft?.resend ?? localDraft.resend;
  const outcomeNotice = awaitingOutcome
    ? heldGestureNotice(pendingSubmission!)
    : resend?.unconfirmed && !pendingSubmission && resend.content.value === value
      ? unconfirmedGestureNotice(resend.content)
      : null;
  const setValue: Dispatch<SetStateAction<string>> = (action) => {
    if (draft && onDraftChange) {
      onDraftChange((current) => ({
        ...current,
        value: typeof action === 'function' ? action(current.value) : action,
      }));
    } else {
      setLocalDraft((current) => ({
        ...current,
        value: typeof action === 'function' ? action(current.value) : action,
      }));
    }
  };
  const setAttachments: Dispatch<SetStateAction<{ path: string; name: string }[]>> = (action) => {
    if (draft && onDraftChange) {
      onDraftChange((current) => ({
        ...current,
        attachments:
          typeof action === 'function' ? action(current.attachments) : action,
      }));
    } else {
      setLocalDraft((current) => ({
        ...current,
        attachments: typeof action === 'function' ? action(current.attachments) : action,
      }));
    }
  };
  const updateDraft = (change: (current: FireComposerDraft) => FireComposerDraft) => {
    if (draft && onDraftChange) onDraftChange(change);
    else setLocalDraft(change);
  };
  const [uploading, setUploading] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const composerSelectionRef = useRef<ComposerSelection | null>(null);
  const activeDictationEditRef = useRef<ActiveDictationEdit | null>(null);
  const pendingDictationSelectionRef = useRef<(ComposerSelection & { focus: boolean }) | null>(null);
  // Each transcript is the whole of its utterance that no composer has let go of (dictation-claims.ts). The words the
  // active range holds, and whose they are:
  const dictationClaims = useContext(DictationClaimsContext);
  const dictationClaimsRef = useRef(dictationClaims);
  dictationClaimsRef.current = dictationClaims;
  // `tail`: its end that may still change (live words), '' once the pause settled it.
  const shownDictationRef = useRef({ utterance: '', text: '', tail: '' });
  // The user put the caret somewhere while the range was being written: it stays theirs.
  const caretIsTheirsRef = useRef(false);
  // The user changed the text around the tail: its range ends at the pause, and the next words go to the caret.
  const tailOnlyRef = useRef(false);
  const typedAtRef = useRef(0);
  // A preview that was there before this composer, or that its range was let go with, is not new speech.
  const settledPreviewRef = useRef(dictationPreview);
  const dictationPreviewRef = useRef(dictationPreview);
  dictationPreviewRef.current = dictationPreview;
  /** The words in the field are the draft's now: no later transcript of their utterance replaces or repeats them. */
  function letGoOfDictation() {
    if (!activeDictationEditRef.current) return;
    endDictationRange();
    settledPreviewRef.current = dictationPreviewRef.current;
    const { utterance, text, tail } = shownDictationRef.current;
    dictationClaimsRef.current?.take(utterance, text, tail);
  }
  function endDictationRange() {
    activeDictationEditRef.current = null;
    caretIsTheirsRef.current = false;
    tailOnlyRef.current = false;
    if (textareaRef.current) drawTentative(textareaRef.current, null);
  }
  /** Where the tail stands in the field, or null when all of the range is settled. */
  function tentativeRange(): ComposerSelection | null {
    const edit = activeDictationEditRef.current;
    const { tail } = shownDictationRef.current;
    if (!edit || !tail) return null;
    const end = edit.end - edit.suffix.length;
    return { start: end - tail.length, end };
  }
  const dictationScopeRef = useRef(`${target.id}\0${submissionSession ?? ''}`);
  const valueRef = useRef(value);
  valueRef.current = value;
  const steeringRef = useRef(false);
  const sendClaimsRef = useRef(createOwnerClaimRegistry());

  // Absent `attachmentEndpoint` means this target takes no attachments — a room
  // has nowhere to put a file yet. The affordance is then not rendered at all
  // rather than rendered and refusing (Doctrine 1), so reaching here without one
  // is a wiring fault and says so instead of failing quietly.
  const canAttach = typeof target.attachmentEndpoint === 'string';

  async function uploadFile(file: File) {
    const endpoint = target.attachmentEndpoint;
    if (!endpoint) {
      setAttachError(`${target.label} takes no attachments.`);
      return;
    }
    setAttachError(null);
    setUploading(true);
    try {
      const attachment = await uploadAttachment(file, endpoint);
      setAttachments((prev) => [...prev, attachment]);
    } catch (err) {
      setAttachError(`Attach failed: ${(err as Error).message}`);
    } finally {
      setUploading(false);
    }
  }

  function takeImageFiles(items: DataTransferItemList | FileList | null): File[] {
    if (!items) return [];
    const files: File[] = [];
    if (items instanceof FileList) {
      for (const f of Array.from(items)) {
        if (f.type.startsWith('image/')) files.push(f);
      }
      return files;
    }
    for (const item of Array.from(items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f && f.type.startsWith('image/')) files.push(f);
      }
    }
    return files;
  }

  function handlePaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const files = takeImageFiles(e.clipboardData?.items ?? null);
    if (files.length === 0) return;
    e.preventDefault();
    for (const f of files) void uploadFile(f);
  }

  function handleDrop(e: DragEvent) {
    const files = takeImageFiles(e.dataTransfer?.files ?? null);
    if (files.length === 0) return;
    e.preventDefault();
    for (const f of files) void uploadFile(f);
  }

  /** Pressing Send takes the cursor out of the field, and the button then goes off with it: back in the field, unless it
   *  is somewhere else in the window. A phone's keyboard stays as the user has it. */
  function keepCursor() {
    const textarea = textareaRef.current;
    const at = document.activeElement;
    if (!textarea || touchLayout() || (at && at !== document.body && !textarea.form?.contains(at))) return;
    textarea.focus({ preventScroll: true });
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const submissionKind = chooseComposerSubmission({
      uploading,
      sending,
      pendingSubmission: !!pendingSubmission,
      steering: steeringRef.current,
      // An attachment is content whether or not a turn is running. It was
      // ignored while sending because the carrier underneath could not hold
      // one, which read to a person as "this runtime will not take an image
      // mid-turn" — a sentence no runtime ever said.
      hasContent: !!value.trim() || attachments.length > 0,
      canSteer: !!onSteer,
      steerTarget,
    });
    if (!submissionKind) return;
    keepCursor();

    const content = value;
    const submitted = { value, attachments };
    // The send takes the words. The utterance may still be open: what is said
    // after them begins a new range in the emptied field.
    letGoOfDictation();
    pendingDictationSelectionRef.current = null;
    composerSelectionRef.current = null;
    if (submissionKind === 'steer') {
      steeringRef.current = true;
      const steerPaths = attachments.map((attachment) => attachment.path);
      try {
        // The WHOLE delivery reaches the runtime, not its text. Each runtime
        // renders an attachment in its own shape; this door carries the paths
        // its own uploads produced and decides nothing about what they become.
        await submitComposerSteer(submitted, updateDraft, () =>
          onSteer!(content, steerPaths.length > 0 ? steerPaths : undefined)
        );
      } finally {
        steeringRef.current = false;
      }
      return;
    }

    const paths = attachments.map((attachment) => attachment.path);
    const claim = submissionRealm && submissionSession
      ? sendClaimsRef.current.claim(submissionRealm, submissionSession)
      : null;
    if (submissionRealm && submissionSession && !claim) return;
    try {
      await submitComposerDraft(submitted, updateDraft, () =>
        onSend(content, paths.length > 0 ? paths : undefined)
      );
    } finally {
      if (claim) sendClaimsRef.current.release(claim);
    }
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (isComposerSubmitKey(e)) {
      e.preventDefault();
      void handleSubmit(e as unknown as FormEvent);
    }
  }

  const stateLabel = liveStateLabel(agentLiveState);
  const MODE_LABEL: Record<VoiceMode, string> = {
    conversation: 'Conversation',
    'push-to-talk': 'Push to talk',
    dictation: 'Dictation',
  };
  const [modeOpen, setModeOpen] = useState(false);
  const coughRef = useRef(false);
  const [pushToTalkHeld, setPushToTalkHeld] = useState(false);
  const [pushToTalkCaptureConfirmed, setPushToTalkCaptureConfirmed] = useState(false);
  // The Push-to-Talk pointer-hold lifecycle: one
  // primary source owns a hold, and only that source's matching commit
  // dispatches — every other exit aborts and discards. Keyboard (Space) is
  // just another hold source under a fixed sentinel id, so a pointer hold
  // and a keyboard hold can never race each other into two dispatches.
  const holdRef = useRef(createPushToTalkHold());
  const KEYBOARD_HOLD_ID = -1;
  const listening = isListening;

  // Push-to-Talk's visual states (never derived from micMuted/Conversation
  // listening). `sending` covers the committed-but-not-yet-acknowledged flush;
  // `aborted` is a brief flash after
  // a cancellation, cleared on the next hold or a short timeout.
  const [pushToTalkSending, setPushToTalkSending] = useState(false);
  const pushToTalkSendingRef = useRef(false);
  const [pushToTalkAborted, setPushToTalkAborted] = useState(false);
  const pushToTalkAbortedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  function pushToTalkSourceLabel(sourceId: number | undefined): 'pointer' | 'keyboard' {
    if (sourceId === KEYBOARD_HOLD_ID) return 'keyboard';
    return 'pointer';
  }

  /** Fire: Push to Talk is the mode, or a finished dictation is about to give it back: a hold may begin. */
  const mayHold = () => voiceMode === 'push-to-talk'
    || (voiceMode === 'dictation' && dictationClaimsRef.current?.yieldsToHold() === true);

  function pushToTalkHoldStart(sourceId: number) {
    if (
      !mayHold()
      || !canBeginPushToTalkHold({ sending: pushToTalkSendingRef.current })
    ) return;
    const { state } = beginHold(holdRef.current, sourceId);
    if (state === holdRef.current) return; // already held by another source
    holdRef.current = state;
    setPushToTalkHeld(true);
    setPushToTalkCaptureConfirmed(false);
    setPushToTalkAborted(false);
    if (pushToTalkAbortedTimerRef.current) clearTimeout(pushToTalkAbortedTimerRef.current);
    recordPushToTalkEvent('start', { source: pushToTalkSourceLabel(sourceId), sourceId });
    const applyConfirmation = (confirmed: boolean) => {
      if (holdRef.current.pointerId !== sourceId) return;
      if (!confirmed) {
        abortPushToTalkPointer(sourceId);
        return;
      }
      holdRef.current = confirmCapture(holdRef.current, sourceId);
      setPushToTalkCaptureConfirmed(holdRef.current.captureConfirmed);
    };
    const confirmation = onPushToTalkHoldStart?.() ?? false;
    if (typeof confirmation === 'boolean') applyConfirmation(confirmation);
    else void confirmation.then(applyConfirmation, () => applyConfirmation(false));
  }

  /** An intentional release: commit and dispatch. */
  function commitPushToTalkPointer(sourceId?: number) {
    const { state, outcome } = commitHold(holdRef.current, sourceId);
    holdRef.current = state;
    if (outcome === null) return;
    setPushToTalkHeld(false);
    setPushToTalkCaptureConfirmed(false);
    if (outcome === 'commit') {
      pushToTalkSendingRef.current = true;
      setPushToTalkSending(true);
      recordPushToTalkEvent('commit', { source: pushToTalkSourceLabel(sourceId), sourceId });
      /**
       * A commit's transport answer is NOT its settlement.
       *
       * `onPushToTalkCommit` resolves `detachMic()` — did the microphone let go.
       * A `false` there is decisive and local: nothing was captured, so nothing
       * can be admitted, and the hold aborts. A `true` says only that audio
       * left; it says nothing about whether the engine took the turn. Settling
       * on it made "sending" last about one render tick, so the state existed
       * and was never legible — the doc comment on
       * `derivePushToTalkPresentation` described a fence the code did not have.
       *
       * A `true` therefore settles NOTHING here. The hold stays `sending` until
       * `voiceCommitSettledAt` ticks — the engine answering, admitted or
       * refused — which is the same authority every other facet resolves
       * against (see the effect below).
       */
      const abortSend = () => {
        pushToTalkSendingRef.current = false;
        setPushToTalkSending(false);
        setPushToTalkAborted(true);
        if (pushToTalkAbortedTimerRef.current) clearTimeout(pushToTalkAbortedTimerRef.current);
        pushToTalkAbortedTimerRef.current = setTimeout(() => setPushToTalkAborted(false), 400);
      };
      const settleTransport = (audioLeft: boolean) => {
        if (!audioLeft) {
          abortSend();
          return;
        }
        // A surface that cannot observe its own admissions has nothing better
        // to settle on, so it keeps the pre-WO3-B behaviour rather than waiting
        // on a tick that will never arrive. Declared, not silent: the plane's
        // `voiceCommitSettledAt` override names which surfaces these are.
        if (!observesAdmission) {
          pushToTalkSendingRef.current = false;
          setPushToTalkSending(false);
        }
      };
      const receipt = onPushToTalkCommit?.() ?? false;
      if (typeof receipt === 'boolean') settleTransport(receipt);
      else void receipt.then(settleTransport, () => settleTransport(false));
    } else {
      pushToTalkSendingRef.current = false;
      setPushToTalkSending(false);
      setPushToTalkAborted(true);
      if (pushToTalkAbortedTimerRef.current) clearTimeout(pushToTalkAbortedTimerRef.current);
      pushToTalkAbortedTimerRef.current = setTimeout(() => setPushToTalkAborted(false), 400);
      recordPushToTalkEvent('abort', { source: pushToTalkSourceLabel(sourceId), sourceId });
      onPushToTalkAbort?.();
    }
  }

  /** A cancellation: discard, never dispatch. */
  function abortPushToTalkPointer(sourceId?: number) {
    const { state, outcome } = abortHold(holdRef.current, sourceId);
    holdRef.current = state;
    if (outcome !== 'abort') return;
    setPushToTalkHeld(false);
    setPushToTalkCaptureConfirmed(false);
    pushToTalkSendingRef.current = false;
    setPushToTalkSending(false);
    setPushToTalkAborted(true);
    if (pushToTalkAbortedTimerRef.current) clearTimeout(pushToTalkAbortedTimerRef.current);
    pushToTalkAbortedTimerRef.current = setTimeout(() => setPushToTalkAborted(false), 400);
    recordPushToTalkEvent('abort', { source: pushToTalkSourceLabel(sourceId), sourceId });
    onPushToTalkAbort?.();
  }


  useEffect(() => {
    return () => {
      if (pushToTalkAbortedTimerRef.current) clearTimeout(pushToTalkAbortedTimerRef.current);
    };
  }, []);

  // This composer leaves with its pane (or its dock mounts again) in the middle of a hold: the hold goes on until the
  // release it was waiting for, anywhere in the window, and every other exit still cancels it.
  const holdExitsRef = useRef({ commit: commitPushToTalkPointer, abort: abortPushToTalkPointer });
  holdExitsRef.current = { commit: commitPushToTalkPointer, abort: abortPushToTalkPointer };
  useEffect(() => () => {
    const source = holdRef.current.pointerId;
    if (source === null) return;
    const { commit, abort } = holdExitsRef.current;
    const ended = new AbortController();
    const on = (host: EventTarget, name: string, ends: (event: Event) => boolean, exit: (sourceId: number) => void) =>
      host.addEventListener(name, (event) => {
        if (!ends(event)) return;
        ended.abort();
        exit(source);
      }, { signal: ended.signal });
    const released = (event: Event) => source !== KEYBOARD_HOLD_ID && (event as PointerEvent).pointerId === source;
    on(window, 'keyup', (event) => source === KEYBOARD_HOLD_ID && (event as globalThis.KeyboardEvent).code === 'Space', commit);
    on(window, 'pointerup', released, commit);
    on(window, 'pointercancel', released, abort);
    on(window, 'blur', () => true, abort);
    on(window, 'pagehide', () => true, abort);
    on(document, 'visibilitychange', () => document.visibilityState === 'hidden', abort);
  }, []);

  /**
   * The engine answered a committed utterance — admitted or refused — so a hold
   * waiting on it is settled.
   *
   * This is a READ of the one authority's rendered projection, never a second
   * one: it holds no address, authorizes no facet, and cannot create or end a
   * turn. Skipped on the first render so a signal that ticked before this
   * control existed cannot settle a hold that has not happened yet.
   */
  const observesAdmission = voiceCommitSettledAt !== undefined;
  const settledSeenRef = useRef<number | null>(null);
  useEffect(() => {
    if (voiceCommitSettledAt === undefined) return;
    if (settledSeenRef.current === null) {
      settledSeenRef.current = voiceCommitSettledAt;
      return;
    }
    if (voiceCommitSettledAt === settledSeenRef.current) return;
    settledSeenRef.current = voiceCommitSettledAt;
    if (!pushToTalkSendingRef.current) return;
    pushToTalkSendingRef.current = false;
    setPushToTalkSending(false);
  }, [voiceCommitSettledAt]);

  function beginPushToTalkPointer(pointerId: number) {
    pushToTalkHoldStart(pointerId);
  }

  function handleOrbClick() {
    if (!voiceSupported) return;
    if (mayHold()) return;
    if (!listening) {
      void onStartListening();
      return;
    }
    onToggleMicMuted();
  }

  function handleValueChange(e: ChangeEvent<HTMLTextAreaElement>) {
    const nextValue = e.currentTarget.value;
    const tail = tentativeRange();
    const around = tail && tailRangeAfterEdit(valueRef.current, nextValue, e.currentTarget.selectionEnd, tail);
    valueRef.current = nextValue;
    typedAtRef.current = Date.now();
    if (around) {
      // Live words: the tail was not touched, so the pause still settles it, in its place. The words before it are the
      // user's now, as after any edit.
      const shown = shownDictationRef.current;
      const settled = shown.text.slice(0, -shown.tail.length);
      activeDictationEditRef.current = around;
      shownDictationRef.current = { ...shown, text: shown.tail };
      caretIsTheirsRef.current = true;
      tailOnlyRef.current = true;
      if (settled.trim()) dictationClaimsRef.current?.take(shown.utterance, settled, '');
    } else {
      letGoOfDictation();
    }
    composerSelectionRef.current = {
      start: e.currentTarget.selectionStart,
      end: e.currentTarget.selectionEnd,
    };
    pendingDictationSelectionRef.current = null;
    setValue(nextValue);
    if (around) drawTentative(e.currentTarget, around);
  }

  function handleComposerSelection(e: SyntheticEvent<HTMLTextAreaElement>) {
    if (activeDictationEditRef.current) return;
    composerSelectionRef.current = {
      start: e.currentTarget.selectionStart,
      end: e.currentTarget.selectionEnd,
    };
  }

  // This composer leaves its chat (its pane is left, or its dock is mounted again): the rest of the sentence is added to
  // that chat's draft. In the commit itself, before the next words can arrive.
  useLayoutEffect(() => () => {
    const held = activeDictationEditRef.current ? shownDictationRef.current : null;
    endDictationRange();
    const claims = dictationClaimsRef.current;
    claims?.take(held?.utterance ?? claims.utterance, held?.text ?? '', held?.tail ?? '', true);
  }, [target.id, submissionSession]);

  const followsDictationRef = useRef(false);
  const lastDictationIdRef = useRef(dictationFinal?.id ?? 0);
  useEffect(() => {
    const dictationScope = `${target.id}\0${submissionSession ?? ''}`;
    if (dictationScope !== dictationScopeRef.current) {
      dictationScopeRef.current = dictationScope;
      endDictationRange();
      composerSelectionRef.current = null;
      pendingDictationSelectionRef.current = null;
      settledPreviewRef.current = dictationPreview;
      lastDictationIdRef.current = dictationFinal?.id ?? lastDictationIdRef.current;
      return;
    }
    const unseenFinal = dictationFinal && dictationFinal.id !== lastDictationIdRef.current
      ? dictationFinal
      : null;
    // What the final still brings, now: a key pressed between its coming and here has let go of the words shown.
    const finalWords = unseenFinal && (dictationClaims?.untaken(unseenFinal.utterance ?? '') ?? unseenFinal.text);
    if (!listening || voiceMode !== 'dictation') {
      // The voice went off in the redraw that brought the final of the sentence shown here: its words first. An edit
      // stands, as while listening: only what was said after it is added.
      if (!listening && unseenFinal && (unseenFinal.utterance ?? '') === shownDictationRef.current.utterance) {
        writeDictation(unseenFinal.utterance ?? '', finalWords!, '', unseenFinal.id);
      }
      letGoOfDictation();
      return;
    }
    if (dictationPreview !== settledPreviewRef.current) settledPreviewRef.current = null;

    const transcript = finalWords ?? (settledPreviewRef.current ? null : dictationPreview);
    if (transcript === null) return;
    const utterance = unseenFinal?.utterance ?? dictationClaims?.utterance ?? '';
    const tail = unseenFinal ? '' : dictationClaims?.tentative ?? '';
    if (tail && Date.now() - typedAtRef.current < TYPING_MS) return;
    writeDictation(utterance, transcript, tail, unseenFinal?.id);
  }, [target.id, dictationFinal, dictationPreview, dictationClaims?.tentative, listening, submissionSession, voiceMode]);

  /** `transcript` into its range, or into a new one at the caret. No words: the ones shown were none after all. */
  function writeDictation(utterance: string, transcript: string, tail: string, finalId?: number) {
    // The last sentence never got its final: its words stay, and this one begins after them.
    if (utterance !== shownDictationRef.current.utterance) letGoOfDictation();
    const edit = activeDictationEditRef.current;
    if (!transcript && !edit) {
      if (finalId !== undefined) lastDictationIdRef.current = finalId;
      return;
    }
    shownDictationRef.current = { utterance, text: transcript, tail };

    const currentValue = valueRef.current;
    const textarea = textareaRef.current;
    const inField = textarea ? { start: textarea.selectionStart, end: textarea.selectionEnd } : null;
    const selection = composerSelectionRef.current
      ?? inField ?? { start: currentValue.length, end: currentValue.length };
    const focused = !!textarea && document.activeElement === textarea;
    if (edit && focused && (inField!.start !== selection.start || inField!.end !== selection.end)) caretIsTheirsRef.current = true;
    const next = applyDictationTranscript(currentValue, selection, edit, transcript, finalId !== undefined);
    const caret = edit && caretIsTheirsRef.current
      ? caretAfterRewrite(focused ? inField! : selection, edit, next.selection.end)
      : next.selection;
    valueRef.current = next.value;
    activeDictationEditRef.current = next.activeEdit;
    composerSelectionRef.current = caret;
    // Live words never take the focus back from where the user put it; the first and the settled ones do, as before.
    pendingDictationSelectionRef.current = { ...caret, focus: !(edit && tail) };
    // Words at the end of a full box stay in sight as they grow, unless the user scrolled away from them.
    followsDictationRef.current = !!textarea && next.selection.end === next.value.length
      && (!edit || isAtFoot(textarea));
    setValue(next.value);
    if (finalId !== undefined) {
      lastDictationIdRef.current = finalId;
      endDictationRange();
      dictationClaimsRef.current?.take(utterance, transcript, '');
    } else if (!tail && tailOnlyRef.current) {
      letGoOfDictation();
    }
    if (next.value === currentValue) placeDictation(); // the same words, settled or not: no redraw will do it
  }

  /** The written range's light end and caret, once the field holds its words. */
  function placeDictation() {
    const selection = pendingDictationSelectionRef.current;
    const textarea = textareaRef.current;
    if (!textarea) return;
    drawTentative(textarea, tentativeRange());
    if (selection) {
      pendingDictationSelectionRef.current = null;
      if (selection.focus) textarea.focus({ preventScroll: true });
      // Asked for the focus, the caret is set even where the field can't take it (the iPhone's own box is over it).
      if (selection.focus || document.activeElement === textarea) textarea.setSelectionRange(selection.start, selection.end);
    }
    if (followsDictationRef.current) textarea.scrollTop = textarea.scrollHeight;
    followsDictationRef.current = false;
  }
  useLayoutEffect(placeDictation, [value]);

  useEffect(() => {
    if (!listening) return;
    const typing = () => {
      const el = document.activeElement;
      return (
        el instanceof HTMLElement &&
        (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable)
      );
    };
    const down = (e: globalThis.KeyboardEvent) => {
      // A held Space repeats, and the dictation's last words may have put the caret in the message box meanwhile.
      if (e.code === 'Space' && e.repeat && holdRef.current.pointerId === KEYBOARD_HOLD_ID) e.preventDefault();
      if (voiceMode === 'dictation' && !mayHold()) return;
      const modalOpen = document.querySelector('[aria-modal="true"]') !== null;
      if (e.code !== 'Space' || e.repeat || typing() || modalOpen) return;
      e.preventDefault();
      if (mayHold()) {
        pushToTalkHoldStart(KEYBOARD_HOLD_ID);
      } else if (!micMuted) {
        onToggleMicMuted();
        coughRef.current = true;
      }
    };
    const up = (e: globalThis.KeyboardEvent) => {
      if (e.code !== 'Space') return;
      if (voiceMode !== 'conversation') {
        commitPushToTalkPointer(KEYBOARD_HOLD_ID);
      } else if (coughRef.current) {
        onToggleMicMuted();
        coughRef.current = false;
      }
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listening, voiceMode, micMuted, onToggleMicMuted, pushToTalkSending]);

  useEffect(() => {
    if (voiceMode !== 'push-to-talk' || !listening) abortPushToTalkPointer();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceMode, listening]);

  useEffect(() => {
    const abortHeldHold = () => abortPushToTalkPointer();
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') abortHeldHold();
    };
    window.addEventListener('blur', abortHeldHold);
    window.addEventListener('pagehide', abortHeldHold);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('blur', abortHeldHold);
      window.removeEventListener('pagehide', abortHeldHold);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onPushToTalkAbort]);

  // Fire: a hold that waits for a finished dictation looks like any hold whose line is opening.
  const ringMode: VoiceMode = pushToTalkHeld && mayHold() ? 'push-to-talk' : voiceMode;
  const pushToTalkPresentation = derivePushToTalkPresentation({
    voiceSupported,
    voiceMode: ringMode,
    listening,
    held: pushToTalkHeld,
    captureConfirmed: pushToTalkCaptureConfirmed,
    sending: pushToTalkSending,
    justAborted: pushToTalkAborted,
  });

  return {
    voiceTargetLabel,
    floorTargetLabel,
    value,
    setValue,
    textareaRef,
    handleValueChange,
    handleComposerSelection,
    canAttach,
    attachments,
    setAttachments,
    uploading,
    attachError,
    awaitingOutcome,
    outcomeNotice,
    fileInputRef,
    uploadFile,
    takeImageFiles,
    handlePaste,
    handleDrop,
    handleSubmit,
    handleKeyDown,
    stateLabel,
    MODE_LABEL,
    modeOpen,
    setModeOpen,
    pushToTalkHeld,
    pushToTalkPresentation,
    ringMode,
    mayHold,
    listening,
    beginPushToTalkPointer,
    commitPushToTalkPointer,
    abortPushToTalkPointer,
    handleOrbClick,
  };
}
