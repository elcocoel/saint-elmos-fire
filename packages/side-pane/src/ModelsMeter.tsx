// Fire host file: the models meter, at the right end of the bottom strip, where Orca
// keeps its resource manager. The chip says how many local models are
// loaded on this machine and what they hold, coloured by the machine's memory pressure; its panel lists every one,
// Fire's and anyone else's (models-view.ts), longest idle first, each with its real memory, its idle time and its way
// out (Unload, or Quit behind its own confirm), and Fire's idle unload (the current voice always stays). Its one job
//: find what's loaded and doesn't need to be, fast.
//
// Closes on the chip, Escape, or a press outside: no one way only.
'use client';

import { onViewChange } from '@elmo/ui/view-changes';
import { useDismiss } from '@elmo/ui/dismiss';

import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { ArrowClockwise, Cpu, PushPin, Warning } from '@phosphor-icons/react';
import { SurfaceHead } from '@elmo/ui/SurfaceHead';
import {
  formatAgo,
  formatBytes,
  formatIdle,
  gpuLine,
  gpuShare,
  gpuTone,
  grouped,
  idleRows,
  isLongIdle,
  machineSegments,
  ModelsUnavailable,
  pressureTone,
  readModels,
  rowBadge,
  setModelsPolicy,
  sizeNotes,
  summary,
  swapLine,
  unloadModel,
  type ModelRow,
  type ModelsView,
} from './models-view';
import { surfaceActions } from '@elmo/surface/actions';
import { beginChange, runCommand } from '@elmo/surface/commands';
import { action, fail, ok } from '@elmo/surface/command-kit';
import './models.css';

/** GPU sampling while the panel is open. The strip receives the shared engine sample. */
export const OPEN_POLL_MS = 3_000;

export function useModels(open: boolean) {
  const [view, setView] = useState<ModelsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);

  const take = useCallback(async (read: () => Promise<ModelsView>) => {
    try {
      const next = await read();
      if (alive.current) { setView((was) => was && was.readAt > next.readAt ? was : next); setError(null); }
      return true;
    } catch (err) {
      if (alive.current) setError(err instanceof ModelsUnavailable ? err.message : "Fire's engine isn't answering.");
      return false;
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    const tick = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void take(() => readModels(fetch, open));
    };
    tick();
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
      return () => { alive.current = false; };
    }
    const off = onViewChange('models', (value) => {
      if (!value) tick();
      else if (!open && typeof value === 'object' && 'readAt' in value) {
        const next = value as ModelsView;
        setView((was) => was && was.readAt > next.readAt ? was : next);
        setError(null);
      }
    });
    const timer = open ? window.setInterval(tick, OPEN_POLL_MS) : undefined;
    return () => { alive.current = false; off(); window.clearInterval(timer); };
  }, [open, take]);

  /** Unload one model: null when it went through (or will once its load is done), else why not, for its row. A
   *  refused unload isn't the engine going quiet, so the strip's "last reading" warning stays out of it. */
  const unload = useCallback(async (id: string): Promise<string | null> => {
    try {
      const next = await unloadModel(id);
      if (alive.current) { setView((was) => was && was.readAt > next.readAt ? was : next); setError(null); }
      return null;
    } catch (err) {
      return err instanceof ModelsUnavailable ? err.message : "Fire's engine isn't answering.";
    }
  }, []);

  return { view, error, take, unload };
}

/** The open panel, wherever it is drawn. */
const PANEL = '.fm-models-panel';

