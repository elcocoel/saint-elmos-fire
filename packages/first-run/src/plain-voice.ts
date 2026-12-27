// fire: the voice on alpha's setup page: Light or Better, each with what it downloads on this machine, and the language
// add-on beside them. The engine answers for each voice with the add-on and without (first_run.setup_pick), the same
// answer the `setup` command gives, so a tick changes the sizes at once and there is one number. Fire picks one voice by
// itself; a press picks the other. The add-on is ticked by itself where one of the computer's languages needs it, until
// the person says otherwise. Nothing here is saved or downloaded: pressing an app does that.
'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchChooser, type ChooserAnswer, type ChooserLanguage } from './chooser';
import { gb, receiptSize, type VoiceChoice } from './frames';
import { boxesOf, speaks } from './parts';
import type { Fetch, FirstRunPlan } from './voice-set';

export const VOICE_COPY = {
  installed: 'Installed',
  nothing: 'No download',
  size: (size: string) => `${size} download`,
  memory: (size: string) => `${size} RAM`,
  cantRun: 'Likely too heavy for this machine',
  slow: 'Will run slower than a normal conversation',
  noExtra: 'No extra download',
  noLanguage: (name: string) => `Doesn’t speak ${name}`,
} as const;

/** One voice as the page shows it: what it downloads, and the memory it uses (the machine's bar says the same number). */
export type PlainVoice = Readonly<{ id: string; label: string; detail: string; memory?: string; blocked: boolean }>;

const installed = (answer: ChooserAnswer, part: VoiceChoice) => !!answer.options.find((option) => option.id === part.box)?.installed;

/** This machine hasn't the memory for a voice (the engine's `canRun`: editions.runs): its card is greyed and says so
 *  (VOICE_COPY.cantRun), in setup and in Voice settings alike. One that is here already is offered as any other. */
export const tooBig = (part: VoiceChoice | undefined, here: boolean): boolean => part?.canRun === false && !here;

/** What the engine's rating of a voice on this machine (`runs`: editions.runs) says on its card, in setup and in Voice
 *  settings alike. Nothing where it runs well, or is here already. */
export const ratingWords = (part: VoiceChoice | undefined, here: boolean): string | undefined =>
  tooBig(part, here) ? VOICE_COPY.cantRun : part?.runs === 'slowly' && !here ? VOICE_COPY.slow : undefined;

/** The computer's language as the chooser lists it. */
export function ownLanguage(answer: ChooserAnswer): ChooserLanguage | undefined {
  return answer.languages.find((row) => row.code === answer.choice.language) ?? answer.languages.find((row) => row.mac)
    ?? answer.languages.find((row) => row.id === answer.need[0]);
}

/** The languages every choice speaks, in English: those Light's voices are made for, as Light comes with each of them.
 *  The add-on's are its own, ticked or not. */
export function languagesIncluded(answer: ChooserAnswer): string[] {
  const base = (answer.voiceChoices ?? []).filter((part) => part.kind !== 'ears').slice(0, 1);
  const extra = answer.languageAddOn?.codes ?? [];
  return [...new Set(answer.languages.filter((row) => !extra.includes(row.code) && speaks(row, boxesOf(base))).map((row) => row.english))];
}

/** Everything an answer still downloads, the Python packages included. */
const bytesOf = ({ installation, choice }: ChooserAnswer): number => installation?.totalBytes ?? installation?.bytes ?? choice.downloadGb * 1e9;

/** The voice Fire picks: the one in use here, else the one chosen before, else Better where it runs well or the
 *  computer's language needs it, else Light. */
export function pickedVoice(answer: ChooserAnswer, plan: FirstRunPlan, pipeline: string | null): string {
  const voices = (answer.voiceChoices ?? []).filter((part) => part.kind !== 'ears');
  const light = voices[0]!;
  const inUse = plan.fresh ? undefined : voices.find((part) => part.box && pipeline?.startsWith(`${part.box}_`) && installed(answer, part));
  if (inUse) return inUse.id;
  const others = voices.slice(1).filter((part) => part.canRun !== false);
  if (plan.manualModels) return others.find((part) => plan.manualModels!.includes(part.box ?? ''))?.id ?? light.id;
  const own = ownLanguage(answer);
  const better = others.find((part) => part.runs === 'well'
    || (own && !speaks(own, new Set(light.boxes)) && speaks(own, new Set(part.boxes))));
  return (better ?? light).id;
}

function detailOf(answer: ChooserAnswer): string {
  const { installation, choice } = answer;
  const bytes = bytesOf(answer);
  const size = !(installation?.ids ?? choice.downloads).length ? VOICE_COPY.installed
    : bytes > 0 ? VOICE_COPY.size(receiptSize(bytes)) : VOICE_COPY.nothing;
  const own = ownLanguage(answer);
  return own && !speaks(own, new Set(answer.picked)) ? `${VOICE_COPY.noLanguage(own.name)} · ${size}` : size;
}

