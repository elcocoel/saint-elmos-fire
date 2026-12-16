// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import type { ChatChunk } from '@/usecases/sendChatTurn';
import type {
  LifecycleEnvelope,
  NativeEventEnvelope,
} from '@/declared/chunkGrammar';

export type ToolActivity = {
  kind?: string;
  title?: string;
  path?: string;
  status?: string;
  // Gateway-transport richness (Hermes desktop parity) — faithful pass-throughs.
  phase?: 'start' | 'progress' | 'complete';
  context?: string;
  summary?: string;
  durationS?: number;
};

/** One node of the delegation tree (Hermes subagent.*) — pure projection of
 * the real events; rollups land on complete. */
export type SubagentNode = {
  id: string;
  parentId?: string;
  depth?: number;
  goal?: string;
  model?: string;
  taskIndex?: number;
  taskCount?: number;
  phase: string;
  /** Latest live line (tool preview / thinking text), verbatim. */
  lastText?: string;
  toolName?: string;
  status?: string;
  summary?: string;
  durationS?: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  filesRead?: string[];
  filesWritten?: string[];
};

/**
 * One session's live runtime state — the neutral contract (ADR-0081 §4). Hermes
 * is its BENCHMARK, not its owner: its event language is adopted because it is
 * the most complete one we have (it separates reasoning from acting, plan from
 * progress, notice from error, and carries delegation and usage), so every other
 * runtime adapts TO it through a thin adapter. The contract itself carries no
 * provider's name, and a runtime whose state this vocabulary does not name emits
 * it through `unmapped` / `nativeEvent`, where it stays VISIBLE — never coerced
 * into a neighbouring state, never silently dropped.
 *
 * Built ONLY from real events. It holds no wrapper-derived value (nothing from
 * `sending`, the audio floor, or playback), so the activity surface that reads
 * it cannot show a synthesized "mood" or the room's audio state.
 */
export type SessionRuntimeState = {
  turnId?: string;
  activity: { thought?: string; tool?: ToolActivity } | null;
  /** Latest progress line; retained separately so it participates in the T3 live edge. */
  progress: string | null;
  /** The turn's FULL reasoning stream, verbatim, accumulated from thought
   * deltas (Hermes faces/traces, Claude extended thinking, Codex reasoning).
   * Turn-scoped: cleared at turn START so the finished turn stays readable. */
  thoughtLog: string;
  plan: { text: string; status: string }[] | null;
  usage: {
    /** The runtime's own numbers, under the runtime's own names. */
    inputTokens?: number;
    cachedInputTokens?: number;
    cacheCreationInputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    contextWindowTokens?: number;
    costUsd?: number;
    /** Computed by an adapter from the numbers above, named so a reader can
     *  tell whose figure is whose. `totalTokens` is simply absent where a
     *  runtime publishes no total of its own. */
    inputTokensWithCache?: number;
    totalTokensComputed?: number;
    contextUsedTokens?: number;
  } | null;
  /** Delegation tree, ordered by first appearance. Turn-scoped. */
  subagents: SubagentNode[];
  notices: { level: 'info' | 'warn'; code?: string; text: string }[];
  /**
   * Native events Fire does not model — surfaced WHOLE, never silently
   * dropped and never reduced to a name. Recognising an event earns it a
   * tailored lane above; not recognising it must not make it disappear.
   */
  unmapped: { method: string; payload?: unknown }[];
  terminalReason: 'complete' | 'cancelled' | 'error' | null;
  nativeEvent: NativeEventEnvelope | null;
  lifecycle: (LifecycleEnvelope & { message?: string }) | null;
  identity: {
    profile: string;
    agentName: string;
    accentIntent: 'warm' | 'cool' | 'crimson' | 'neutral';
    responseLabel?: string;
    toolPrefix?: string;
  } | null;
  /** Requested intent, effective execution, and real action phase timings. */
  inference: {
    phase: 'ready' | 'first_output' | 'terminal';
    requestId: string;
    correlationId: string;
    requestedIntent: {
      kind: 'auto' | 'guidance' | 'explicit';
      provider?: string;
      model?: string;
    };
    routeId: string;
    provider: string;
    model: string;
    /** The model the prepared turn carried (`null` = nothing pinned). Absent on a lane that prepares no Agent turn. */
    requestedModel?: string | null;
    /** The exact effort rung the executor sent (`null` = none pinned, nothing sent). */
    requestedEffort?: string | null;
    /**
     * THE AGENT'S ONE CURRENT INFERENCE CHOICE, as it governed this turn — the
     * record's revision and the exact ProviderReport it was authored against,
     * beside its provenance and values (2026-09-03). A picker shows this as
     * "what ran"; it never becomes a selection.
     */
    authoredChoice?: {
      revisionId: string;
      providerReportId?: string | null;
      provider: string;
      runtimeId: string;
      custody: string;
      deviceId: string | null;
      model: string | null;
      effort: string | null;
    };
    selectionReason: string;
    policyProvenance: string[];
    authorizedFallbacks: { provider: string; model: string }[];
    routeResolutionMs: number;
    nativeOpenMs: number;
    firstOutputMs?: number;
    terminalMs?: number;
    terminal?: 'completed' | 'failed' | 'cancelled';
    failure?: { code: string; message: string };
  } | null;
};

