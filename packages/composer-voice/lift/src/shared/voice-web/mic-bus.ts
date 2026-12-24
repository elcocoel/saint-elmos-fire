// Lifted from: Saint Elmo Systems
// Mode: shim
// Modifications: (1) notify playback after a recovered input has taken the route. (2) bridgeMic: keep capture
//   across a switch from one conversation's session to the next (the frames said meanwhile go to the new session).
//   (3) follow the default input: a device change that leaves the live track on another device than the default
//   input rebuilds capture on the default, once per default, after the change settles.
//   (4) a context the platform will not resume is rebuilt once (no statechange would follow).
//   (5) a rebuild that failed is tried again on its own: three tries, 1, 3 and 9 s apart, then it waits for a signal.
//   (6) a rebuild asked for while a start runs waits for that start, then rebuilds unless capture can hear; the
//   default-input check waits for a start too, and runs after every device change.
//   (7) a track the system keeps muted for 3 s, on a page the user can see, is rebuilt once per muted spell.
//   (8) an inputDeviceId given is asked for exactly; one that is gone falls back to the default (the relaxed ask).
//   (9) a rebuild asked for while a start runs is on that start's pipeline: the device change that opening the
//   microphone makes by itself no longer opens it again.
'use client';

import { describeError } from "./errors";
import { voiceWebPorts } from "./ports";
import {
  createMicRouteAuthority,
  type MicTargetLease,
} from "./mic-route-authority";

export type { MicTargetLease } from "./mic-route-authority";

/**
 * MicBus — the single owner of the microphone, INTERACTION layer.
 *
 * Exactly ONE `getUserMedia` + ONE mic AudioContext + ONE echo correlator
 * for the whole app, regardless of how many conversations are being listened to.
 * One exact voice session holds the exclusive target lease; independent
 * capture taps may observe the same frames. The
 * hardware tears down only when the last session claim is released.
 *
 * Why a shared owner: a single `AudioSession` used to own the mic, so
 * talking to a second conversation meant a second `getUserMedia` (a permission
 * re-prompt) and a second audio graph. With the mic lifted here, N
 * concurrent voice sessions share one mic stream — the precondition for
 * many concurrent conversations. Only the current speak-target receives 1:1
 * frames; displaced sessions stay warm without hearing the operator.
 *
 * MicBus owns CAPTURE only. Playback stays on the floor arbiter; routing
 * (which conversation a frame is sent to, barge-in policy) stays in each
 * `AudioSession` where the endpoint context lives. MicBus is policy-free.
 */

// Voice-intake capture config. The voice service is the single source of
// truth; MicBus fetches it through the wire port on first start. BOOTSTRAP_CAPTURE is ONLY a first-paint / offline
// fallback — never edit values here to change behavior; edit the service config.
//
// One mic serves every surface, so the shared capture DSP cannot diverge
// per-surface — we resolve the `base` profile. Per-lane turn-detection
// differs server-side, independent of these capture knobs.
type EchoGate = { corr_min: number; ref_rms_min: number; mic_rms_max: number };
type CaptureConfig = {
  sample_rate: number;
  channels: number;
  echo_cancellation: boolean;
  noise_suppression: boolean;
  auto_gain: boolean;
  echo_gate: EchoGate;
};

const BOOTSTRAP_CAPTURE: CaptureConfig = Object.freeze({
  sample_rate: 16_000,
  channels: 1,
  echo_cancellation: true,
  noise_suppression: true,
  auto_gain: true,
  echo_gate: { corr_min: 0.3, ref_rms_min: 0.01, mic_rms_max: 0.05 },
});

let capture: CaptureConfig = BOOTSTRAP_CAPTURE;

