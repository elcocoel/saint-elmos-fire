// fire: the downloads list, one component for setup's pill and Voice settings.
//   - Everything the engine downloads, the first launch's boxes included, in the order they arrive: the engine's queue
//     (GET /api/voice-boxes/downloads gives it in that order, each row with its name, kind and group), not setup's plan.
//   - Rows: name, size, state. Groups (the ears; the small voice; the rest by tier) are separated visually, with no
//     headings or descriptions. Micro copy only.
//   - The one thing communicated: the voice works. Once the first voice has arrived and can speak, the pill says so.
//   - A failed row has Retry, and nothing else has a control.
'use client';

import { CornerClose } from '@elmo/ui/SurfaceHead';
import { plainReason } from '@elmo/orca-client/request-error';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useDismiss } from '@elmo/ui/dismiss';
import { CaretDown } from '@phosphor-icons/react';
import { startDownload, watchDownloads, type Download } from './downloads';
import type { Fetch } from './voice-set';

export const DOWNLOADS_COPY = {
  title: 'Downloads',
  waiting: 'Waiting',
  checking: 'Checking',
  settingUp: 'Setting up',
  installing: 'Installing',
  ready: 'Ready',
  failed: 'Failed',
  retry: 'Retry',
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

/** A row's state, in one word or a percent. */
export function stateWords(row: Download): string {
  switch (row.state) {
    case 'queued': return DOWNLOADS_COPY.waiting;
    case 'verifying': return DOWNLOADS_COPY.checking;
    case 'setting-up': return DOWNLOADS_COPY.settingUp;
    case 'installing': return DOWNLOADS_COPY.installing;
    case 'ready': return DOWNLOADS_COPY.ready;
    case 'failed': return DOWNLOADS_COPY.failed;
    default: {
      const total = Math.max(0, row.bytesTotal);
      return `${total > 0 ? Math.min(99, Math.floor((Math.min(row.bytesDone, total) / total) * 100)) : 0}%`;
    }
  }
}

/** The voice works: a voice has arrived, the core box (when listed) is here, and some ears are (when any are listed). */
export function voiceWorks(rows: readonly Download[]): boolean {
  const ready = (row: Download) => row.state === 'ready';
  const of = (kind: string) => rows.filter((row) => row.kind === kind);
  const ears = of('ears');
  return of('voice').some(ready) && of('core').every(ready) && (!ears.length || ears.some(ready));
}

/** The pill's words: "Voice ready" once the voice works; before, the way to the first voice in percent (what the
 *  first voice waits for: every row up to it), or that a download failed; null when there is nothing to show. */
export function pillWords(all: readonly Download[]): string | null {
  if (!all.length) return null;
  // An app's install (setup's other apps, kind `app`) has no percent: it counts only when nothing else is on its way.
  const rows = all.filter((row) => row.kind !== 'app');
  if (!rows.length) {
    if (all.some((row) => row.state === 'failed')) return DOWNLOADS_COPY.downloadFailed;
    return all.some(flying) ? DOWNLOADS_COPY.installing : DOWNLOADS_COPY.ready;
  }
  if (all.some((row) => row.kind === 'app' && row.state === 'failed') && !voiceWorks(rows)) return DOWNLOADS_COPY.downloadFailed;
  if (voiceWorks(rows)) return all.some((row) => row.kind === 'app' && flying(row)) ? DOWNLOADS_COPY.installing : DOWNLOADS_COPY.voiceReady;
  if (rows.some((row) => row.state === 'failed')) return DOWNLOADS_COPY.downloadFailed;
  const first = rows.findIndex((row) => row.kind === 'voice');
  const ahead = first < 0 ? rows : rows.slice(0, first + 1);
  let done = 0;
  let total = 0;
  for (const row of ahead) {
    const size = Math.max(0, row.bytesTotal);
    total += size;
    done += row.state === 'ready' || row.state === 'verifying' || row.state === 'setting-up' ? size : Math.min(Math.max(0, row.bytesDone), size);
  }
  return DOWNLOADS_COPY.downloading(total > 0 ? Math.min(99, Math.floor((done / total) * 100)) : 0);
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
  const [refused, setRefused] = useState<Readonly<Record<string, string>>>({});
  useEffect(() => enabled ? watchDownloads(setRows, { fetcher }) : undefined, [enabled, fetcher]);
  const retry = useCallback(async (id: string) => {
    setRefused(({ [id]: _gone, ...rest }) => rest);
    setRows((was) => was.map((row) => (row.id === id ? { ...row, state: 'queued', bytesDone: 0, error: undefined } : row)));
    try {
      await startDownload(id, fetcher);
    } catch (failed) {
      setRefused((was) => ({ ...was, [id]: failed instanceof Error ? failed.message : String(failed) }));
    }
  }, [fetcher]);
  const shown = rows.map((row) => (refused[row.id] ? { ...row, state: 'failed' as const, error: refused[row.id] } : row));
  return { rows: shown, retry };
}

/** The list: groups separated by a line, each row its name, size and state; a failed row's Retry. */
export function DownloadsList({ rows, onRetry }: { rows: readonly Download[]; onRetry: (id: string) => void }) {
  return (
    <div className="fr-downloads">
      {grouped(rows).map((group, i) => (
        <ul key={`${group[0].group ?? ''}-${i}`} className="fr-downloads-group" data-group={group[0].group}>
          {group.map((row) => (
            <li key={row.id} className="fr-download" data-state={row.state}>
              <span className="fr-download-name">{row.label ?? row.id}</span>
              <span className="fr-download-size">{sizeWords(row.bytesTotal)}</span>
              {row.state === 'failed' ? (
                <button type="button" className="fr-download-retry" title={row.error || undefined} onClick={() => onRetry(row.id)}>
                  {DOWNLOADS_COPY.retry}
                </button>
              ) : (
                <span className="fr-download-state" aria-live={flying(row) ? 'polite' : undefined}>{stateWords(row)}</span>
              )}
              {row.state === 'failed' && row.error && <span className="fr-download-error" role="status">{plainReason(row.error)}</span>}
            </li>
          ))}
        </ul>
      ))}
    </div>
  );
}

/** Setup's pill at the top right: its words, and the list when opened. Nothing when the engine downloads nothing. */
export function DownloadsPill({ rows, onRetry }: { rows: readonly Download[]; onRetry: (id: string) => void }) {
  // A pop-over once open: Escape, a press outside or its summary close it (the shared dismiss).
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDetailsElement>(null);
  useDismiss(open, () => setOpen(false), [root]);
  const words = pillWords(rows);
  if (!words) return null;
  const works = voiceWorks(rows);
  return (
    <details ref={root} open={open} onToggle={(event) => setOpen((event.currentTarget as HTMLDetailsElement).open)}
      className="fr-background-progress" aria-label={DOWNLOADS_COPY.title} data-voice={works ? 'ready' : undefined}>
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
