// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
import {
  transcriptProjection,
  type TranscriptActivitySnapshot,
  type TranscriptRenderProjection,
} from '@/declared/transcriptProjection';
import type { SessionRuntimeState } from '@/lib/domain/session-runtime-state';
import type { Turn } from '@/lib/domain/types';

function activity(runtime: SessionRuntimeState): TranscriptActivitySnapshot {
  const tool = runtime.activity?.tool;
  const lifecycleNotice =
    runtime.lifecycle &&
    (runtime.lifecycle.terminal ||
      runtime.lifecycle.requiresAction ||
      runtime.lifecycle.phase === 'retrying')
      ? [{
          level: runtime.lifecycle.phase === 'failed' ? 'warn' as const : 'info' as const,
          code: runtime.nativeEvent?.type,
          text: runtime.lifecycle.message ?? runtime.lifecycle.phase,
        }]
      : [];
  return {
    thinking: runtime.thoughtLog || undefined,
    progress: runtime.progress ?? undefined,
    plan: runtime.plan ?? undefined,
    tools: tool
      ? [{
          phase: tool.phase,
          title: tool.title,
          status: tool.status,
          text: tool.context ?? tool.path,
          summary: tool.summary,
        }]
      : [],
    subagents: runtime.subagents.map((node) => ({
      id: node.id,
      phase: node.phase,
      status: node.status,
      goal: node.goal,
      text: node.lastText,
      summary: node.summary,
    })),
    artifactCount: 0,
    notices: [...runtime.notices, ...lifecycleNotice],
    unrecognized: runtime.unmapped.map(({ method, payload }) => ({ method, payload })),
    terminalReason: runtime.terminalReason ?? undefined,
  };
}

export function floorTranscriptProjection(
  turns: Turn[],
  runtime: SessionRuntimeState,
): TranscriptRenderProjection {
  return transcriptProjection({
    rows: turns.map((turn) => ({
      id: turn.id,
      source: 'live',
      role: turn.speaker === 'operator' ? 'operator' : 'assistant',
      content: turn.content,
      speaker: turn.speaker === 'operator' ? undefined : turn.speaker.endpoint,
      complete: turn.complete,
      artifactCount: turn.artifacts?.length ?? 0,
      accentIntent: turn.speaker === 'operator' ? 'neutral' : runtime.identity?.accentIntent ?? 'neutral',
    })),
    chunks: [],
    activities: [activity(runtime)],
  });
}

export function boardTranscriptProjection(
  turns: Turn[],
  runtimeBySpeaker: Record<string, SessionRuntimeState>,
): TranscriptRenderProjection {
  return transcriptProjection({
    rows: turns.map((turn) => turn.speaker === 'operator'
      ? {
          id: turn.id,
          source: 'live' as const,
          role: 'operator' as const,
          content: turn.content,
          complete: true,
          artifactCount: 0,
          accentIntent: 'neutral' as const,
        }
      : {
          id: turn.id,
          source: 'live' as const,
          role: 'assistant' as const,
          speaker: turn.speaker.endpoint,
          content: turn.content,
          complete: turn.complete,
          artifactCount: turn.artifacts?.length ?? 0,
          accentIntent: runtimeBySpeaker[turn.speaker.endpoint]?.identity?.accentIntent ?? 'neutral',
        }),
    chunks: [],
    activities: Object.values(runtimeBySpeaker).map(activity),
  });
}