async function loadIntakeConfig(speechPipeline?: string): Promise<void> {
  try {
    const query = new URLSearchParams({ profile: 'base' });
    if (speechPipeline) query.set('speech_pipeline', speechPipeline);
    const res = await fetch(voiceWebPorts().wire.intakeConfigUrl(query));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { capture?: Partial<CaptureConfig> };
    if (data?.capture) {
      capture = {
        ...BOOTSTRAP_CAPTURE,
        ...data.capture,
        echo_gate: { ...BOOTSTRAP_CAPTURE.echo_gate, ...(data.capture.echo_gate ?? {}) },
      };
      return;
    }
    throw new Error('no capture in response');
  } catch (err) {
    capture = BOOTSTRAP_CAPTURE;
    console.warn('[intake] /api/intake-config unavailable, using bootstrap fallback:', err);
  }
}

export type MicFrameConsumer = (frame: Float32Array) => void;
export type MicStartOptions = { inputDeviceId?: string; speechPipeline?: string };

let audioCtx: AudioContext | null = null;
let mediaStream: MediaStream | null = null;
let processorNode: ScriptProcessorNode | null = null;
let correlatorNode: AudioWorkletNode | null = null;
let muted = false;
let activeSpeechPipeline: string | undefined;
// In-flight start guard so two sessions starting at once trigger exactly
// one getUserMedia. Both await the same promise.
let startPromise: Promise<void> | null = null;
// Unbinds the platform lifecycle listeners of the CURRENT graph. A graph that
// has been torn down can therefore never call back into its successor.
let graphLifecycleOff: (() => void) | null = null;
let deviceWatchOff: (() => void) | null = null;
let resumeInFlight = false;
const recoveryListeners = new Set<() => void>();

/** The replacement input is ready; output contexts must now postdate it. */
export function subscribeMicRecovery(listener: () => void): () => void {
  recoveryListeners.add(listener);
  return () => { recoveryListeners.delete(listener); };
}

// Echo-correlation state, fed by the correlator worklet. Consumers read
// `isEchoFrame()` per frame to skip echo (the conversation's own reply looping
// back through the operator's speakers).
let echoCorr = 0;
let echoMicRms = 0;
let echoRefRms = 0;

// One owner-tokened 1:1 target. A displaced session can release only its own
// lease, so a delayed close can never detach the successor that replaced it.
const micRoutes = createMicRouteAuthority<Float32Array>();
let activeTargetLease: MicTargetLease | null = null;

// Independent broadcast taps are reserved for capture-level consumers such as
// a capture-level transcriber. Conversation sessions never enter this collection.
const captureTaps = new Map<string, MicFrameConsumer>();

// How many voice sessions are currently holding the mic open. The mic is
// torn down only when this hits zero — NOT when the last consumer detaches.
// This is what lets the operator switch speak-target without dropping the
// mic, and keeps a backgrounded session warm.
let sessionCount = 0;

/** True iff the latest frame looks like speaker-echo, not real speech. */
export function isEchoFrame(): boolean {
  const g = capture.echo_gate;
  return echoCorr > g.corr_min && echoRefRms > g.ref_rms_min && echoMicRms < g.mic_rms_max;
}

function onAudioProcess(event: AudioProcessingEvent): void {
  // Muted mic = no conversation can hear the operator. Drop frames at the
  // source so no consumer streams them.
  if (muted || (activeTargetLease === null && captureTaps.size === 0)) return;
  const frame = Float32Array.from(event.inputBuffer.getChannelData(0));
  // Frame is read-only for recipients (they copy what they retain), so a
  // single shared frame across the exact target + capture taps is safe.
  micRoutes.route(frame);
  for (const consumer of captureTaps.values()) consumer(frame);
}

/**
 * CAPTURE LIVENESS — the platform can end this graph underneath us.
 *
 * A removed or replaced input device ends the track; a route change or an
 * audio-session interruption suspends the context. Neither is an error this
 * module is ever handed: the ScriptProcessor keeps firing on an ended track and
 * delivers silence, so a graph that merely EXISTS proves nothing. Reproduced in
 * Chromium 2026-09-18: after the track ended, every frame reaching the voice
 * service was silent, and each conversation that joined the shared mic
 * afterwards inherited the same dead track — until a Voice Box switch changed
 * the pipeline and forced the rebuild below by accident.
 *
 * The test is deliberately narrow. Only `ended` and `closed` are terminal; a
 * merely muted track un-mutes by itself and is left alone unless a device
 * change says its source is the thing that went away.
 */
