// fire host file ("go"): Voice settings' voice boxes,
// a copy of Orca's Voice → Speech Model list (stablyai/orca @ ccd4592, MIT, © 2026 Lovecast Inc.:
// src/renderer/src/components/settings/voice/VoiceSpeechModelSection.tsx), shown open, with no fold, in place of Fire's
// "Speech pipeline" card. Each box is setup's card (@elmo/first-run/ChoiceCard): the name, its size, and one plain
// line; what is always true of a box (offline) isn't said. Ears (the recogniser) and Voice (the speech engine) are separate, so a pick
// sets one of them and keeps the other (the engine names the box both make: /api/voice-boxes, fire_engine/voice_boxes.py).
// Two things come from Superwhisper, which Orca has no words for: a box not installed shows "Download · <size>", and a
// box this machine can't run is greyed and says why.
// The download works: "Download · <size>" (or a click on the row) asks the engine's voice-box
// routes (POST /api/voice-boxes/<id>/download, /cancel; GET /api/voice-boxes/downloads, through the first run's own
// client, @elmo/first-run/downloads), and the row shows it in place the way Orca's model rows do
// (VoiceSpeechModelRow.tsx): the line becomes "Downloading, <done> of <total> MB (<percent>%)" and the button
// "Cancel"; then the first run's words for the steps after (Waiting, Checking, Setting up); a failure is its
// sentence in the card, with Copy (@elmo/first-run/FailedLine), and the button downloads again. One queue per engine, so a download the first run started
// shows here too. Once it lands the rows are read again, and the box is there to pick.
// Fire's settings section is lifted, so nothing in its markup changes: the list is portalled in front of Fire's card (alpha's
// English listener and own voices into a second slot, right under Voice ID) and the card is hidden by an attribute (voice-boxes.css, imported by each door's main.tsx). Picking a row sets Fire's own speech pipeline preference, so the
// voice reopens on the new box as before (useSwitchBoardVM modification 15).
'use client';

