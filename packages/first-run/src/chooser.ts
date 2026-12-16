// fire: the chooser's answer, read from the engine. The user picks the languages they need and the ones that are nice to
// have; that meets the machine's memory and gives the options for both transcriber and voice generator. They can
// download all, mix and match, or press 'optimize for me' for the best set for their selections. The rule lives in one place, the engine
// (engine/fire_engine/first_run.py, GET /api/first-run/chooser, over the catalog engine/fire_engine/box_catalog.json):
// this file only names the answer's shape and asks for it.
import { engineFetch, engineJson, engineRequest, failedRequest, requestLine } from '@elmo/orca-client/request-error';
import type { Fetch } from './voice-set';
import type { VoiceChoice } from './frames';

export type Want = 'need' | 'nice';
/** Setup's presets, cumulative, shown as Small (light: the core, the ears, Kitten), Medium
 *  (standard: + Chatterbox), Large (premium: + Fish), All (every box Fire offers). The engine holds the rules
 *  (box_catalog.preset). */
export type Preset = 'light' | 'standard' | 'premium' | 'all';
export type Mode = Preset | 'optimize' | 'mine';
export const PRESETS: readonly Preset[] = ['light', 'standard', 'premium', 'all'];

export function isPreset(mode: Mode | null): mode is Preset {
  return PRESETS.includes(mode as Preset);
}

/** A language as the chooser offers it, and what the pick hears and speaks it with. */
export type ChooserLanguage = Readonly<{
  id: string;
  code: string;
  /** In its own words ("Svenska"). */
  name: string;
  english: string;
  /** One of the Mac's own languages. */
  mac: boolean;
  localSpeech?: boolean;
  want: Want | null;
  ears: string | null;
  voice: string | null;
  /** The boxes that would hear it and those that would speak it (its fallback's voice counts). */
  hears?: readonly string[]; speaks?: readonly string[];
}>;

/** A box of the catalog, as one option: built (downloadable) or coming. */
export type ChooserOption = Readonly<{
  id: string;
  kind: 'ears' | 'voice' | string;
  label: string;
  built: boolean;
  coming: boolean;
  installed: boolean;
  /** In the pick; `used`: it serves one of the chosen languages best. */
  picked: boolean;
  requires?: readonly string[];
  remainingBytes?: number;
  cached?: boolean;
  /** What stops it on this machine, in the engine's words (a program Windows can't start): it can still be ticked,
   *  and then nothing downloads. Never its memory: that is `fits`. */
  installError?: string;
  /** Installed by Fire (its receipt names the files it placed): page one offers Remove. An adopted install never. */
  removable?: boolean;
  used: boolean;
  rank: number;
  /** The chosen languages it covers (ids), and how well ("ok", "slips", "weak", "listed"). */
  covers: readonly string[];
  grades: Readonly<Record<string, string>>;
  download: string;
  downloadGb: number;
  memory: string;
  memoryGb: number;
  /** "71 ms a turn" / "starts in 0.8 s" */
  speed: string;
  clones: boolean;
  voices: string | null;
  licence: string;
  licenceLine: string | null;
  line: string;
  /** It fits the allowance on its own (a guide, never a lock); else `fitLine` says by how much. */
  fits: boolean;
  fitLine: string | null;
}>;

export type Choice = Readonly<{
  /** The boxes serving the chosen languages, best first. */
  ears: readonly string[];
  voices: readonly string[];
  /** The box Voice settings takes from the pick, and the chats' language: the user's choice, else the system's, else
   *  English, whatever the languages ticked (`languageChosen`: the user chose it). */
  pipeline: string | null;
  language: string | null;
  languageChosen?: boolean;
  /** What is still to download (null: nothing), and which boxes. */
  download: string | null;
  downloadGb: number;
  downloads: readonly string[];
  /** What is loaded at once, against half the Mac. */
  peak: string;
  peakGb: number;
  fits: boolean;
  /** Chosen languages a side doesn't cover. */
  missing: readonly Readonly<{ id: string; ears: boolean; voice: boolean }>[];
}>;

