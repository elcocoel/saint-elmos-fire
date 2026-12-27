// Lifted from: Saint Elmo Systems
// Mode: shim
// Modifications (was the original's generated copy; lift/voice-web/ itself stays as it was):
//   1. Per-message Replay: a media frame's `messageId` (the assistant
//      message the phrase is from; an Orca turn can hold several) is read into its speech identity, beside
//      `turnId`. A frame without one reads as before.
//   2. Live words: an operator partial's `tentative` (the end of its text that may still change, heard again while
//      the user speaks) is read beside its text. A frame without one reads as before.
//   3. Voice ID says where its setup is (`setup`, and while recording `asked` and `heard`), and that it just
//      refused someone's speech (`unrecognised`). A frame without them reads as before.
'use client';

/** What a `voice_id` frame says while a voice is being set up, and when it just refused someone's speech. */
export type VoiceIdSetupReading = {
  setup?: 'record' | 'prove' | 'refused' | 'done';
  /** Seconds of speech the recording asks for, and has. */
  asked?: number;
  heard?: number;
  unrecognised?: boolean;
};

const VOICE_ID_SETUPS: readonly unknown[] = ['record', 'prove', 'refused', 'done'];

/**
 * The voice wire's own account of the voice-id state facts it carries.
 * Structurally identical to the generated `StateFrame` voice_id_* fields the
 * door binds elsewhere; the wire decoder speaks its own frame so this package
 * depends on no door's generated artifacts.
 */
type VoiceIdWireFrame = {
  voice_id_active?: boolean;
  voice_id_strategy?: string;
  voice_id_similarity?: number | null;
  voice_id_threshold?: number;
  voice_id_accepted?: boolean;
};

export type VoiceIdGateState = Readonly<{
  active: NonNullable<VoiceIdWireFrame['voice_id_active']>;
  strategy?: VoiceIdWireFrame['voice_id_strategy'];
  similarity: Exclude<VoiceIdWireFrame['voice_id_similarity'], undefined>;
  threshold: Exclude<VoiceIdWireFrame['voice_id_threshold'], undefined> | null;
  accepted: NonNullable<VoiceIdWireFrame['voice_id_accepted']>;
}>;

/**
 * The durable identity of one speech segment, as the engine names it on the
 * wire. `sequence` is the session-unique order the durable session-event log
 * assigned; `speechId` is that event's own id. Both are the authority's — the
 * client mints neither — and `sequence` is what lets a segment heard live and
 * the same segment recovered from a cursor collapse to one thing.
 *
 * Optional throughout: speech from a conversation with no canonical session has
 * no durable home to name, and saying so is more honest than inventing one.
 */
export type VoiceSpeechIdentity = {
  sequence?: number;
  speechId?: string;
  turnId?: string;
  /** Fire (modification 1): the assistant message this phrase is from, within its turn. */
  messageId?: string;
  /** The engine's playback generation for this segment. Monotonic per socket;
   *  mirrored (never invented) by the client so a stop can name exactly the
   *  response it stopped and nothing after it. */
  generation?: number;
};

export type VoiceInboundEvent =
  | { event: 'text'; role: 'operator' | 'assistant'; text: string; complete: boolean; correlationKey?: string; turnId?: string; tentative?: string }
  | { event: 'state'; state: string; voiceId?: VoiceIdGateState; incarnation?: string }
  | { event: 'progress'; text: string }
  | { event: 'hermes'; data: { type?: string } & Record<string, unknown> }
  | { event: 'media'; mime: string; audio: string; speech?: VoiceSpeechIdentity }
  | { event: 'media_start'; id: string; mime: string; chunks?: number; speech?: VoiceSpeechIdentity }
  | { event: 'media_chunk'; id: string; index: number; audio: string }
  | { event: 'media_end'; id: string; mime: string; chunks?: number; speech?: VoiceSpeechIdentity }
  | { event: 'output_end' }
  | { event: 'turn_settled'; turnId: string; messageId: string }
  | { event: 'stop'; target?: string }
  | { event: 'voice_id'; enrolled: boolean; active: boolean; strategy?: string; encoder: boolean; enrolling: boolean; error?: string } & VoiceIdSetupReading
  | { event: 'speech_start' }
  | { event: 'speech_end' }
  | { event: 'dispatch_state'; mode: 'auto' | 'manual' | 'release' }
  | { event: 'flush_complete'; id: string }
  | { event: 'pipeline_fault'; stage: string; detail: string }
  // The engine's verdict on one renewal of this socket's own bearer. Accepted
  // is an acknowledgement the client arms its next mint from; rejected names
  // the engine's own refusal code so the door can re-mint, reconnect, or
  // report authentication loss rather than speak on under stale authority.
  | { event: 'credential_accepted' }
  | { event: 'credential_rejected'; code: string; detail?: string }
  | { event: 'raw'; payload: Record<string, unknown> };

