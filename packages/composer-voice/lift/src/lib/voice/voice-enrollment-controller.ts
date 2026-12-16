// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import type { VoiceIdStatus } from './audio-session';

export type VoiceEnrollmentPhase =
  | 'idle'
  | 'connecting'
  | 'ready'
  | 'recording'
  | 'saving'
  | 'clearing'
  | 'success'
  | 'unsupported'
  | 'error';

export type VoiceEnrollmentState = {
  phase: VoiceEnrollmentPhase;
  status: VoiceIdStatus | null;
  secondsRemaining: number | null;
  outcome: 'enrolled' | 'cleared' | null;
  error: string | null;
};

export type VoiceEnrollmentSession = {
  start: () => Promise<void>;
  stop: () => void;
  attachMic: () => void;
  detachMic: () => void;
  enrollStart: () => void;
  enrollFinish: () => void;
  enrollCancel: () => void;
  enrollClear: () => void;
};

export type VoiceEnrollmentSessionCallbacks = {
  onVoiceId: (status: VoiceIdStatus) => void;
  onError: (message: string) => void;
  onClose: () => void;
};

export type VoiceEnrollmentController = {
  getState: () => VoiceEnrollmentState;
  subscribe: (listener: (state: VoiceEnrollmentState) => void) => () => void;
  open: () => Promise<void>;
  beginEnrollment: () => void;
  clearVoiceId: () => void;
  close: () => void;
};

type VoiceEnrollmentClock = {
  setInterval: (callback: () => void) => number;
  clearInterval: (handle: number) => void;
};

type VoiceEnrollmentDependencies = {
  createSession: (callbacks: VoiceEnrollmentSessionCallbacks) => VoiceEnrollmentSession;
  seconds?: number;
  clock?: VoiceEnrollmentClock;
};

const IDLE_STATE: VoiceEnrollmentState = {
  phase: 'idle',
  status: null,
  secondsRemaining: null,
  outcome: null,
  error: null,
};

function messageFrom(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return 'Voice ID setup could not start.';
}

/**
 * Owns one short-lived Voice ID socket from open through cleanup. The React
 * dialog only projects this state; microphone and timer teardown remain true
 * even when the surface disappears during an error or route change.
 */
export function createVoiceEnrollmentController(
  dependencies: VoiceEnrollmentDependencies,
): VoiceEnrollmentController {
  const seconds = dependencies.seconds ?? 15;
  const clock = dependencies.clock ?? {
    setInterval: (callback) => window.setInterval(callback, 1000),
    clearInterval: (handle) => window.clearInterval(handle),
  };
  const listeners = new Set<(state: VoiceEnrollmentState) => void>();
  let state = IDLE_STATE;
  let session: VoiceEnrollmentSession | null = null;
  let timer: number | null = null;
  let generation = 0;

  function publish(next: VoiceEnrollmentState): void {
    state = next;
    for (const listener of listeners) listener(state);
  }

  function stopTimer(): void {
    if (timer === null) return;
    clock.clearInterval(timer);
    timer = null;
  }

  function complete(status: VoiceIdStatus, outcome: 'enrolled' | 'cleared'): void {
    const owned = session;
    generation += 1;
    session = null;
    stopTimer();
    owned?.stop();
    publish({
      phase: 'success',
      status,
      secondsRemaining: null,
      outcome,
      error: null,
    });
  }

  function handleStatus(status: VoiceIdStatus, owner: number): void {
    if (owner !== generation || !session) return;
    if (status.error) {
      stopTimer();
      publish({
        phase: 'error',
        status,
        secondsRemaining: null,
        outcome: null,
        error: status.error,
      });
      return;
    }
    if (!status.encoder) {
      stopTimer();
      publish({
        phase: 'unsupported',
        status,
        secondsRemaining: null,
        outcome: null,
        error: null,
      });
      return;
    }
    if (state.phase === 'recording' && status.enrolling) {
      publish({ ...state, status });
      return;
    }
    if (state.phase === 'saving' && status.enrolled) {
      complete(status, 'enrolled');
      return;
    }
    if (state.phase === 'clearing' && !status.enrolled) {
      complete(status, 'cleared');
      return;
    }
    publish({
      phase: 'ready',
      status,
      secondsRemaining: null,
      outcome: null,
      error: null,
    });
  }

  function close(): void {
    const owned = session;
    const wasRecording = state.phase === 'recording';
    generation += 1;
    session = null;
    stopTimer();
    if (owned) {
      if (wasRecording) owned.enrollCancel();
      owned.stop();
    }
    publish(IDLE_STATE);
  }

  async function open(): Promise<void> {
    close();
    const owner = generation;
    publish({
      phase: 'connecting',
      status: null,
      secondsRemaining: null,
      outcome: null,
      error: null,
    });
    let nextSession: VoiceEnrollmentSession | null = null;
    try {
      nextSession = dependencies.createSession({
        onVoiceId: (status) => handleStatus(status, owner),
        onError: (message) => {
          if (owner !== generation) return;
          stopTimer();
          publish({ ...state, phase: 'error', secondsRemaining: null, outcome: null, error: message });
        },
        onClose: () => {
          if (owner !== generation) return;
          stopTimer();
          session = null;
          publish({
            ...state,
            phase: 'error',
            secondsRemaining: null,
            outcome: null,
            error: state.error ?? 'The Voice ID session ended before setup finished.',
          });
        },
      });
      session = nextSession;
      await nextSession.start();
      if (owner !== generation || session !== nextSession) {
        nextSession.stop();
        return;
      }
    } catch (error) {
      if (owner !== generation) return;
      generation += 1;
      session = null;
      stopTimer();
      nextSession?.stop();
      publish({
        phase: 'error',
        status: null,
        secondsRemaining: null,
        outcome: null,
        error: messageFrom(error),
      });
    }
  }

  function beginEnrollment(): void {
    if (!session || state.phase !== 'ready' || !state.status?.encoder) return;
    session.enrollStart();
    session.attachMic();
    let remaining = seconds;
    publish({
      phase: 'recording',
      status: state.status,
      secondsRemaining: remaining,
      outcome: null,
      error: null,
    });
    stopTimer();
    timer = clock.setInterval(() => {
      if (!session || state.phase !== 'recording') {
        stopTimer();
        return;
      }
      remaining -= 1;
      if (remaining > 0) {
        publish({ ...state, secondsRemaining: remaining });
        return;
      }
      stopTimer();
      publish({ ...state, phase: 'saving', secondsRemaining: null });
      session.detachMic();
      session.enrollFinish();
    });
  }

  function clearVoiceId(): void {
    if (!session || state.phase !== 'ready' || !state.status?.enrolled) return;
    publish({ ...state, phase: 'clearing', secondsRemaining: null, outcome: null, error: null });
    session.enrollClear();
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    open,
    beginEnrollment,
    clearVoiceId,
    close,
  };
}
