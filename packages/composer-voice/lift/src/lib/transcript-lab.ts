// Lifted from: Saint Elmo Systems
// Mode: verbatim
// Modifications: none
'use client';

import { useSyncExternalStore } from 'react';

export type TranscriptRenderer = 'reference' | 'sovereign';
export type TranscriptLabSnapshot = 'off' | TranscriptRenderer;

const TRANSCRIPT_LAB_CHANGE_EVENT = 'fire:transcript-lab-change';

export function resolveTranscriptLab(search: string): TranscriptLabSnapshot {
  const params = new URLSearchParams(search);
  if (params.get('transcriptLab') !== '1') return 'off';
  return params.get('transcriptRenderer') === 'sovereign' ? 'sovereign' : 'reference';
}

/** Approved production transcript mounts are sovereign; the explicit parity
 * lab retains the reference renderer as a reversible comparison surface. */
export function resolveProductionTranscriptRenderer(snapshot: TranscriptLabSnapshot): TranscriptRenderer {
  return snapshot === 'reference' ? 'reference' : 'sovereign';
}

function currentTranscriptLab(): TranscriptLabSnapshot {
  return resolveTranscriptLab(window.location.search);
}

function serverTranscriptLab(): TranscriptLabSnapshot {
  return 'off';
}

function subscribeTranscriptLab(onChange: () => void): () => void {
  window.addEventListener('popstate', onChange);
  window.addEventListener(TRANSCRIPT_LAB_CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener('popstate', onChange);
    window.removeEventListener(TRANSCRIPT_LAB_CHANGE_EVENT, onChange);
  };
}

export function useTranscriptLab(): {
  enabled: boolean;
  renderer: TranscriptRenderer;
} {
  const snapshot = useSyncExternalStore(
    subscribeTranscriptLab,
    currentTranscriptLab,
    serverTranscriptLab,
  );
  return {
    enabled: snapshot !== 'off',
    renderer: snapshot === 'sovereign' ? 'sovereign' : 'reference',
  };
}

export function selectTranscriptRenderer(renderer: TranscriptRenderer): void {
  if (typeof window === 'undefined') return;
  if (resolveTranscriptLab(window.location.search) === 'off') return;

  const url = new URL(window.location.href);
  url.searchParams.set('transcriptRenderer', renderer);
  window.history.replaceState(window.history.state, '', url);
  window.dispatchEvent(new Event(TRANSCRIPT_LAB_CHANGE_EVENT));
}
