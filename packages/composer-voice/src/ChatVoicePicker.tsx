// fire host file: the voice picker, the calling card of the app. It replaces "Voice for this chat", the long list at
// the top of Voice settings, with a chip in the composer's bottom row, between the model name and the send button ("EN · Ada"):
//   1. the chat's language first: it picks the ears (Parakeet (newest) hears only English; the engine hears any other
//      language through Nemotron) and the voices offered;
//   2. then a voice: those recorded in the language; the others behind a closed "See all voices", with a line saying
//      each speaks this chat's language with its own accent (so nobody picks an accent by accident). The voice picks
//      its engine (Kokoro or Chatterbox);
//   3. where it applies: "This chat | All chats", inside the picker, remembered (this browser). "All chats" sets the
//      default; a chat with its own pick keeps it.
// Drawn in the overlay language of the model picker (Orca's ghost trigger and popover, ChatSettingsPicker.tsx; the
// overlay tokens, overlay.css), with Fire's own play and gender marks from the old card. Fire's composer is lifted, so
// the chip is portalled into the model slot's end column (`.fm-composer-pickers-end`, which keeps Fire's wheel and model
// centred) or, while that slot isn't drawn, just before Fire's send button, as the attachments `+` is portalled.
// It only calls the engine's picker routes (voice-per-chat.ts: /api/chats/{id}/speech). Voice ids never show: a
// voice's display name is what the user sees. A language Fire has no voice in says "No voice yet"; its replies are text.
// The chip follows the box: only the box's voices and languages, always. While
// the box can't speak (no voice on this machine yet, or still downloading) it lists none, and one plain line at the top
// of the voices says why, in the engine's own words, and which voice speaks meanwhile; the chip names that voice.
// The layout approved 20 Dec (chat-voice.css): the language's name and its selector on one line, the voices in two
// columns of 32px rows (one on a narrow window), the words in a voice's brackets on a quieter line under its name, the
// current voice's row tinted.
'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CaretDown, Check, GenderFemale, GenderMale, Play, Stop, Waveform } from '@phosphor-icons/react';

import { useBoxNow } from './native-box/app-box';
import { VoiceSettingsRow, VoiceSwitches } from './native-box/VoiceRows';
import { touchLayout } from '@elmo/ui/client-platform';
import { Popover, usePopover } from '@elmo/ui/orca/components/native-chat/NativeChatPopover';
import {
  chipLabel,
  groupVoices,
  loadSpeechScope,
  saveSpeechScope,
  speechFor,
  useChatSpeech,
  useVoicePreview,
  voicesFor,
  type ChatSpeech,
  type SpeechChange,
  type SpeechScope,
  type SpeechVoice,
  type SpeechWaiting,
} from './voice-per-chat';

export const VOICE_PICKER_COPY = {
  title: 'Voice',
  trigger: (voice: string, language: string) => `Voice: ${voice}, ${language}`,
  language: 'Language',
  voice: 'Voice',
  accented: 'Spoken with an accent',
  cloned: 'Cloned voices',
  builtIn: 'Built-in voices',
  defaultRow: 'Default',
  seeAll: 'See all voices',
  appliesTo: 'Applies to',
  thisChat: 'This chat',
  allChats: 'All chats',
  play: (name: string) => `Play ${name}`,
  stop: (name: string) => `Stop ${name}`,
  loading: 'Loading voices…',
  // the box can't speak yet: the reason, then who speaks meanwhile
  queued: (box: string) => `${box} · waiting to download`,
  downloading: (box: string, done: number, total: number, percent: number) =>
    `${box} · downloading ${done} of ${total} MB (${percent}%)`,
  verifying: (box: string) => `${box} · checking`,
  settingUp: (box: string) => `${box} · setting up`,
  failed: (box: string, error: string) => `${box} · download failed: ${error.replace(/\.$/, '')}`,
  cantSpeak: (box: string) => `${box} · not ready here`,
  meanwhile: (voice: string, engine: string) => `Meanwhile: ${voice} (${engine})`,
  nobody: 'Meanwhile: no voice',
  noVoice: 'No voice yet',
} as const;

