// fire: the first-run conversation's centre panel.
//
// One shape for every frame:
//   - one title, at most one line, the frame's controls,
//     and a foot with the step bars on the left and Back / the next step on the right;
//   - drawn in the theme the user has (any roster theme, either mode), from the token layer only (first-run.css).
// Pictures only: no frame here does anything but call the handlers it is given (FirstRun.tsx gives the real ones).
import { createContext, useContext, useId, useState, type MouseEvent, type ReactNode } from 'react';
import { CaretLeft, CaretRight, MagicWand } from '@phosphor-icons/react';
import { desktopWindows, FloatingSurface } from '@elmo/ui/FireWindow';
import { SETUP_SIZE, SETUP_MIN, SETUP_MAX } from './SetupSurface';
import { SurfaceHead } from '@elmo/ui/SurfaceHead';

const WindowKind = createContext<'setup' | 'settings' | null>(null);
/** The downloads label, in setup's title bar on any device. */
const Downloads = createContext<ReactNode>(null);

export { desktopWindows };

/** A pill of what goes on meanwhile: the voice's download, the agent's connection (it keeps going while the user
 *  moves on). `note` replaces the percent when there is something to say instead (a step, or what failed). */
export type DownloadCue = { label: string; percent: number; note?: string };

export type FirstRunPanelProps = {
  /** Progress beside the title. */
  cues?: readonly DownloadCue[];
  title: string;
  icon?: ReactNode;
  /** Something that belongs beside the title, as the welcome's voice playing. */
  aside?: ReactNode;
  line?: string;
  step?: number;
  steps?: number;
  actions?: ReactNode;
  actionNote?: string;
  actionNoteId?: string;
  /** The note says what went wrong: read out at once, in the error colour. */
  actionNoteAlert?: boolean;
  children?: ReactNode;
  /** Like a story: a click on the panel's right edge moves
   *  forward, on its left edge back, with a quiet cue on hover. Clicks on controls keep doing their own thing. */
  onEdge?: { back?: () => void; next?: () => void };
  /** Alpha's one plain page (PlainSetup.tsx): it fills the frame the person sizes, which is the dialog (SetupSurface.tsx). */
  plain?: boolean;
  /** Across the whole panel, right under its title bar. */
  band?: ReactNode;
  /** The window's close × (as "Set up later" and Escape). */
  onClose?: () => void;
};

/** What a click lands on that has a job of its own (a control), so the edges leave it alone. */
const CONTROL = 'button, a, input, label, select, textarea, summary, .fr-language-area, .fr-chat, [role="button"], [role="radio"], [role="checkbox"], [contenteditable="true"]';

/** Which edge a point is on: the outer tenth of the panel's width (at least 48 px), outside any control. */
export function edgeAt(x: number, width: number, onControl: boolean): 'back' | 'next' | null {
  if (onControl || width <= 0) return null;
  const zone = Math.max(48, width * 0.1);
  return x <= zone ? 'back' : x >= width - zone ? 'next' : null;
}