function captureIsDead(deviceChanged = false): boolean {
  if (!audioCtx || !mediaStream) return true;
  if (audioCtx.state === 'closed') return true;
  const tracks = mediaStream.getTracks();
  if (tracks.length === 0) return true;
  return tracks.some((t) => t.readyState === 'ended' || (deviceChanged && t.muted === true));
}

/** `interrupted` is WebKit's name for a suspension the platform imposed. */
function resumeIfSuspended(): void {
  const ctx = audioCtx;
  if (!ctx || resumeInFlight) return;
  const state = ctx.state as string;
  if (state !== 'suspended' && state !== 'interrupted') return;
  resumeInFlight = true;
  void ctx.resume().catch(() => {
    // A context that refuses to resume sends no later statechange: nothing else would bring it back.
    if (ctx === audioCtx && sessionCount > 0) rebuildCapture('resume_failed');
  }).finally(() => { resumeInFlight = false; });
}

type RebuildReason = 'track_ended' | 'context_state' | 'devicechange' | 'resume_failed' | 'default_input' | 'track_muted';

function rebuildCapture(reason: RebuildReason): void {
  console.info('[voice] capture ended underneath the session — rebuilding the shared microphone', { reason });
  void rebuildMic(reason, false);
}

/**
 * A rebuild that fails (the device busy for a moment, a route still switching) is tried again a few times on its
 * own, with a growing wait, then left to the next device change or the next session to join. A fresh signal starts
 * a fresh round of tries; releasing the last claim cancels the round.
 */
const REBUILD_RETRY_MS = [1_000, 3_000, 9_000];
let rebuildRetryTimer: ReturnType<typeof setTimeout> | null = null;
let rebuildRetries = 0;

async function rebuildMic(reason: RebuildReason, retry: boolean): Promise<void> {
  if (!retry) cancelRebuildRetry();
  try {
    await ensureMicStarted({ speechPipeline: activeSpeechPipeline }, true);
    rebuildRetries = 0;
  } catch (err) {
    console.warn('[voice] microphone could not be rebuilt:', err);
    scheduleRebuildRetry(reason);
  }
}

function scheduleRebuildRetry(reason: RebuildReason): void {
  if (sessionCount === 0 || rebuildRetryTimer !== null) return;
  const delay = REBUILD_RETRY_MS[rebuildRetries];
  if (delay === undefined) {
    console.warn('[voice] microphone still down — the next device change or session tries again', { reason, tries: rebuildRetries + 1 });
    return;
  }
  rebuildRetries += 1;
  rebuildRetryTimer = setTimeout(() => {
    rebuildRetryTimer = null;
    if (sessionCount === 0 || !captureIsDead()) return;
    console.info('[voice] retrying the shared microphone', { reason, attempt: rebuildRetries });
    void rebuildMic(reason, true);
  }, delay);
}

function cancelRebuildRetry(): void {
  if (rebuildRetryTimer !== null) clearTimeout(rebuildRetryTimer);
  rebuildRetryTimer = null;
  rebuildRetries = 0;
}

/**
 * Bring capture back after a platform lifecycle signal.
 *
 * It restores the GRAPH and nothing else. Session claims, the one target
 * lease, the capture taps and the mute flag all live outside the graph and are
 * not touched, so recovery can neither route the operator somewhere new nor
 * un-mute a microphone they muted. With no session holding a claim there is
 * nothing to recover: Stop released the last claim, and a late signal from the
 * graph it tore down must not reopen the microphone.
 */
function recoverCapture(reason: 'track_ended' | 'context_state' | 'devicechange'): void {
  if (sessionCount === 0) return;
  // A device change is checked against the default input even while capture is rebuilt: a rebuild already under
  // way may have asked for the default before it changed.
  if (reason === 'devicechange') scheduleDefaultInputCheck();
  if (!captureIsDead(reason === 'devicechange')) {
    resumeIfSuspended();
    return;
  }
  rebuildCapture(reason);
}

