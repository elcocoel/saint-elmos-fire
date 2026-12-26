// fire: is the voice ready? One answer, the engine's (GET /api/voice-boxes/ready, engine/fire_engine/voice_ready.py), read
// once for the whole page and kept here for the downloads pill, which says it. Nothing works it out from the downloads'
// rows.
// The page that knows the voice the person picked follows it (`useVoiceReadyFeed`, FirstRun.tsx); a page without it says
// nothing of a voice.
'use client';

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { onViewChange } from '@elmo/ui/view-changes';
import { onDownloadsChanged } from './downloads';
import type { Fetch } from './voice-set';

export type VoiceState = 'ready' | 'downloading' | 'checking' | 'setting-up' | 'failed' | 'missing';
type Named = Readonly<{ id: string; name: string }>;
type Progress = Readonly<{
  voice: Named; state: VoiceState;
  /** What has arrived; null once everything has, whatever is still done with it. */ percent: number | null;
  /** For what is still to download, as measured; null until it is. */ secondsLeft: number | null;
  error: string | null; retry: readonly string[];
}>;
export type VoiceReady = Progress & Readonly<{
  /** Another voice Fire speaks with, and hears, until then. */ works: Named | null;
  /** The voice picked is ready, and this one is on its way beside it. */ adding: Progress | null;
}>;

let now: VoiceReady | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const emit = () => { for (const listener of [...listeners]) listener(); };

export function keepVoiceReady(next: VoiceReady | null): void {
  if (JSON.stringify(next) === JSON.stringify(now)) return;
  now = next;
  if (next) follow(next);
  emit();
}

export function useVoiceReady(): VoiceReady | null {
  return useSyncExternalStore(subscribe, () => now, () => null);
}

// ── the moment it is ready ─────────────────────────────────────────────────────────

/** The voice the person waited for, kept over a restart: its ready moment is shown once, to the person who waited. */
const MOMENT_KEY = 'fire.voice-moment';
const DAY_MS = 86_400_000;
type Moment = Readonly<{ voice: string; at: number }>;

function moment(): Moment | null {
  try {
    const kept = JSON.parse(localStorage.getItem(MOMENT_KEY) ?? 'null') as Partial<Moment> | null;
    return kept && typeof kept.voice === 'string' && typeof kept.at === 'number' && Date.now() - kept.at < DAY_MS ? kept as Moment : null;
  } catch { return null; }
}

function follow(next: VoiceReady): void {
  const coming = next.state === 'ready' ? next.adding : next;
  if (!coming || coming.state === 'missing' || coming.state === 'ready' || moment()?.voice === coming.voice.id) return;
  try { localStorage.setItem(MOMENT_KEY, JSON.stringify({ voice: coming.voice.id, at: Date.now() })); } catch { /* its moment lasts as long as this page */ }
}

/** The person has seen it: it is over, on every place that shows it. */
export function endVoiceMoment(): void {
  if (voiceNews(now)?.state !== 'ready') return; // still on its way: its moment is to come
  try { localStorage.removeItem(MOMENT_KEY); } catch { /* nothing was kept */ }
  now = now && { ...now };
  emit();
}

// ── what a place shows ─────────────────────────────────────────────────────────────

/** The one thing to show about the voice: the voice on its way (the one picked, or one added beside it), the one that
 *  didn't make it, or the one that has just become ready. Null: nothing, the voice is simply there (or never asked for). */
export type VoiceNews = Readonly<{
  voice: Named; state: Exclude<VoiceState, 'missing'>; percent: number | null; secondsLeft: number | null;
  /** The voice that works meanwhile, by name. */ works: string | null;
  error: string | null; retry: readonly string[];
}>;

export function voiceNews(answer: VoiceReady | null, waited: string | null = moment()?.voice ?? null): VoiceNews | null {
  if (!answer || answer.state === 'missing') return null;
  if (answer.state !== 'ready') return { ...answer, state: answer.state, works: answer.works?.name ?? null };
  if (answer.adding && answer.adding.state !== 'missing' && answer.adding.state !== 'ready') {
    return { ...answer.adding, state: answer.adding.state, works: answer.voice.name };
  }
  return waited === answer.voice.id ? { ...answer, state: 'ready', works: null } : null;
}

export function useVoiceNews(): VoiceNews | null {
  const answer = useVoiceReady();
  return useMemo(() => voiceNews(answer), [answer]);
}

// ── the feed ───────────────────────────────────────────────────────────────────────

/** How often the answer is read while the downloads move, and how soon it is read again when nothing tells the page. */
const EVERY_MS = 1_000;
const STILL_MS = 12_000;

/** Follows the engine's answer for the voice picked (`pipeline`). `refused`: downloads the engine didn't start, by box:
 *  they are in no row of its queue. */
export function useVoiceReadyFeed(pipeline: string | null, { fetcher = fetch, refused = NONE }: {
  fetcher?: Fetch; refused?: Readonly<Record<string, string>>;
} = {}): void {
  const [read, setRead] = useState<VoiceReady | null>(null);
  useEffect(() => {
    let stopped = false;
    let last = 0;
    let asking = false;
    let again = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => void ask(), ms);
      (timer as unknown as { unref?: () => void }).unref?.();
    };
    const ask = async () => {
      if (asking) { again = true; return; }
      asking = true;
      last = Date.now();
      let answer: VoiceReady | null | undefined;
      try {
        const response = await fetcher(`/api/voice-boxes/ready${pipeline ? `?pipeline=${encodeURIComponent(pipeline)}` : ''}`);
        answer = response.ok ? await response.json() as VoiceReady | null : null;
        if (answer && (typeof answer.state !== 'string' || !answer.voice)) answer = null; // an engine without it
      } catch { answer = undefined; /* a gap: what was last known stays */ }
      asking = false;
      if (stopped) return;
      if (answer !== undefined) setRead(answer);
      const moving = answer && (answer.state !== 'ready' ? answer.state !== 'missing' && answer.state !== 'failed' : !!answer.adding);
      if (again) { again = false; later(EVERY_MS); } else if (moving) later(STILL_MS);
    };
    const changed = () => later(Math.max(0, EVERY_MS - (Date.now() - last)));
    void ask();
    const off = onViewChange('downloads', changed);
    const offLocal = onDownloadsChanged(changed);
    return () => { stopped = true; clearTimeout(timer); off(); offLocal(); };
  }, [pipeline, fetcher]);
  useEffect(() => {
    const id = read && read.state === 'missing' ? read.retry.find((box) => refused[box]) : undefined;
    keepVoiceReady(id && read ? { ...read, state: 'failed', error: refused[id] } : read);
  }, [read, refused]);
  useEffect(() => () => keepVoiceReady(null), []);
}
const NONE: Readonly<Record<string, string>> = {};
