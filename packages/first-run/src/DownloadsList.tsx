// fire: the downloads list, one component for setup's pill and Voice settings.
//   - Everything the engine downloads, the first launch's boxes included, in the order they arrive: the engine's queue
//     (GET /api/voice-boxes/downloads gives it in that order, each row with its name, kind and group), not setup's plan.
//   - Rows: name, size, state. Groups (the ears; the small voice; the rest by tier) are separated visually, with no
//     headings or descriptions. Micro copy only.
//   - The one thing communicated: the voice works. The pill says so once the voice the person picked can hear and speak,
//     by the engine's one answer (voice-ready.ts), never by a file that has arrived.
//   - A failed row has Retry, and under it why, with Copy (FailedLine.tsx); nothing else has a control. An app's install
//     that stopped says its tile's reason and Try again, and the pill never calls it a download: the installer may have
//     stopped, or the person said no to what it asked.
'use client';

import { CornerClose } from '@elmo/ui/SurfaceHead';
import { plainReason } from '@elmo/orca-client/request-error';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useDismiss } from '@elmo/ui/dismiss';
import { CaretDown } from '@phosphor-icons/react';
import { failureOf, pressFailure, startDownload, watchDownloads, type Download, type Failure } from './downloads';
import { FailedLine } from './FailedLine';
import { useClearPlace } from './label-place';
import { endVoiceMoment, voiceNews, type VoiceReady } from './voice-ready';
import type { Fetch } from './voice-set';

export const DOWNLOADS_COPY = {
  title: 'Downloads',
  waiting: 'Waiting',
  checking: 'Checking',
  settingUp: 'Setting up',
  installing: 'Installing',
  ready: 'Ready',
  installed: 'Installed',
  failed: 'Failed',
  retry: 'Retry',
  /** An app's button, as on its tile. */
  again: 'Try again',
  appAgain: (name: string) => `${name} · Try again`,
  downloading: (percent: number) => `Downloading · ${percent}%`,
  voiceReady: 'Voice ready',
  downloadFailed: 'Download failed',
} as const;


const flying = (row: Download) => row.state !== 'ready' && row.state !== 'failed';

/** A size as the list writes it: MB under a gigabyte, GB with one decimal above. */
export function sizeWords(bytes: number): string {
  if (!(bytes > 0)) return '';
  if (bytes < 1e9) return `${Math.max(1, Math.round(bytes / 1e6))} MB`;
  return `${(bytes / 1e9).toFixed(1)} GB`;
}

/** A row's state, in one word or a percent. An app whose installer is through is installed: whether it is ready is its own
 *  row's to say (it may still ask for its sign-in). */
export function stateWords(row: Download): string {
  switch (row.state) {
    case 'queued': return DOWNLOADS_COPY.waiting;
    case 'verifying': return DOWNLOADS_COPY.checking;
    case 'setting-up': return DOWNLOADS_COPY.settingUp;
    case 'installing': return DOWNLOADS_COPY.installing;
    case 'ready': return row.kind === 'app' ? DOWNLOADS_COPY.installed : DOWNLOADS_COPY.ready;
    case 'failed': return DOWNLOADS_COPY.failed;
    default: {
      const total = Math.max(0, row.bytesTotal);
      return `${total > 0 ? Math.min(99, Math.floor((Math.min(row.bytesDone, total) / total) * 100)) : 0}%`;
    }
  }
}

/** The pill's words. The voice's are the engine's answer: how far everything it needs is, the step after, that it stopped,
 *  and "Voice ready" once it is. An app's install (kind `app`) has no percent: it counts when the voice is through. Its
 *  words follow its tile: one that stopped has Try again, and one whose tile asks for a step is not "Installed". */
export function pillWords(rows: readonly Download[], voice: VoiceReady | null): string | null {
  const news = voiceNews(voice);
  const apps = rows.filter((row) => row.kind === 'app');
  if (news?.state === 'failed') return DOWNLOADS_COPY.downloadFailed;
  if (news?.state === 'checking' && news.percent === null) return DOWNLOADS_COPY.checking;
  if (news?.state === 'setting-up' && news.percent === null) return DOWNLOADS_COPY.settingUp;
  if (news && news.state !== 'ready') return DOWNLOADS_COPY.downloading(news.percent ?? 0);
  const stopped = apps.find((row) => row.state === 'failed');
  if (stopped) return DOWNLOADS_COPY.appAgain(stopped.label ?? stopped.id);
  if (apps.some(flying)) return DOWNLOADS_COPY.installing;
  const others = rows.filter((row) => row.kind !== 'app');
  if (others.some(flying)) {
    // Something besides the voice (another transcriber): how far it is.
    let done = 0;
    let total = 0;
    for (const row of others.filter(flying)) {
      const size = Math.max(0, row.bytesTotal);
      total += size;
      done += row.state === 'verifying' || row.state === 'setting-up' ? size : Math.min(Math.max(0, row.bytesDone), size);
    }
    return DOWNLOADS_COPY.downloading(total > 0 ? Math.min(99, Math.floor((done / total) * 100)) : 0);
  }
  if (others.some((row) => row.state === 'failed')) return DOWNLOADS_COPY.downloadFailed;
  if (voice?.state === 'ready' && (news || others.length)) return DOWNLOADS_COPY.voiceReady;
  return apps.length && !apps.some((row) => row.asks) ? stateWords(apps[0]) : null; // every one of them is through
}

