import { onViewChange } from '@elmo/ui/view-changes';
// Fire host file: the voice a chat speaks with. Talks to the companion server only
//:
//   GET  /api/voices                    the voices this install can speak, in picker order
//   GET  /api/chats/{id}/voice          the chat's own choice (null = the default) and the one it speaks with
//   POST /api/chats/{id}/voice          {voice: id | null}; applies from the chat's next phrase
//   GET  /api/voices/{id}/preview       an Opus sample of the voice, for choosing by ear
// Fire's voice logic is unchanged: this only reads and writes the choice, and plays the samples.
// The chip's routes, below; the catalogue and choice routes above stay as they were.
// The catalogue and the choice are per voice engine. `pipeline` (the speech
// pipeline chosen in Voice settings) rides as `?pipeline=<id>`; the Chatterbox box answers with its own voices
// and its own per-chat choice, every other pipeline with Kokoro's, as before.
import { useCallback, useEffect, useRef, useState } from 'react';
import { engineRequest } from '@elmo/orca-client/request-error';

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export type Voice = Readonly<{
  id: string;
  name: string;
  description: string;
  language: string;
  locale: string;
  gender: 'female' | 'male' | string;
  default: boolean;
}>;

export type VoiceCatalog = Readonly<{ default: string; voices: readonly Voice[] }>;

export type ChatVoice = Readonly<{ sessionId: string; voice: string | null; effective: string; default: string }>;

const LOCALE_LABELS: Readonly<Record<string, string>> = {
  'en-US': 'English (US)',
  'en-GB': 'English (UK)',
  'es-ES': 'Spanish',
  'fr-FR': 'French',
  'hi-IN': 'Hindi',
  'it-IT': 'Italian',
  'pt-BR': 'Portuguese',
};

/** A group's label: the locale's own name, else the server's language. */
export function voiceGroupLabel(voice: Pick<Voice, 'language' | 'locale'>): string {
  return LOCALE_LABELS[voice.locale] ?? voice.language ?? voice.locale;
}

/** The voices grouped by language (English US and UK apart), in the server's order. */
export function groupVoices(voices: readonly Voice[]): { label: string; voices: Voice[] }[] {
  const groups = new Map<string, Voice[]>();
  for (const voice of voices) {
    const label = voiceGroupLabel(voice);
    const group = groups.get(label);
    if (group) group.push(voice);
    else groups.set(label, [voice]);
  }
  return [...groups].map(([label, list]) => ({ label, voices: list }));
}

/** A voice's sample; `language` (a voice from another language, behind "See all voices"): in that language, so its
 * accent is heard. */
export function voicePreviewUrl(voiceId: string, language?: string | null): string {
  const query = language ? `?language=${encodeURIComponent(language)}` : '';
  return `/api/voices/${encodeURIComponent(voiceId)}/preview${query}`;
}

/** One voice request, in words when it fails: the request named, the engine's own reason (`error`, or FastAPI's
 *  `detail`), a plain line for an opaque 5xx. A reply that isn't a JSON object is a failure too, however ok. */
async function voiceRequest<T>(label: string, path: string, fetcher: Fetch, init?: RequestInit): Promise<T> {
  return engineRequest<T>(label, fetcher, path, init);
}

/** `?pipeline=<id>` when a pipeline is given, else nothing (the companion then answers for Kokoro). */
export function pipelineQuery(pipeline?: string | null): string {
  return pipeline ? `?pipeline=${encodeURIComponent(pipeline)}` : '';
}

export async function fetchVoices(fetcher: Fetch = fetch, pipeline?: string | null): Promise<VoiceCatalog> {
  const body = await voiceRequest<Record<string, unknown>>('Reading the voices', `/api/voices${pipelineQuery(pipeline)}`, fetcher);
  return { default: String(body.default ?? ''), voices: Array.isArray(body.voices) ? (body.voices as Voice[]) : [] };
}