type MediaBuffer = {
  mime: string;
  expectedChunks?: number;
  chunks: Map<number, string>;
  receivedBytes: number;
  startedAtMs: number;
};

/** How many chunked transfers may be open at once before the oldest is dropped
 *  with a stated reason. One reply is one transfer; more than a handful in
 *  flight means ends are being lost, which is a fact worth surfacing. */
const MAX_OPEN_TRANSFERS = 8;

export type VoiceTransportDiagnostic =
  | { stage: 'parse_failure'; messageBytes: number }
  | {
      stage: 'transfer_summary';
      id: string;
      expectedChunks: number;
      receivedIndices: number[];
      missingIndices: number[];
      receivedBytes: number;
      durationMs: number;
      parseFailureCount: number;
      parseFailureBytes: number;
    };

export class VoiceMediaAssembler {
  private readonly buffers = new Map<string, MediaBuffer>();
  private readonly report?: (diagnostic: VoiceTransportDiagnostic) => void;
  private readonly now: () => number;
  private parseFailureCount = 0;
  private parseFailureBytes = 0;

  constructor(
    report?: (diagnostic: VoiceTransportDiagnostic) => void,
    now: () => number = () => performance.now(),
  ) {
    this.report = report;
    this.now = now;
  }

  start(id: string, mime: string, expectedChunks?: number): void {
    this.buffers.set(id, {
      mime,
      expectedChunks,
      chunks: new Map(),
      receivedBytes: 0,
      startedAtMs: this.now(),
    });
    this.evictAbandoned();
  }

  /**
   * Forget a transfer that will never finish.
   *
   * `finish` was the only thing that ever deleted a buffer, so a transfer whose
   * `media_end` was dropped — which is exactly what a stop or barge landing
   * mid-transfer used to cause — leaked its megabytes forever and reported
   * nothing. A ~1.4 MB transfer measured 508 ms on the wire, so that window is
   * ordinary, not exotic.
   */
  abandon(id: string): void {
    this.buffers.delete(id);
  }

  /** Bounded, and never silent about what it dropped. */
  private evictAbandoned(): void {
    if (this.buffers.size <= MAX_OPEN_TRANSFERS) return;
    const oldest = [...this.buffers.entries()].sort(
      (a, b) => a[1].startedAtMs - b[1].startedAtMs,
    );
    for (const [id] of oldest.slice(0, this.buffers.size - MAX_OPEN_TRANSFERS)) {
      this.buffers.delete(id);
      console.warn(`Voice audio transfer ${id} abandoned: too many open transfers`);
    }
  }

  append(id: string, index: number, audio: string): void {
    const buffer = this.buffers.get(id);
    if (!buffer) return;
    buffer.chunks.set(index, audio);
    buffer.receivedBytes += decodedBase64Size(audio);
  }

  noteParseFailure(messageBytes: number): void {
    this.parseFailureCount += 1;
    this.parseFailureBytes += messageBytes;
  }

