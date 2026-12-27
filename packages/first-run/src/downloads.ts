// fire: the voice boxes' downloads, through the engine's routes:
//   POST /api/voice-boxes/<id>/download   starts it, or joins one in flight
//   POST /api/voice-boxes/<id>/cancel
//   POST /api/voice-boxes/<id>/remove     {confirm: true}: an installed box's downloaded files leave this machine
//   GET  /api/voice-boxes/downloads       [{id, label, kind, group, state, bytesDone, bytesTotal, error?, errorDetails?, errorShort?}], in the order
//                                         they arrive (the downloads list, DownloadsList.tsx, draws it as it comes)
// The first run starts downloads when the person accepts page one's plan, and they keep going while the user moves
// on. Nothing here downloads: it asks the engine, and says what the engine answers, failures included, in words.
import { onViewChange } from '@elmo/ui/view-changes';
import { engineFetch, failedRequest, reasonForPeople, reasonFromBody, requestLine, RequestError, unreadableAnswer } from '@elmo/orca-client/request-error';
import type { Fetch, VoiceSet } from './voice-set';

/** `installing`: an app's vendor installer is running (setup's other apps): it tells no percent. */
export type DownloadState = 'queued' | 'downloading' | 'verifying' | 'setting-up' | 'installing' | 'ready' | 'failed';
export type Download = Readonly<{
  id: string; state: DownloadState; bytesDone: number; bytesTotal: number;
  /** Why it failed, as a sentence for the person, and the machine's own text, shown behind its Copy (FailedLine.tsx). */
  error?: string; errorDetails?: string; errorShort?: string;
  /** The box's name, its kind (core, ears, voice) and its group in the list (ears, small, medium, others, large). */
  label?: string; kind?: string; group?: string;
}>;

/** A failure as every list draws it: always the sentence and the machine's text together. `errorShort`: the sentence for a
 *  card, where it has two lines. */
export type Failure = Readonly<{ error: string; errorDetails: string; errorShort?: string }>;

export const FAILURE_COPY = {
  unknown: 'Something went wrong that Fire doesn’t recognise. Copy the details and ask your AI.',
  notStarted: 'Fire didn’t answer, so the download didn’t start. Press Retry.',
  notStopped: 'Fire didn’t answer, so the download goes on. Press Cancel again.',
} as const;
const SHORT: Readonly<Record<string, string>> = {
  [FAILURE_COPY.unknown]: 'Something went wrong. Ask your AI why.',
  [FAILURE_COPY.notStarted]: 'Fire didn’t answer.',
  [FAILURE_COPY.notStopped]: 'Still downloading. Press Cancel again.',
};
/** A failure's sentence for a card: what happened, and what to check. */
export const shortOf = (failure: Failure): string => failure.errorShort ?? SHORT[failure.error] ?? failure.error;

/** A download that failed, from its row. Text without a sentence of its own is the machine's: it goes behind Copy. */
export function failureOf(row: Download | null | undefined): Failure | null {
  if (row?.state !== 'failed') return null;
  if (row.error && row.errorDetails !== undefined) return { error: row.error, errorDetails: row.errorDetails, ...(row.errorShort ? { errorShort: row.errorShort } : {}) };
  return { error: FAILURE_COPY.unknown, errorDetails: row.error ?? '' };
}

/** A press the engine refused or never answered: the engine's own sentence when it gave one, else what is known. */
export function pressFailure(failed: unknown, unanswered: string = FAILURE_COPY.notStarted, unknown: string = FAILURE_COPY.unknown): Failure {
  const errorDetails = failed instanceof Error ? failed.message : String(failed);
  if (!(failed instanceof RequestError)) return { error: unknown, errorDetails };
  if (failed.status === 0) return { error: unanswered, errorDetails };
  const own = failed.status < 500 ? reasonForPeople(failed.reason) : null;
  return { error: own && /^[A-Z]/.test(own) ? own : unknown, errorDetails };
}

/** An engine without the runner yet answers 404 or 405, with no words of its own. */
export const NOT_HERE = "This Fire can't download voice engines yet.";

/** The failure in words: the engine's own (a 404 included), NOT_HERE for an engine without the runner, else the request
 *  named with the plain reason (a 5xx without one points at the engine's log). */
async function refused(label: string, line: string, response: Response): Promise<Error> {
  const body = await response.json().catch(() => null);
  if (!reasonFromBody(body) && (response.status === 404 || response.status === 405)) return new RequestError(NOT_HERE, response.status, NOT_HERE);
  return failedRequest(label, line, response, body);
}

/** One call: the request, in words when it fails. */
async function ask(label: string, path: string, init?: RequestInit, fetcher: Fetch = fetch): Promise<Response> {
  const response = await engineFetch(label, fetcher, path, init);
  if (!response.ok) throw await refused(label, requestLine(init?.method, path), response);
  return response;
}

/** Every downloads list on the page asks the engine again when a download starts or stops, from anywhere (setup's
 *  page one, Voice settings' rows, a list's Retry). */
const listeners = new Set<() => void>();
export function onDownloadsChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
const changed = () => { for (const listener of [...listeners]) listener(); };

const box = (id: string, action: string) => `/api/voice-boxes/${encodeURIComponent(id)}/${action}`;

export async function startDownload(id: string, fetcher: Fetch = fetch): Promise<void> {
  await ask('Starting the download', box(id, 'download'), { method: 'POST' }, fetcher);
  changed();
}