/**
 * FOLLOW THE DEFAULT INPUT — Fire (modification 3).
 *
 * The mic is opened on the default input with no device id, but a live track
 * does not follow the default afterwards. On 11 Dec a headset taken out of the
 * ear made WebKit move the live track to the built-in mic; the new headphones
 * became the default and Fire kept listening on the built-in mic until a
 * reload. Neither `ended` nor `muted` says so, so `captureIsDead` cannot.
 *
 * After a device change settles (Bluetooth route changes come in bursts), the
 * live track's group is compared with the default input's. When they differ,
 * capture is rebuilt on the default, once per default: a host that keeps
 * reporting a mismatch for the same default is not rebuilt again until the
 * default changes. Unknown groups (no permission, no enumerateDevices, no
 * getSettings) decide nothing.
 */
const DEFAULT_INPUT_SETTLE_MS = 400;
let defaultInputTimer: ReturnType<typeof setTimeout> | null = null;
let defaultInputFollowed: string | null = null;

function scheduleDefaultInputCheck(): void {
  if (defaultInputTimer !== null) clearTimeout(defaultInputTimer);
  defaultInputTimer = setTimeout(() => {
    defaultInputTimer = null;
    void followDefaultInput();
  }, DEFAULT_INPUT_SETTLE_MS);
}

function cancelDefaultInputCheck(): void {
  if (defaultInputTimer !== null) clearTimeout(defaultInputTimer);
  defaultInputTimer = null;
}

