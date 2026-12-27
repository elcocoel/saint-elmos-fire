// fire host file: alpha's one Voice page (engine/fire_engine/editions.json). In Voice settings, in place of the voice
// engines list and above "How you speak" and Voice ID (how the microphone listens): the chats' language, Light or Better,
// and every voice for the language, each with its sample, then the user's own ("Add a voice", OwnVoices.tsx) while Better,
// which speaks them, is the one chosen. No engine is named, except Parakeet, the English listener a machine that runs it
// is offered beside the standard one (it hears English; every other language stays with the standard ears). The language and the voice are the ones every chat
// starts with ("All chats", POST /api/chats/{id}/speech with scope 'all'); a chat's own pick in its chip stays its own.
// Light or Better sets Fire's speech pipeline as a voice-engine row does (VoiceBoxes.tsx): the row's `select`, or its
// download when it isn't here yet. The dev edition keeps the full list.
// The layout approved 20 Dec (voice-boxes.css): Voice ID leads the dialog, and under it, in their own slot
// (VoiceBoxesInSettings), the English listener and the user's own voices; then How you speak; then this card: Quality,
// the language add-on, the language (the voice picker's own selector, VoiceLanguagePicker) and the voices in a bounded
// two-column list (the voice picker's rows, VoiceRow); then the microphone and playback, and Run setup again. A choice
// and its two options share one line; a row's own line (a download's progress, Parakeet's note) stays the engine's
// words.
'use client';

import { useEffect, useId, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check } from '@phosphor-icons/react';
import { failureOf, type Download, type Failure } from '@elmo/first-run/downloads';
import { FailedLine } from '@elmo/first-run/FailedLine';
import { fetchChooser, turnLanguageAddOn } from '@elmo/first-run/chooser';
import { ratingWords, tooBig, VOICE_COPY } from '@elmo/first-run/plain-voice';
import { ChoiceCard } from '@elmo/first-run/ChoiceCard';
import { gb, type VoiceChoice as SetupChoice } from '@elmo/first-run/frames';
import { OwnVoices } from './OwnVoices';
import { secondaryOf, VoiceLanguagePicker, VoiceRow } from './ChatVoicePicker';
import { useChatSpeech, useVoicePreview, voicesFor } from './voice-per-chat';
import type { VoiceBoxes, VoiceBoxRow } from './VoiceBoxes';

export type VoiceChoice = Readonly<{ id: string; label: string; preset: string; voice: string }>;

export const ALPHA_VOICE_COPY = {
  title: 'Voice',
  language: 'Language',
  quality: 'Quality',
  voice: 'Voice',
  installed: 'Installed',
  download: (size: string) => `Download · ${size}`,
  noVoices: 'Its voices arrive with the download.',
  noVoice: 'No voice yet',
  play: (name: string) => `Play ${name}`,
  stop: (name: string) => `Stop ${name}`,
  noChat: 'Open a chat to choose its language and voice.',
  listener: 'English listener',
  standard: 'Standard',
  parakeet: 'Parakeet',
  addOn: 'Language add-on',
  fetch: 'Download',
  parakeetLine: 'English only. Other languages keep Standard.',
  own: 'Your voices',
} as const;

/** The engine that speaks the user's own recordings is here and chosen. */
export const speaksOwn = (data: VoiceBoxes): boolean =>
  data.voice === 'chatterbox' && data.boxes.some((row) => row.id === 'chatterbox' && row.installed);

function Row({ chosen, disabled, name, line, onPick, action, describedBy, under }: {
  chosen: boolean; disabled?: boolean; name: string; line?: string | null; onPick: () => void; action?: ReactNode;
  /** Its line drawn under the whole choice instead (the English listener's). */ describedBy?: string;
  /** Drawn under the row, across it. */ under?: ReactNode;
}) {
  return (
    <div className="fm-voice-box" data-installed="true">
      <div className="fm-voice-box-row">
        <button type="button" className="fm-voice-box-pick" aria-pressed={chosen} disabled={disabled} onClick={onPick}
          aria-describedby={describedBy}>
          <span className="fm-voice-box-mark" aria-hidden="true">{chosen ? <Check /> : null}</span>
          <span className="fm-voice-box-body">
            <span className="fm-voice-box-head"><span className="fm-voice-box-name">{name}</span></span>
            {line ? <span className="fm-voice-box-line">{line}</span> : null}
          </span>
        </button>
        {action}
      </div>
      {under}
    </div>
  );
}

