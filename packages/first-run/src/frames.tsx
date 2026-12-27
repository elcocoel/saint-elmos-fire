// fire:
// Accept the speech setup, connect apps and choose appearance.
// FirstRun supplies the engine's facts and action handlers for each page.
import { CornerClose } from '@elmo/ui/SurfaceHead';
import { useDismiss } from '@elmo/ui/dismiss';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, Check, Cpu, Memory, Microphone, Pause, Play, SpeakerHigh, TextT } from '@phosphor-icons/react';
import { actionLabel, type AppDownload } from '@elmo/orca-client/homes';
import { gb, receiptSize, takesLine } from '@elmo/ui/size';
import { DisclosureSummary } from '@elmo/ui/DisclosureSummary';
import { ThemePicker, type PickerTheme } from '@elmo/ui/ThemePicker';
import { AgentIcon } from '@elmo/ui/orca/components/agent/AgentIcon';
import { FirstRunPanel, type DownloadCue } from './FirstRunPanel';
import type { SetProgress } from './downloads';
import { listed, type ChooserAnswer, type Preset } from './chooser';
import type { Mac } from './voice-set';
import { LanguagePicker } from './LanguagePicker';

/** What every frame is told: where it sits in setup, how to move on, and how to leave for now. `onForward`: what the
 *  panel's own gestures do to move on (its right edge, the arrow and Return keys), when that isn't `onNext`. */
export type FrameNav = { step: number; steps: number; onNext: () => void; onBack?: () => void; onLater?: () => void; onForward?: () => void };

/** The panel's edges, like a story: the right one moves on, the left one back. */
const edges = (nav: FrameNav) => ({ back: nav.onBack, next: nav.onForward ?? nav.onNext });

export const COPY = {
  later: 'Set up later',
  next: 'Continue',
  done: 'Done',
  back: 'Back',
  connected: 'Connected',
  // 1 · settle everything
  welcome: 'Welcome to Fire',
  tagline: 'Choose your languages and review your speech setup.',
  hearsAndSpeaks: (names: string) => `Hears and speaks ${names}`,
  notCovered: (names: string) => `Not covered: ${names}`,
  over: (peak: string, budget: string) => `Up to ${peak} at once: more than the ${budget} available for voice. It may slow the machine down.`,
  // 2 · your agent (and, secondary, appearance)
  appsTitle: 'Your agent',
  appsLine: 'Connect the agent app you’ll talk to.',
  uses: 'Memory the voice uses',
  toDownload: 'To download',
  listening: 'Listening',
  voiceOf: (label: string) => `${label} voice`,
  addOn: 'Language add-on',
  software: 'Software',
  noAgent: 'No agent app connected',
  lightOrDark: 'Light or dark',
  optimize: 'Optimize for me',
  downloadAll: 'Download all',
  mixAndMatch: 'Mix and match',
  installed: 'Installed',
  coming: 'Coming',
  noneOfYours: 'None of your languages',
  waiting: (name: string) => `Waiting for you to sign in to ${name}`,
} as const;

export function Next({ onNext, label = COPY.next, disabled, describedBy }: { onNext: () => void; label?: string; disabled?: boolean; describedBy?: string }) {
  return <button type="button" className="fm-overlay-control fm-overlay-control--prominent fm-overlay-control--primary fr-button--primary"
    onClick={onNext} disabled={disabled} aria-describedby={describedBy}>{label}<ArrowRight aria-hidden="true" /></button>;
}
function Back({ onBack }: { onBack?: () => void }) {
  return <button type="button" className="fm-overlay-control fm-overlay-control--row" onClick={onBack}
    disabled={!onBack} aria-hidden={!onBack || undefined} data-nav-placeholder={!onBack || undefined}>{COPY.back}</button>;
}
/** "Set up later": closes the first run for now, from any pane. */
export function Later({ onLater }: { onLater?: () => void }) {
  return onLater ? <button type="button" className="fm-overlay-control fm-overlay-control--row fr-later" data-later="" onClick={onLater}>{COPY.later}</button> : null;
}

/** "Done": closes setup, once an app is connected. */
export function Done({ onDone }: { onDone?: () => void }) {
  return onDone ? <button type="button" className="fm-overlay-control fm-overlay-control--row" data-done="" onClick={onDone}>{COPY.done}</button> : null;
}

/** The recorded welcome for the language, playing beside the title, with a pause. Nothing when there is no clip. */
/** The recorded welcome, when there is one. It names no one: it's the welcome, not a person. */
export function WelcomeVoice({ playing, onToggle }: { playing: boolean; onToggle: () => void }) {
  return (
    <div className="fr-playing" role="status" aria-label={playing ? 'The welcome is playing' : 'The welcome'} data-playing={playing ? 'true' : 'false'}>
      <span className="fr-bars" aria-hidden="true">{Array.from({ length: 8 }, (_, i) => <b key={i} />)}</span>
      Welcome
      <button type="button" className="fr-round" aria-label={playing ? 'Pause' : 'Play'} onClick={onToggle}>
        {playing ? <Pause weight="fill" /> : <Play weight="fill" />}
      </button>
    </div>
  );
}

