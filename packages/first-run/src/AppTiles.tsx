// fire: the apps as tiles, each with its logo, its name over what it says, and its one button or state at the end. Setup's
// apps, the "+" box, the empty side panel and an app's own card draw them; what a press does is theirs.
'use client';

import { useRef, type ReactNode } from 'react';
import { Check } from '@phosphor-icons/react';
import { AgentIcon } from '@elmo/ui/orca/components/agent/AgentIcon';
import { takesLine } from '@elmo/ui/size';
import { actionButton, APP_STEPS, type AppDownload } from '@elmo/orca-client/homes';
import { APP_COPY, lacks, needsLine, plainRow, standing } from './app-rows';
import type { Failure } from './downloads';
import { FailedLine } from './FailedLine';
import type { AppRow } from './frames';

const NONE: ReadonlySet<string> = new Set();

/** The apps in the order they had when they were first drawn: `apps` as given then, whatever became of each since. No tile moves
 *  while they are on screen, also when its app goes from the ones to get to the ones on this machine; an app found later comes last. */
function useOpeningOrder<Row extends { id: string }>(apps: readonly Row[]): readonly Row[] {
  const order = useRef<string[]>([]);
  for (const app of apps) if (!order.current.includes(app.id)) order.current.push(app.id);
  // For a moment the engine lists an app in both: it is one tile, the first.
  return apps.filter((app, at) => apps.findIndex(({ id }) => id === app.id) === at).sort((a, b) => order.current.indexOf(a.id) - order.current.indexOf(b.id));
}

/** An app as one tile: its logo, its name over what it says, and its button or state at the end. */
function AppTile({ id, agent, name, titled, line, short, failed, works, details, also, second, children }: {
  id: string; agent: string; name: string; /** The card around it has the logo and the name in its head. */ titled?: boolean; line?: string; /** The tile's own words for `line`. */ short?: string; failed?: boolean;
  /** Connected: its line is the one thing that didn't work. */ works?: boolean; details?: string;
  /** Under a failure whose button is Get: what that adds. Try again was Get before, which said it. */ also?: string;
  /** A second button, after `children`. */ second?: ReactNode; children?: ReactNode;
}) {
  const words = <span className="fr-option-copy">{!titled && <strong>{name}</strong>}
    {line && (failed || works ? <FailedLine card quiet={!failed} failure={{ error: line, errorDetails: details ?? '', errorShort: short }} />
      : <span>{short ?? line}</span>)}
    {also && <span>{also}</span>}</span>;
  return <div className="fr-tile" data-app={id}>
    {!titled && <span className="fr-mark"><AgentIcon agent={agent} size={20} /></span>}
    {second ? <span className="fr-tile-body">{words}<span className="fr-tile-buttons">{children}{second}</span></span> : <>{words}{children}</>}
  </div>;
}

function AppButton({ name, label, full, disabled, onPress }: { name: string; label: string; full?: string; disabled?: boolean; onPress: () => void }) {
  return <button type="button" className="fm-overlay-control fm-overlay-control--row" disabled={disabled}
    aria-label={full ?? (label.includes(name) ? undefined : `${label} ${name}`)} onClick={onPress}>{label}</button>;
}

/** The apps, by where they stood when they were first drawn. */
export function AppTiles({ apps, downloads = [], getting = NONE, errors = {}, failures = {}, pressed, titled, onPress, onAction, onSecondary, onGet }: {
  apps: readonly AppRow[];
  /** The apps not on this machine; `getting`: those whose installer was started; `errors`: one that didn't start. */
  downloads?: readonly AppDownload[]; getting?: ReadonlySet<string>; errors?: Readonly<Record<string, string>>;
  /** Those errors as their tiles say them, and for Copy. */ failures?: Readonly<Record<string, Failure>>;
  /** The apps whose button was pressed, while they connect. */
  pressed: ReadonlySet<string>;
  /** One app, in its own card: its logo and name are in the card's head. */ titled?: boolean;
  /** `onPress` connects, `onAction` is the step the engine names. */
  onPress: (id: string) => void; onAction: (id: string) => void;
  /** The app's second step (Open, beside Try again). Setup has none. */ onSecondary?: (id: string) => void;
  onGet?: (id: string) => void;
}) {
  // An app to install (Orca, where Fire has no installer for it) belongs with the ones not on this machine.
  const found = apps.filter((app) => app.action !== 'install').sort((a, b) => standing(a) - standing(b));
  const install = apps.filter((app) => app.action === 'install');
  const toInstall = (app: AppRow) => <AppTile key={app.id} id={app.id} agent={app.agent} name={app.name} titled={titled} line={app.error || needsLine(app)} failed={!!app.error}>
    <AppButton name={app.name} label={APP_STEPS.install} onPress={() => onAction(app.id)} /></AppTile>;
  const onMachine = (app: AppRow) => {
    const row = plainRow(app, pressed.has(app.id));
    const second = onSecondary && row.button ? actionButton(app.secondaryAction, app.name) : undefined;
    return <AppTile key={app.id} id={app.id} agent={app.agent} name={app.name} titled={titled} line={row.line} short={row.line && app.short?.[row.line]} failed={row.failed} works={row.state === 'connected'} details={app.details}
      also={row.failed && app.with && row.button?.label === APP_STEPS.install ? takesLine(app) : undefined}
      second={second && <AppButton name={app.name} label={second.label} full={second.full} onPress={() => onSecondary!(app.id)} />}>
      {row.state && <span className="fr-state" data-state={row.state === 'connected' ? 'connected' : 'busy'} role="status">
        {row.state === 'connected' && <Check aria-hidden="true" />}{row.state === 'connected' ? APP_COPY.connected : APP_COPY.connecting}</span>}
      {row.button && <AppButton name={app.name} label={row.button.label} full={row.button.full}
        onPress={() => (row.button!.does === 'act' ? onAction(app.id) : onPress(app.id))} />}
    </AppTile>;
  };
  const toGet = (app: AppDownload) => <AppTile key={app.id} id={app.id} agent={app.agent} name={app.name}
    line={errors[app.id] || takesLine(app)} short={failures[app.id]?.errorShort} failed={!!errors[app.id]} details={failures[app.id]?.errorDetails}>
    <AppButton name={app.name} label={APP_STEPS.install} disabled={getting.has(app.id)} onPress={() => onGet?.(app.id)} /></AppTile>;
  // Those on this machine first, by where they stand; then those to get.
  const tiles = useOpeningOrder([
    ...found.map((app) => ({ id: app.id, tile: onMachine(app) })), ...install.filter(lacks).map((app) => ({ id: app.id, tile: toInstall(app) })),
    ...downloads.map((app) => ({ id: app.id, tile: toGet(app) })), ...install.filter((app) => !lacks(app)).map((app) => ({ id: app.id, tile: toInstall(app) })),
  ]);
  return <div className="fr-tiles">{tiles.map(({ tile }) => tile)}</div>;
}
