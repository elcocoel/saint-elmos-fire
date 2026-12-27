// fire: alpha's setup, one plain page. Under the title bar, the easiest way: one line for the person's own AI, which sets
// Fire up for them. Under it the same by hand, in four areas: the apps, the appearance, the voice and this machine, where
// choosing a voice changes the numbers beside it. Pressing an app's button connects it and downloads the voice
// (FirstRun.tsx), and its tile says Connected; the page stays open for another app until Done. An app that needs a step
// or failed says so on its tile, with its one button. No chat starts here and no app is sent a message.
// The person sizes the page (SetupSurface.tsx). Every area keeps its heading and scrolls by itself; nothing else moves.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check } from '@phosphor-icons/react';
import { AgentIcon } from '@elmo/ui/orca/components/agent/AgentIcon';
import { actionLabel, type AppDownload } from '@elmo/orca-client/homes';
import { FirstRunPanel } from './FirstRunPanel';
import { ScrollArea } from '@elmo/ui/ScrollArea';
import { takesLine } from '@elmo/ui/size';
import { AppearanceChoice } from '@elmo/ui/AppearanceChoice';
import { COPY, Done, Later, SetupCheck, VoiceDownloads, VoiceOnMachine, type AppRow, type SetupAppearance } from './frames';
import type { ChooserAnswer } from './chooser';
import type { PlainAddOn, PlainVoice } from './plain-voice';
import { SETUP_LINE } from './setup-line';
import { ChoiceCard } from './ChoiceCard';
import type { Failure } from './downloads';
import { FailedLine } from './FailedLine';
import type { Mac } from './voice-set';

export const PLAIN_COPY = {
  title: 'Set up Fire',
  useAi: 'Already use an AI? Paste this and it sets up Fire for you.',
  apps: 'Or connect an app here',
  appearance: 'Appearance',
  machine: 'Your machine',
  looking: 'Looking for apps…',
  failed: 'Setup didn’t load.',
  none: 'No apps found',
  voice: 'Voice',
  languages: (names: readonly string[]) => `${names.length} languages: ${names.join(', ')}`,
  line: 'Connecting adds Fire to that app’s settings and downloads the voice.',
  addOn: (names: readonly string[]) => `${COPY.addOn}: ${names.join(', ')}`,
  copy: 'Copy',
  copied: 'Copied',
  notCopied: 'Couldn’t copy. Select it instead',
  connect: 'Connect',
  connecting: 'Connecting',
  get: 'Get',
  /** How the engine's reason begins for an app that is here and lacks something (connection_setup.py, NEEDS_TOOL and NEEDS). */
  needs: 'Needs ',
  again: 'Try again',
  timedOut: (name: string) => `${name} hasn’t connected. Ask your AI why`,
  timedOutShort: 'Hasn’t connected. Ask your AI why',
  unanswered: 'Fire didn’t answer',
  unansweredShort: 'Fire didn’t answer',
  /** A step on its app's own tile: the app is named there, so its button is short (the whole name is its label). */
  steps: {
    'sign-in': 'Sign in', install: 'Get', update: 'Update', reconnect: 'Reconnect', access: 'View access', quota: 'View access',
    'finish-hermes': 'Finish setup', 'enable-hermes-acp': 'Enable', 'repair-hermes': 'Repair',
    'open-code': 'Open Code', 'open-claude': 'Open Claude', 'open-orca': 'Open Orca',
  } as Readonly<Record<string, string>>,
} as const;

const COPIED_MS = 2_000;
/** The steps that are a failure to try again (the engine's, connection_setup.py). */
const FAILED = new Set(['retry', 'retry-install', 'start-orca']);

/** What an app's tile says, and its one button: `press` connects the app, `act` is the step the engine names. A connected
 *  app has none, and a line only where something didn't work. An app nothing is known about yet has its name and Connect. */
