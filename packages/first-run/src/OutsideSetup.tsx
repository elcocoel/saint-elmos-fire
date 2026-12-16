// fire: setup done from outside (the engine's outside_setup.py): the person's own AI ran Fire's `setup` command, so no
// page asks anything. This page closes setup if it is open and takes the voice they chose, as setup's own button does.
// Where the person copied the line for their AI on setup's own page, the page stays and shows it happening (FirstRun.tsx).
// It opens no chat, sends nothing and leaves the microphone alone. Draws nothing.
'use client';

import { useEffect, useRef } from 'react';
import { useVoicePreferences } from '@/lib/voice/voice-preferences';
import { watchView } from '@elmo/ui/view-changes';
import { closeSetup, followingHere, forgetAddressFlag, keepOutside, useOutside, useSetupOpen, type Outside } from './setup-store';
import type { Fetch } from './voice-set';

/** Setup's page may be opening by itself as the command arrives (its read was on its way): closed again this long. */
const CLOSING_MS = 3_000;
/** The setup whose voice this machine's page has taken: once, so a voice the person picks later stays. */
const TAKEN_KEY = 'fire.outside-setup.voice';

export function OutsideSetup({ onStart, fetcher = fetch }: {
  /** Setup's page is over: the window's floor may mount. */
  onStart: () => void;
  fetcher?: Fetch;
}) {
  const outside = useOutside();
  useEffect(() => {
    const feed = watchView<Outside | null>('first-run', async () => {
      const response = await fetcher('/api/first-run/outside');
      return response.ok ? await response.json() as Outside : null; // an engine without it, or with the homes off
    }, keepOutside);
    return () => { feed.stop(); keepOutside(null); };
  }, [fetcher]);

  const start = useRef(onStart);
  start.current = onStart;
  const setupOpen = useSetupOpen();
  const arrived = outside?.state === 'going' || (outside?.state === 'done' && !!outside.recent);
  const closeUntil = useRef(0);
  useEffect(() => {
    if (arrived) closeUntil.current = Date.now() + CLOSING_MS;
  }, [arrived]);
  useEffect(() => {
    if (!arrived || Date.now() > closeUntil.current) return; // opened later, it is the person's own press
    if (followingHere()) return; // asked for on the page, so it shows there; the page is the person's to close
    closeSetup();
    forgetAddressFlag();
    start.current();
  }, [arrived, setupOpen]);

  const { speechPipeline, setSpeechPipeline } = useVoicePreferences();
  const voice = useRef(speechPipeline);
  voice.current = speechPipeline;
  const at = outside?.state === 'going' || outside?.state === 'done' ? outside.at : undefined;
  const pipeline = outside?.pipeline;
  useEffect(() => {
    if (!at || !pipeline) return;
    try {
      if (window.localStorage.getItem(TAKEN_KEY) === String(at)) return;
      window.localStorage.setItem(TAKEN_KEY, String(at));
    } catch { /* no storage: it is taken again at the next load */ }
    if (pipeline !== voice.current) setSpeechPipeline(pipeline as typeof speechPipeline);
  }, [at, pipeline, setSpeechPipeline]);

  return null;
}
