// fire: the set a Mac downloads for a language, read from the engine.
// The rule lives in one place, the engine
// (engine/fire_engine/first_run.py, GET /api/first-run): the Mac sensed (chip, memory, its own languages), the languages it
// can run, and for each the ears that hear it and the voice that speaks it among those that fit, sizes and all. The
// ears per language are the engine's data (chat_speech.HEARS), so the recogniser matrix changes them there alone.
// This file only names the answer's shape and reads it.

import { engineFetch, engineJson, failedRequest, requestLine, type Fetch } from '@elmo/orca-client/request-error';
import type { VoiceChoice } from './frames';

export type { Fetch };

/** One box of a set: Ears (the recogniser) or Voice (the speech engine), as Voice settings lists it. */
export type SetBox = Readonly<{ id: string; kind: 'ears' | 'voice' | string; label: string; sizeGb: number; installed: boolean }>;

export type VoiceSet = Readonly<{
  ears: string;
  voice: string;
  /** "Parakeet + Chatterbox" */
  name: string;
  /** The box the engine serves for the pair (Voice settings' pick). */
  pipeline: string;
  boxes: readonly SetBox[];
  sizeGb: number;
  /** "4.8 GB", the way Voice settings writes a size. */
  size: string;
  /** What is still to download (null: nothing). */
  download: string | null;
  downloadGb: number;
  installed: boolean;
  /** The box the user has now, kept as it is (an existing install). */
  current: boolean;
}>;

/** A language of the welcome: the voice registry's group, the name it is shown in, the engine's code, its English
 *  name, and the set this Mac runs it with. Only the languages this Mac can run are listed. */
export type Language = Readonly<{ group: string; name: string; code: string; english: string; set: VoiceSet }>;

/** A Mac as the first run senses it: its chip, its memory and its languages in the order of its settings. */
export type Mac = Readonly<{ chip: string; memoryGb: number; languages: readonly string[] }>;

export type FirstRunPlan = Readonly<{
  /** Nothing connected and no box installed: the first run opens by itself. */
  fresh: boolean;
  manualModels?: readonly string[] | null;
  mac: Mac;
  pipeline: string | null;
  /** The language picked for the user (a group), or null when this Mac can run none. */
  language: string | null;
  /** The language the chats speak now (a code). */
  speechLanguage: string;
  languages: readonly Language[];
  /** The build's edition (engine/fire_engine/editions.json): alpha gets the simple setup and Voice page. */
  edition?: 'alpha' | 'dev';
  /** Alpha's voice choices, Light and Better; null in dev. */
  voiceChoices?: readonly VoiceChoice[] | null;
}>;

/** GET /api/first-run. `pipeline`: the box chosen now (an installed one is kept); `memoryGb`: another Mac's, for the
 *  preview harness. */
export async function fetchFirstRun(
  { pipeline, memoryGb }: { pipeline?: string | null; memoryGb?: number | null } = {},
  fetcher: Fetch = fetch,
  signal?: AbortSignal,
): Promise<FirstRunPlan> {
  const query = new URLSearchParams();
  if (pipeline) query.set('pipeline', pipeline);
  if (memoryGb != null) query.set('memoryGb', String(memoryGb));
  const label = 'Reading the setup plan';
  const path = `/api/first-run${query.size ? `?${query}` : ''}`;
  const response = await engineFetch(label, fetcher, path, { signal });
  if (!response.ok) throw await failedRequest(label, requestLine(undefined, path), response);
  return engineJson<FirstRunPlan>(label, path, undefined, response);
}

export function languageOf(plan: FirstRunPlan | null, group: string | null | undefined): Language | undefined {
  return plan?.languages.find((language) => language.group === group);
}

/** The language picked for the user, else the first this Mac can run. */
export function preselected(plan: FirstRunPlan | null): Language | undefined {
  return languageOf(plan, plan?.language) ?? plan?.languages[0];
}