export { gb, receiptSize };

export function SetupCheck({ checked, disabled, onChange, label }: {
  checked: boolean; disabled?: boolean; onChange: () => void; label?: string;
}) {
  return <span className="fr-check">
    <input type="checkbox" checked={checked} disabled={disabled} onChange={onChange} aria-label={label} />
    <span className="fr-check-mark" aria-hidden="true"><Check weight="bold" /></span>
  </span>;
}


function namesOf(answer: ChooserAnswer | null): Record<string, string> {
  return Object.fromEntries((answer?.languages ?? []).map((row) => [row.id, row.name]));
}

/** What the pick does, in a few words: the languages heard and spoken, and those it leaves out. */
function coverage(answer: ChooserAnswer | null): string {
  if (!answer) return '';
  const names = namesOf(answer);
  const both = answer.languages.filter((row) => row.want && row.ears && row.voice).map((row) => row.name);
  const missing = answer.choice.missing.map((m) => names[m.id] ?? m.id);
  return [both.length ? COPY.hearsAndSpeaks(listed(both)) : null, missing.length ? COPY.notCovered(listed(missing)) : null]
    .filter(Boolean).join(' · ');
}

/** The pick's boxes, named: "Nemotron Unified + VoxCPM2". */
export function setName(answer: ChooserAnswer | null): string {
  if (!answer) return '';
  const label = (id: string) => answer.options.find((o) => o.id === id)?.label ?? id;
  return [listed(answer.choice.ears.map(label)), listed(answer.choice.voices.map(label))].filter(Boolean).join(' + ');
}

/** The performance components, with room for another component in the engine's answer later. */
function MachineComponents({ items }: { items: readonly { glyph: ReactNode; value: string; label: ReactNode }[] }) {
  return <div className="fr-machine-components">{items.map((item) => (
    <div className="fr-machine-component" key={item.value}>
      {item.glyph}<span className="fr-component-value">{item.value}</span><span className="fr-component-label">{item.label}</span>
    </div>
  ))}</div>;
}

/** "Your machine": its chip and memory, and what `children` say of it. */
function MachineArea({ mac, children }: { mac: Mac; children?: ReactNode }) {
  return <section className="fr-area fr-mac" aria-label="Your machine" data-row="mac">
    <div className="fm-section-band fr-rail-head"><h3 className="fm-section-label fr-area-label">Your machine</h3></div>
    <MachineParts mac={mac} />
    {children}
  </section>;
}

function MachineParts({ mac }: { mac: Mac }) {
  return <MachineComponents items={[
    { glyph: <Cpu aria-hidden="true" />, value: mac.chip, label: null },
    { glyph: <Memory aria-hidden="true" />, value: `${mac.memoryGb} GB`, label: 'memory' },
  ]} />;
}

/** The machine's memory as one bar, with the parts of it named. */
function MemoryMeter({ memoryGb, segments }: { memoryGb: number; segments: readonly { name: string; gb: number }[] }) {
  return <div className="fr-memory-meter" aria-hidden="true">
    {segments.filter((segment) => segment.gb > 0).map((segment) => (
      <span key={segment.name} data-ram-segment={segment.name} style={{ width: `${segment.gb / memoryGb * 100}%` }} />
    ))}
  </div>;
}

/** Alpha's: the machine, and the memory the voice picked uses at once (`comfortable`: it runs well here). */
export function VoiceOnMachine({ mac, peakGb, comfortable }: { mac: Mac; peakGb: number; comfortable: boolean }) {
  return <><MachineParts mac={mac} />{mac.memoryGb > 0 && <>
    <p className="fr-budget-label">{COPY.uses} <strong>{gb(peakGb)}</strong></p>
    <MemoryMeter memoryGb={mac.memoryGb} segments={[{ name: comfortable ? 'peak' : 'over', gb: Math.min(peakGb, mac.memoryGb) }]} />
  </>}</>;
}

/** A receipt line in plain words: what it is for (Listening, Light voice, Better voice, Language add-on, Software), never
 *  its engine; lines for the same thing are one line. `addOnBox`: the box the ticked add-on brings. */
function plainLines(rows: readonly { id: string; bytes: number }[], answer: ChooserAnswer, addOnBox?: string) {
  const name = (id: string) => {
    if (id === addOnBox) return COPY.addOn;
    const choice = answer.voiceChoices?.find((item) => item.box === id);
    return !choice || choice.kind === 'ears' ? COPY.listening : COPY.voiceOf(choice.label);
  };
  const lines = new Map<string, number>();
  for (const row of rows) lines.set(name(row.id), (lines.get(name(row.id)) ?? 0) + row.bytes);
  return [...lines].map(([label, bytes]) => ({ label, bytes }));
}