/** Why the box can't speak, and who speaks meanwhile: one line (the engine's own reason, or its download's state). */
export function waitingLine(waiting: SpeechWaiting): string {
  const { label, download } = waiting;
  let why: string;
  if (download && download.state === 'failed') why = VOICE_PICKER_COPY.failed(label, download.error ?? '');
  else if (download && download.state === 'queued') why = VOICE_PICKER_COPY.queued(label);
  else if (download && download.state === 'verifying') why = VOICE_PICKER_COPY.verifying(label);
  else if (download && download.state === 'setting-up') why = VOICE_PICKER_COPY.settingUp(label);
  else if (download && download.state === 'downloading') {
    const total = Math.max(0, download.bytesTotal);
    const done = Math.min(Math.max(0, download.bytesDone), total);
    const percent = total > 0 ? Math.floor((done / total) * 100) : 0;
    why = VOICE_PICKER_COPY.downloading(label, Math.round(done / 1e6), Math.round(total / 1e6), percent);
  } else why = waiting.reason?.trim() || VOICE_PICKER_COPY.cantSpeak(label);
  const who = waiting.speaking ? VOICE_PICKER_COPY.meanwhile(waiting.speaking.name, waiting.speaking.label) : VOICE_PICKER_COPY.nobody;
  return `${why.replace(/\.$/, '')} · ${who}`;
}

const ENGLISH_ACCENT: Readonly<Record<string, string>> = { 'en-US': 'US', 'en-GB': 'UK' };

function GenderMark({ gender }: { gender: string }) {
  if (gender === 'female') return <GenderFemale className="fm-voice-gender" aria-label="female" />;
  if (gender === 'male') return <GenderMale className="fm-voice-gender" aria-label="male" />;
  return null;
}

/** A voice's name and the words its name carries in brackets ("Ada (Female, Direct)": "Ada", "(Female, Direct)"), so
 *  the bracket can sit as a quieter line under the name; the whole name stays the row's text. Exported for tests. */
export function voiceNameParts(name: string): { name: string; detail: string | null } {
  const match = name.match(/^(.*\S)\s+(\([^()]+\))$/);
  return match ? { name: match[1]!, detail: match[2]! } : { name, detail: null };
}

/** A row's quiet line: Kokoro's description, and US or UK for its English voices. */
export function secondaryOf(voice: SpeechVoice, own: boolean): string {
  const accent = own ? ENGLISH_ACCENT[voice.locale] : undefined;
  return [voice.description, accent].filter(Boolean).join(' · ');
}

/** A voice's name, the words in its brackets on a quieter line of their own. */
function VoiceName({ label }: { label: string }) {
  const parts = voiceNameParts(label);
  return (
    <span className="fm-overlay-item-name">
      {parts.name}
      {parts.detail ? <span className="fm-voice-name-detail">{` ${parts.detail}`}</span> : null}
    </span>
  );
}

export function VoiceRow({
  voice,
  label,
  secondary,
  current,
  playing,
  disabled,
  onChoose,
  onPlay,
}: {
  voice: SpeechVoice;
  label: string;
  secondary: string;
  current: boolean;
  playing: boolean;
  disabled: boolean;
  onChoose: () => void;
  onPlay: () => void;
}) {
  return (
    <div className="fm-voice-row" data-current={current ? 'true' : undefined}>
      <button
        type="button"
        className="fm-overlay-control fm-voice-play"
        aria-label={playing ? VOICE_PICKER_COPY.stop(voice.name) : VOICE_PICKER_COPY.play(voice.name)}
        aria-pressed={playing}
        onClick={onPlay}
      >
        {playing ? <Stop aria-hidden="true" /> : <Play aria-hidden="true" />}
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={current}
        className="fm-overlay-item fm-voice-pick"
        disabled={disabled}
        onClick={onChoose}
      >
        <span className="fm-overlay-item-body">
          <VoiceName label={label} />
          {secondary ? <span className="fm-overlay-item-secondary">{secondary}</span> : null}
        </span>
        <GenderMark gender={voice.gender} />
        <span className="fm-voice-check" aria-hidden="true">
          {current ? <Check /> : null}
        </span>
      </button>
    </div>
  );
}

/** A cloned voice (Chatterbox, VoxCPM2, Fish): the engine says so on each voice (`clones`); an engine from before says
 * nothing, and its Chatterbox voices are the cloned ones. */
function isCloned(voice: SpeechVoice): boolean {
  return voice.clones ?? voice.engine === 'chatterbox';
}

/** The languages in their groups: those with voices; those spoken with an accent (an engine speaks them, no voice was
 *  recorded in them); those with no voice yet (their replies are text). While the box can't speak it has no voices yet,
 *  so none is "spoken with an accent": one plain list. */