/** The rows in their groups, as they come (a group is a run of rows with the same group). */
export function grouped(rows: readonly Download[]): Download[][] {
  const out: Download[][] = [];
  for (const row of rows) {
    const last = out[out.length - 1];
    if (last && (last[0].group ?? '') === (row.group ?? '')) last.push(row);
    else out.push([row]);
  }
  return out;
}

/** The engine's download snapshots and Retry. A start the engine refuses on
 *  Retry shows as the row's failure. */
export function useDownloads({ fetcher = fetch, enabled = true }: { fetcher?: Fetch; enabled?: boolean } = {}) {
  const [rows, setRows] = useState<readonly Download[]>([]);
  const [refused, setRefused] = useState<Readonly<Record<string, Failure>>>({});
  useEffect(() => enabled ? watchDownloads(setRows, { fetcher }) : undefined, [enabled, fetcher]);
  const retry = useCallback(async (id: string) => {
    setRefused(({ [id]: _gone, ...rest }) => rest);
    setRows((was) => was.map((row) => (row.id === id ? { ...row, state: 'queued', bytesDone: 0, error: undefined, errorDetails: undefined } : row)));
    try {
      await startDownload(id, fetcher);
    } catch (failed) {
      setRefused((was) => ({ ...was, [id]: pressFailure(failed) }));
    }
  }, [fetcher]);
  const shown = rows.map((row) => (refused[row.id] ? { ...row, state: 'failed' as const, ...refused[row.id] } : row));
  return { rows: shown, retry };
}

/** The list: groups separated by a line, each row its name, size and state; a failed row's Retry. */
export function DownloadsList({ rows, onRetry }: { rows: readonly Download[]; onRetry: (id: string) => void }) {
  return (
    <div className="fr-downloads">
      {grouped(rows).map((group, i) => (
        <ul key={`${group[0].group ?? ''}-${i}`} className="fr-downloads-group" data-group={group[0].group}>
          {group.map((row) => {
            const failure = row.kind === 'app' ? null : failureOf(row); // an app's install keeps its own reason
            const why = failure?.error ?? row.error;
            return (
              <li key={row.id} className="fr-download" data-state={row.state}>
                <span className="fr-download-name">{row.label ?? row.id}</span>
                <span className="fr-download-size">{sizeWords(row.bytesTotal)}</span>
                {row.state === 'failed' ? (
                  <button type="button" className="fr-download-retry" title={why || undefined} onClick={() => onRetry(row.id)}>
                    {row.kind === 'app' ? DOWNLOADS_COPY.again : DOWNLOADS_COPY.retry}
                  </button>
                ) : (
                  <span className="fr-download-state" aria-live={flying(row) ? 'polite' : undefined}>{stateWords(row)}</span>
                )}
                {failure ? <FailedLine className="fr-download-error" failure={failure} />
                  : row.state === 'failed' && row.error && <span className="fr-download-error" role="status">{plainReason(row.error)}</span>}
              </li>
            );
          })}
        </ul>
      ))}
    </div>
  );
}

/** The downloads label: its words, and the list when opened. At the window's top right, clear of what is pressed there
 *  (label-place.ts); in setup, in its title bar (FirstRunPanel.tsx). Nothing when the engine downloads nothing. */
export function DownloadsPill({ rows, voice, setup, onRetry }: { rows: readonly Download[]; voice: VoiceReady | null; setup?: boolean; onRetry: (id: string) => void }) {
  // A pop-over once open: Escape, a press outside or its summary close it (the shared dismiss).
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDetailsElement>(null);
  useDismiss(open, () => setOpen(false), [root]);
  // Opened and closed with "Voice ready" on it: the person has seen it.
  const seen = useRef(false);
  useEffect(() => {
    if (open) seen.current = true;
    else if (seen.current) { seen.current = false; endVoiceMoment(); }
  }, [open]);
  const words = pillWords(rows, voice);
  useClearPlace(root, !!words && !setup && !open);
  if (!words) return null;
  return (
    <details ref={root} open={open} onToggle={(event) => setOpen((event.currentTarget as HTMLDetailsElement).open)}
      className="fr-background-progress" aria-label={DOWNLOADS_COPY.title} data-voice={words === DOWNLOADS_COPY.voiceReady ? 'ready' : undefined} data-setup={setup || undefined}>
      <summary className="fm-overlay-control fm-overlay-control--row">
        <span role="status">{words}</span>
        <CaretDown aria-hidden="true" />
      </summary>
      <div className="fr-background-detail fm-has-corner-close">
        <CornerClose onClose={() => setOpen(false)} />
        <DownloadsList rows={rows} onRetry={onRetry} />
      </div>
    </details>
  );
}

/** Voice settings' card: the same list, under its name, while the engine lists any download. */
export function DownloadsCard({ fetcher }: { fetcher?: Fetch }) {
  const { rows, retry } = useDownloads({ fetcher });
  if (!rows.length) return null;
  return (
    <section className="settings-card fr-downloads-card" aria-label={DOWNLOADS_COPY.title}>
      <div className="settings-card__header">
        <div className="settings-card__title"><span>{DOWNLOADS_COPY.title}</span></div>
      </div>
      <div className="settings-card__body">
        <DownloadsList rows={rows} onRetry={(id) => void retry(id)} />
      </div>
    </section>
  );
}