/** Alpha's: what the voice picked still downloads, as one line with its total that opens to the receipt. */
export function VoiceDownloads({ answer, addOnBox }: { answer: ChooserAnswer; addOnBox?: string }) {
  const { installation } = answer;
  const total = installation?.totalBytes ?? installation?.bytes ?? 0;
  if (!installation || installation.error || total <= 0) return null;
  const lines = plainLines(installation.rows, answer, addOnBox);
  if (installation.runtimeBytes) lines.push({ label: COPY.software, bytes: installation.runtimeBytes });
  // Its area keeps its height, so nothing around it moves: opened, the receipt comes into view whole.
  return <details className="fr-install-summary" onToggle={(event) => { if (event.currentTarget.open) event.currentTarget.scrollIntoView({ block: 'nearest' }); }}>
    <DisclosureSummary><span>{COPY.toDownload}</span><strong>{receiptSize(total)}</strong></DisclosureSummary>
    <ul>{lines.filter((line) => line.bytes > 0).map((line) => <li key={line.label} className="fr-receipt-line">
      <span>{line.label}</span><span>{receiptSize(line.bytes)}</span></li>)}</ul>
  </details>;
}

// Four presets, cumulative (Small: the ears and Kitten; Medium: + Chatterbox; Large: + Fish; All:
// every box). Names only: the ticks below say what each brings ("Premium" read as paid).
const PRESETS = [
  { id: 'light', label: 'Small' },
  { id: 'standard', label: 'Medium' },
  { id: 'premium', label: 'Large' },
  { id: 'all', label: 'All' },
] as const;

export function DownloadPlan({ answer, draftModels, onPreset, onToggle, onRemove }: {
  answer: ChooserAnswer; draftModels?: readonly string[];
  onPreset: (preset: Preset) => void; onToggle: (id: string) => void;
  /** Removes an installed box from this machine, once the person has confirmed (RemoveBox). */
  onRemove?: (id: string) => Promise<void>;
}) {
  const { choice } = answer;
  const hasLanguages = answer.need.length + answer.nice.length > 0;
  // An installed box is ticked and can't be unticked; its Remove uninstalls it.
  const selected = answer.options.filter((option) => option.installed || (draftModels ? draftModels.includes(option.id) : option.picked));
  return <section className="fr-download-plan" aria-label="Your downloads">
    <div className="fr-download-head fm-section-band">
      <h3 className="fm-section-label fr-area-label">Your speech setup</h3>
      <div className="fr-presets" role="group" aria-label="Speech setup presets">
        {PRESETS.map(({ id, label }) => (
          <button key={id} type="button" className="fm-overlay-control fm-overlay-control--row" data-preset={id}
            aria-pressed={answer.mode === id} disabled={!hasLanguages} onClick={() => onPreset(id)}>{label}</button>
        ))}
      </div>
    </div>
    <div className="fr-plan-columns">
    <ol className="fr-download-models">
      {(['ears', 'voice'] as const).map((kind) => {
        const ears = kind === 'ears';
        const used = ears ? choice.ears : choice.voices;
        const options = answer.options.filter((box) => box.kind === kind && box.built);
        const From = ears ? Microphone : TextT;
        const To = ears ? TextT : SpeakerHigh;
        return <li key={kind} className="fr-stage" aria-label={ears ? 'Transcription' : 'Voice generation'}>
          <div className="fr-stage-head fm-section-band">
            <h4 className="fm-section-label fr-area-label">{ears ? 'Speech to text' : 'Text to speech'}</h4>
            <span className="fr-stage-symbols" aria-hidden="true"><From /><ArrowRight /><To /></span>
          </div>
          {ears && <ArrowRight className="fr-flow-arrow" aria-hidden="true" />}
          <ul className="fr-model-list">{options.map((box) => {
            const requiredBy = selected.find((other) => other.requires?.includes(box.id));
            const checked = selected.includes(box) || !!requiredBy;
            const assigned = answer.languages.filter((row) => (ears ? row.ears : row.voice) === box.id);
            const names = assigned.map((row) => row.name);
            const coverageText = names.length ? `${ears ? 'Hears' : 'Speaks'} ${names.length > 2 ? `${names.length} languages` : listed(names)}` : '';
            const disk = box.installed ? 'Installed' : box.remainingBytes === 0 ? 'Files on disk' : box.cached ? 'Partly on disk' : 'Not installed';
            const transfer = box.remainingBytes != null ? gb(box.remainingBytes / 1e9) : box.download;
            // What stops it here, in the engine's words (a file Windows can't find), never its memory (`fits`).
            const availability = box.installError ? box.installError : box.installed ? disk : box.remainingBytes === 0 ? 'Files on disk · Setup needed' : `${disk} · ${transfer} to get`;
            const supported = box.covers.map((id) => answer.languages.find((row) => row.id === id)?.name ?? id);
            const otherCoverage = supported.length > 2 ? `Supports ${supported.length} selected languages` : listed(supported);
            const reason = requiredBy ? `Required by ${requiredBy.label}` : box.installError ? '' : !hasLanguages ? 'Choose a language' :
              !box.covers.length ? 'Outside your languages' : !box.fits ? 'Over allowance' : coverageText || otherCoverage;
            return <li key={box.id} data-model-option={box.id} data-download-model={used.includes(box.id) ? box.id : undefined}>
              <label className="fm-overlay-item fr-model-choice" data-selected={checked} data-local={box.installed}>
                <SetupCheck checked={checked} label={box.label} onChange={() => onToggle(box.id)}
                  // Any box can be ticked: its line says what it needs or what stops it.
                  disabled={!!requiredBy || box.installed || (!checked && !hasLanguages)} />
                {/* Two lines (the stages must fit in view, the user): the name and its RAM, then what's on disk and what it does. */}
                <span className="fr-option-copy">
                  <span className="fr-option-name"><strong>{box.label}</strong><span className="fr-option-ram">{box.memory} RAM</span></span>
                  <span className="fr-option-status" title={listed(supported)}>{availability}{reason && ` · ${reason}`}</span>
                </span>
              </label>
              {box.installed && box.removable && onRemove && !requiredBy && <RemoveBox label={box.label} kind={kind} onRemove={() => onRemove(box.id)} />}
            </li>;
          })}</ul>
        </li>;
      })}
    </ol>
    </div>
    {choice.missing.length > 0 && <p className="fr-download-detail">{coverage(answer)}</p>}
  </section>;
}