export function FirstRunPanel({ cues, title, icon = <MagicWand aria-hidden="true" />, aside, line, step, steps, actions, actionNote, actionNoteId, actionNoteAlert, children, onEdge, onClose, plain, band }: FirstRunPanelProps) {
  const kind = useContext(WindowKind);
  const downloads = useContext(Downloads);
  const titleId = useId();
  const [edge, setEdge] = useState<'back' | 'next' | null>(null);
  const sideOf = (event: MouseEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const target = event.target as Element | null;
    const side = edgeAt(event.clientX - rect.left, rect.width, !!target?.closest?.(CONTROL));
    return side && onEdge?.[side] ? side : null;
  };
  const pills = cues?.length ? <div className="fr-cues">{cues.map((cue) => <ProgressCue key={cue.label} {...cue} />)}</div> : null;
  const speechSetup = step === 0;
  const panel = (
    <div className="fr-panel" {...(plain || kind ? {} : { role: 'dialog', 'aria-modal': true, 'aria-labelledby': titleId })} tabIndex={-1}
      onKeyDown={kind ? event => {
        // A disclosure is a native Tab stop that the floating frame's focus list omits.
        if (event.key === 'Tab' && (event.target as Element).closest('summary')) event.stopPropagation();
      } : undefined}
      data-edge={edge ?? undefined} data-speech-setup={speechSetup || undefined} data-plain={plain || undefined}
      onMouseMove={onEdge ? (event) => setEdge(sideOf(event)) : undefined} onMouseLeave={onEdge ? () => setEdge(null) : undefined}
      onClick={onEdge ? (event) => {
        const side = sideOf(event);
        if (side) onEdge[side]?.();
        // A mouse click leaves the keys with the panel (so Return moves on); the keyboard's own focus stays where it is.
        const panel = event.currentTarget;
        if (event.detail > 0) setTimeout(() => { if (panel.isConnected && !panel.querySelector('input:focus, textarea:focus, summary:focus, [aria-expanded="true"]:focus')) panel.focus({ preventScroll: true }); }, 0);
      } : undefined}>
      {onEdge?.back ? <span className="fr-edge" data-side="back" aria-hidden="true"><CaretLeft /></span> : null}
      {onEdge?.next ? <span className="fr-edge" data-side="next" aria-hidden="true"><CaretRight /></span> : null}
      {!kind && <SurfaceHead id={titleId} icon={icon} title={title} onClose={onClose}>
        {aside}
        {pills}
        {downloads}
      </SurfaceHead>}
      {band}
      <div className="fr-body">
        <div className="fr-content" onScroll={speechSetup ? (event) => {
          const scroller = event.currentTarget;
          const offset = Math.max(0, Math.min(scroller.scrollTop, scroller.scrollHeight - scroller.clientHeight));
          scroller.style.setProperty('--fr-scroll-offset', `${offset}px`);
        } : undefined}>
          {speechSetup ? <div className="fr-setup-page">{children}</div> : children}
        </div>
        {(actions || step !== undefined && steps !== undefined) && <div className="fr-foot">
          {step !== undefined && steps !== undefined && <StepBars step={step} steps={steps} />}
          {actionNote && <p id={actionNoteId} className={actionNoteAlert ? 'fr-action-note fr-error' : 'fr-action-note'} role={actionNoteAlert ? 'alert' : undefined}>{actionNote}</p>}
          <div className="fr-actions">{actions}</div>
        </div>}
      </div>
    </div>
  );
  if (!kind) return panel;
  return <FloatingSurface surfaceId={kind} title={title} icon={icon} aside={<>{aside}{pills}{downloads}</>}
    layerClassName="fr-overlay" className="fr-surface-frame" bodyClassName="fr-window-body"
    initialSize={plain ? SETUP_SIZE : { width: 1130, height: 820 }}
    constraints={plain ? { minWidth: SETUP_MIN.width, minHeight: SETUP_MIN.height, maxWidth: SETUP_MAX.width, maxHeight: SETUP_MAX.height }
      : { minWidth: 560, minHeight: 360 }}
    dismissible={!!onClose} onDismiss={onClose ?? (() => {})}>{panel}</FloatingSurface>;
}

/** Orca's step bars: the current one long, the ones done darker, the rest faint. */
export function StepBars({ step, steps }: { step: number; steps: number }) {
  return (
    <div className="fr-steps">
      <span>Step {step + 1} of {steps}</span>
      <span className="fr-step-bars" aria-hidden="true">{Array.from({ length: steps }, (_, i) => (
        <i key={i} data-state={i === step ? 'now' : i < step ? 'done' : 'next'} />
      ))}</span>
    </div>
  );
}

/** A ring and label for the download or connection in progress. */
export function ProgressCue({ label, percent, note }: DownloadCue) {
  const r = 6.5;
  const around = 2 * Math.PI * r;
  return (
    <div className="fr-cue" role="status">
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <circle className="fr-cue-track" cx="8" cy="8" r={r} />
        <circle className="fr-cue-done" cx="8" cy="8" r={r} strokeDasharray={`${(percent / 100) * around} ${around}`} />
      </svg>
      {note ? `${label} · ${note}` : `${label} ${percent}%`}
    </div>
  );
}

/** On desktop the FloatingSurface owns the backdrop. Touch sheets keep their outside press. */
export function FirstRunOverlay({ children, onOutside, windowKind, downloads }: {
  children: ReactNode; downloads?: ReactNode; onOutside?: () => void; windowKind?: 'setup' | 'settings';
}) {
  const inside = <Downloads.Provider value={downloads}>{children}</Downloads.Provider>;
  if (windowKind && desktopWindows()) return <WindowKind.Provider value={windowKind}>{inside}</WindowKind.Provider>;
  return (
    <div className="fr-overlay" data-outside={onOutside ? '' : undefined}
      onClick={onOutside ? (event) => { if (event.target === event.currentTarget) onOutside(); } : undefined}>
      {inside}
    </div>
  );
}