/** How much of the Mac to use: a few steps (conservative, medium, big, unlimited; shown as Small, Medium, Large, All),
 *  each a share of its memory. */
export type Level = Readonly<{ id: string; label: string; budget: string; budgetGb: number }>;

/** The languages that come with alpha's add-on, the box that brings them, and whether it is on. `ticked`: setup's box as
 *  the page opens (the person's choice, else by the machine's languages). */
export type LanguageAddOn = Readonly<{ codes: readonly string[]; languages: readonly string[]; box: string; on: boolean; installed: boolean; ticked: boolean }>;

export type ChooserAnswer = Readonly<{
  mac: Readonly<{ chip: string; memoryGb: number; languages: readonly string[] }>;
  /** What the chosen level lets speech use. */
  budget: string;
  budgetGb: number;
  level: string;
  explicitBudgetGb?: number | null;
  installation?: Readonly<{
    coreInstalled?: boolean; presentRuntimes?: readonly string[]; ids: readonly string[]; bytes: number; runtimes: readonly string[]; error?: string;
    /** What the missing environments download (measured per platform), and that plus `bytes`: one total. */
    runtimeBytes?: number; totalBytes?: number;
    localRows?: readonly Readonly<{ id: string; label: string; bytes: number | null }>[];
    rows: readonly Readonly<{ id: string; label: string; bytes: number; components?: readonly string[] }>[];
  }>;
  levels: readonly Level[];
  need: readonly string[];
  nice: readonly string[];
  /** The preset the engine applied: Small moves up to Medium for a language it has no voice for. */
  mode: Mode;
  /** Chosen languages spoken with their fallback's voice (Português (Portugal) without VoxCPM2: Brazil's). */
  held?: readonly string[];
  /** One plain line each: what was moved, and what a held language's own accent needs. */
  notices?: readonly string[];
  /** Alpha: its voice choices for these languages, how each runs on this machine (engine/fire_engine/editions.json);
   *  null in dev. */
  voiceChoices?: readonly VoiceChoice[] | null;
  /** Alpha: the boxes the first press brings by itself, whatever the choice; none after it. */
  firstBoxes?: readonly string[];
  /** Alpha: its language add-on (engine/fire_engine/language_addon.py); null where there is none. */
  languageAddOn?: LanguageAddOn | null;
  /** Alpha: how the pick runs on this machine, by its memory at once (editions.runs). */
  runs?: 'well' | 'slowly' | 'no' | null;
  languages: readonly ChooserLanguage[];
  optimized: readonly string[];
  picked: readonly string[];
  options: readonly ChooserOption[];
  choice: Choice;
}>;

export type ChooserAsk = Readonly<{
  /** null: let the engine preselect (what was chosen last time, else the Mac's own language as needed). */
  need?: readonly string[] | null;
  nice?: readonly string[] | null;
  /** How much of the Mac to use; null: what was chosen last time, else medium. */
  level?: string | null;
  inventory?: boolean;
  budgetGb?: number | null;
  mode?: Mode;
  picked?: readonly string[];
  pipeline?: string | null;
  memoryGb?: number | null;
  /** Alpha: the whole of Light or Better on this machine, instead of a pick of boxes, with the language add-on or without. */
  voice?: string; addOn?: boolean;
}>;

export function chooserQuery({ need, nice, level, mode, picked, pipeline, memoryGb, budgetGb, inventory, voice, addOn }: ChooserAsk): string {
  const query = new URLSearchParams();
  if (need != null) query.set('need', need.join(','));
  if (nice != null) query.set('nice', nice.join(','));
  if (inventory === false) query.set('inventory', 'false');
  if (level) query.set('level', level);
  if (budgetGb != null) query.set('budgetGb', String(budgetGb));
  if (mode) query.set('mode', mode);
  if (mode === 'mine' && picked) query.set('picked', picked.join(','));
  if (pipeline) query.set('pipeline', pipeline);
  if (memoryGb != null) query.set('memoryGb', String(memoryGb));
  if (voice) query.set('voice', voice);
  if (addOn != null) query.set('addOn', String(addOn));
  return query.size ? `?${query}` : '';
}

