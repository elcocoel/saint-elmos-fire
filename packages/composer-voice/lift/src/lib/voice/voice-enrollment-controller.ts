// Lifted from: Saint Elmo Systems
// Mode: verbatim-partial
// Modifications:
//   1. Only speech counts: the engine says how much it has heard, the countdown is what is left of it and waits when
//      nobody speaks. After QUIET_SECONDS without any more, the recording ends with what there is.
//   2. The recording proves itself: one more sentence goes through the gate that will guard the microphone (`proving`),
//      and only then is Voice ID on. Refused, it is `unrecognised`: record again, or leave it.
//   3. What went wrong is said in two or three words; the words it came with go to the console.
import type { VoiceIdStatus } from './audio-session';

export type VoiceEnrollmentPhase =
  | 'idle'
  | 'connecting'
  | 'ready'
  | 'recording'
  | 'saving'
  | 'proving'
  | 'unrecognised'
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

/** A recording nobody goes on speaking in ends by itself (a microphone that gives nothing, too). */
const QUIET_SECONDS = 20;

const IDLE_STATE: VoiceEnrollmentState = {
  phase: 'idle',
  status: null,
  secondsRemaining: null,
  outcome: null,
  error: null,
};

/** What the session said went wrong, in the user's words. */
function inWords(message: string): string {
  console.warn('[voice-id]', message);
  if (!/^Microphone/.test(message)) return 'Connection lost';
  return /denied|not allowed/i.test(message) ? 'Allow the microphone' : 'No microphone';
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
  let quiet = 0;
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
      const heard = status.heard ?? 0;
      if (heard > (state.status?.heard ?? 0)) quiet = 0;
      const remaining = (status.asked ?? seconds) - heard;
      publish({ ...state, status, secondsRemaining: Math.max(remaining, 0) });
      if (remaining <= 0) finishRecording();
      return;
    }
    if (state.phase === 'saving' && status.setup === 'prove') {
      publish({ ...state, phase: 'proving', status });
      session.attachMic();
      return;
    }
    if (state.phase === 'proving' && status.setup === 'refused') {
      session.detachMic();
      publish({ ...state, phase: 'unrecognised', status });
      return;
    }
    if (state.phase === 'proving' && status.setup === 'done') {
      complete(status, 'enrolled');
      return;
    }
    if (status.setup === 'record') return; // said as the recording ended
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
    const wasRecording = state.phase === 'recording' || state.phase === 'proving';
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
          publish({ ...state, phase: 'error', secondsRemaining: null, outcome: null, error: inWords(message) });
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
            error: state.error ?? 'Connection lost',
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
      const said = state.error; // the microphone's trouble was named before this
      generation += 1;
      session = null;
      stopTimer();
      nextSession?.stop();
      publish({
        phase: 'error',
        status: null,
        secondsRemaining: null,
        outcome: null,
        error: said ?? inWords(String(error)),
      });
    }
  }

  function finishRecording(): void {
    stopTimer();
    publish({ ...state, phase: 'saving', secondsRemaining: null });
    session?.detachMic();
    session?.enrollFinish();
  }

  function beginEnrollment(): void {
    if (!session || (state.phase !== 'ready' && state.phase !== 'unrecognised') || !state.status?.encoder) return;
    session.enrollStart();
    session.attachMic();
    quiet = 0;
    publish({
      phase: 'recording',
      status: { ...state.status, setup: 'record', heard: 0 },
      secondsRemaining: seconds,
      outcome: null,
      error: null,
    });
    stopTimer();
    timer = clock.setInterval(() => {
      if (!session || state.phase !== 'recording') {
        stopTimer();
        return;
      }
      quiet += 1;
      if (quiet >= QUIET_SECONDS) finishRecording();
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
