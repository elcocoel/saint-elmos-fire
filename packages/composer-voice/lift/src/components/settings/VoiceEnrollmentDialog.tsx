// Lifted from: Saint Elmo Systems
// Mode: verbatim-partial
// Modifications: A press outside closes it, as every window. After the recording one more sentence
//   is said, and a voice its own gate refuses is recorded again or left. The words are two or three; what the
//   dialog's style never showed is gone.
'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  createAudioSession,
  deriveWsUrl,
  type VoiceIdStatus,
} from '@/lib/voice/audio-session';
import {
  createVoiceEnrollmentController,
  type VoiceEnrollmentState,
} from '@/lib/voice/voice-enrollment-controller';
import { useBabelToken } from '@/lib/auth/babel-token';
import { FloatingSurface } from '@/shared/web-ui';

const ENROLLMENT_SIZE = {
  width: 520, // token-exempt -- fixed ritual geometry
  height: 600, // token-exempt -- room for the passage and actions without scrolling
};

const VOICE_ID_PASSAGES = [
  'On quiet mornings, the city seems to breathe before anyone speaks. Windows gather the first light, doors begin to open, and every ordinary street holds the feeling that something unexpected might happen.',
  'The sea keeps no calendar. It arrives in silver lines, folds itself against the shore, and begins again. Somewhere beyond the horizon, a small boat is carrying a story home.',
  'There is a particular kind of courage in making something before you know its final shape. You follow the spark, listen for what answers, and let the work teach you what it wants to become.',
  'At night, every lit window becomes a tiny stage. Someone is cooking, someone is laughing, someone is beginning again, and for a moment the whole city feels like a constellation.',
] as const;

/** Said after the recording: about four seconds, enough for the gate to know the voice. */
const VOICE_ID_SENTENCE = 'Somewhere beyond the horizon, a small boat is carrying a story home.';

function newEnrollmentId(): string {
  const suffix = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2);
  return `new:voice-id-setup:${suffix}`;
}

export function VoiceEnrollmentDialog({
  endpoint,
  onDismiss,
  onStatusChange,
}: {
  endpoint: string;
  onDismiss: () => void;
  onStatusChange?: (status: VoiceIdStatus) => void;
}) {
  const getBabelToken = useBabelToken();
  const controller = useMemo(
    () =>
      createVoiceEnrollmentController({
        createSession(callbacks) {
          const conversationId = newEnrollmentId();
          const wsUrl = deriveWsUrl(endpoint, conversationId);
          if (!wsUrl) throw new Error('The Voice ID session endpoint is unavailable.');
          const enrollmentMicKey = `voice-id-setup:${conversationId}`;
          const session = createAudioSession(
            wsUrl,
            enrollmentMicKey,
            () => `voice-id-setup::${conversationId}`,
            {
              onVoiceId: callbacks.onVoiceId,
              onError: callbacks.onError,
              onClose: callbacks.onClose,
              isFocused: () => false,
            },
            { getToken: getBabelToken },
          );
          return {
            ...session,
            start: () => session.start({ voiceMode: 'conversation' }),
          };
        },
      }),
    [endpoint, getBabelToken],
  );
  const [state, setState] = useState<VoiceEnrollmentState>(controller.getState);

  useEffect(() => controller.subscribe(setState), [controller]);
  useEffect(() => {
    void controller.open();
    return () => controller.close();
  }, [controller]);
  useEffect(() => {
    if (state.status) onStatusChange?.(state.status);
  }, [onStatusChange, state.status]);

  const finishing = state.phase === 'saving' || state.phase === 'clearing';
  const close = () => {
    if (finishing) return;
    controller.close();
    onDismiss();
  };

  return (
    <FloatingSurface
      surfaceId="voice-id-enrollment"
      title="Voice ID"
      initialSize={ENROLLMENT_SIZE}
      constraints={{ minWidth: 420, minHeight: 360, maxWidth: 640, maxHeight: 620 }}
      onDismiss={close}
      dismissible={!finishing}
      mode="blocking"
      className="settings-popup-surface se-voice-enrollment-surface"
      bodyClassName="se-voice-enrollment-dialog"
    >
      <div className="se-voice-enrollment-ritual" aria-live="polite">
        <EnrollmentContent
          state={state}
          onBegin={controller.beginEnrollment}
          onClear={controller.clearVoiceId}
          onRetry={() => void controller.open()}
          onClose={close}
        />
      </div>
    </FloatingSurface>
  );
}