/** Alpha's voice choices (engine/fire_engine/editions.json, alpha.choices): Light and Better, each the setup preset it
 *  takes and the voice box it adds. In the chooser's answer each also has the memory it takes at once with the chosen
 *  languages, how it runs on this machine (editions.runs), and whether this machine runs it at all. No engine is named. */
export type VoiceChoice = Readonly<{ id: string; label: string; preset?: Preset; voice?: string;
  /** In the chooser's answer (setup's parts, first_run.alpha_parts): its own box and its kind, every box it ticks. */
  kind?: 'ears' | 'voice'; box?: string; boxes?: readonly string[];
  peakGb?: number; runs?: 'well' | 'slowly' | 'no'; canRun?: boolean }>;

/** How long the consent ignores presses, so a second click or a held key on Remove never confirms it. */
export const CONSENT_GUARD_MS = 600;

export const REMOVE_COPY = {
  remove: 'Remove',
  keep: 'Keep',
  removing: 'Removing',
  ask: (label: string, _kind: 'ears' | 'voice') => `Remove ${label} from this machine?`,
} as const;

/** An installed box's Remove (people may not know which folder it's in): its own button, then one
 *  plain line with Remove and Keep. The line's Remove sits where Keep isn't under the first press, and ignores presses
 *  for its first moment; Escape, a press outside or Keep closes it. Only what Fire downloaded goes (the engine's runner.remove). */