async function defaultInputGroup(): Promise<string | null> {
  const devices = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;
  if (!devices?.enumerateDevices) return null;
  const inputs = (await devices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
  // Chromium lists a `default` entry sharing the real device's group; WebKit lists the default first.
  const chosen = inputs.find((d) => d.deviceId === 'default') ?? inputs[0];
  return chosen?.groupId || null;
}

function liveTrackGroup(): string | null {
  const track = mediaStream?.getTracks()[0];
  if (!track || track.readyState !== 'live') return null;
  const settings = (track as MediaStreamTrack & { getSettings?: () => MediaTrackSettings }).getSettings?.();
  return settings?.groupId || null;
}

async function followDefaultInput(): Promise<void> {
  // A start under way is waited for, not a reason to skip the check: nothing else would make it again.
  while (startPromise) await startPromise.catch(() => {});
  if (sessionCount === 0) return;
  let wanted: string | null;
  try {
    wanted = await defaultInputGroup();
  } catch {
    return;
  }
  const live = liveTrackGroup();
  if (sessionCount === 0 || !wanted || !live || wanted === live || wanted === defaultInputFollowed) return;
  defaultInputFollowed = wanted;
  console.info('[voice] microphone moved to the new default input', { from: live, to: wanted });
  await rebuildMic('default_input', false);
}

/**
 * A track the system keeps muted. A muted track usually un-mutes by itself (a Bluetooth headset switching profile
 * to open its microphone mutes the input for a second or two), so a mute is given MUTED_GRACE_MS. A track still
 * muted after that, with no device change to say so, is rebuilt once. Once per muted spell: a new track that is
 * muted at once is not rebuilt again until a track un-mutes. A page the user cannot see is left alone, since the
 * system mutes capture on a hidden page and un-mutes it on return. Fire's own mute never mutes the track.
 */
const MUTED_GRACE_MS = 3_000;
let mutedTimer: ReturnType<typeof setTimeout> | null = null;
let mutedSpellRebuilt = false;

function scheduleMutedCheck(): void {
  if (mutedTimer !== null) return;
  mutedTimer = setTimeout(() => {
    mutedTimer = null;
    if (sessionCount === 0 || mutedSpellRebuilt) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (!mediaStream?.getTracks().some((t) => t.muted === true)) return;
    mutedSpellRebuilt = true;
    rebuildCapture('track_muted');
  }, MUTED_GRACE_MS);
}

function cancelMutedCheck(): void {
  if (mutedTimer !== null) clearTimeout(mutedTimer);
  mutedTimer = null;
}

function watchGraphLifecycle(ctx: AudioContext, stream: MediaStream): void {
  // No identity check on the caller: `recoverCapture` never trusts the event,
  // it re-reads the CURRENT graph, so a signal from a retired one can only ever
  // find healthy capture and do nothing. Unbinding in `teardownMic` is what
  // keeps a retired graph quiet.
  const onEnded = () => recoverCapture('track_ended');
  const onState = () => recoverCapture('context_state');
  const onMute = () => scheduleMutedCheck();
  const onUnmute = () => { cancelMutedCheck(); mutedSpellRebuilt = false; };
  const tracks = stream.getTracks();
  // Optional calls: a host whose media objects are not EventTargets simply
  // gets no lifecycle signal, exactly as before.
  for (const t of tracks) {
    t.addEventListener?.('ended', onEnded);
    t.addEventListener?.('mute', onMute);
    t.addEventListener?.('unmute', onUnmute);
  }
  ctx.addEventListener?.('statechange', onState);
  graphLifecycleOff = () => {
    for (const t of tracks) {
      t.removeEventListener?.('ended', onEnded);
      t.removeEventListener?.('mute', onMute);
      t.removeEventListener?.('unmute', onUnmute);
    }
    ctx.removeEventListener?.('statechange', onState);
    cancelMutedCheck();
  };
}

/** Held exactly as long as some session holds the mic — NOT as long as a graph
 *  exists — so a rebuild that failed is also retried by the next device change. */
function syncDeviceWatch(): void {
  if (sessionCount === 0) {
    deviceWatchOff?.();
    deviceWatchOff = null;
    cancelDefaultInputCheck();
    cancelRebuildRetry();
    defaultInputFollowed = null;
    mutedSpellRebuilt = false;
    return;
  }
  if (deviceWatchOff) return;
  const devices = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;
  if (!devices?.addEventListener) return;
  const onDeviceChange = () => recoverCapture('devicechange');
  devices.addEventListener('devicechange', onDeviceChange);
  deviceWatchOff = () => devices.removeEventListener('devicechange', onDeviceChange);
}

async function setupAudio(stream: MediaStream): Promise<void> {
  const AC =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  audioCtx = new AC({ sampleRate: capture.sample_rate });
  mediaStream = stream;
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume().catch(() => {});
  }

  try {
    await audioCtx.audioWorklet.addModule('/correlator.js');
    correlatorNode = new AudioWorkletNode(audioCtx, 'correlator', {
      numberOfInputs: 2,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });
    correlatorNode.port.onmessage = (e: MessageEvent) => {
      const data = e.data as { corr: number; micRms: number; refRms: number };
      echoCorr = data.corr;
      echoMicRms = data.micRms;
      echoRefRms = data.refRms;
    };
    const micSource = audioCtx.createMediaStreamSource(stream);
    micSource.connect(correlatorNode, 0, 0);
    processorNode = audioCtx.createScriptProcessor(512, 1, 1);
    correlatorNode.connect(processorNode);
    processorNode.connect(audioCtx.destination);
    processorNode.onaudioprocess = onAudioProcess;
  } catch {
    // Fallback: no correlator, direct ScriptProcessor.
    const source = audioCtx.createMediaStreamSource(stream);
    processorNode = audioCtx.createScriptProcessor(512, 1, 1);
    processorNode.onaudioprocess = onAudioProcess;
    source.connect(processorNode);
    processorNode.connect(audioCtx.destination);
  }
  watchGraphLifecycle(audioCtx, stream);
}

function teardownMic(): void {
  // Unbind BEFORE closing: `close()` is itself a statechange.
  graphLifecycleOff?.();
  graphLifecycleOff = null;
  if (correlatorNode) {
    correlatorNode.port.onmessage = null;
    correlatorNode.disconnect();
    correlatorNode = null;
  }
  if (processorNode) {
    processorNode.disconnect();
    processorNode.onaudioprocess = null;
    processorNode = null;
  }
  if (audioCtx) {
    audioCtx.close().catch(() => {});
    audioCtx = null;
  }
  if (mediaStream) {
    mediaStream.getTracks().forEach((t) => t.stop());
    mediaStream = null;
  }
  echoCorr = 0;
  echoMicRms = 0;
  echoRefRms = 0;
}