function EnrollmentContent({
  state,
  onBegin,
  onClear,
  onRetry,
  onClose,
}: {
  state: VoiceEnrollmentState;
  onBegin: () => void;
  onClear: () => void;
  onRetry: () => void;
  onClose: () => void;
}) {
  const [passageIndex, setPassageIndex] = useState(0);
  const passage = VOICE_ID_PASSAGES[passageIndex];
  const recording = state.phase === 'recording';

  if (state.phase === 'connecting' || state.phase === 'idle') {
    return (
      <>
        <h2>One moment</h2>
        <div className="se-voice-enrollment-pulse" aria-hidden="true" />
      </>
    );
  }

  if (state.phase === 'saving' || state.phase === 'clearing') {
    return (
      <>
        <h2>{state.phase === 'clearing' ? 'Deleting…' : 'Learning your voice…'}</h2>
        <div className="se-voice-enrollment-pulse" aria-hidden="true" />
      </>
    );
  }

  if (state.phase === 'proving') {
    return (
      <>
        <h2>Once more</h2>
        <div className="se-voice-enrollment-passage">
          <blockquote>{VOICE_ID_SENTENCE}</blockquote>
        </div>
        <div className="se-voice-enrollment-actions">
          <button type="button" className="settings-popup-action settings-popup-action--quiet" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="settings-popup-action settings-popup-action--primary" disabled>
            Speaking…
          </button>
        </div>
      </>
    );
  }

  if (state.phase === 'unrecognised') {
    return (
      <>
        <h2>Unknown voice</h2>
        <div className="se-voice-enrollment-actions">
          <button type="button" className="settings-popup-action settings-popup-action--quiet" onClick={onClose}>
            Not now
          </button>
          <button type="button" className="settings-popup-action settings-popup-action--primary" onClick={onBegin}>
            Record again
          </button>
        </div>
      </>
    );
  }

  if (state.phase === 'success') {
    return (
      <>
        <h2>{state.outcome === 'cleared' ? 'Voice deleted' : 'Fire knows your voice.'}</h2>
        <button type="button" className="settings-popup-action settings-popup-action--primary" onClick={onClose}>
          Done
        </button>
      </>
    );
  }

  if (state.phase === 'unsupported') {
    return (
      <>
        <h2>Not available here</h2>
        <button type="button" className="settings-popup-action settings-popup-action--quiet" onClick={onClose}>
          Close
        </button>
      </>
    );
  }

  if (state.phase === 'error') {
    return (
      <>
        <p className="settings-popup-state settings-popup-state--error">
          <span className="sr-only">Not recorded: </span>{state.error}
        </p>
        <div className="se-voice-enrollment-actions">
          <button type="button" className="settings-popup-action settings-popup-action--quiet" onClick={onClose}>
            Close
          </button>
          <button type="button" className="settings-popup-action settings-popup-action--primary" onClick={onRetry}>
            Try again
          </button>
        </div>
      </>
    );
  }

  const enrolled = state.status?.enrolled === true;
  return (
    <>
      <h2>
        {recording ? (
          <>
            Keep talking<span aria-hidden="true"> · {state.secondsRemaining}</span>
            <span className="sr-only">, {state.secondsRemaining} seconds left</span>
          </>
        ) : enrolled ? 'Voice saved' : 'Say anything'}
      </h2>
      {recording || !enrolled ? (
        <VoiceEnrollmentPassage
          passage={passage}
          onNext={() => setPassageIndex((current) => (current + 1) % VOICE_ID_PASSAGES.length)}
          disabled={recording}
        />
      ) : null}
      <div className="se-voice-enrollment-actions">
        {enrolled && !recording ? (
          <button type="button" className="settings-popup-action settings-popup-action--quiet" onClick={onClear}>
            Delete
          </button>
        ) : (
          <button type="button" className="settings-popup-action settings-popup-action--quiet" onClick={onClose}>
            {recording ? 'Cancel' : 'Not now'}
          </button>
        )}
        <button
          type="button"
          className="settings-popup-action settings-popup-action--primary"
          disabled={recording}
          onClick={onBegin}
        >
          {recording ? 'Speaking…' : enrolled ? 'Record again' : 'Start'}
        </button>
      </div>
    </>
  );
}

function VoiceEnrollmentPassage({
  passage,
  onNext,
  disabled = false,
}: {
  passage: string;
  onNext: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="se-voice-enrollment-passage">
      <p>Or read this</p>
      <blockquote>{passage}</blockquote>
      <button type="button" aria-label="Another passage" disabled={disabled} onClick={onNext}>
        Another
      </button>
    </div>
  );
}