export function plainRow(app: AppRow, pressed: boolean): {
  line?: string; failed?: boolean; state?: 'connecting' | 'connected'; button?: { label: string; full?: string; does: 'press' | 'act' };
} {
  if (app.connected) return { state: 'connected', ...(app.reason ? { line: app.reason } : {}) };
  const full = app.action ? actionLabel(app.action, app.name, app.step) : undefined;
  const step = full ? { label: app.step ?? PLAIN_COPY.steps[app.action!] ?? full, full, does: 'act' as const } : undefined;
  if (app.error) return { line: app.error, failed: true, button: step ?? { label: PLAIN_COPY.again, does: 'press' } };
  // A failure says what went wrong, whatever its button does about it; one that stopped brings what it said (`details`).
  if (step && (FAILED.has(app.action!) || (app.details && app.reason))) return { ...(app.reason ? { line: app.reason, failed: true } : {}), button: step };
  // The button says the step, and the engine's reason what it is for or what is waited for. Hermes' own steps have the
  // button alone: their sentences are too long for a tile.
  if (step) return { line: app.action!.includes('hermes') ? undefined : app.reason, button: step };
  if (app.action) return pressed && app.action === 'joining' ? { state: 'connecting' } : { line: app.reason };
  if (pressed || app.words === PLAIN_COPY.connecting) return { state: 'connecting' };
  if (app.offered) return { button: { label: PLAIN_COPY.connect, does: 'press' } };
  return { line: app.words, ...(app.words && app.details ? { failed: true } : {}), button: { label: PLAIN_COPY.again, does: 'press' } };
}

/** An app that is on this machine and lacks only a part, which Get adds ("Needs its command-line tool"). */
const lacks = (app: AppRow): boolean => app.action === 'install' && !!app.reason?.startsWith(PLAIN_COPY.needs);
/** What the tile of an app to install says: what it needs, when it is here already, and what Get adds. */
const needsLine = (app: AppRow): string | undefined =>
  [lacks(app) && app.reason, takesLine(app)].filter(Boolean).join('\u00a0· ') || undefined;

/** Where an app stands when setup opens: connected, ready to connect, a step first (its sign-in), failed, being installed. */
const standing = (app: AppRow): number => (app.connected ? 0 : app.action === 'installing' ? 4 : plainRow(app, false).failed ? 3 : app.action && app.action !== 'joining' ? 2 : 1);

/** The apps in the order they had when setup opened: `apps` as given then, whatever became of each since. No tile moves
 *  while setup is open, also when its app goes from the ones to get to the ones on this machine; an app found later comes last. */
function useOpeningOrder<Row extends { id: string }>(apps: readonly Row[]): readonly Row[] {
  const order = useRef<string[]>([]);
  for (const app of apps) if (!order.current.includes(app.id)) order.current.push(app.id);
  // For a moment the engine lists an app in both: it is one tile, the first.
  return apps.filter((app, at) => apps.findIndex(({ id }) => id === app.id) === at).sort((a, b) => order.current.indexOf(a.id) - order.current.indexOf(b.id));
}

/** An app as one tile: its logo, its name over what it says, and its button or state at the end. */
function AppTile({ id, agent, name, line, short, failed, works, details, also, children }: {
  id: string; agent: string; name: string; line?: string; /** The tile's own words for `line`. */ short?: string; failed?: boolean;
  /** Connected: its line is the one thing that didn't work. */ works?: boolean; details?: string;
  /** Under a failure whose button is Get: what that adds. Try again was Get before, which said it. */ also?: string; children?: ReactNode;
}) {
  return <div className="fr-tile" data-app={id}>
    <span className="fr-mark"><AgentIcon agent={agent} size={20} /></span>
    <span className="fr-option-copy"><strong>{name}</strong>
      {line && (failed || works ? <FailedLine card quiet={!failed} failure={{ error: line, errorDetails: details ?? '', errorShort: short }} />
        : <span>{short ?? line}</span>)}
      {also && <span>{also}</span>}</span>
    {children}
  </div>;
}

function AppButton({ name, label, full, disabled, onPress }: { name: string; label: string; full?: string; disabled?: boolean; onPress: () => void }) {
  return <button type="button" className="fm-overlay-control fm-overlay-control--row" disabled={disabled}
    aria-label={full ?? (label.includes(name) ? undefined : `${label} ${name}`)} onClick={onPress}>{label}</button>;
}