/** The language add-on as the page shows it: its languages, what it adds to the download, and whether it is ticked. */
export type PlainAddOn = Readonly<{ languages: readonly string[]; detail: string; ticked: boolean;
  /** Its box, where the add-on is what brings it (the computer's own language may need it anyway). */ box?: string }>;

type Choice = Readonly<{ voice: string | null; addOn: boolean | null }>;
const NONE: Choice = { voice: null, addOn: null };
const keyOf = (voice: string, addOn: boolean) => `${voice}${addOn ? '+' : ''}`;

export function usePlainVoice({ open, base, plan, pipeline, memoryGb, fetcher }: {
  open: boolean;
  /** The chooser's first answer, read again as downloads land. */
  base: ChooserAnswer | null;
  plan: FirstRunPlan | null; pipeline: string | null; memoryGb?: number; fetcher: Fetch;
}) {
  const voices = plan?.edition === 'alpha' ? (base?.voiceChoices ?? []).filter((part) => part.kind !== 'ears') : [];
  const extra = base?.languageAddOn ?? null;
  const [answers, setAnswers] = useState<ReadonlyMap<string, ChooserAnswer> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** What the person picked here, and what a setup from outside they asked for here brings (OutsideSetup.tsx). */
  const [chosen, setChosen] = useState<Choice>(NONE);
  const [followed, setFollowed] = useState<Choice>(NONE);
  const boxInUse = useRef(pipeline);
  boxInUse.current = pipeline;
  useEffect(() => {
    if (!open || !base || !voices.length) return;
    const controller = new AbortController();
    const asks = voices.flatMap((part) => (extra ? [false, true] : [false]).map((addOn) => ({ voice: part.id, addOn })));
    Promise.all(asks.map(async ({ voice, addOn }) => [keyOf(voice, addOn),
      await fetchChooser({ voice, ...(extra ? { addOn } : {}), memoryGb }, fetcher, controller.signal)] as const)).then((next) => {
      if (controller.signal.aborted) return;
      setError(null);
      setAnswers(new Map(next));
    }, (failed) => {
      if (!controller.signal.aborted) setError(failed instanceof Error ? failed.message : String(failed));
    });
    return () => controller.abort();
  }, [open, base, memoryGb, fetcher, attempt]); // eslint-disable-line react-hooks/exhaustive-deps -- the voices are the base's

  // Fire's own pick holds while the page is open: a download landing meanwhile never flips it.
  const [own, setOwn] = useState<{ voice: string; addOn: boolean } | null>(null);
  useEffect(() => {
    if (open && plan && base && voices.length && !own) setOwn({ voice: pickedVoice(base, plan, boxInUse.current), addOn: !!extra?.ticked });
  }, [open, plan, base, own]); // eslint-disable-line react-hooks/exhaustive-deps -- the voices are the base's
  const picked = chosen.voice ?? followed.voice ?? own?.voice ?? null;
  const ticked = !!extra && (chosen.addOn ?? followed.addOn ?? own?.addOn ?? extra.ticked);
  const languages = useMemo(() => (base ? languagesIncluded(base) : []), [base]);
  const answerOf = (voice: string | null, addOn = ticked) => (voice && answers?.get(keyOf(voice, addOn))) || null;
  const answer = answerOf(picked);
  const rows: PlainVoice[] = !answers ? [] : voices.map((part) => {
    const here = !!base && installed(base, part);
    const its = answerOf(part.id);
    return { id: part.id, label: part.label, blocked: tooBig(part, here), memory: its ? VOICE_COPY.memory(gb(its.choice.peakGb)) : undefined, detail: ratingWords(part, here) ?? (its ? detailOf(its) : VOICE_COPY.cantRun) };
  });
  const [without, withIt] = [answerOf(picked, false), answerOf(picked, true)];
  const more = without && withIt ? bytesOf(withIt) - bytesOf(without) : 0;
  const addOn: PlainAddOn | undefined = !extra || !without || !withIt ? undefined : {
    languages: extra.languages, ticked, ...(more > 0 ? { box: extra.box } : {}),
    detail: more > 0 ? receiptSize(more) : extra.installed ? VOICE_COPY.installed : VOICE_COPY.noExtra,
  };
  return {
    rows, picked, languages, addOn, /** The chooser's answer for the voice and the add-on chosen: what an app's press saves and downloads. */ answer,
    /** The person picked it here, on this page. */ byPerson: chosen.voice !== null || chosen.addOn !== null,
    error,
    pick: (voice: string) => setChosen((was) => ({ ...was, voice })),
    tick: () => setChosen((was) => ({ ...was, addOn: !ticked })),
    /** A setup from outside, asked for on this page, chose these: the page shows them, until the person picks again. */
    follow: (choice: Choice) => { setChosen(NONE); setFollowed(choice); },
    retry: () => { setError(null); setAttempt((n) => n + 1); },
    /** Setup ran to its end: the next opening picks afresh. */
    reset: () => { setChosen(NONE); setFollowed(NONE); setOwn(null); },
  };
}