import { useCallback, useEffect, useRef, useLayoutEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { engineRequest } from '@elmo/orca-client/request-error';
import { cancelDownload, failureOf, FAILURE_COPY, pressFailure, startDownload, watchDownloads, type Download, type Failure } from '@elmo/first-run/downloads';
import { FailedLine } from '@elmo/first-run/FailedLine';
import { ChoiceCard } from '@elmo/first-run/ChoiceCard';
import { DownloadsCard } from '@elmo/first-run/DownloadsList';

import { SettingsField } from '@/components/settings/SettingsPrimitives';
import { ConnectorToggle } from '@/shared/web-ui';
import type { Fetch } from './voice-per-chat';
import { AlphaVoice, speaksOwn, type VoiceChoice } from './AlphaVoice';
import { OwnVoicesOfChat } from './OwnVoices';
import type { LanguageAddOn } from '@elmo/first-run/chooser';

export type VoiceBoxRow = Readonly<{
  id: string;
  kind: 'ears' | 'voice' | string;
  label: string;
  tags: readonly string[];
  size: string;
  line: string;
  installed: boolean;
  /** Only a program this machine can't start locks a row (its one line in `lockReason`). */
  locked: boolean;
  lockReason: string | null;
  /** It needs more than half this machine's memory, as one sentence: advice, shown as its line; it still downloads. */
  memoryNote?: string | null;
  setup: string;
  selected: boolean;
  select: string;
  /** Its download's entry while one runs (or ran this session), as GET /api/voice-boxes/downloads gives it. */
  download?: Download | null;
}>;
export type VoiceBoxes = Readonly<{ pipeline: string | null; ears: string | null; voice: string | null; memoryGb: number; boxes: readonly VoiceBoxRow[];
  /** The build's edition: alpha shows one Voice page (AlphaVoice.tsx) with its choices, Light and Better. */
  edition?: 'alpha' | 'dev'; voiceChoices?: readonly VoiceChoice[] | null;
  /** Alpha's language add-on: null where there is none. */ languageAddOn?: LanguageAddOn | null;
  /** The graphics card's switch: null where the computer has none (fire_engine/boxes/graphics.py). */ graphics?: boolean | null }>;

export const VOICE_BOXES_COPY = {
  title: 'Voice engines',
  ears: 'Ears',
  voice: 'Voice',
  recommended: (line: string) => `Recommended. ${line}`,
  download: (size: string) => `Download · ${size}`,
  fetch: 'Download',
  cancel: 'Cancel',
  // Orca's words (VoiceSpeechModelRow.tsx), in MB as Orca counts
  downloading: (done: number, total: number, percent: number) => `Downloading, ${done} of ${total} MB (${percent}%)`,
  // the first run's words for the steps after the bytes (packages/first-run/src/downloads.ts)
  queued: 'Waiting',
  verifying: 'Checking',
  settingUp: 'Setting up',
  ready: 'Ready',
  graphics: 'Graphics card',
} as const;

/** How often the rows ask the engine where a download stands (the first run asks as often). */
const REPAIR_MS = 30_000;

/** Fire's title of the card this list replaces (VoiceSettingsSection.tsx, SpeechPipelineSettings). */
export const PIPELINE_CARD_TITLE = 'Speech pipeline';
/** Set on Fire's card while the list stands in for it (voice-boxes.css hides it). */
export const REPLACED = 'data-fm-replaced';
const STACK = '.se-voice-settings-surface .voice-settings-card-stack';

export async function fetchVoiceBoxes(pipeline: string | null | undefined, fetcher: Fetch = fetch): Promise<VoiceBoxes> {
  return engineRequest<VoiceBoxes>('Reading the voice boxes', fetcher, `/api/voice-boxes${pipeline ? `?pipeline=${encodeURIComponent(pipeline)}` : ''}`);
}

/** Fire's voice box card in a settings stack, by its title. Exported for tests. */
export function pipelineCard(stack: ParentNode): HTMLElement | null {
  for (const card of Array.from(stack.children) as HTMLElement[]) {
    if (card.querySelector('.settings-card__title')?.textContent?.trim() === PIPELINE_CARD_TITLE) return card;
  }
  return null;
}

/** Still on its way: queued, downloading, being checked or set up. */
export const inFlight = (download: Download | null | undefined): boolean =>
  !!download && download.state !== 'ready' && download.state !== 'failed';

/** What a click on a card does: pick it, download it, or nothing (it is chosen, on its way, or this machine can't run it:
 *  its card says why). */
export function rowAction(row: VoiceBoxRow, download: Download | null = null): 'pick' | 'download' | 'none' {
  if (row.locked) return 'none';
  if (!row.installed) return inFlight(download) ? 'none' : 'download';
  return row.selected ? 'none' : 'pick';
}

/** A download's line in its row: Orca's progress, then the first run's words for the steps after. */
export function downloadLine(download: Download): string {
  if (download.state === 'queued') return VOICE_BOXES_COPY.queued;
  if (download.state === 'verifying') return VOICE_BOXES_COPY.verifying;
  if (download.state === 'setting-up') return VOICE_BOXES_COPY.settingUp;
  if (download.state === 'ready') return VOICE_BOXES_COPY.ready;
  const total = Math.max(0, download.bytesTotal);
  const done = Math.min(Math.max(0, download.bytesDone), total);
  const percent = total > 0 ? Math.floor((done / total) * 100) : 0;
  return VOICE_BOXES_COPY.downloading(Math.round(done / 1e6), Math.round(total / 1e6), percent);
}

/** The rows' downloads: start, cancel, and follow the engine’s snapshots. `onLanded`: one
 *  finished, so the rows are read again (the box is installed now). Exported for tests. */
export function useBoxDownloads(
  data: VoiceBoxes | null,
  { fetcher = fetch, pollMs = REPAIR_MS, onLanded }: { fetcher?: Fetch; pollMs?: number; onLanded: () => void },
) {
  const [downloads, setDownloads] = useState<readonly Download[]>([]);
  const [errors, setErrors] = useState<Readonly<Record<string, Failure>>>({});
  // The rows carry each box's entry while one runs (the first run's too, one queue per engine).
  useEffect(() => {
    if (data) setDownloads(data.boxes.flatMap((row) => (row.download ? [row.download] : [])));
  }, [data]);
  const latest = useRef({ downloads, onLanded });
  latest.current = { downloads, onLanded };
  useEffect(() => watchDownloads((rows) => {
    const landed = latest.current.downloads.some((was) => inFlight(was) && rows.find((row) => row.id === was.id)?.state === 'ready');
    setDownloads(rows);
    if (landed) latest.current.onLanded();
  }, { fetcher, initial: false, fallbackMs: pollMs, needsRepair: () => latest.current.downloads.some(inFlight) }), [fetcher, pollMs]);

  const start = useCallback(async (id: string) => {
    setErrors(({ [id]: _gone, ...rest }) => rest);
    try {
      await startDownload(id, fetcher);
    } catch (failed) {
      setErrors((was) => ({ ...was, [id]: pressFailure(failed) }));
      return;
    }
    // On its way from now: the next ask brings the engine's own entry.
    setDownloads((was) => [...was.filter((d) => d.id !== id), { id, state: 'queued', bytesDone: 0, bytesTotal: 0 }]);
  }, [fetcher]);
  const cancel = useCallback(async (id: string) => {
    try {
      if (!await cancelDownload(id, fetcher)) return; // too late: its row stays, and the engine's next word says it is here
    } catch (failed) {
      setErrors((was) => ({ ...was, [id]: pressFailure(failed, FAILURE_COPY.notStopped) }));
      return;
    }
    setDownloads((was) => was.filter((d) => d.id !== id)); // the engine drops it; its part file stays for a resume
  }, [fetcher]);
  return { downloads, errors, start, cancel };
}

/** The list, given the rows. Exported for tests. */
export function VoiceBoxList({
  data,
  pending,
  onPick,
  downloads = [],
  errors = {},
  onDownload = () => {},
  onCancel = () => {},
  ownVoices,
}: {
  data: VoiceBoxes;
  pending: boolean;
  onPick: (pipeline: string) => void;
  downloads?: readonly Download[];
  errors?: Readonly<Record<string, Failure>>;
  onDownload?: (id: string) => void;
  onCancel?: (id: string) => void;
  /** Under the voices, while Chatterbox, the engine that speaks the user's own recordings, is the one chosen. */
  ownVoices?: ReactNode;
}) {
  const card = (row: VoiceBoxRow) => {
    const download = row.installed ? null : downloads.find((d) => d.id === row.id) ?? null;
    const action = rowAction(row, download);
    const going = inFlight(download);
    const failed = !row.installed && !row.locked && !going ? errors[row.id] ?? failureOf(download) : null;
    const fetches = !row.installed && !row.locked;
    return <ChoiceCard key={row.id} label={row.label} figure={fetches ? undefined : row.size /* its button says it */}
      data={{ 'data-voice-box': row.id, 'data-installed': String(row.installed), 'data-locked': String(row.locked) }}
      chosen={row.selected && row.installed} disabled={pending} blocked={row.locked}
      detail={row.locked ? row.lockReason : row.memoryNote || (row.tags.includes('recommended') ? VOICE_BOXES_COPY.recommended(row.line) : row.line)}
      comment={going && download ? <span aria-live="polite">{downloadLine(download)}</span>
        : failed ? <FailedLine card failure={failed} press={VOICE_BOXES_COPY.fetch} /> : null}
      onPick={() => {
        if (action === 'pick') onPick(row.select);
        else if (action === 'download') onDownload(row.id);
      }}
      action={!fetches ? null : (
        <button type="button" className="fm-overlay-control" onClick={() => (going ? onCancel(row.id) : onDownload(row.id))}>
          {going ? VOICE_BOXES_COPY.cancel : VOICE_BOXES_COPY.download(row.size)}
        </button>
      )} />;
  };
  return (
    <section className="settings-card fm-voice-boxes" aria-label={VOICE_BOXES_COPY.title}>
      <div className="settings-card__header">
        <div className="settings-card__title">
          <span>{VOICE_BOXES_COPY.title}</span>
        </div>
      </div>
      <div className="settings-card__body fm-voice-boxes-body">
        {/* one is chosen of the ears, and one of the voices */}
        <div className="fm-alpha-voice-layout">{(['ears', 'voice'] as const).map((kind) => <div key={kind} className="fm-alpha-voice-cards">
          <h4 className="fm-alpha-voice-label">{VOICE_BOXES_COPY[kind]}</h4>
          <div className="fr-tiles" role="radiogroup" aria-label={VOICE_BOXES_COPY[kind]}>
            {data.boxes.filter((row) => (row.kind === 'ears') === (kind === 'ears')).map(card)}
          </div>
        </div>)}</div>
        {ownVoices}
      </div>
    </section>
  );
}

/** The graphics card's switch, the same as Voice ID's; nothing where the computer has none. Exported for tests. */
export function GraphicsSwitch({ on, onTurned, fetcher = fetch }: { on?: boolean | null; onTurned: () => void; fetcher?: Fetch }) {
  const [pending, setPending] = useState(false);
  if (typeof on !== 'boolean') return null;
  const turn = async (next: boolean) => {
    setPending(true);
    try {
      await engineRequest('Turning the graphics card on or off', fetcher, '/api/voice-boxes/graphics',
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on: next }) });
    } catch { /* the switch stays where it was */ }
    setPending(false);
    onTurned();
  };
  return (
    <section className="settings-card"><div className="settings-card__body">
      <SettingsField label={VOICE_BOXES_COPY.graphics}>
        <ConnectorToggle on={on} ariaLabel={VOICE_BOXES_COPY.graphics} disabled={pending} onToggle={(next) => void turn(next)} />
      </SettingsField>
    </div></section>
  );
}

