// Lifted from: Saint Elmo Systems
// Mode: verbatim-partial
// Modifications: A press outside closes it, as every window.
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
      title="Voice ID setup"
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
        <p className="se-voice-enrollment-kicker">Preparing your microphone</p>
        <h2>One quiet moment.</h2>
        <p>Fire is opening a private voice session for setup. Nothing you say here becomes a conversation.</p>
        <div className="se-voice-enrollment-pulse" aria-hidden="true" />
      </>
    );
  }

  if (state.phase === 'saving' || state.phase === 'clearing') {
    return (
      <>
        <p className="se-voice-enrollment-kicker">Please stay here</p>
        <h2>{state.phase === 'clearing' ? 'Removing Voice ID…' : 'Learning your voice…'}</h2>
        <p>This usually takes only a moment. The microphone will be released as soon as Fire confirms the result.</p>
        <div className="se-voice-enrollment-pulse" aria-hidden="true" />
      </>
    );
  }

  if (state.phase === 'success') {
    return (
      <>
        <p className="se-voice-enrollment-kicker">Setup complete</p>
        <h2>{state.outcome === 'cleared' ? 'Voice ID removed.' : 'Fire knows your voice.'}</h2>
        <p>
          {state.outcome === 'cleared'
            ? 'You can create a new Voice ID whenever you are ready.'
            : 'Your voice enrollment is saved. The connected voice session will report whether personalized filtering is active.'}
        </p>
        <button type="button" className="settings-popup-action settings-popup-action--primary" onClick={onClose}>
          Done
        </button>
      </>
    );
  }

  if (state.phase === 'unsupported') {
    return (
      <>
        <p className="se-voice-enrollment-kicker">Voice ID unavailable</p>
        <h2>This voice host cannot learn a Voice ID.</h2>
        <p>The optional Voice ID encoder is not available on the connected voice service.</p>
        <button type="button" className="settings-popup-action settings-popup-action--quiet" onClick={onClose}>
          Close
        </button>
      </>
    );
  }

  if (state.phase === 'error') {
    return (
      <>
        <p className="se-voice-enrollment-kicker">Setup interrupted</p>
        <h2>Fire could not finish Voice ID.</h2>
        <p className="settings-popup-state settings-popup-state--error">{state.error}</p>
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
      <p className="se-voice-enrollment-kicker">Voice ID</p>
      <h2>
        {recording
          ? `Speak for ${state.secondsRemaining} seconds.`
          : enrolled
            ? 'Your voice enrollment is saved.'
            : 'Speak for 15 seconds.'}
      </h2>
      <p>
        {enrolled && !recording
          ? 'Record again to replace it, or remove it completely.'
          : 'Say anything you like in your ordinary voice. If you would rather not improvise, use the passage below. Fire keeps a voice signature, not the recording.'}
      </p>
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
            Delete Voice ID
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
          {recording ? 'Speaking…' : enrolled ? 'Record again' : 'Start speaking'}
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
      <p>Optional passage</p>
      <blockquote>{passage}</blockquote>
      <button type="button" disabled={disabled} onClick={onNext}>
        Another passage
      </button>
    </div>
  );
}