export const EMPTY_SESSION_RUNTIME_STATE: SessionRuntimeState = {
  activity: null,
  progress: null,
  thoughtLog: '',
  plan: null,
  usage: null,
  subagents: [],
  notices: [],
  unmapped: [],
  terminalReason: null,
  nativeEvent: null,
  lifecycle: null,
  identity: null,
  inference: null,
};

/** Cap so a marathon turn can't grow the log unbounded in memory. */
const THOUGHT_LOG_CAP = 80_000;

/**
 * Project the runtime-state-affecting events onto SessionRuntimeState. Pure.
 * Other event kinds (text/audio/image/…) don't touch it and return it unchanged
 * — they are transcript/room effects handled by the view model's exhaustive
 * dispatcher. Keep this a faithful 1:1 with the real event fields.
 */
export function projectSessionRuntime(state: SessionRuntimeState, chunk: ChatChunk): SessionRuntimeState {
  state = {
    ...state,
    nativeEvent: chunk.native ?? state.nativeEvent,
    lifecycle: chunk.lifecycle
      ? {
          ...chunk.lifecycle,
          message: chunk.type === 'error' ? chunk.message
            : chunk.type === 'notice' ? chunk.text
            : undefined,
        }
      : state.lifecycle,
  };
  switch (chunk.type) {
    case 'route':
      return {
        ...state,
        inference: {
          phase: chunk.phase,
          requestId: chunk.requestId,
          correlationId: chunk.correlationId,
          requestedIntent: chunk.requestedIntent,
          routeId: chunk.routeId,
          provider: chunk.provider,
          model: chunk.model,
          requestedModel: chunk.requestedModel,
          requestedEffort: chunk.requestedEffort,
          authoredChoice: chunk.authoredChoice,
          selectionReason: chunk.selectionReason,
          policyProvenance: chunk.policyProvenance,
          authorizedFallbacks: chunk.authorizedFallbacks,
          routeResolutionMs: chunk.routeResolutionMs,
          nativeOpenMs: chunk.nativeOpenMs,
          firstOutputMs: chunk.phase === 'first_output'
            ? chunk.elapsedMs
            : state.inference?.firstOutputMs,
          terminalMs: chunk.phase === 'terminal'
            ? chunk.elapsedMs
            : state.inference?.terminalMs,
          terminal: chunk.terminal,
          failure: chunk.failure,
        },
      };
    case 'progress':
      return { ...state, progress: chunk.description };
    case 'notice':
      return {
        ...state,
        notices: [...state.notices, { level: chunk.level, code: chunk.code, text: chunk.text }],
      };
    case 'thought': {
      // Hermes emits whole status lines (long, self-contained); Claude/Codex
      // emit token deltas. Whole lines get a newline separator so they stack;
      // token deltas append verbatim so the stream reads as written.
      const isWholeLine = chunk.delta.length > 40 && !state.thoughtLog.endsWith('\n');
      const sep = state.thoughtLog && isWholeLine ? '\n' : '';
      const log = (state.thoughtLog + sep + chunk.delta).slice(-THOUGHT_LOG_CAP);
      return {
        ...state,
        thoughtLog: log,
        activity: { ...(state.activity ?? {}), thought: chunk.delta },
      };
    }
    case 'tool':
      return {
        ...state,
        activity: {
          thought: state.activity?.thought,
          tool: {
            kind: chunk.kind,
            title: chunk.title,
            path: chunk.path,
            status: chunk.status,
            phase: chunk.phase,
            context: chunk.context,
            summary: chunk.summary,
            durationS: chunk.durationS,
          },
        },
      };
    case 'plan':
      return { ...state, plan: chunk.entries };
    case 'usage':
      return {
        ...state,
        usage: {
          inputTokens: chunk.inputTokens,
          cachedInputTokens: chunk.cachedInputTokens,
          cacheCreationInputTokens: chunk.cacheCreationInputTokens,
          outputTokens: chunk.outputTokens,
          totalTokens: chunk.totalTokens,
          contextWindowTokens: chunk.contextWindowTokens,
          costUsd: chunk.costUsd,
          inputTokensWithCache: chunk.inputTokensWithCache,
          totalTokensComputed: chunk.totalTokensComputed,
          contextUsedTokens: chunk.contextUsedTokens,
        },
      };
    case 'subagent': {
      // Upsert by id (id-less legacy emitters get a synthetic flat slot).
      const id = chunk.id ?? `flat_${state.subagents.length}`;
      const existing = state.subagents.find((n) => n.id === id);
      const merged: SubagentNode = {
        id,
        parentId: chunk.parentId ?? existing?.parentId,
        depth: chunk.depth ?? existing?.depth,
        goal: chunk.goal ?? existing?.goal,
        model: chunk.model ?? existing?.model,
        taskIndex: chunk.taskIndex ?? existing?.taskIndex,
        taskCount: chunk.taskCount ?? existing?.taskCount,
        phase: chunk.phase,
        lastText: chunk.text ?? existing?.lastText,
        toolName: chunk.toolName ?? existing?.toolName,
        status: chunk.status ?? existing?.status,
        summary: chunk.summary ?? existing?.summary,
        durationS: chunk.durationS ?? existing?.durationS,
        inputTokens: chunk.inputTokens ?? existing?.inputTokens,
        outputTokens: chunk.outputTokens ?? existing?.outputTokens,
        costUsd: chunk.costUsd ?? existing?.costUsd,
        filesRead: chunk.filesRead ?? existing?.filesRead,
        filesWritten: chunk.filesWritten ?? existing?.filesWritten,
      };
      return {
        ...state,
        subagents: existing
          ? state.subagents.map((n) => (n.id === id ? merged : n))
          : [...state.subagents, merged],
      };
    }
    case 'raw':
      return {
        ...state,
        // EVERY OCCURRENCE, IN ORDER. This deduplicated by method — first
        // into a `string[]`, then, when the payload started riding along,
        // still by method alone — so the SECOND event of a method was
        // discarded along with its different body. Two `codex:item.started`
        // events are two pieces of work, not one repeated word. A list of
        // event types is not a record of events.
        unmapped: [...state.unmapped, { method: chunk.method, payload: chunk.payload }],
      };
    case 'error':
      // An error is a state transition of the session, not only a message to
      // render (ADR-0081 §2). The session records its OWN failure, so every
      // surface — rail, pane, badge — derives `failed` from one place.
      return { ...state, terminalReason: 'error' };
    case 'done':
      return { ...state, terminalReason: chunk.reason ?? 'complete' };
    case 'identity':
      return {
        ...state,
        identity: {
          profile: chunk.profile,
          agentName: chunk.agentName,
          accentIntent: chunk.accentIntent,
          responseLabel: chunk.responseLabel,
          toolPrefix: chunk.toolPrefix,
        },
      };
    default:
      return state;
  }
}

/** Clear transient activity (e.g. at turn start, or on turn end). */
export function clearActivity(state: SessionRuntimeState): SessionRuntimeState {
  return { ...state, activity: null, progress: null };
}

/** Clear everything scoped to ONE turn (activity + the delegation tree + the
 * reasoning log). Called at turn START — the finished turn's tree and
 * thinking stay readable until the operator sends again. Plan/usage persist
 * (the provider's own session truths). */
export function clearTurnScoped(state: SessionRuntimeState): SessionRuntimeState {
  return {
    ...state,
    turnId: undefined,
    activity: null,
    progress: null,
    subagents: [],
    thoughtLog: '',
    notices: [],
    terminalReason: null,
    nativeEvent: null,
    lifecycle: null,
    inference: null,
  };
}