/** The easiest way, first on the page: the line for the person's own AI (setup-line.ts), whole, and Copy. */
export function SetupLine({ onCopied }: { onCopied?: () => void }) {
  const [copied, setCopied] = useState<boolean | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(SETUP_LINE);
      setCopied(true);
      onCopied?.();
    } catch { setCopied(false); }
  };
  return <section className="fr-band" aria-label={PLAIN_COPY.useAi}>
    <h3 className="fr-band-title">{PLAIN_COPY.useAi}</h3>
    <p className="fr-band-line">{SETUP_LINE}</p>
    <button type="button" className="fm-overlay-control fm-overlay-control--prominent fm-overlay-control--primary" onClick={() => void copy()}>
      <span className="fr-copy-labels">
        <span aria-hidden={!!copied}>{PLAIN_COPY.copy}</span>
        <span aria-hidden={!copied}><Check aria-hidden="true" />{PLAIN_COPY.copied}</span>
      </span>
    </button>
    {copied === false && <p className="fr-band-note fr-error" role="alert">{PLAIN_COPY.notCopied}</p>}
  </section>;
}

function AreaHead({ title, tools, lead }: { title: string; tools?: ReactNode; lead?: string }) {
  return <div className="fr-quad-head">
    <div className="fr-quad-title"><h3 className="fm-section-label fr-area-label">{title}</h3>{tools}</div>
    {lead && <p className="fr-else">{lead}</p>}
  </div>;
}

/** One of the four areas: its heading, with what belongs beside and under it, stays; what it holds scrolls in it. */
function Area({ id, title, lead, children }: { id: string; title: string; lead?: string; children: ReactNode }) {
  return <section className="fr-quad" data-area={id} aria-label={title}>
    <AreaHead title={title} lead={lead} />
    {children}
  </section>;
}

