// fire: alpha's setup, one plain page. Under the title bar, the easiest way: one line for the person's own AI, which sets
// Fire up for them. Under it the same by hand, in four areas: the apps, the appearance, the voice and this machine, where
// choosing a voice changes the numbers beside it. Pressing an app's button connects it and downloads the voice
// (FirstRun.tsx), and its tile says Connected; the page stays open for another app until Done. An app that needs a step
// or failed says so on its tile, with its one button. No chat starts here and no app is sent a message.
// The person sizes the page (SetupSurface.tsx). Every area keeps its heading and scrolls by itself; nothing else moves.
import { useEffect, useState, type ReactNode } from 'react';
import { Check } from '@phosphor-icons/react';
import type { AppDownload } from '@elmo/orca-client/homes';
import { FirstRunPanel } from './FirstRunPanel';
import { ScrollArea } from '@elmo/ui/ScrollArea';
import { AppearanceChoice } from '@elmo/ui/AppearanceChoice';
import { COPY, Done, Later, SetupCheck, VoiceDownloads, VoiceOnMachine, type AppRow, type SetupAppearance } from './frames';
import type { ChooserAnswer } from './chooser';
import type { PlainAddOn, PlainVoice } from './plain-voice';
import { SETUP_LINE } from './setup-line';
import { APP_COPY, lacks } from './app-rows';
import { AppTiles } from './AppTiles';
import { ChoiceCard } from './ChoiceCard';
import type { Failure } from './downloads';
import type { Mac } from './voice-set';

export { plainRow } from './app-rows';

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
  ...APP_COPY,
} as const;

const COPIED_MS = 2_000;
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

export function PlainSetup({ apps, downloads, getting, errors, failures = {}, pressed, voices, voice, languages, addOn, onAddOn, onCopied, machine, answer, appearance, voiceError, saveError, permissions, onPress, onAction, onGet, onVoice, onLater, onDone }: {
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
  /** What the system still has to be asked, as a button of its own (AppsFrame has it in the same place). */
  permissions?: ReactNode;
  /** Closes setup: for now, or (with an app connected) done. */
  onLater?: () => void; onDone?: () => void;
}) {
  return (
    <FirstRunPanel plain title={PLAIN_COPY.title} onClose={onLater} band={<SetupLine onCopied={onCopied} />}
      actions={<>{permissions}{apps.some((app) => app.connected) ? <Done onDone={onDone} /> : <Later onLater={onLater} />}</>}
      actionNote={saveError ?? undefined} actionNoteAlert={!!saveError}>
      <ScrollArea className="fr-middle"><div className="fr-quads">
        <Area id="apps" title={PLAIN_COPY.apps} lead={PLAIN_COPY.line}>
          <ScrollArea className="fr-quad-body"><div className="fr-area">
            {!apps.some((app) => app.action !== 'install' || lacks(app)) && <p className="fr-line" role="status">{PLAIN_COPY.none}</p>}
            <AppTiles apps={apps} downloads={downloads} getting={getting} errors={errors} failures={failures} pressed={pressed}
              onPress={onPress} onAction={onAction} onGet={onGet} />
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
