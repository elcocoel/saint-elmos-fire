// Lifted from: Saint Elmo Systems
// Mode: verbatim-partial
// Modifications: 1. DEFAULT_SPEECH_PIPELINE = 'kitten_unified_pvad' (Fire: 'parakeet_kokoro', not served by Fire): Nemotron Unified with Kitten, the light voice the first launch downloads.
'use client';

import { useEffect, useState } from 'react';
import type { SpeechPipeline } from './audio-session';

export type SpeechPipelineComponent = { id: string; service: string };
export type SpeechPipelineDescriptor = {
  id: SpeechPipeline;
  label: string;
  description: string;
  components: SpeechPipelineComponent[];
};
export type SpeechPipelineCatalogState = {
  pipelines: SpeechPipelineDescriptor[];
  error: string | null;
  loading: boolean;
  retry: () => void;
};

export const DEFAULT_SPEECH_PIPELINE: SpeechPipeline = 'kitten_unified_pvad';

export function normalizeSpeechPipelineCatalog(value: unknown): SpeechPipelineDescriptor[] {
  if (!value || typeof value !== 'object') {
    throw new Error('Invalid speech pipeline catalog');
  }
  const rows = (value as { pipelines?: unknown }).pipelines;
  if (!Array.isArray(rows)) {
    throw new Error('Invalid speech pipeline catalog');
  }
  const normalized = rows.flatMap((row): SpeechPipelineDescriptor[] => {
    if (!row || typeof row !== 'object') return [];
    const item = row as Record<string, unknown>;
    if (
      typeof item.id !== 'string' || !item.id ||
      typeof item.label !== 'string' || !item.label ||
      typeof item.description !== 'string'
    ) return [];
    const components = Array.isArray(item.components)
      ? item.components.flatMap((component): SpeechPipelineComponent[] => {
          if (!component || typeof component !== 'object') return [];
          const candidate = component as Record<string, unknown>;
          return typeof candidate.id === 'string' && typeof candidate.service === 'string'
            ? [{ id: candidate.id, service: candidate.service }]
            : [];
        })
      : [];
    return [{ id: item.id, label: item.label, description: item.description, components }];
  });
  if (!normalized.length) {
    throw new Error('Empty speech pipeline catalog');
  }
  return normalized;
}

export async function loadSpeechPipelineCatalog(): Promise<SpeechPipelineDescriptor[]> {
  const response = await fetch('/api/speech-pipelines');
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return normalizeSpeechPipelineCatalog(await response.json());
}

export function useSpeechPipelineCatalog(): SpeechPipelineCatalogState {
  const [pipelines, setPipelines] = useState<SpeechPipelineDescriptor[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    void loadSpeechPipelineCatalog().then((next) => {
      if (!active) return;
      setPipelines(next);
      setLoading(false);
    }).catch((reason: unknown) => {
      if (!active) return;
      setPipelines([]);
      setError(reason instanceof Error ? reason.message : String(reason));
      setLoading(false);
    });
    return () => { active = false; };
  }, [attempt]);

  return {
    pipelines,
    error,
    loading,
    retry: () => setAttempt((current) => current + 1),
  };
}