/** Whether it stopped: false where the engine had nothing left to stop, as its check had passed (runner.py, cancel). */
export async function cancelDownload(id: string, fetcher: Fetch = fetch): Promise<boolean> {
  const response = await ask('Stopping the download', box(id, 'cancel'), { method: 'POST' }, fetcher);
  const body = await response.json().catch(() => null) as { cancelled?: boolean } | null;
  changed();
  return body?.cancelled !== false;
}

/** Removes an installed box from this machine: only after the person confirmed (RemoveBox); the engine refuses without. */
export async function removeBox(id: string, fetcher: Fetch = fetch): Promise<void> {
  await ask('Removing the voice box', box(id, 'remove'), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true }),
  }, fetcher);
  changed();
}

function downloadRows(body: unknown): Download[] {
  const rows = Array.isArray(body) ? body : Array.isArray((body as { downloads?: unknown })?.downloads) ? (body as { downloads: unknown[] }).downloads : [];
  return (rows as Download[]).filter((row) => row && typeof row.id === 'string');
}

const reads = new WeakMap<Fetch, Promise<Download[]>>();

export function fetchDownloads(fetcher: Fetch = fetch): Promise<Download[]> {
  const pending = reads.get(fetcher);
  if (pending) return pending;
  const read = readDownloads(fetcher).finally(() => { reads.delete(fetcher); });
  reads.set(fetcher, read);
  return read;
}

async function readDownloads(fetcher: Fetch): Promise<Download[]> {
  const path = '/api/voice-boxes/downloads';
  const response = await ask('Reading the downloads', path, undefined, fetcher);
  const body = (await response.json().catch(() => undefined)) as unknown;
  if (body === undefined) throw unreadableAnswer('Reading the downloads', requestLine(undefined, path), response);
  return downloadRows(body);
}

/** All lists consume the same snapshots. Reread after a gap or on an engine without the feed. */
export function watchDownloads(
  apply: (rows: Download[]) => void,
  { fetcher = fetch, initial = true, fallbackMs, needsRepair = () => true }: {
    fetcher?: Fetch; initial?: boolean; fallbackMs?: number; needsRepair?: () => boolean;
  } = {},
): () => void {
  let stopped = false;
  let generation = 0;
  const change = (value?: unknown) => {
    if (Array.isArray(value)) {
      generation += 1;
      apply(downloadRows(value));
      return;
    }
    if (!needsRepair()) return;
    const mine = ++generation;
    void fetchDownloads(fetcher).then((rows) => {
      if (!stopped && generation === mine) apply(rows);
    }, () => { /* retain existing progress across a gap */ });
  };
  const off = onViewChange('downloads', change, fallbackMs);
  const offLocal = onDownloadsChanged(() => {
    if (typeof window === 'undefined' || !window.WebSocket) change();
  });
  if (initial) change();
  return () => { stopped = true; off(); offLocal(); };
}

/** Where the set's downloads stand, as one line: 'installed' (nothing to do), 'ready' (just finished), 'working' (with a
 *  percent), or 'failed' (with the engine's words). */
export type SetProgress = Readonly<{ state: 'installed' | 'ready' | 'working' | 'failed'; percent: number; words: string; error?: string }>;

const GB = 1e9;
const STEP_WORDS: Partial<Record<DownloadState, string>> = { queued: 'Waiting', verifying: 'Checking', 'setting-up': 'Setting up' };

/** The set's progress from the engine's downloads (a set: any boxes, as the chooser's pick). `errors`: a start the engine
 *  refused, by box. */
export function setProgress(set: Pick<VoiceSet, 'boxes'>, downloads: readonly Download[], errors: Readonly<Record<string, string>> = {}): SetProgress {
  const missing = set.boxes.filter((b) => !b.installed);
  if (!missing.length) return { state: 'installed', percent: 100, words: 'Installed' };
  const rows = missing.map((b) => ({ box: b, row: downloads.find((d) => d.id === b.id) }));
  const failed = rows.find(({ box: b, row }) => errors[b.id] || row?.state === 'failed');
  if (failed) {
    const error = errors[failed.box.id] || failed.row?.error || `${failed.box.label} didn't download.`;
    return { state: 'failed', percent: 0, words: error, error };
  }
  let done = 0;
  let total = 0;
  for (const { box: b, row } of rows) {
    const size = row && row.bytesTotal > 0 ? row.bytesTotal : b.sizeGb * GB;
    total += size;
    done += row?.state === 'ready' ? size : Math.min(row?.bytesDone ?? 0, size);
  }
  if (rows.every(({ row }) => row?.state === 'ready')) return { state: 'ready', percent: 100, words: 'Ready' };
  const percent = total > 0 ? Math.min(99, Math.floor((done / total) * 100)) : 0;
  const states = rows.map(({ row }) => row?.state ?? 'queued');
  const step = states.includes('downloading') ? null : states.find((s) => s !== 'ready' && STEP_WORDS[s]);
  return { state: 'working', percent, words: step ? STEP_WORDS[step]! : `${percent}%` };
}

/** Still on its way: worth asking the engine again. */
export function inFlight(downloads: readonly Download[], ids: readonly string[]): boolean {
  return ids.some((id) => {
    const row = downloads.find((d) => d.id === id);
    return !row || (row.state !== 'ready' && row.state !== 'failed');
  });
}