/** The English listener: the standard ears (v1's pair) or Parakeet, which hears English while every other language
 *  stays with the standard pair (fire_engine/chat_speech.py). Shown only where this machine has both rows and can run
 *  Parakeet. Picking one sets Fire's speech pipeline with the voice kept, as a voice-engine row does. */
export function EnglishListener({ data, pending, onPick, onFetch, onCancel, downloads, errors = {}, downloadLine }: {
  data: VoiceBoxes; pending: boolean; onPick: (pipeline: string) => void; onFetch: (id: string) => void;
  onCancel: (id: string) => void; downloads: readonly Download[]; errors?: Readonly<Record<string, Failure>>; downloadLine: (download: Download) => string;
}) {
  const lineId = useId();
  const standard = data.boxes.find((row) => row.id === 'unified');
  const parakeet = data.boxes.find((row) => row.id === 'parakeet');
  if (!standard || !parakeet || parakeet.locked) return null;
  const onParakeet = data.ears === 'parakeet';
  const running = (row: VoiceBoxRow) => (row.installed ? null
    : downloads.find((d) => d.id === row.id && d.state !== 'ready' && d.state !== 'failed') ?? null);
  const download = running(parakeet) ?? running(standard);
  const failed = (row: VoiceBoxRow) => (row.installed ? null : errors[row.id] ?? failureOf(downloads.find((d) => d.id === row.id)));
  const failure = download ? null : failed(parakeet) ?? failed(standard);
  // A listener that isn't here is never shown as chosen: its row offers its download, as Light's and Better's do.
  const fetchOf = (row: VoiceBoxRow) => (row.installed ? null : (
    <button type="button" className="fm-overlay-control fm-voice-box-download" onClick={() => (running(row) ? onCancel(row.id) : onFetch(row.id))}>
      {running(row) ? 'Cancel' : ALPHA_VOICE_COPY.download(row.size)}
    </button>
  ));
  const line = download ? downloadLine(download) : parakeet.installed ? ALPHA_VOICE_COPY.parakeetLine
    : parakeet.memoryNote ?? ALPHA_VOICE_COPY.parakeetLine;
  // The choice and its two options on one line, wrapping where they don't fit; Parakeet's line (its note, its
  // download, or why that failed) under them.
  return (
    <div className="fm-alpha-voice-pair fm-alpha-voice-listener">
      <h4 className="fm-alpha-voice-label">{ALPHA_VOICE_COPY.listener}</h4>
      <div className="fm-alpha-voice-options">
        <Row chosen={standard.installed && (!onParakeet || !parakeet.installed)} disabled={pending} name={ALPHA_VOICE_COPY.standard}
          onPick={() => (standard.installed ? onPick(standard.select) : onFetch(standard.id))} action={fetchOf(standard)} />
        <Row chosen={onParakeet && parakeet.installed} disabled={pending} name={ALPHA_VOICE_COPY.parakeet} describedBy={lineId}
          onPick={() => (parakeet.installed ? onPick(parakeet.select) : onFetch(parakeet.id))}
          action={fetchOf(parakeet)} />
      </div>
      {failure ? <FailedLine card id={lineId} className="fm-alpha-voice-line" failure={failure} press={ALPHA_VOICE_COPY.fetch} />
        : <p id={lineId} className="fm-voice-box-line fm-alpha-voice-line" aria-live={download ? 'polite' : undefined}>{line}</p>}
    </div>
  );
}

/** The language add-on (engine/fire_engine/language_addon.py), for a person who left it out of setup: pressed, its
 *  languages join the ones above, and the listener that hears them downloads where it isn't here. Pressed again, they
 *  are no longer offered; a chat already in one keeps it, and no file is removed. */