export function ModelsMeter() {
  const [open, setOpen] = useState(false);
  const { view, error, take, unload } = useModels(open);
  const [anchor, setAnchor] = useState<{ right: number; bottom: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  // The panel is drawn where the window's other menus are, in the body: there an iPhone's or iPad's own message box,
  // which lies over the page just above the strip, sees it come and makes way (native-box/AppBox.tsx).
  useDismiss(open, close, [root, PANEL]);
  // The strip's models button as a command (the window as data): models.open.
  const toggleModels = () => {
    const button = root.current?.querySelector<HTMLElement>('.fm-models-trigger');
    if (button) {
      const rect = button.getBoundingClientRect();
      setAnchor({ right: Math.max(8, window.innerWidth - rect.right), bottom: Math.max(8, window.innerHeight - rect.top + 8) });
    }
    setOpen((was) => !was);
  };
  const modelsNow = useRef({ open, toggleModels, shown: !!view });
  modelsNow.current = { open, toggleModels, shown: !!view };
  useEffect(() => surfaceActions.register(action('models.open', 'Open or close the models on this machine (the strip’s models button): what is loaded, its memory, and keep or quit each. undo closes it again.', {}, [], (_args, context) => {
    const h = modelsNow.current;
    if (!h.shown) return fail('unavailable', 'The engine’s models can’t be read now.');
    const was = h.open;
    const done = beginChange(context);
    h.toggleModels();
    done(was ? 'closing the models' : 'opening the models', () => { if (modelsNow.current.open !== was) modelsNow.current.toggleModels(); });
    return ok({ said: was ? 'The models are closed.' : 'The models are open.', undo: 'undo' });
  })), []);

  if (!view) {
    return error ? (
      <div className="fm-models" data-models-state="unreachable">
        <span className="fm-models-unreachable" title={error}><Warning aria-hidden="true" /> Models unavailable</span>
      </div>
    ) : null;
  }
  const { count, bytes } = summary(view);
  const tone = pressureTone(view);
  return (
    <div className="fm-models" data-models-state={error ? 'stale' : 'ok'} ref={root}>
      <button
        type="button"
        className="fm-models-trigger"
        aria-label="Models on this machine"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={error ? `${error}` : `${count} loaded · ${formatBytes(bytes)} · memory pressure ${view.machine.pressure ?? 'unknown'}`}
        data-command="models.open"
        onClick={() => void runCommand('models.open')}
      >
        <Cpu aria-hidden="true" className="fm-models-mark" />
        <span className="fm-models-num">{count}</span>
        <span className="fm-models-dot">·</span>
        <span className="fm-models-num" data-tone={tone}>{formatBytes(bytes)}</span>
        <span className="fm-models-pressure" data-tone={tone} aria-hidden="true" />
        {error ? <Warning className="fm-models-warn" aria-label="The engine isn't answering: the last reading" /> : null}
      </button>
      {open ? ((panel) => anchor ? createPortal(panel, document.body) : panel)(
        <ModelsPanel
          onClose={close}
          view={view}
          error={error}
          style={anchor ? { position: 'fixed', right: anchor.right, bottom: anchor.bottom } : undefined}
          onRefresh={() => void take(() => readModels(fetch, true))}
          onUnload={unload}
          onPolicy={(change) => void take(() => setModelsPolicy(change))}
        />,
      ) : null}
    </div>
  );
}

export function ModelsPanel({ view, error, style, onRefresh, onUnload, onPolicy, onClose }: {
  /** The head's ×. */
  onClose?: () => void;
  view: ModelsView;
  error?: string | null;
  style?: CSSProperties;
  onRefresh: () => void;
  /** null when it went through (or will once its load is done), else why it didn't, in plain words. */
  onUnload: (id: string) => Promise<string | null>;
  onPolicy: (change: { idleMinutes?: number; pin?: string; unpin?: string }) => void;
}) {
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ id: string; why: string } | null>(null);
  const act = async (row: ModelRow) => {
    if (row.confirm && confirming !== row.id) { setConfirming(row.id); return; }
    setConfirming(null);
    setBusy(row.id);
    setFailed(null);
    const why = await onUnload(row.id);
    setBusy(null);
    if (why) setFailed({ id: row.id, why });
  };

  const total = view.machine.totalBytes ?? 0;
  const segments = machineSegments(view);
  const swap = swapLine(view.machine.swap);
  const idle = idleRows(view);
  const idleBytes = idle.reduce((sum, m) => sum + (m.bytes ?? 0), 0);

  return (
    <div className="fm-models-panel" role="dialog" aria-label="Models on this machine" style={style}>
      <SurfaceHead icon={<Cpu aria-hidden="true" />} title="Models" onClose={onClose}>
        <button type="button" className="fm-models-icon-button" aria-label="Refresh" title="Refresh" onClick={onRefresh}>
          <ArrowClockwise aria-hidden="true" />
        </button>
      </SurfaceHead>
      {error ? <p className="fm-models-note fm-models-note--warn">{error}</p> : null}

      {total ? (
        <div className="fm-models-machine">
          <div className="fm-models-machine-line">
            <span>{`${formatBytes(view.machine.usedBytes)} of ${formatBytes(total)} in use`}</span>
            <span data-tone={pressureTone(view)}>{`Pressure ${view.machine.pressure ?? 'unknown'}`}</span>
          </div>
          <div className="fm-models-bar" role="img" aria-label={segments.map((s) => `${s.label} ${formatBytes(s.bytes)}`).join(', ')}>
            {segments.map((s) => (
              <span key={s.id} className="fm-models-seg" data-seg={s.id} style={{ flexGrow: s.bytes / total }} title={`${s.label}: ${formatBytes(s.bytes)}`} />
            ))}
          </div>
          <div className="fm-models-legend">
            {segments.map((s) => (
              <span key={s.id} className="fm-models-legend-item"><span className="fm-models-swatch" data-seg={s.id} />{`${s.label} ${formatBytes(s.bytes)}`}</span>
            ))}
            {swap ? <span data-tone={swap.tone === 'calm' ? undefined : swap.tone}>{swap.text}</span> : null}
          </div>
        </div>
      ) : null}

      {view.gpu ? <GpuBlock gpu={view.gpu} /> : null}

      <p className="fm-models-idle-line" data-idle={idle.length > 0}>
        {idle.length
          ? `${idle.length} idle over ${view.policy.idleMinutes || 10} min · ${formatBytes(idleBytes)}`
          : `None idle over ${view.policy.idleMinutes || 10} min`}
      </p>

      <div className="fm-models-list">
        {grouped(view).map(({ source, rows }) => (
          <section key={source.id} className="fm-models-group" aria-label={source.label}>
            <div className="fm-models-group-head">
              <span>{source.label}</span>
              {source.heldBytes && source.id !== 'fire' && source.id !== 'process'
                ? <span className="fm-models-muted">{[`${formatBytes(source.heldBytes)} in all`, gpuShare(source)].filter(Boolean).join(' · ')}</span>
                : null}
            </div>
            {rows.map((row) => {
              const idleText = formatIdle(row.idleSeconds);
              const onGpu = gpuShare(row);
              const notes = sizeNotes(row);
              const badge = rowBadge(row);
              const why = failed?.id === row.id ? failed.why : row.unloadError;
              return (
                <div key={row.id} className="fm-models-row" data-model={row.id} data-state={row.state}>
                  <div className="fm-models-row-main">
                    <div className="fm-models-row-name">
                      <span className="fm-models-name" title={row.name}>{row.name}</span>
                      {row.chosen && row.id !== 'fire:engine' ? <span className="fm-models-badge">current voice</span> : null}
                      {badge ? <span className="fm-models-badge">{badge}</span> : null}
                    </div>
                    <div className="fm-models-row-detail" title={row.detail}>
                      {idleText ? <span data-tone={isLongIdle(view, row) && row.action ? 'warning' : undefined}>{idleText}</span> : null}
                      {idleText && row.detail ? ' · ' : null}
                      {row.detail}
                    </div>
                  </div>
                  <div className="fm-models-row-size">
                    <span className="fm-models-num">{formatBytes(row.bytes)}</span>
                    {notes.length ? <span className="fm-models-muted">{notes.join(' · ')}</span> : null}
                    {onGpu
                      ? <span className="fm-models-gpu" data-tone={(row.gpuPercent ?? 0) >= 50 ? 'warning' : undefined}>{onGpu}</span>
                      : null}
                  </div>
                  <div className="fm-models-row-tools">
                    {row.source === 'fire' && row.action ? (
                      <button
                        type="button"
                        className="fm-models-icon-button"
                        aria-pressed={row.pinned}
                        aria-label={row.pinned ? `Let ${row.name} unload when idle` : `Keep ${row.name} loaded`}
                        title={row.pinned ? 'Kept loaded' : 'Keep loaded'}
                        onClick={() => onPolicy(row.pinned ? { unpin: row.id } : { pin: row.id })}
                      >
                        <PushPin aria-hidden="true" weight={row.pinned ? 'fill' : 'regular'} />
                      </button>
                    ) : null}
                    {row.action ? (
                      confirming === row.id ? (
                        <span className="fm-models-confirm">
                          <button type="button" className="fm-models-action" data-danger="true" onClick={() => void act(row)}>Quit it</button>
                          <button type="button" className="fm-models-action" onClick={() => setConfirming(null)}>Keep</button>
                        </span>
                      ) : (
                        <button type="button" className="fm-models-action" disabled={busy === row.id || !!row.unloadPending}
                          onClick={() => void act(row)}
                          title={row.action === 'quit' ? `Quit (pid ${row.pid})` : row.unloadPending ? 'Unloads when the load is done' : undefined}>
                          {busy === row.id ? '…' : row.actionLabel}
                        </button>
                      )
                    ) : null}
                  </div>
                  {why ? <p className="fm-models-note fm-models-note--warn">{why}</p> : null}
                  {confirming === row.id ? <p className="fm-models-note">{`Quit ${row.name}?`}</p> : null}
                </div>
              );
            })}
          </section>
        ))}
      </div>

      <div className="fm-models-rule" />
      <div className="fm-models-policy">
        <span className="fm-models-policy-label">Unload Fire's idle models after</span>
        <div className="fm-segmented fm-models-segmented" role="radiogroup" aria-label="Unload Fire's idle models after">
          {view.policy.choices.map((minutes) => (
            <button key={minutes} type="button" role="radio" aria-checked={view.policy.idleMinutes === minutes} onClick={() => onPolicy({ idleMinutes: minutes })}>
              {minutes === 0 ? 'Never' : `${minutes} min`}
            </button>
          ))}
        </div>
      </div>

      {view.unloaded.length ? (
        <>
          <div className="fm-models-rule" />
          <div className="fm-models-recent">
            {[...view.unloaded].reverse().slice(0, 4).map((u) => (
              <span key={`${u.id}-${u.at}`} className="fm-models-muted">{`${u.name} unloaded${u.reason === 'asked' ? '' : ` (${u.reason})`} · ${formatBytes(u.bytes)} · ${formatAgo(u.at, Date.now())}`}</span>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}

/** The GPU while the panel is open: how busy, its memory, clock, power and memory traffic as far as this system says,
 *  and the busiest programs; one plain line when there's no reading here. */
function GpuBlock({ gpu }: { gpu: NonNullable<ModelsView['gpu']> }) {
  if (!gpu.available) return <p className="fm-models-note">{gpu.reason}</p>;
  if (gpu.pending) return <p className="fm-models-note">Reading the GPU…</p>;
  const tone = gpuTone(gpu);
  const busy = Math.max(0, Math.min(100, gpu.busyPercent ?? 0));
  return (
    <div className="fm-models-machine fm-models-gpu-block" aria-label="GPU">
      <div className="fm-models-machine-line">
        <span data-tone={tone}>{gpuLine(gpu)}</span>
        {gpu.thermal && gpu.thermal !== 'Nominal' ? <span data-tone="warning">{gpu.thermal}</span> : null}
      </div>
      {gpu.busyPercent != null ? (
        <div className="fm-models-bar" role="img" aria-label={`GPU ${Math.round(busy)}% busy`}>
          <span className="fm-models-seg" data-seg="gpu" data-tone={tone} style={{ flexGrow: busy / 100 }} />
          <span className="fm-models-seg" data-seg="free" style={{ flexGrow: 1 - busy / 100 }} />
        </div>
      ) : null}
      <div className="fm-models-legend">
        {gpu.top?.length
          ? <span>{`Busiest: ${gpu.top.map((t) => `${t.name} ${Math.round(t.percent)}%`).join(' · ')}`}</span>
          : <span>Nothing is using the GPU much.</span>}
      </div>
    </div>
  );
}