  finish(id: string, mime?: string, expectedChunks?: number): { mime: string; audio: string } | null {
    const buffer = this.buffers.get(id);
    if (!buffer) return null;
    this.buffers.delete(id);

    const count = expectedChunks ?? buffer.expectedChunks ?? buffer.chunks.size;
    if (count <= 0) return null;
    const missingIndices: number[] = [];
    for (let index = 0; index < count; index++) {
      if (!buffer.chunks.has(index)) missingIndices.push(index);
    }
    const receivedIndices = [...buffer.chunks.keys()].sort((a, b) => a - b);
    this.report?.({
      stage: 'transfer_summary',
      id,
      expectedChunks: count,
      receivedIndices,
      missingIndices,
      receivedBytes: buffer.receivedBytes,
      durationMs: Math.max(0, this.now() - buffer.startedAtMs),
      parseFailureCount: this.parseFailureCount,
      parseFailureBytes: this.parseFailureBytes,
    });
    this.parseFailureCount = 0;
    this.parseFailureBytes = 0;
    if (missingIndices.length > 0) {
      console.error(
        `Voice audio transfer ${id} incomplete: expected=${count} received=[${receivedIndices.join(',')}] missing=[${missingIndices.join(',')}]`,
      );
      return null;
    }

    const chunks = Array.from({ length: count }, (_, index) => buffer.chunks.get(index) ?? '');
    return { mime: mime ?? buffer.mime, audio: joinBase64(chunks) };
  }
}

function decodedBase64Size(value: string): number {
  if (!value) return 0;
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((value.length * 3) / 4) - padding);
}

export function parseVoiceInboundMessage(
  raw: unknown,
  report?: (diagnostic: VoiceTransportDiagnostic) => void,
): Record<string, unknown> | null {
  const text = typeof raw === 'string' ? raw : '';
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    report?.({
      stage: 'parse_failure',
      messageBytes: new TextEncoder().encode(text).byteLength,
    });
    return null;
  }
}

export function decodeVoiceInboundEvent(payload: Record<string, unknown>): VoiceInboundEvent {
  const event = typeof payload.event === 'string' ? payload.event : '';
  switch (event) {
    case 'text':
      return {
        event,
        role: payload.role === 'assistant' ? 'assistant' : 'operator',
        text: typeof payload.text === 'string' ? payload.text : '',
        complete: payload.complete === true,
        ...(typeof payload.correlationKey === 'string' ? { correlationKey: payload.correlationKey } : {}),
        ...(typeof payload.turnId === 'string' ? { turnId: payload.turnId } : {}),
        // Fire (modification 2): live words, the end of `text` that may still change.
        ...(typeof payload.tentative === 'string' && payload.tentative ? { tentative: payload.tentative } : {}),
      };
    case 'state': {
      const stateEvent: Extract<VoiceInboundEvent, { event: 'state' }> = {
        event,
        state: typeof payload.state === 'string' ? payload.state : 'quiet',
      };
      // Which runtime PROCESS is speaking. The engine mints one incarnation per
      // process and stamps it here; carrying it is what lets the next connect
      // say what it last saw, so a restart under a live page becomes one
      // durable notice instead of a silently truncated answer. Absent stays
      // absent — a missing stamp is not a new process.
      if (typeof payload.incarnation === 'string' && payload.incarnation.trim()) {
        stateEvent.incarnation = payload.incarnation;
      }
      if (typeof payload.voice_id_active === 'boolean') {
        stateEvent.voiceId = {
          active: payload.voice_id_active,
          strategy: typeof payload.voice_id_strategy === 'string'
            ? payload.voice_id_strategy
            : undefined,
          similarity: nullableNumberPayload(payload.voice_id_similarity),
          threshold: nullableNumberPayload(payload.voice_id_threshold),
          accepted: payload.voice_id_accepted === true,
        };
      }
      return stateEvent;
    }
    case 'progress':
      return {
        event,
        text: typeof payload.text === 'string' ? payload.text : '',
      };
    case 'hermes':
      return {
        event,
        data: objectPayload(payload.data),
      };
    case 'media':
      return {
        event,
        mime: typeof payload.mime === 'string' ? payload.mime : 'audio/wav',
        audio: typeof payload.audio === 'string' ? payload.audio : '',
        speech: speechIdentityPayload(payload),
      };
    case 'media_start':
      return {
        event,
        id: typeof payload.id === 'string' ? payload.id : '',
        mime: typeof payload.mime === 'string' ? payload.mime : 'audio/wav',
        chunks: numberPayload(payload.chunks),
        speech: speechIdentityPayload(payload),
      };
    case 'media_chunk':
      return {
        event,
        id: typeof payload.id === 'string' ? payload.id : '',
        index: numberPayload(payload.index) ?? 0,
        audio: typeof payload.audio === 'string' ? payload.audio : '',
      };
    case 'media_end':
      return {
        event,
        id: typeof payload.id === 'string' ? payload.id : '',
        mime: typeof payload.mime === 'string' ? payload.mime : 'audio/wav',
        chunks: numberPayload(payload.chunks),
        speech: speechIdentityPayload(payload),
      };
    case 'output_end':
      return { event };
    case 'turn_settled':
      return {
        event,
        turnId: typeof payload.turnId === 'string' ? payload.turnId : '',
        messageId: typeof payload.messageId === 'string' ? payload.messageId : '',
      };
    case 'stop':
      return {
        event,
        target: typeof payload.target === 'string' ? payload.target : undefined,
      };
    case 'voice_id':
      return {
        event,
        enrolled: payload.enrolled === true,
        active: payload.active === true,
        strategy: typeof payload.strategy === 'string' ? payload.strategy : undefined,
        encoder: payload.encoder === true,
        enrolling: payload.enrolling === true,
        error: typeof payload.error === 'string' ? payload.error : undefined,
        setup: VOICE_ID_SETUPS.includes(payload.setup) ? payload.setup as VoiceIdSetupReading['setup'] : undefined,
        asked: typeof payload.asked === 'number' ? payload.asked : undefined,
        heard: typeof payload.heard === 'number' ? payload.heard : undefined,
        unrecognised: payload.unrecognised === true,
      };
    case 'speech_start':
      return { event };
    case 'speech_end':
      return { event };
    case 'dispatch_state':
      return {
        event,
        mode: payload.mode === 'manual' || payload.mode === 'release' ? payload.mode : 'auto',
      };
    case 'flush_complete':
      return {
        event,
        id: typeof payload.id === 'string' ? payload.id : '',
      };
    case 'pipeline_fault':
      return {
        event,
        stage: typeof payload.stage === 'string' ? payload.stage : 'speech_pipeline',
        detail: typeof payload.detail === 'string' ? payload.detail : 'The selected speech pipeline is unavailable.',
      };
    case 'credential_accepted':
      return { event };
    case 'credential_rejected':
      return {
        event,
        // An unnamed refusal is still a refusal — never decoded as acceptance.
        code: typeof payload.code === 'string' && payload.code
          ? payload.code
          : 'credential_rejected',
        ...(typeof payload.detail === 'string' && payload.detail
          ? { detail: payload.detail }
          : {}),
      };
    default:
      return { event: 'raw', payload };
  }
}