export function LanguageAddOnRow({ data, onFetch, onCancel, downloads, errors = {}, downloadLine, onChanged, turn = turnLanguageAddOn }: {
  data: VoiceBoxes; onFetch: (id: string) => void; onCancel: (id: string) => void; downloads: readonly Download[];
  errors?: Readonly<Record<string, Failure>>; downloadLine: (download: Download) => string; onChanged: () => void; turn?: (on: boolean) => Promise<void>;
}) {
  const addOn = data.languageAddOn;
  const [on, setOn] = useState(!!addOn?.on);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setOn(!!addOn?.on), [addOn]);
  const row = addOn ? data.boxes.find((item) => item.id === addOn.box) : undefined;
  if (!addOn || !row) return null;
  const here = addOn.installed || row.installed;
  const download = here ? null : downloads.find((d) => d.id === row.id) ?? null;
  const going = !!download && download.state !== 'ready' && download.state !== 'failed';
  const failure = here || going ? null : errors[row.id] ?? failureOf(download);
  const set = async (next: boolean) => {
    setPending(true);
    setError(null);
    try {
      await turn(next);
      setOn(next);
      if (next && !here && !going) onFetch(row.id);
      onChanged();
    } catch (failed) {
      setError(failed instanceof Error ? failed.message : String(failed));
    } finally { setPending(false); }
  };
  return <Row chosen={on} disabled={pending} name={ALPHA_VOICE_COPY.addOn}
    line={error ?? (going && download ? downloadLine(download) : addOn.languages.join(', '))}
    under={failure ? <FailedLine failure={failure} press={ALPHA_VOICE_COPY.fetch} /> : null}
    onPick={() => void set(!on)}
    action={here ? null : (
      <button type="button" className="fm-overlay-control fm-voice-box-download" disabled={pending} onClick={() => (going ? onCancel(row.id) : on ? onFetch(row.id) : void set(true))}>
        {going ? 'Cancel' : ALPHA_VOICE_COPY.download(row.size)}
      </button>
    )} />;
}

/** Each choice as setup's page gets it, by its id: the memory it uses at once, and whether this machine has it at all
 *  (plain-voice.ts, tooBig). Null where the engine didn't answer; missing until it does. */
function useChoiceMemory(choices: readonly VoiceChoice[], addOn?: boolean): Readonly<Record<string, Readonly<{ memory: string; part?: SetupChoice }> | null>> {
  const [answers, setAnswers] = useState<Readonly<Record<string, Readonly<{ memory: string; part?: SetupChoice }> | null>>>({});
  const ids = choices.map((choice) => choice.id).join(',');
  useEffect(() => {
    const controller = new AbortController();
    const keep = (voice: string, its: Readonly<{ memory: string; part?: SetupChoice }> | null) => {
      if (!controller.signal.aborted) setAnswers((was) => ({ ...was, [voice]: its }));
    };
    for (const voice of ids.split(',').filter(Boolean)) {
      fetchChooser({ voice, addOn }, fetch, controller.signal).then(
        ({ choice, voiceChoices }) => keep(voice, { memory: VOICE_COPY.memory(gb(choice.peakGb)), part: voiceChoices?.find((part) => part.id === voice) }),
        () => keep(voice, null), // the card goes without its figure
      );
    }
    return () => controller.abort();
  }, [ids, addOn]);
  return answers;
}