function isOverconstrainedError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'name' in error
    ? String((error as { name?: unknown }).name) === 'OverconstrainedError'
    : false;
}

async function requestMicrophone(opts: MicStartOptions = {}): Promise<MediaStream> {
  const preferred: MediaTrackConstraints = {
    ...(opts.inputDeviceId ? { deviceId: { exact: opts.inputDeviceId } } : {}),
    channelCount: { ideal: capture.channels },
    echoCancellation: capture.echo_cancellation,
    noiseSuppression: capture.noise_suppression,
    autoGainControl: capture.auto_gain,
  };
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: preferred });
  } catch (err) {
    if (!isOverconstrainedError(err)) throw err;
  }

  // Selected device may be stale/disconnected, or the browser may reject one
  // of the preferred constraints even though the mic is otherwise usable.
  const relaxed: MediaTrackConstraints = {
    echoCancellation: capture.echo_cancellation,
    noiseSuppression: capture.noise_suppression,
    autoGainControl: capture.auto_gain,
  };
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: relaxed });
  } catch (err) {
    if (!isOverconstrainedError(err)) throw err;
  }

  // Last fallback: let the browser choose whatever microphone config it can.
  return navigator.mediaDevices.getUserMedia({ audio: true });
}

/**
 * Ensure the mic is live. Idempotent + concurrency-safe: if already
 * running, returns immediately; if a start is in flight, joins it; so the
 * first listening session boots the mic and the rest reuse it with no
 * second permission prompt. Throws if mic access is denied.
 */
async function ensureMicStarted(opts: MicStartOptions = {}, rebuild = false): Promise<void> {
  // A graph is reused only while it can still hear. "It exists" used to be the
  // whole test, so every session that joined after a device change inherited
  // the dead track instead of replacing it.
  if (!rebuild && audioCtx && mediaStream && activeSpeechPipeline === opts.speechPipeline && !captureIsDead()) {
    resumeIfSuspended();
    return;
  }
  if (startPromise) {
    if (!rebuild) return startPromise;
    // A rebuild asked for while a start runs: that start may have opened the very track that just went away.
    // Let it finish, then rebuild unless what it left can hear.
    await startPromise.catch(() => {});
    if (startPromise) return startPromise;
    if (sessionCount === 0) return;
    // A rebuild has no pipeline of its own: it keeps the one that start brought. Read before that start was done, it
    // was the one from before it (none, on a page's first press), and a healthy microphone was thrown away for it.
    opts = { ...opts, speechPipeline: activeSpeechPipeline };
    if (audioCtx && mediaStream && !captureIsDead()) return;
  }
  startPromise = (async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('This browser cannot access the microphone on this page.');
    }
    // A stack switch may change capture policy. Rebuild the one shared hardware
    // graph while preserving its consumers/session claims; only the active
    // talker receives frames, so this does not fork microphone ownership.
    if (audioCtx || mediaStream) teardownMic();
    // Pull the selected stack's capture config from Babel before opening the mic.
    // Falls back to BOOTSTRAP_CAPTURE on any failure, so this never blocks start.
    await loadIntakeConfig(opts.speechPipeline);
    let stream: MediaStream;
    try {
      stream = await requestMicrophone(opts);
    } catch (err) {
      throw new Error(
        describeError(err, 'Microphone request failed. Permission, browser support, or input device may be missing.')
      );
    }
    // The last claim can be released while a RECOVERY is mid-flight (an
    // ordinary start always holds its own claim). Nobody is left to tear this
    // stream down later, so it must not outlive the await that produced it.
    if (sessionCount === 0) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    await setupAudio(stream);
    if (sessionCount === 0) {
      teardownMic();
      return;
    }
    activeSpeechPipeline = opts.speechPipeline;
    if (rebuild) for (const listener of [...recoveryListeners]) listener();
  })();
  try {
    await startPromise;
  } finally {
    startPromise = null;
  }
}