/** Puts the list in Voice settings, in Fire's "Speech pipeline" card's place, whenever that pane is open. */
export function VoiceBoxesInSettings({ pipeline, onPipelineChange, sessionId }: {
  pipeline: string | null | undefined; onPipelineChange: (pipeline: string) => void;
  /** The chat in front: alpha's Voice page reads the languages and voices through it. */
  sessionId?: string | null;
}) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  /** Alpha's Voice page: its English listener and the user's own voices go in a slot under Voice ID. */
  const [alpha, setAlpha] = useState(false);
  const [personal, setPersonal] = useState<HTMLElement | null>(null);
  const [data, setData] = useState<VoiceBoxes | null>(null);
  const [pending, setPending] = useState(false);
  const [reads, setReads] = useState(0);
  const reread = useCallback(() => setReads((n) => n + 1), []);
  const { downloads, errors, start, cancel } = useBoxDownloads(host ? data : null, { onLanded: reread });

  useLayoutEffect(() => {
    let frame = 0;
    const attach = () => {
      frame = 0;
      const stack = document.querySelector(STACK);
      const card = stack ? pipelineCard(stack) : null;
      setHost((current) => {
        if (current && card && current.nextElementSibling === card) return current;
        current?.remove();
        if (!card || !stack) return null;
        const next = document.createElement('div');
        next.className = 'fm-voice-boxes-host';
        card.before(next);
        return next;
      });
    };
    attach();
    const watcher = new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(attach);
    });
    watcher.observe(document.body, { childList: true, subtree: true });
    return () => {
      watcher.disconnect();
      if (frame) cancelAnimationFrame(frame);
      setHost((current) => {
        current?.remove();
        return null;
      });
    };
  }, []);

  // Alpha's slot right under Voice ID, in the same stack (only its own children are watched).
  useLayoutEffect(() => {
    const stack = host?.parentElement;
    if (!stack || !alpha) return;
    let frame = 0;
    const attach = () => {
      frame = 0;
      const voiceId = stack.querySelector(':scope > .se-voice-id-settings');
      setPersonal((current) => {
        if (current && voiceId && current.previousElementSibling === voiceId) return current;
        current?.remove();
        if (!voiceId) return null;
        const next = document.createElement('div');
        next.className = 'fm-voice-personal-host';
        voiceId.after(next);
        return next;
      });
    };
    attach();
    const watcher = new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(attach);
    });
    watcher.observe(stack, { childList: true });
    return () => {
      watcher.disconnect();
      if (frame) cancelAnimationFrame(frame);
      setPersonal((current) => {
        current?.remove();
        return null;
      });
    };
  }, [host, alpha]);

  // Fire's card stays in its place, hidden, while the list stands in for it.
  useLayoutEffect(() => {
    const card = host?.parentElement ? pipelineCard(host.parentElement) : null;
    if (!card) return;
    card.setAttribute(REPLACED, 'voice-boxes');
    return () => card.removeAttribute(REPLACED);
  }, [host]);

  // Read each time Voice settings opens, after every pick, and when a download lands (the engine says which rows are
  // installed now).
  useEffect(() => {
    if (!host) return;
    let live = true;
    fetchVoiceBoxes(pipeline).then(
      (next) => {
        if (!live) return;
        setData(next);
        setAlpha(next.edition === 'alpha' && !!next.voiceChoices?.length);
        setPending(false);
      },
      () => live && setPending(false),
    );
    return () => {
      live = false;
    };
  }, [host, pipeline, reads]);

  const pick = useCallback((next: string) => {
    setPending(true);
    onPipelineChange(next);
  }, [onPipelineChange]);

  if (!host || !data) return null;
  const graphics = <GraphicsSwitch on={data.graphics} onTurned={reread} />;
  if (data.edition === 'alpha' && data.voiceChoices?.length) {
    return createPortal(
      <>
      <AlphaVoice data={data} choices={data.voiceChoices} sessionId={sessionId} pending={pending} onPick={pick}
        downloads={downloads} errors={errors} onDownload={(id) => void start(id)} onCancel={(id) => void cancel(id)} downloadLine={downloadLine} onChanged={reread}
        personal={personal} />
      {graphics}
      </>,
      host,
    );
  }
  // The downloads list: the same component as setup's pill, above the boxes while any is listed.
  return createPortal(
    <>
    <DownloadsCard />
    <VoiceBoxList
      data={data}
      pending={pending}
      onPick={pick}
      downloads={downloads}
      errors={errors}
      onDownload={(id) => void start(id)}
      onCancel={(id) => void cancel(id)}
      ownVoices={speaksOwn(data) ? <OwnVoicesOfChat sessionId={sessionId} pipeline={data.pipeline} /> : null}
    />
    {graphics}
    </>,
    host,
  );
}
