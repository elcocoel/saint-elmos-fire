// fire host file: "Add a voice" in Voice settings, under the voices it adds to: choose a recording, name it, say its
// language. The engine copies it into the user's voices folder (engine/fire_engine/own_voices.py) and says in plain words
// when a file can't be used; the chosen file is only read. "Show in folder" opens that folder, where this window is on
// the machine that has it (never on a paired phone).
'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { RequestError, engineRequest } from '@elmo/orca-client/request-error';
import { SettingsPicker } from '@elmo/side-pane/SettingsPicker';
import { useChatSpeech, type Fetch, type SpeechLanguage } from './voice-per-chat';

export const OWN_VOICES_COPY = {
  add: 'Add a voice',
  show: 'Show in folder',
  name: 'Name',
  language: 'Language',
  save: 'Add',
  saving: 'Adding…',
  cancel: 'Cancel',
  added: (name: string, language: string) => `Added ${name} · ${language}`,
} as const;

/** The formats the engine reads (own_voices.FORMATS). A window that ignores this list gets the engine's own line. */
export const VOICE_FILES = '.wav,.mp3,.flac,.ogg,.aif,.aiff,audio/wav,audio/mpeg,audio/flac,audio/ogg,audio/aiff';
const MAX_NAME = 60;

/** The name a chosen file suggests: its own, without the ending. */
export const suggestedName = (file: string): string => file.replace(/\.[^.]+$/, '').trim().slice(0, MAX_NAME);

/** A refusal in the engine's own sentence; a failure with which request it was. */
const said = (failed: unknown): string => {
  if (failed instanceof RequestError && failed.status >= 400 && failed.status < 500) return failed.reason;
  return failed instanceof Error ? failed.message : String(failed);
};

export function OwnVoices({ languages, language, onAdded, fetcher = fetch }: {
  languages: readonly SpeechLanguage[]; language: string; onAdded?: () => void; fetcher?: Fetch;
}) {
  const ids = useId();
  const input = useRef<HTMLInputElement>(null);
  const [shows, setShows] = useState(false);
  const [draft, setDraft] = useState<{ file: File; name: string; language: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    engineRequest<{ shows: boolean }>('Reading the voices folder', fetcher, '/api/own-voices')
      .then((answer) => live && setShows(answer.shows), () => {});
    return () => { live = false; };
  }, [fetcher]);

  const nativeName = (code: string) => languages.find((row) => row.code === code)?.native ?? code;
  const save = async () => {
    if (!draft || busy || !draft.name.trim()) return;
    setBusy(true);
    setError('');
    try {
      const query = new URLSearchParams({ name: draft.name.trim(), language: draft.language });
      const voice = await engineRequest<{ name: string }>('Adding the voice', fetcher, `/api/own-voices?${query}`, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: draft.file,
      });
      setDraft(null);
      setAdded(OWN_VOICES_COPY.added(voice.name, nativeName(draft.language)));
      onAdded?.();
    } catch (failed) {
      setError(said(failed));
    } finally {
      setBusy(false);
    }
  };
  const show = async () => {
    setError('');
    setAdded('');
    try {
      await engineRequest('Opening the voices folder', fetcher, '/api/own-voices/show', { method: 'POST' });
    } catch (failed) {
      setError(said(failed));
    }
  };

  return (
    <div className="fm-own-voices">
      <input ref={input} type="file" accept={VOICE_FILES} hidden onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (!file) return;
        setError('');
        setAdded('');
        setDraft({ file, name: suggestedName(file.name), language });
      }} />
      {draft ? (
        <form className="fm-own-voice-form" aria-label={OWN_VOICES_COPY.add} aria-busy={busy}
          onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <p className="fm-voice-box-line fm-own-voice-file">{draft.file.name}</p>
          <label htmlFor={`${ids}-name`}>{OWN_VOICES_COPY.name}</label>
          <input id={`${ids}-name`} type="text" autoFocus maxLength={MAX_NAME} value={draft.name} disabled={busy}
            onChange={(event) => setDraft({ ...draft, name: event.currentTarget.value })} />
          <label htmlFor={`${ids}-language`}>{OWN_VOICES_COPY.language}</label>
          <SettingsPicker id={`${ids}-language`} label={OWN_VOICES_COPY.language} editable={!busy}
            display={nativeName(draft.language)}
            options={languages.map((row) => ({ label: row.native, checked: row.code === draft.language,
              action: () => setDraft({ ...draft, language: row.code }) }))} />
          <div className="fm-own-voice-buttons">
            <button type="submit" className="fm-overlay-control fm-overlay-control--primary" disabled={busy || !draft.name.trim()}>
              {busy ? OWN_VOICES_COPY.saving : OWN_VOICES_COPY.save}
            </button>
            <button type="button" className="fm-overlay-control" disabled={busy} onClick={() => { setDraft(null); setError(''); }}>
              {OWN_VOICES_COPY.cancel}
            </button>
          </div>
        </form>
      ) : (
        <div className="fm-own-voice-buttons">
          <button type="button" className="fm-overlay-control" onClick={() => input.current?.click()}>{OWN_VOICES_COPY.add}</button>
          {shows ? <button type="button" className="fm-overlay-control" onClick={() => void show()}>{OWN_VOICES_COPY.show}</button> : null}
          {added ? <span className="fm-voice-box-line" role="status">{added}</span> : null}
        </div>
      )}
      {error ? <p className="fm-voice-box-line" data-failed="true" role="alert">{error}</p> : null}
    </div>
  );
}

/** The same under an engine's row (the dev edition's list), where the voices themselves are in the chat's voice picker. */
export function OwnVoicesOfChat({ sessionId, pipeline }: { sessionId: string | null | undefined; pipeline: string | null }) {
  const { speech } = useChatSpeech(sessionId, pipeline);
  return speech ? <OwnVoices languages={speech.languages} language={speech.language} /> : null;
}