export function AlphaVoice({ data, choices, sessionId, pending, onPick, downloads, errors = {}, onDownload, onCancel, downloadLine, onChanged = () => {}, personal = null }: {
  data: VoiceBoxes; choices: readonly VoiceChoice[]; sessionId: string | null | undefined; pending: boolean;
  onPick: (pipeline: string) => void; downloads: readonly Download[]; errors?: Readonly<Record<string, Failure>>; onDownload: (id: string) => void; onCancel: (id: string) => void;
  downloadLine: (download: Download) => string;
  /** The language add-on was added or taken off: the rows are read again. */ onChanged?: () => void;
  /** The slot under Voice ID (VoiceBoxesInSettings) for the English listener and the user's own voices; without one
   *  they lead this card. */ personal?: HTMLElement | null;
}) {
  const { speech, choose, pending: speechPending, reread } = useChatSpeech(sessionId, data.pipeline, true);
  const preview = useVoicePreview();
  const language = speech?.default.language ?? null;
  const voices = speech && language ? voicesFor(speech, language).recorded : [];
  const unspoken = speech?.languages.find((row) => row.code === language)?.engines.length === 0;
  const rowOf = (choice: VoiceChoice): VoiceBoxRow | undefined => data.boxes.find((row) => row.id === choice.voice);
  const memory = useChoiceMemory(choices, data.languageAddOn?.on);
  // A choice downloaded from here is the one wanted: once it lands, it is picked.
  const [wanted, setWanted] = useState<string | null>(null);
  useEffect(() => {
    const row = wanted ? data.boxes.find((item) => item.id === wanted) : undefined;
    if (row?.installed) { setWanted(null); if (!row.selected) onPick(row.select); }
  }, [wanted, data, onPick]);
  const fetchChoice = (id: string) => { setWanted(id); onDownload(id); };
  // One voice for the user's chats: the one every chat starts with, and this chat's too (its own pick gives way).
  const pickVoice = async (voice: string) => {
    await choose({ scope: 'all', language: language ?? undefined, voice });
    await choose({ scope: 'chat', voice: null });
  };
  const mine = (
    <div className="fm-alpha-voice-layout fm-alpha-voice-personal">
      <EnglishListener data={data} pending={pending} onPick={onPick} onFetch={fetchChoice} onCancel={onCancel}
        downloads={downloads} errors={errors} downloadLine={downloadLine} />
      {speech && language && speaksOwn(data) ? (
        <div className="fm-alpha-voice-own">
          <h4 className="fm-alpha-voice-label">{ALPHA_VOICE_COPY.own}</h4>
          <OwnVoices languages={speech.languages} language={language} onAdded={reread} />
        </div>
      ) : null}
    </div>
  );
  return (
    <section className="settings-card fm-voice-boxes fm-alpha-voice" aria-label={ALPHA_VOICE_COPY.title}>
      <div className="settings-card__body fm-voice-boxes-body">
        {personal ? createPortal(mine, personal) : mine}
        <div className="fm-alpha-voice-layout">
          <div className="fm-alpha-voice-cards">
            <h4 className="fm-alpha-voice-label">{ALPHA_VOICE_COPY.quality}</h4>
            <div className="fr-tiles" role="radiogroup" aria-label={ALPHA_VOICE_COPY.quality}>
              {choices.map((choice) => {
                const row = rowOf(choice);
                if (!row) return null;
                const download = row.installed ? null : downloads.find((d) => d.id === row.id) ?? null;
                const going = !!download && download.state !== 'ready' && download.state !== 'failed';
                const failure = row.installed || going ? null : errors[row.id] ?? failureOf(download);
                const its = memory[choice.id];
                const blocked = tooBig(its?.part, row.installed);
                const about = row.installed ? VOICE_COPY.installed : ratingWords(its?.part, row.installed);
                // One comment at a time: what its download is doing, or why it failed, stands in the place of that.
                const comment = going && download ? <span aria-live="polite">{downloadLine(download)}</span>
                  : failure ? <FailedLine card failure={failure} press={ALPHA_VOICE_COPY.fetch} /> : null;
                return <ChoiceCard key={choice.id} data={{ 'data-voice-choice': choice.id }} label={choice.label} figure={its?.memory}
                  chosen={row.selected && row.installed} disabled={pending}
                  detail={about} comment={comment} blocked={blocked}
                  onPick={() => (row.installed ? onPick(row.select) : fetchChoice(row.id))}
                  action={row.installed ? null : (
                    <button type="button" className="fm-overlay-control" onClick={() => (going ? onCancel(row.id) : fetchChoice(row.id))}>
                      {going ? 'Cancel' : ALPHA_VOICE_COPY.download(row.size)}
                    </button>
                  )} />;
              })}
            </div>
          </div>
          <LanguageAddOnRow data={data} onFetch={onDownload} onCancel={onCancel} downloads={downloads} errors={errors} downloadLine={downloadLine}
            onChanged={() => { reread(); onChanged(); }} />
          {speech ? (
            <VoiceLanguagePicker speech={speech} language={language ?? ''} pending={speechPending}
              onChoose={(code) => void choose({ scope: 'all', language: code })} />
          ) : <p className="fm-voice-box-line">{ALPHA_VOICE_COPY.noChat}</p>}
          <div className="fm-alpha-voice-catalogue">
            <h4 className="fm-alpha-voice-label">{ALPHA_VOICE_COPY.voice}</h4>
            {voices.length ? (
              <div className="fm-alpha-voice-voices" role="radiogroup" aria-label={ALPHA_VOICE_COPY.voice}>
                {voices.map((voice) => (
                  <VoiceRow key={voice.id} voice={voice} label={voice.name} secondary={secondaryOf(voice, true)}
                    current={voice.id === speech?.default.voice} playing={preview.playing === voice.id} disabled={speechPending}
                    onChoose={() => void pickVoice(voice.id)} onPlay={() => preview.toggle(voice.id)} />
                ))}
              </div>
            ) : <p className="fm-voice-box-line">{!speech ? null : unspoken ? ALPHA_VOICE_COPY.noVoice : ALPHA_VOICE_COPY.noVoices}</p>}
          </div>
        </div>
      </div>
    </section>
  );
}