export async function fetchChooser(ask: ChooserAsk, fetcher: Fetch = fetch, signal?: AbortSignal): Promise<ChooserAnswer> {
  const label = 'Reading the language choices';
  const path = `/api/first-run/chooser${chooserQuery(ask)}`;
  const response = await engineFetch(label, fetcher, path, { signal });
  if (!response.ok) throw await failedRequest(label, requestLine(undefined, path), response);
  return engineJson<ChooserAnswer>(label, path, undefined, response);
}

/** The languages to support and download, kept for next time. Never a chat's language or voice. */
export async function saveLanguages(body: { need: readonly string[]; nice: readonly string[]; level?: string | null; budgetGb?: number; models?: readonly string[]; languageAddOn?: boolean }, fetcher: Fetch = fetch): Promise<void> {
  await engineRequest('Saving the languages', fetcher, '/api/first-run/language', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }, { needsOk: true });
}

/** The language add-on's languages, offered from here on or not (no download of its own). */
export async function turnLanguageAddOn(on: boolean, fetcher: Fetch = fetch): Promise<void> {
  await engineRequest('Saving the languages', fetcher, '/api/language-add-on', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on }),
  }, { needsOk: true });
}

/** Apply one gesture at once. Existing picks keep their order and their original priority. */
export function selectLanguages(need: readonly string[], nice: readonly string[], ids: readonly string[], selected: boolean) {
  const changed = new Set(ids);
  if (!selected) return { need: need.filter((id) => !changed.has(id)), nice: nice.filter((id) => !changed.has(id)) };
  return { need: [...need, ...[...changed].filter((id) => !need.includes(id) && !nice.includes(id))], nice: [...nice] };
}

/** The pick hears and speaks every needed language within the allowance. Advice only: nothing waits on it. */
export function fitsSelection(answer: ChooserAnswer): boolean {
  return answer.choice.fits && (!answer.need.length || !!answer.choice.pipeline)
    && answer.languages.every((row) => row.want !== 'need' || (row.ears && row.voice));
}

/** What adding each language would need, in one plain line, tested in the current preset (Light otherwise) and
 *  allowance: the engine's line for one it speaks with its fallback's voice (Português (Portugal) without VoxCPM2), else,
 *  where the pick would go over the allowance, its memory and download. Advice only: every language
 *  stays pickable. */
export async function languageAdvice(answer: ChooserAnswer, fetcher: Fetch, signal: AbortSignal): Promise<Map<string, string>> {
  const { level, mac, need, nice, languages } = answer;
  const mode: Preset = isPreset(answer.mode) ? answer.mode : 'light';
  const advice = new Map<string, string>();
  for (const language of languages) {
    if (language.want) continue;
    const candidate = await fetchChooser({ inventory: false, level, budgetGb: answer.explicitBudgetGb, memoryGb: mac.memoryGb, mode, need: [...need, language.id], nice }, fetcher, signal);
    const held = candidate.held?.includes(language.id) ? candidate.notices?.find((line) => line.startsWith(language.name)) : undefined;
    if (held) advice.set(language.id, held);
    else if (!fitsSelection(candidate)) advice.set(language.id, needsLine(candidate));
  }
  return advice;
}

/** What a pick needs, in one line: its memory at once and what it downloads. */
export function needsLine(answer: ChooserAnswer): string {
  return `With your picks: up to ${answer.choice.peak} RAM${answer.choice.download ? `, ${answer.choice.download} download` : ''}`;
}

/** The boxes the pick downloads, as one set (for the progress line and the scene's cue). */
export function pickedBoxes(answer: ChooserAnswer | null): { id: string; kind: string; label: string; sizeGb: number; installed: boolean }[] {
  if (!answer) return [];
  return answer.options.filter((o) => o.picked && o.built)
    .map((o) => ({ id: o.id, kind: o.kind, label: o.label, sizeGb: o.downloadGb, installed: o.installed }));
}

/** Names joined as a sentence lists them: "English", "English and Svenska", "English, Svenska and Dansk". */
export function listed(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}