export function PlainSetup({ apps, downloads, getting, errors, failures = {}, pressed, voices, voice, languages, addOn, onAddOn, onCopied, machine, answer, appearance, voiceError, saveError, onPress, onAction, onGet, onVoice, onLater, onDone }: {
  apps: readonly AppRow[];
  /** The apps not on this machine; `getting`: those whose installer was started; `errors`: one that didn't start. */
  downloads: readonly AppDownload[]; getting: ReadonlySet<string>; errors: Readonly<Record<string, string>>;
  /** Those errors as their tiles say them, and for Copy. */ failures?: Readonly<Record<string, Failure>>;
  /** The apps whose button was pressed, while they connect. */
  pressed: ReadonlySet<string>;
  voices: readonly PlainVoice[]; voice: string | null; voiceError?: string | null; saveError?: string | null;
  onPress: (id: string) => void; onAction: (id: string) => void; onGet: (id: string) => void; onVoice: (id: string) => void;
  /** To read, not to choose: the languages either voice speaks, this machine with the memory the voice picked uses, and
   *  (`answer`) what it downloads. */
  languages: readonly string[]; addOn?: PlainAddOn; onAddOn?: () => void;
  /** The line for the person's AI was copied: the setup it runs shows on this page. */
  onCopied?: () => void;
  machine?: { mac: Mac; peakGb: number; comfortable: boolean }; answer?: ChooserAnswer | null;
  appearance?: SetupAppearance;
  /** Closes setup: for now, or (with an app connected) done. */
  onLater?: () => void; onDone?: () => void;
}) {
  // An app to install (Orca, where Fire has no installer for it) belongs with the ones not on this machine.
  const found = apps.filter((app) => app.action !== 'install').sort((a, b) => standing(a) - standing(b));
  const install = apps.filter((app) => app.action === 'install');
  const toInstall = (app: AppRow) => <AppTile key={app.id} id={app.id} agent={app.agent} name={app.name} line={app.error || needsLine(app)} failed={!!app.error}>
    <AppButton name={app.name} label={PLAIN_COPY.get} onPress={() => onAction(app.id)} /></AppTile>;
  const onMachine = (app: AppRow) => {
    const row = plainRow(app, pressed.has(app.id));
    return <AppTile key={app.id} id={app.id} agent={app.agent} name={app.name} line={row.line} short={row.line && app.short?.[row.line]} failed={row.failed} works={row.state === 'connected'} details={app.details}
      also={row.failed && app.with && row.button?.label === PLAIN_COPY.get ? takesLine(app) : undefined}>
      {row.state && <span className="fr-state" data-state={row.state === 'connected' ? 'connected' : 'busy'} role="status">
        {row.state === 'connected' && <Check aria-hidden="true" />}{row.state === 'connected' ? COPY.connected : PLAIN_COPY.connecting}</span>}
      {row.button && <AppButton name={app.name} label={row.button.label} full={row.button.full}
        onPress={() => (row.button!.does === 'act' ? onAction(app.id) : onPress(app.id))} />}
    </AppTile>;
  };
  const toGet = (app: AppDownload) => <AppTile key={app.id} id={app.id} agent={app.agent} name={app.name}
    line={errors[app.id] || takesLine(app)} short={failures[app.id]?.errorShort} failed={!!errors[app.id]} details={failures[app.id]?.errorDetails}>
    <AppButton name={app.name} label={PLAIN_COPY.get} disabled={getting.has(app.id)} onPress={() => onGet(app.id)} /></AppTile>;
  // Those on this machine first, by where they stand; then those to get.
  const tiles = useOpeningOrder([
    ...found.map((app) => ({ id: app.id, tile: onMachine(app) })), ...install.filter(lacks).map((app) => ({ id: app.id, tile: toInstall(app) })),
    ...downloads.map((app) => ({ id: app.id, tile: toGet(app) })), ...install.filter((app) => !lacks(app)).map((app) => ({ id: app.id, tile: toInstall(app) })),
  ]);
  return (
    <FirstRunPanel plain title={PLAIN_COPY.title} onClose={onLater} band={<SetupLine onCopied={onCopied} />}
      actions={apps.some((app) => app.connected) ? <Done onDone={onDone} /> : <Later onLater={onLater} />}
      actionNote={saveError ?? undefined} actionNoteAlert={!!saveError}>
      <ScrollArea className="fr-middle"><div className="fr-quads">
        <Area id="apps" title={PLAIN_COPY.apps} lead={PLAIN_COPY.line}>
          <ScrollArea className="fr-quad-body"><div className="fr-area">
            {!found.length && !install.some(lacks) && <p className="fr-line" role="status">{PLAIN_COPY.none}</p>}
            <div className="fr-tiles">
              {tiles.map(({ tile }) => tile)}
            </div>
          </div></ScrollArea>
        </Area>
        <Area id="voice" title={PLAIN_COPY.voice}>
          <ScrollArea className="fr-quad-body"><div className="fr-area">
            <div className="fr-tiles" role="radiogroup" aria-label={PLAIN_COPY.voice}>
              {voices.map((row) => <ChoiceCard key={row.id} data={{ 'data-voice-choice': row.id }} label={row.label} figure={row.memory} detail={row.detail}
                chosen={row.id === voice} disabled={row.blocked} onPick={() => onVoice(row.id)} />)}
            </div>
            {languages.length > 0 && <p className="fr-else" data-voice-languages="">{PLAIN_COPY.languages(languages)}</p>}
            {addOn && <label className="fr-addon" data-language-add-on="">
              <SetupCheck checked={addOn.ticked} onChange={() => onAddOn?.()} />
              <span>{PLAIN_COPY.addOn(addOn.languages)} <span className="fr-addon-size">{addOn.detail}</span></span>
            </label>}
            {voiceError && <p className="fr-line fr-error" role="alert">{voiceError}</p>}
          </div></ScrollArea>
        </Area>
        <Area id="machine" title={PLAIN_COPY.machine}>
          <ScrollArea className="fr-quad-body"><div className="fr-area fr-mac" data-row="mac">
            {machine && <VoiceOnMachine {...machine} />}
            {answer && <VoiceDownloads answer={answer} addOnBox={addOn?.ticked ? addOn.box : undefined} />}
          </div></ScrollArea>
        </Area>
        {appearance && <section className="fr-quad" data-area="appearance" aria-label={PLAIN_COPY.appearance}>
          <AppearanceChoice {...appearance} head={(modes) => <AreaHead title={PLAIN_COPY.appearance} tools={modes} />} />
        </section>}
      </div></ScrollArea>
    </FirstRunPanel>
  );
}