export function RemoveBox({ label, kind, onRemove }: { label: string; kind: 'ears' | 'voice'; onRemove: () => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const opened = useRef(0);
  useEffect(() => {
    if (!asking) return;
    const root = typeof document === 'undefined' ? null : document.documentElement;
    root?.setAttribute('data-fr-confirming', '');
    return () => root?.removeAttribute('data-fr-confirming');
  }, [asking]);
  // Escape, a press outside and Keep close the consent (the shared dismiss).
  const consent = useRef<HTMLDivElement>(null);
  useDismiss(asking, () => setAsking(false), [consent]);
  if (!asking) {
    return <div className="fr-remove">
      {error && <span className="fr-remove-error" role="alert">{error}</span>}
      <button type="button" className="fm-overlay-control fm-overlay-control--row fr-remove-button"
        onClick={() => { opened.current = Date.now(); setError(null); setAsking(true); }}>{REMOVE_COPY.remove}</button>
    </div>;
  }
  const confirm = async () => {
    if (busy || Date.now() - opened.current < CONSENT_GUARD_MS) return;
    setBusy(true);
    try {
      await onRemove();
      setAsking(false);
    } catch (failed) {
      setError(failed instanceof Error ? failed.message : String(failed));
      setAsking(false);
    } finally {
      setBusy(false);
    }
  };
  return <div ref={consent} className="fr-remove-consent fm-has-corner-close" role="alertdialog" aria-label={REMOVE_COPY.ask(label, kind)}>
    <CornerClose onClose={() => setAsking(false)} />
    <p>{REMOVE_COPY.ask(label, kind)}</p>
    <button type="button" className="fm-overlay-control fm-overlay-control--row fm-overlay-control--danger fr-remove-confirm" disabled={busy} onClick={() => void confirm()}>
      {busy ? REMOVE_COPY.removing : REMOVE_COPY.remove}
    </button>
  </div>;
}

function InstallationSummary({ answer }: { answer: ChooserAnswer }) {
  const { choice, installation } = answer;
  const hasLanguages = answer.need.length + answer.nice.length > 0;
  const installedLabels = answer.options.filter((item) => item.picked && item.installed).map((item) => item.label);
  if (installation?.coreInstalled && hasLanguages) installedLabels.unshift('Speech detection and speaker identification');
  installedLabels.push(...(installation?.presentRuntimes ?? []));
  const localRows = installation?.localRows ?? installedLabels.map((label) => ({ id: label, label, bytes: null }));
  const localBytes = localRows.reduce((sum, row) => sum + (row.bytes ?? 0), 0);
  const localUnknown = localRows.some((row) => row.bytes == null);
  const downloadRows = installation?.rows ?? answer.options.filter((item) => choice.downloads.includes(item.id))
    .map((item) => ({ id: item.id, label: item.label, bytes: Math.round(item.downloadGb * 1e9), components: undefined }));
  const downloadBytes = installation?.bytes ?? downloadRows.reduce((sum, row) => sum + row.bytes, 0);
  const runtimes = installation?.runtimes ?? [];
  const downloadTotal = downloadBytes > 0 ? `${receiptSize(downloadBytes)}${runtimes.length ? ' + software' : ''}`
    : runtimes.length ? 'Software only · size varies' : 'No new downloads';
  return (
    <aside className="fr-install-summary" data-row="set" aria-label="Installation summary">
      <div className="fm-section-band fr-rail-head"><h3 className="fm-section-label fr-area-label">Setup receipt</h3></div>
      <div className="fr-receipt-line fr-receipt-total">
        <span>Total to download</span>
        <strong>{installation?.error ? 'Unavailable' : downloadTotal}</strong>
      </div>
      {/* Why it's unavailable is said in the foot, beside the button it holds (SettleFrame). */}
      {!installation?.error && !!(downloadRows.length || runtimes.length) && <ul>
        {downloadRows.map((row) => <li key={row.id} className="fr-receipt-line">
          <span>{row.label}{!!row.components?.length && <small>{row.components.join(', ')}</small>}</span>
          <span>{row.bytes ? receiptSize(row.bytes) : 'Setup only'}</span>
        </li>)}
        {runtimes.map((name) => <li key={name} className="fr-receipt-line"><span>{name}</span><span>Size varies</span></li>)}
      </ul>}
      <div className="fr-receipt-line fr-receipt-total">
        <span>Already on this machine</span>
        <strong>{localBytes > 0 ? `${receiptSize(localBytes)}${localUnknown ? '+' : ''}` : localUnknown ? 'Size unavailable' : 'None'}</strong>
      </div>
      {localRows.length > 0 && <ul>{localRows.map((row) => <li key={row.id} className="fr-receipt-line">
        <span>{row.label}</span><span>{row.bytes != null ? receiptSize(row.bytes) : 'Size unavailable'}</span>
      </li>)}</ul>}
    </aside>
  );
}

export function SettleFrame({ voice, mac, answer, selected, advice, checking, error, allowance = answer.budgetGb, onBudget, pending, onRetry, draftModels, onSelect, onPreset, onToggle, onRemove, nav }: {
  voice?: ReactNode; mac: Mac; answer: ChooserAnswer; error?: string | null;
  selected?: readonly string[]; advice?: ReadonlyMap<string, string>; checking?: boolean; boxProgress?: (id: string) => SetProgress | null;
  draftModels?: readonly string[]; allowance?: number; onBudget?: (value: number) => void; pending?: boolean;
  /** The last read of this draft failed: the plan on screen is stale, so the button asks the same draft again. */
  onRetry?: () => void; progress?: SetProgress | null; onSelect: (ids: string[], selected: boolean) => void; onPreset: (preset: Preset) => void; onToggle: (id: string) => void; onRemove?: (id: string) => Promise<void>; nav: FrameNav;
}) {
  const [draft, setDraft] = useState<number | null>(null);
  const actionNoteId = useId();
  const shown = draft ?? allowance;
  const commit = (value: number) => { setDraft(null); if (value !== allowance) onBudget?.(value); };
  const choice = answer.choice;
  const computer = answer?.mac ?? mac;

  const hasSelection = !!(answer.need.length || answer.nice.length);
  const peakGb = hasSelection ? choice.peakGb : 0;
  const excess = peakGb - shown;
  const requiresInstall = !!(answer.installation?.ids.length ?? choice.downloads.length);
  const requiresDownload = requiresInstall && (!answer.installation || answer.installation.bytes > 0 || answer.installation.runtimes.length > 0);
  const nextLabel = requiresDownload ? 'Download and continue' : requiresInstall ? 'Install and continue' : COPY.next;
  // The button says what it does. What stops it is said beside it, in the foot,
  // so it stays in view on a short window while the page scrolls: the page's error and why the receipt is unavailable.
  const actionNote = [error, answer.installation?.error].filter(Boolean).join(' ') || undefined;
  const peakOnScale = Math.min(peakGb, computer.memoryGb);
  const ramSegments = [
    { name: 'peak', gb: Math.min(peakOnScale, shown) },
    { name: 'spare', gb: shown - peakOnScale },
    { name: 'over', gb: peakOnScale - shown },
  ];
  return (
    <FirstRunPanel title={COPY.welcome} line={COPY.tagline} aside={voice} step={nav.step} steps={nav.steps}
      onClose={nav.onLater} onEdge={requiresInstall ? {} : edges(nav)}
      actionNote={actionNote} actionNoteId={actionNoteId} actionNoteAlert={!!actionNote}
      actions={<><Later onLater={nav.onLater} /><Back onBack={nav.onBack} />
        <Next onNext={onRetry ?? nav.onNext} disabled={!onRetry && (pending || !!answer.installation?.error)}
          label={onRetry ? 'Try again' : nextLabel} describedBy={actionNote ? actionNoteId : undefined} /></>}>
      <div className="fr-settle">
        <LanguagePicker languages={answer.languages} selected={selected ?? [...answer.need, ...answer.nice]}
          advice={advice} checking={!!checking} onSelect={onSelect} />
        <div className="fr-setup-rail">
        <MachineArea mac={computer}>
          {computer.memoryGb > 0 ? <>
            <label className="fr-budget-label" htmlFor="fr-ram">RAM allowance <strong>{gb(shown)}</strong></label>
            <div className="fr-ram-control">
              <MemoryMeter memoryGb={computer.memoryGb} segments={ramSegments} />
              <input id="fr-ram" type="range" min={0} max={computer.memoryGb} step={0.5} value={shown}
                aria-valuetext={`${shown} GB of ${computer.memoryGb} GB`} aria-describedby="fr-peak"
                onChange={(event) => setDraft(event.currentTarget.valueAsNumber)}
                onPointerUp={(event) => commit(event.currentTarget.valueAsNumber)}
                onKeyUp={(event) => commit(event.currentTarget.valueAsNumber)}
                onPointerCancel={() => setDraft(null)} onBlur={(event) => commit(event.currentTarget.valueAsNumber)} />
            </div>
            <p id="fr-peak" className="fr-memory-legend" data-fit={excess > 0 ? 'over' : undefined}>Estimated peak {gb(peakGb)} of {gb(shown)} allowed
              {excess > 0 && ` · ${gb(excess)} over`}</p>
          </> : <p className="fr-memory-legend">Total RAM unavailable</p>}
        </MachineArea>
        <InstallationSummary answer={answer} />
        </div>
        <DownloadPlan answer={answer} draftModels={draftModels} onPreset={onPreset} onToggle={onToggle} onRemove={onRemove} />
      </div>
      {answer.notices?.map((line) => <p key={line} className="fr-else" role="status" data-setup-notice>{line}</p>)}
    </FirstRunPanel>
  );
}

/** A theme as the roster has it: its id and its name (packages/tokens/src/theme-catalog.ts). */
export type ThemeChoice = PickerTheme;
/** Light or dark, as the appearance controller has it ("System" follows the Mac). */
export type ModeChoice = { id: string; label: string };

export type SetupAppearance = {
  themes: readonly ThemeChoice[]; current: string; onTheme: (id: string) => void;
  modes: readonly ModeChoice[]; mode: string; onMode: (id: string) => void;
};

function AppearanceOptions({ themes, current, onTheme, modes, mode, onMode }: SetupAppearance) {
  return (
    <section className="fr-appearance" aria-label="Appearance">
      <AppearanceChoices themes={themes} current={current} onTheme={onTheme} modes={modes} mode={mode} onMode={onMode} />
    </section>
  );
}

export function ModeChoices({ modes, mode, onMode }: Pick<SetupAppearance, 'modes' | 'mode' | 'onMode'>) {
  return <div className="fr-choices" role="radiogroup" aria-label={COPY.lightOrDark}>
    {modes.map((choice) => (
      <button key={choice.id} type="button" role="radio" aria-checked={choice.id === mode} className="fm-overlay-control fm-overlay-control--row" data-mode-choice={choice.id}
        onClick={() => onMode(choice.id)}>{choice.label}</button>
    ))}
  </div>;
}

/** Shared by setup and Settings, using Fire's one appearance controller. */
export function AppearanceChoices({ themes, current, onTheme, modes, mode, onMode, preview = true }: SetupAppearance & { preview?: boolean }) {
  return <>
      {preview && <><div className="fm-section-band"><h3 className="fm-section-label fr-area-label">Appearance</h3></div>
      <div className="fr-appearance-preview" data-constellation-theme={current} data-constellation-mode={mode} aria-hidden="true">
        <div className="fr-preview-rail"><Microphone /><i /><i /></div>
        <div className="fr-preview-chat">
          <span>Fire</span>
          <strong>Ready to talk</strong>
          <div className="fr-preview-input">Talk to your agent <Microphone /></div>
        </div>
      </div></>}
      <div className="fr-themes" role="radiogroup" aria-label="Theme">
        {themes.map((theme) => (
          <button key={theme.id} type="button" role="radio" aria-checked={theme.id === current} className="fr-theme" data-theme-choice={theme.id}
            onClick={() => onTheme(theme.id)}>
            <span className="fr-theme-swatch" data-constellation-theme={theme.id} data-constellation-mode={mode} aria-hidden="true">
              <span className="fr-theme-card"><i /><i /></span>
            </span>
            <span className="fr-theme-name">{theme.name}</span>
          </button>
        ))}
      </div>
      <ModeChoices modes={modes} mode={mode} onMode={onMode} />
  </>;
}

/** An app as the apps pane shows it: one the user can tick (on this Mac, not connected), or where it stands. */
export type AppRow = Readonly<{
  id: string;
  name: string;
  agent: string;
  /** Ticked and connected in one click. */
  offered: boolean;
  connected: boolean;
  /** Where it stands, in a few words, when it isn't simply offered or connected (connecting, Orca isn't open…). */
  words?: string;
  /** What went wrong, in the engine's words. */
  error?: string;
  /** What its tile says in the place of a sentence, by that sentence: two lines at most. */
  short?: Readonly<Record<string, string>>;
  /** The machine's words behind it, for Copy. */
  details?: string;
  action?: string;
  /** The app's own name for that action. */
  step?: string;
  /** What that action adds, where it is known, and the names of what comes along. */
  bytes?: number;
  with?: readonly string[];
  secondaryAction?: string;
  reason?: string;
  account?: string;
}>;

function AppState({ app }: { app: AppRow }) {
  if (app.error) return <span className="fr-state fr-error" data-state="failed" role="alert">{app.error}</span>;
  if (app.connected) return <span className="fr-state" data-state="connected"><Check aria-hidden="true" />{COPY.connected}</span>;
  return app.words ? <span className="fr-state" data-state="busy">{app.words}</span> : null;
}

function RowAction({ app, onAction, primary }: { app: AppRow; onAction?: (id: string, secondary?: boolean) => void; primary?: boolean }) {
  const label = app.action && actionLabel(app.action, app.name, app.step);
  if (!label) return null;
  const rowStyle = 'fm-overlay-control fm-overlay-control--row';
  const buttonStyle = primary ? 'fm-overlay-control fm-overlay-control--prominent fm-overlay-control--primary fr-button--primary'
    : rowStyle + (app.secondaryAction ? ' fm-overlay-control--primary' : '');
  return <>
    <button type="button" className={buttonStyle}
      onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') event.preventDefault(); }}
      onClick={(event) => { if (!event || event.detail < 2) onAction?.(app.id); }}>{label}{primary && <ArrowRight aria-hidden="true" />}</button>
    {app.secondaryAction && actionLabel(app.secondaryAction, app.name) && <button type="button" className={rowStyle}
      onClick={() => onAction?.(app.id, true)}>{actionLabel(app.secondaryAction, app.name)}</button>}
  </>;
}

/** The agent's connection, as page two's main line says it: its app and where it stands (the engine's word), or what
 *  failed. */
export function agentState(agent: AppRow | null, waiting = false): { line: string; state: 'none' | 'offered' | 'connecting' | 'connected' | 'failed' } {
  if (!agent) return { line: COPY.noAgent, state: 'none' };
  if (agent.error) return { line: `${agent.name} · ${agent.error}`, state: 'failed' };
  if (waiting && agent.action) return { line: COPY.waiting(agent.name), state: 'connecting' };
  if (agent.connected) return { line: `${agent.name} · ${COPY.connected}`, state: 'connected' };
  if (agent.words) return { line: `${agent.name} · ${agent.words}`, state: 'connecting' };
  return { line: agent.name, state: 'offered' };
}

/** 2 · Your agent: connecting the agent is the page's main thing, its live state on top
 *  (connecting, connected, or what failed with the row's one action that fixes it); every app on this machine below,
 *  the ones not connected yet already ticked; appearance beside it, secondary. Its one button connects what is ticked
 *  (asking is consent: nothing more is asked); setup stays open for another app until Done. */
/** Page two's other apps: under the apps on this machine, the ones that also talk to Fire, to select
 *  for download. Micro copy: their names, what they are, their size. */
export const OTHER_APPS_COPY = { title: 'Other apps' } as const;

/** An app to download, as its row says it: what it is, what comes with it, and its size when known ("Command line · 370 MB"). */
export function downloadLine(app: AppDownload): string {
  return [app.what, takesLine(app)].filter(Boolean).join(' · ');
}

/** Page two's list: each group under its band, every app named with its state and its own button, then the other apps
 *  to install (ticked, they download on the setup's button). */
function AppGroups({ groups, downloads, picks, onPick, ticked, onToggle, onAction }: {
  groups: readonly { title: string; rows: readonly AppRow[] }[]; downloads: readonly AppDownload[]; picks: ReadonlySet<string>;
  onPick?: (id: string) => void; ticked: ReadonlySet<string>; onToggle: (id: string) => void;
  onAction?: (id: string, confirmed?: boolean) => void;
}) {
  return <>
    {groups.filter(({ rows }) => rows.length > 0).map(({ title, rows }) => (
      <section key={title} aria-label={title}>
        <div className="fm-section-band"><h3 className="fm-section-label fr-area-label">{title}</h3></div>
        <div className="fr-rows">
          {rows.map((app) => {
            const tickable = app.offered && !app.action;
            const body = <>
              {tickable && <SetupCheck checked={ticked.has(app.id)} onChange={() => onToggle(app.id)} />}
              <span className="fr-mark"><AgentIcon agent={app.agent} size={20} /></span>
              {/* Its name first: with many apps, a reason alone ("Sign in to connect this account.") names none. */}
              <span className="fr-row-text"><span className="fr-row-name">{app.name}</span>
                {/* What went wrong is said with its name, in the place of the reason: beside it, it took the name's room. */}
                {app.error ? <AppState app={app} /> : app.reason && <span className="fr-row-detail">{app.reason}</span>}
                {app.account && <span className="fr-row-detail">{app.account}</span>}</span>
              {!app.error && <AppState app={app} />}
              <RowAction key={app.action} app={app} onAction={onAction} />
            </>;
            if (tickable) return <label key={app.id} className="fr-row" data-app={app.id}>{body}</label>;
            return <div key={app.id} className="fr-row" data-app={app.id} data-action={app.action}>{body}</div>;
          })}
        </div>
      </section>
    ))}
    {downloads.length > 0 && <section aria-label={OTHER_APPS_COPY.title} data-section="downloads">
      <div className="fm-section-band"><h3 className="fm-section-label fr-area-label">{OTHER_APPS_COPY.title}</h3></div>
      <div className="fr-rows">
        {downloads.map((app) => (
          <label key={app.id} className="fr-row" data-app={app.id} data-download="">
            <SetupCheck checked={picks.has(app.id)} onChange={() => onPick?.(app.id)} />
            <span className="fr-mark"><AgentIcon agent={app.agent} size={20} /></span>
            <span className="fr-row-text"><span className="fr-row-name">{app.name}</span>
              <span className="fr-row-detail">{downloadLine(app)}</span></span>
          </label>
        ))}
      </div>
    </section>}
  </>;
}

export function AppsFrame({ apps, agent = null, ticked, onToggle, onConnect, onAction, appearance, cues, loading, nav,
  downloads = [], picks = new Set(), onPick, permissions, recommended = null, waiting = null }: {
  apps: readonly AppRow[];
  /** The apps with a built-in bridge that aren't on this machine: selected ones download on Continue (the press is the
   *  consent; nothing installs before it). */
  downloads?: readonly AppDownload[]; picks?: ReadonlySet<string>; onPick?: (id: string) => void;
  /** The app the page's main line is about (FirstRun's agentApp). */
  agent?: AppRow | null;
  ticked: ReadonlySet<string>; onToggle: (id: string) => void;
  /** Connects what is ticked; setup stays open. */
  onConnect: () => void; onAction?: (id: string, secondary?: boolean) => void;
  appearance: SetupAppearance; cues?: readonly DownloadCue[]; loading?: boolean; nav: FrameNav;
  permissions?: ReactNode;
  /** The app Fire puts forward (the engine's `recommended`): first in its group. */
  recommended?: string | null;
  /** The app whose sign-in the person is finishing in the app itself: the main line says so until Fire sees it. */
  waiting?: string | null;
}) {
  const firstInstall = !downloads.length && apps.length === 1 && apps[0]?.id === 'orca' && apps[0].action === 'install' ? apps[0] : null;
  const offered = apps.filter((app) => app !== firstInstall && app.offered && !app.connected);
  const picked = offered.filter((app) => !app.action && ticked.has(app.id));
  const chosen = picked.length > 0 || downloads.some((app) => picks.has(app.id));
  const done = !chosen && apps.some((app) => app.connected);
  const main = agentState(agent, !!agent && agent.id === waiting);
  const first = (rows: readonly AppRow[]) => [...rows].sort((a, b) => Number(b.id === recommended) - Number(a.id === recommended));
  const groups = [
    { title: 'Ready to connect', rows: first(offered) },
    { title: 'Connected apps', rows: first(apps.filter((app) => app.connected)) },
    { title: 'Connection status', rows: first(apps.filter((app) => !app.offered && !app.connected)) },
  ];
  return (
    <FirstRunPanel cues={cues} title={COPY.appsTitle} line={COPY.appsLine} step={nav.step} steps={nav.steps} onClose={nav.onLater} onEdge={edges(nav)}
      actions={<>{permissions}{!done && <Later onLater={nav.onLater} />}<Back onBack={nav.onBack} />{firstInstall
        ? <RowAction app={firstInstall} onAction={onAction} primary /> : done ? <Done onDone={nav.onNext} />
          : <Next onNext={chosen ? onConnect : nav.onNext} />}</>}>
      <div className="fr-app-layout fr-app-layout--agent">
        <div className="fr-app-groups">
          {!firstInstall && apps.length > 0 && <p className="fr-agent-state" role="status" data-agent-state={main.state}>
            {agent && <span className="fr-mark"><AgentIcon agent={agent.agent} size={24} /></span>}<span>{main.line}</span></p>}
          {firstInstall && <p className="fr-line" role="status">{firstInstall.error || firstInstall.reason || 'Install Orca to connect your first agent.'}</p>}
          {apps.length === 0 && <p className="fr-line" role="status">{loading ? 'Looking for apps…' : 'No apps are ready to connect yet.'}</p>}
          <AppGroups groups={groups} downloads={downloads} picks={picks} onPick={onPick} ticked={ticked} onToggle={onToggle} onAction={onAction} />
        </div>
        <AppearanceOptions {...appearance} />
      </div>
    </FirstRunPanel>
  );
}