export async function fetchChatVoice(sessionId: string, fetcher: Fetch = fetch, pipeline?: string | null): Promise<ChatVoice> {
  return voiceRequest<ChatVoice>('Reading this chat’s voice', `/api/chats/${encodeURIComponent(sessionId)}/voice${pipelineQuery(pipeline)}`, fetcher);
}

/** Choose a voice for the chat, or `null` for the default. Answers the chat's voice as it reads after. */
export async function setChatVoice(
  sessionId: string,
  voice: string | null,
  fetcher: Fetch = fetch,
  pipeline?: string | null,
): Promise<ChatVoice> {
  return voiceRequest<ChatVoice>('Choosing this chat’s voice', `/api/chats/${encodeURIComponent(sessionId)}/voice${pipelineQuery(pipeline)}`, fetcher, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ voice }),
  });
}

export type ChatVoiceState = Readonly<{
  catalog: VoiceCatalog | null;
  chat: ChatVoice | null;
  pending: boolean;
  error: string | null;
  choose: (voice: string | null) => Promise<void>;
}>;

/** The catalogue and one chat's voice, for the chosen pipeline; `choose` writes and takes the server's answer.
 * Both are read again each time `open` turns true (the card opening), so a roster that changed while the page was
 * open (voices added or removed) shows without a reload. */
export function useChatVoice(sessionId: string | null | undefined, pipeline?: string | null, open = true): ChatVoiceState {
  const [catalog, setCatalog] = useState<VoiceCatalog | null>(null);
  const [chat, setChat] = useState<ChatVoice | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = useRef(sessionId);
  current.current = sessionId;
  const currentPipeline = useRef(pipeline);
  currentPipeline.current = pipeline;

  // Another pipeline or chat: nothing of the last one's shows while the new one is read.
  useEffect(() => setCatalog(null), [pipeline]);
  useEffect(() => {
    setChat(null);
    setError(null);
  }, [sessionId, pipeline]);

  useEffect(() => {
    if (!open) return;
    let live = true;
    fetchVoices(fetch, pipeline).then(
      (next) => live && setCatalog(next),
      (err: Error) => live && setError(err.message),
    );
    return () => {
      live = false;
    };
  }, [pipeline, open]);

  useEffect(() => {
    if (!sessionId || !open) return;
    let live = true;
    fetchChatVoice(sessionId, fetch, pipeline).then(
      (next) => live && setChat(next),
      (err: Error) => live && setError(err.message),
    );
    return () => {
      live = false;
    };
  }, [sessionId, pipeline, open]);

  const choose = useCallback(
    async (voice: string | null) => {
      if (!sessionId) return;
      setPending(true);
      setError(null);
      try {
        const next = await setChatVoice(sessionId, voice, fetch, pipeline);
        if (current.current === sessionId && currentPipeline.current === pipeline) setChat(next);
      } catch (err) {
        if (current.current === sessionId) setError((err as Error).message);
      } finally {
        setPending(false);
      }
    },
    [sessionId, pipeline],
  );

  return { catalog, chat, pending, error, choose };
}

// ── the voice picker: the chat's language, then its voice ──
//   GET  /api/chats/{id}/speech?pipeline=<base>   the chat's language and voice, its own picks, the default's, the
//                                                 languages on offer and every voice (both engines)
//   POST /api/chats/{id}/speech?pipeline=<base>   {scope: 'chat' | 'all', language?, voice?: id | null}
// `pipeline` is the box chosen in Voice settings ("Advanced"): the engine derives the real box from it.