/**
 * Claim the mic for a voice session: bumps the keep-alive refcount and
 * boots the hardware on the first claim. Pair every `acquireMic` with
 * exactly one `releaseMic`. Throws (and un-counts) if mic access is denied.
 */
export async function acquireMic(opts: MicStartOptions = {}): Promise<void> {
  sessionCount += 1;
  syncDeviceWatch();
  try {
    await ensureMicStarted(opts);
  } catch (err) {
    sessionCount = Math.max(0, sessionCount - 1);
    syncDeviceWatch();
    throw err;
  }
}

/**
 * Release a session's claim. The mic is torn down (and routing + mute
 * reset) only when the LAST session lets go — detaching the mic consumer
 * does not, so switching speak-target keeps the mic alive.
 */
export function releaseMic(): void {
  sessionCount = Math.max(0, sessionCount - 1);
  syncDeviceWatch();
  if (sessionCount === 0) {
    if (activeTargetLease !== null) {
      micRoutes.releaseTarget(activeTargetLease);
      activeTargetLease = null;
    }
    captureTaps.clear();
    muted = false;
    teardownMic();
    activeSpeechPipeline = undefined;
  }
}

/**
 * Fire (modification 2, voice-input fix): keep capture across a switch from one conversation's session to the next.
 * While held, the mic stays up (one more claim) and owns the route: every frame is kept, at most `maxFrames` (the
 * oldest go first). `replay()` hands the kept frames, in order, to whoever holds the route then (the new session,
 * once its mic is attached), so the words said while its socket opened reach it; `release()` drops what is left and
 * lets go of the claim. Null when no session holds the mic (nothing to keep). Muted frames are never kept: a muted
 * mic routes nothing.
 */
export type MicBridge = { replay: () => number; release: () => void };

export function bridgeMic(maxFrames = 1_000): MicBridge | null {
  if (sessionCount === 0 || !isMicRunning()) return null;
  sessionCount += 1;
  syncDeviceWatch();
  const frames: Float32Array[] = [];
  const lease = micRoutes.claimTarget('handoff', (frame) => {
    frames.push(frame);
    if (frames.length > maxFrames) frames.shift();
  });
  activeTargetLease = lease;
  let released = false;
  const letGo = () => {
    if (micRoutes.releaseTarget(lease) && activeTargetLease === lease) activeTargetLease = null;
  };
  return {
    replay() {
      if (released) return 0;
      letGo();
      const kept = frames.splice(0);
      for (const frame of kept) micRoutes.route(frame);
      return kept.length;
    },
    release() {
      if (released) return;
      released = true;
      frames.length = 0;
      letGo();
      releaseMic();
    },
  };
}

/** Claim the exclusive microphone route for one exact session. */
export function claimMicTarget(
  owner: string,
  fn: MicFrameConsumer,
): MicTargetLease {
  const lease = micRoutes.claimTarget(owner, fn);
  activeTargetLease = lease;
  return lease;
}

/** Release only the 1:1 route owned by this lease. Stale releases are no-ops. */
export function releaseMicTarget(lease: MicTargetLease): boolean {
  const released = micRoutes.releaseTarget(lease);
  if (released && activeTargetLease === lease) activeTargetLease = null;
  return released;
}

/** Register a capture-level tap (currently a capture-level transcriber). */
export function addMicConsumer(consumerKey: string, fn: MicFrameConsumer): void {
  captureTaps.set(consumerKey, fn);
}

/** Remove a capture-level tap. Does NOT affect the mic's lifetime. */
export function removeMicConsumer(consumerKey: string): void {
  captureTaps.delete(consumerKey);
}

/** Global mic mute — one mic, so muting silences the operator to every conversation. */
export function setMicMuted(next: boolean): void {
  muted = next;
}

export function isMicMuted(): boolean {
  return muted;
}

export function isMicRunning(): boolean {
  return Boolean(audioCtx && mediaStream);
}

/** The real processing rate of the one shared microphone graph. */
export function getMicSampleRate(): number {
  return audioCtx?.sampleRate ?? capture.sample_rate;
}