function numberPayload(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function nullableNumberPayload(value: unknown): number | null {
  return numberPayload(value) ?? null;
}

/** The durable identity a media frame declares, or `undefined` if it declares
 *  none. Never partially invented: a frame without a sequence gets no sequence,
 *  because a guessed dedupe key is worse than no dedupe key. */
function speechIdentityPayload(
  payload: Record<string, unknown>,
): VoiceSpeechIdentity | undefined {
  const sequence = numberPayload(payload.speechSequence);
  const speechId = typeof payload.speechId === 'string' ? payload.speechId : undefined;
  const turnId = typeof payload.turnId === 'string' ? payload.turnId : undefined;
  const messageId = typeof payload.messageId === 'string' ? payload.messageId : undefined;
  const generation = numberPayload(payload.generation);
  if (
    sequence === undefined
    && speechId === undefined
    && turnId === undefined
    && generation === undefined
  ) {
    return undefined;
  }
  return {
    ...(sequence !== undefined ? { sequence } : {}),
    ...(speechId ? { speechId } : {}),
    ...(turnId ? { turnId } : {}),
    ...(messageId ? { messageId } : {}),
    ...(generation !== undefined ? { generation } : {}),
  };
}

function objectPayload(value: unknown): { type?: string } & Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as { type?: string } & Record<string, unknown>;
  }
  return {};
}

function joinBase64(chunks: string[]): string {
  const bytes = chunks.map((chunk) => Uint8Array.from(atob(chunk), (char) => char.charCodeAt(0)));
  const total = bytes.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of bytes) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  let binary = '';
  const windowSize = 0x8000;
  for (let start = 0; start < joined.byteLength; start += windowSize) {
    binary += String.fromCharCode(...joined.subarray(start, start + windowSize));
  }
  return btoa(binary);
}