export type SpeechLanguage = Readonly<{ code: string; name: string; native: string; voices: number; engines: readonly string[] }>;
// `clones`: the voice is cloned from a recording (Chatterbox, VoxCPM2, Fish; fire_engine/voice_engines.py).
export type SpeechVoice = Voice & Readonly<{ lang: string; engine: 'kokoro' | 'chatterbox' | string; clones?: boolean }>;
export type SpeechScope = 'chat' | 'all';
/** A voice-box download's entry, as GET /api/voice-boxes/downloads gives it (@elmo/first-run/downloads). */
export type SpeechDownload = Readonly<{ id: string; state: string; bytesDone: number; bytesTotal: number; error?: string }>;
/**
 * The box chosen in Voice settings can't speak yet: its engine, its name, the
 * engine's own reason, its download while one runs, and the voice speaking meanwhile (null: none is here).
 */
export type SpeechWaiting = Readonly<{
  engine: string;
  label: string;
  reason: string | null;
  download: SpeechDownload | null;
  speaking: Readonly<{ engine: string; label: string; voice: string; name: string }> | null;
}>;
export type ChatSpeech = Readonly<{
  sessionId: string;
  language: string;
  voice: string;
  engine: string;
  pipeline: string;
  own: Readonly<{ language: string | null; voice: string | null }>;
  default: Readonly<{ language: string; voice: string; engine: string }>;
  /** The voice this chat speaks with no voice of its own (the "Default" row). */
  fallback: string;
  languages: readonly SpeechLanguage[];
  voices: readonly SpeechVoice[];
  /** Set while the box can't speak: the chip then lists none of another engine's voices and says why. */
  waiting?: SpeechWaiting | null;
}>;
export type SpeechChange = Readonly<{ scope: SpeechScope; language?: string; voice?: string | null }>;

export async function fetchChatSpeech(sessionId: string, fetcher: Fetch = fetch, pipeline?: string | null): Promise<ChatSpeech> {
  return voiceRequest<ChatSpeech>('Reading this chat’s speech', `/api/chats/${encodeURIComponent(sessionId)}/speech${pipelineQuery(pipeline)}`, fetcher);
}

export async function setChatSpeech(sessionId: string, change: SpeechChange, fetcher: Fetch = fetch, pipeline?: string | null): Promise<ChatSpeech> {
  return voiceRequest<ChatSpeech>('Choosing this chat’s speech', `/api/chats/${encodeURIComponent(sessionId)}/speech${pipelineQuery(pipeline)}`, fetcher, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(change),
  });
}

/** What the picker shows for a scope: this chat's language and voice, or the default's ("All chats"). */
export function speechFor(speech: ChatSpeech, scope: SpeechScope): { language: string; voice: string } {
  return scope === 'all' ? { language: speech.default.language, voice: speech.default.voice } : { language: speech.language, voice: speech.voice };
}

/**
 * The voices for a language: those recorded in it (the list), and the others whose engine can speak it (behind
 * "See all voices"), each group in the server's order (Kokoro's, then Chatterbox's).
 */
export function voicesFor(speech: ChatSpeech, language: string): { recorded: SpeechVoice[]; others: SpeechVoice[] } {
  const engines = speech.languages.find((row) => row.code === language)?.engines ?? [];
  const recorded = speech.voices.filter((voice) => voice.lang === language);
  const others = speech.voices.filter((voice) => voice.lang !== language && engines.includes(voice.engine));
  return { recorded, others };
}

/** The chip: the language's code and the voice's name ("EN · Ada"). While the box can't speak, the voice speaking
 * meanwhile (it isn't one of the box's, so it isn't in the list), else `nothing`; `nothing` too in a language with no voice. */
export function chipLabel(speech: ChatSpeech, nothing = ''): { code: string; name: string } {
  const voice = speech.voices.find((row) => row.id === speech.voice);
  const name = voice?.name ?? speech.waiting?.speaking?.name ?? nothing;
  return { code: speech.language.toUpperCase(), name };
}

/** An open picker recovers when a download publisher is unavailable. */
const WAITING_REPAIR_MS = 30_000;

const SCOPE_KEY = 'fire:voice-picker-scope';