export function languageGroups(speech: ChatSpeech) {
  return {
    native: speech.waiting ? speech.languages.filter((row) => row.engines.length > 0) : speech.languages.filter((row) => row.voices > 0),
    accented: speech.waiting ? [] : speech.languages.filter((row) => row.voices === 0 && row.engines.length > 0),
    voiceless: speech.languages.filter((row) => row.engines.length === 0 && row.voices === 0), // an added voice is one to pick
  };
}

/** The language: its label, the selector naming the chosen one, and the list it opens in its groups; a pick of another
 *  closes the list. The voice picker's first section, and the language in Voice settings. Exported for tests. */
export function VoiceLanguagePicker({ speech, language, pending, onChoose }: {
  speech: ChatSpeech; language: string; pending: boolean; onChoose: (code: string) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const row = speech.languages.find((item) => item.code === language);
  const name = row?.name ?? language;
  const { native, accented, voiceless } = languageGroups(speech);
  const languageRow = (code: string, name: string, nativeName: string) => (
    <button
      key={code}
      type="button"
      role="radio"
      aria-checked={code === language}
      className="fm-overlay-item fm-voice-language"
      disabled={pending}
      onClick={() => {
        setOpen(false);
        if (code !== language) onChoose(code);
      }}
    >
      <span className="fm-overlay-item-body">
        <span className="fm-overlay-item-name">{name}</span>
      </span>
      {nativeName !== name ? <span className="fm-voice-native">{nativeName}</span> : null}
      <span className="fm-voice-check" aria-hidden="true">
        {code === language ? <Check /> : null}
      </span>
    </button>
  );

  return (
    <section className="fm-voice-section" aria-labelledby={id}>
      <div id={id} className="fm-overlay-label">
        {VOICE_PICKER_COPY.language}
      </div>
      <button
        type="button"
        className="fm-overlay-item fm-voice-language-trigger"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
      >
        <span className="fm-overlay-item-body">
          <span className="fm-overlay-item-name">{name}</span>
        </span>
        {row && row.native !== row.name ? <span className="fm-voice-native">{row.native}</span> : null}
        <CaretDown className="fm-voice-caret" aria-hidden="true" />
      </button>
      {open ? (
        <div className="fm-voice-languages" role="radiogroup" aria-labelledby={id}>
          {native.map((item) => languageRow(item.code, item.name, item.native))}
          {accented.length ? (
            <div role="group" aria-label={VOICE_PICKER_COPY.accented} className="fm-voice-group">
              <div className="fm-overlay-label">{VOICE_PICKER_COPY.accented}</div>
              {accented.map((item) => languageRow(item.code, item.name, item.native))}
            </div>
          ) : null}
          {voiceless.length ? (
            <div role="group" aria-label={VOICE_PICKER_COPY.noVoice} className="fm-voice-group">
              <div className="fm-overlay-label">{VOICE_PICKER_COPY.noVoice}</div>
              {voiceless.map((item) => languageRow(item.code, item.name, item.native))}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/** The popover's content, given the chat's speech. Exported for tests. */
export function VoicePickerPanel({
  speech,
  scope,
  pending,
  error,
  playing,
  onScope,
  onChoose,
  onPlay,
  scopes = ['chat', 'all'],
  last,
}: {
  speech: ChatSpeech;
  scope: SpeechScope;
  pending: boolean;
  error: string | null;
  playing: string | null;
  onScope: (scope: SpeechScope) => void;
  onChoose: (change: SpeechChange) => void;
  onPlay: (voiceId: string, language?: string | null) => void;
  /** Where a pick may apply; with one (the first run, before any chat: "All chats"), the switch isn't drawn. */
  scopes?: readonly SpeechScope[];
  /** What stands under it all. In here, and not after it: on a short window the lists stand out under the panel's own
   *  height, and what follows them has to follow that. */
  last?: ReactNode;
}) {
  const ids = { voice: useId(), scope: useId() };
  const [allOpen, setAllOpen] = useState(false);
  const shown = speechFor(speech, scope);
  const { recorded, others } = voicesFor(speech, shown.language);
  const byId = new Map(speech.voices.map((voice) => [voice.id, voice]));
  const own = scope === 'chat' ? speech.own.voice : shown.voice;
  const fallback = byId.get(speech.fallback);
  const sections = [
    { label: VOICE_PICKER_COPY.cloned, voices: recorded.filter(isCloned) },
    { label: VOICE_PICKER_COPY.builtIn, voices: recorded.filter((voice) => !isCloned(voice)) },
  ].filter((section) => section.voices.length > 0);
  const { voiceless } = languageGroups(speech);
  const choose = (change: Omit<SpeechChange, 'scope'>) => onChoose({ scope, ...change });
  const row = (voice: SpeechVoice, fromElsewhere: boolean) => (
    <VoiceRow
      key={voice.id}
      voice={voice}
      label={voice.name}
      secondary={secondaryOf(voice, !fromElsewhere)}
      current={own === voice.id}
      playing={playing === voice.id}
      disabled={pending}
      onChoose={() => own !== voice.id && choose({ voice: voice.id })}
      onPlay={() => onPlay(voice.id, fromElsewhere ? shown.language : null)}
    />
  );
  return (
    <div className="fm-voice-picker" aria-busy={pending}>
      <VoiceLanguagePicker speech={speech} language={shown.language} pending={pending} onChoose={(code) => choose({ language: code })} />
      <hr className="fm-overlay-divider" />
      <section className="fm-voice-section fm-voice-voices" aria-labelledby={ids.voice}>
        <div id={ids.voice} className="fm-overlay-label">
          {VOICE_PICKER_COPY.voice}
        </div>
        {voiceless.some((row) => row.code === shown.language) ? (
          <p className="fm-voice-note" role="status">
            {VOICE_PICKER_COPY.noVoice}
          </p>
        ) : speech.waiting ? (
          <p className="fm-voice-note fm-voice-waiting" role="status">
            {waitingLine(speech.waiting)}
          </p>
        ) : null}
        <div className="fm-voice-list" role="radiogroup" aria-labelledby={ids.voice}>
          {scope === 'chat' && fallback ? (
            <VoiceRow
              voice={fallback}
              label={VOICE_PICKER_COPY.defaultRow}
              secondary={fallback.name}
              current={speech.own.voice === null}
              playing={playing === fallback.id}
              disabled={pending}
              onChoose={() => speech.own.voice !== null && choose({ voice: null })}
              onPlay={() => onPlay(fallback.id, fallback.lang === shown.language ? null : shown.language)}
            />
          ) : null}
          {sections.map((section) => (
            <div key={section.label} role="group" aria-label={section.label} className="fm-voice-group">
              <div className="fm-overlay-label">{section.label}</div>
              {section.voices.map((voice) => row(voice, false))}
            </div>
          ))}
          {others.length ? (
            <>
              <button
                type="button"
                className="fm-overlay-item fm-voice-fold"
                aria-expanded={allOpen}
                onClick={() => setAllOpen((was) => !was)}
              >
                <span className="fm-overlay-item-body">
                  <span className="fm-overlay-item-name">{VOICE_PICKER_COPY.seeAll}</span>
                </span>
                <CaretDown className="fm-voice-caret" aria-hidden="true" />
              </button>
              {allOpen ? (
                <div className="fm-voice-elsewhere">
                  {groupVoices(others).map((group) => (
                    <div key={group.label} role="group" aria-label={group.label} className="fm-voice-group">
                      <div className="fm-overlay-label">{group.label}</div>
                      {(group.voices as SpeechVoice[]).map((voice) => row(voice, true))}
                    </div>
                  ))}
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      </section>
      <div className="fm-voice-scope">
        {scopes.length > 1 ? (
          <div className="fm-option-row">
            <span id={ids.scope}>{VOICE_PICKER_COPY.appliesTo}</span>
            <div className="fm-segmented" role="radiogroup" aria-labelledby={ids.scope}>
              {scopes.map((value) => (
                <button key={value} type="button" role="radio" aria-checked={scope === value} onClick={() => onScope(value)}>
                  {value === 'chat' ? VOICE_PICKER_COPY.thisChat : VOICE_PICKER_COPY.allChats}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {error ? (
          <p className="fm-voice-note fm-voice-error" role="alert">
            {error}
          </p>
        ) : null}
        {last}
      </div>
    </div>
  );
}

/** Fire's dock in the same foot as this anchor (as ComposerAttachments finds it). */
function dockNear(anchor: HTMLElement | null): HTMLElement | null {
  const scope = anchor?.parentElement;
  return (scope?.querySelector('[data-widget="control-dock"]') as HTMLElement | null) ?? (scope?.querySelector('.se-control-dock') as HTMLElement | null);
}

/**
 * Where the chip goes: the model slot's end column (Fire's wheel and model stay centred), else just before Fire's
 * send button. Exported for tests.
 */
export function placeChip(dock: HTMLElement, host: HTMLElement): boolean {
  const end = dock.querySelector('.fm-composer-pickers-end');
  if (end) {
    if (host.parentElement !== end || end.lastElementChild !== host) end.append(host);
    return true;
  }
  const send = dock.querySelector('.se-composer-send');
  const row = send?.parentElement;
  if (!send || !row) return false;
  if (host.nextElementSibling !== send) row.insertBefore(host, send);
  return true;
}

/** The chip in Fire's composer, for the focused chat, and its popover. */
export function ChatVoicePicker({ sessionId, pipeline }: { sessionId: string | null | undefined; pipeline?: string | null }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const popover = usePopover(trigger, touchLayout() ? 'end' : 'center', 396);
  const state = useChatSpeech(sessionId, pipeline, popover.open);
  const preview = useVoicePreview();
  const [scope, setScope] = useState<SpeechScope>('chat');
  useEffect(() => setScope(loadSpeechScope()), []);

  const attach = useCallback(() => {
    const dock = dockNear(anchor.current);
    setHost((current) => {
      const next = current ?? document.createElement('span');
      if (next.className !== 'fm-voice-chip-host') next.className = 'fm-voice-chip-host';
      if (!dock || !placeChip(dock, next)) {
        next.remove();
        return null;
      }
      return next;
    });
  }, []);
  useLayoutEffect(() => {
    attach();
    const scopeEl = anchor.current?.parentElement;
    if (!scopeEl) return;
    // The chip's own changes, and the text field's own text, are not the dock changing.
    const own = (r: MutationRecord) => r.target instanceof HTMLTextAreaElement || r.target.parentNode instanceof HTMLTextAreaElement
      || (r.target as Element).closest?.('.fm-voice-chip-host');
    const watcher = new MutationObserver((records) => {
      if (records.every(own)) return;
      attach();
    });
    watcher.observe(scopeEl, { childList: true, subtree: true });
    return () => watcher.disconnect();
  }, [attach]);
  useEffect(() => () => host?.remove(), [host]);

  // Closing the popover stops a sample that is still playing.
  const { playing, toggle } = preview;
  useEffect(() => {
    if (!popover.open && playing) toggle(playing);
  }, [popover.open, playing, toggle]);
  useEffect(() => {
    if (popover.open) popover.panel.current?.querySelector<HTMLElement>('.fm-voice-list [aria-checked="true"]')?.focus();
  }, [popover.open, popover.panel, state.speech !== null]);

  const appBox = useBoxNow().height !== null;
  const speech = state.speech;
  const label = speech ? chipLabel(speech, VOICE_PICKER_COPY.noVoice) : null;
  const languageName = speech?.languages.find((row) => row.code === speech.language)?.name ?? speech?.language ?? '';
  const onScope = (next: SpeechScope) => {
    setScope(next);
    saveSpeechScope(next);
  };

  return (
    <>
      <span ref={anchor} className="fm-voice-chip-anchor" aria-hidden="true" />
      {host && label
        ? createPortal(
            <button
              ref={trigger}
              type="button"
              className="fm-picker-trigger fm-voice-chip"
              aria-label={VOICE_PICKER_COPY.trigger(label.name, languageName)}
              aria-haspopup="dialog"
              aria-expanded={popover.open}
              onClick={() => popover.setOpen((was) => !was)}
            >
              <Waveform className="fm-voice-chip-icon" aria-hidden="true" />
              <span className="fm-voice-chip-code">{label.code}</span>
              <span className="fm-voice-chip-dot" aria-hidden="true">
                ·
              </span>
              <span className="fm-picker-trigger-label">{label.name}</span>
              <CaretDown className="fm-picker-chevron" aria-hidden="true" />
            </button>,
            host,
          )
        : null}
      {popover.open && speech ? (
        <Popover fixedSize onClose={() => popover.close()} title={VOICE_PICKER_COPY.title} icon={<Waveform aria-hidden="true" />} place={popover.place} panel={popover.panel} label={VOICE_PICKER_COPY.title} className="fm-popover--voice">
          {appBox ? <VoiceSwitches dock={dockNear(anchor.current)} /> : null}
          <VoicePickerPanel
            speech={speech}
            scope={scope}
            pending={state.pending}
            error={state.error}
            playing={preview.playing}
            onScope={onScope}
            onChoose={(change) => void state.choose(change)}
            onPlay={preview.toggle}
            last={appBox ? <VoiceSettingsRow dock={dockNear(anchor.current)} onOpen={() => popover.close()} /> : null}
          />
        </Popover>
      ) : null}
    </>
  );
}