/** The picker's "This chat | All chats", as last chosen (this browser only; a convenience, so storage may fail). */
export function loadSpeechScope(): SpeechScope {
  try {
    return window.localStorage.getItem(SCOPE_KEY) === 'all' ? 'all' : 'chat';
  } catch {
    return 'chat';
  }
}

export function saveSpeechScope(scope: SpeechScope): void {
  try {
    window.localStorage.setItem(SCOPE_KEY, scope);
  } catch {
    // Privacy mode may reject storage; the switch still works for this page.
  }
}

export type ChatSpeechState = Readonly<{
  speech: ChatSpeech | null;
  pending: boolean;
  error: string | null;
  choose: (change: SpeechChange) => Promise<void>;
  /** Read it again: a voice was added, or the language add-on changed. */
  reread: () => void;
}>;

/** One chat's language and voice for the chip, read on mount and again each time `open` turns true (the roster may
 * have changed), while it is open when the user's voices folder changes, and when a download it waits for lands;
 * `choose` writes and takes the server's answer. */
export function useChatSpeech(
  sessionId: string | null | undefined,
  pipeline?: string | null,
  open = false,
  pollMs = WAITING_REPAIR_MS,
): ChatSpeechState {
  const [speech, setSpeech] = useState<ChatSpeech | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const current = useRef(sessionId);
  current.current = sessionId;

  const reread = useCallback(() => setTick((n) => n + 1), []);
  // A recording put in the voices folder, or taken out of it, shows in an open list.
  const listed = open && !!sessionId;
  useEffect(() => (listed ? onViewChange('voices', reread) : undefined), [listed, reread]);

  // Follow the download: every step of it in the open picker; for the chip alone, only a download that landed.
  const waiting = !!speech?.waiting;
  useEffect(() => {
    if (!waiting) return;
    if (open) return onViewChange('downloads', reread, pollMs);
    let landed: string | null = null;
    return onViewChange('downloads', (rows) => {
      const now = Array.isArray(rows)
        ? (rows as { id: string; state: string }[]).filter((d) => d.state === 'ready').map((d) => d.id).join(' ') : null;
      if (now !== null && now === landed) return;
      landed = now;
      reread();
    }, pollMs);
  }, [waiting, open, reread, pollMs]);

  useEffect(() => {
    setSpeech(null);
    setError(null);
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId) return;
    let live = true;
    fetchChatSpeech(sessionId, fetch, pipeline).then(
      (next) => live && setSpeech(next),
      (err: Error) => live && setError(err.message),
    );
    return () => {
      live = false;
    };
  }, [sessionId, pipeline, open, tick]);

  const choose = useCallback(
    async (change: SpeechChange) => {
      if (!sessionId) return;
      setPending(true);
      setError(null);
      try {
        const next = await setChatSpeech(sessionId, change, fetch, pipeline);
        if (current.current === sessionId) setSpeech(next);
      } catch (err) {
        if (current.current === sessionId) setError((err as Error).message);
      } finally {
        setPending(false);
      }
    },
    [sessionId, pipeline],
  );

  return { speech, pending, error, choose, reread };
}

/** One sample at a time: play a voice's preview, stop it, or switch to another. */
export function useVoicePreview(): { playing: string | null; toggle: (voiceId: string, language?: string | null) => void } {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  useEffect(
    () => () => {
      audio.current?.pause();
      audio.current = null;
    },
    [],
  );
  const toggle = useCallback(
    (voiceId: string, language?: string | null) => {
      const was = playing;
      audio.current?.pause();
      audio.current = null;
      if (was === voiceId) {
        setPlaying(null);
        return;
      }
      const next = new Audio(voicePreviewUrl(voiceId, language));
      audio.current = next;
      setPlaying(voiceId);
      const done = () => {
        if (audio.current === next) {
          audio.current = null;
          setPlaying(null);
        }
      };
      next.addEventListener('ended', done);
      next.addEventListener('error', done);
      next.play().catch(done);
    },
    [playing],
  );
  return { playing, toggle };
}
