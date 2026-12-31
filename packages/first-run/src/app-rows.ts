// fire: an app as its tile says it, from the engine's row: its line, its button or where it stands. Setup (PlainSetup.tsx),
// the "+" box, the empty side panel and an app's own card (@elmo/side-pane/ConnectCard) all read it here.
import { actionButton, APP_STEPS, progressWords, type Home } from '@elmo/orca-client/homes';
import { takesLine } from '@elmo/ui/size';
import { pressFailure, type Failure } from './downloads';
import type { AppRow } from './frames';

export const APP_COPY = {
  connected: 'Connected',
  connecting: 'Connecting',
  /** How the engine's reason begins for an app that is here and lacks something (connection_setup.py, NEEDS_TOOL and NEEDS). */
  needs: 'Needs ',
  again: APP_STEPS.retry,
  timedOut: (name: string) => `${name} hasn’t connected. Ask your AI why`,
  timedOutShort: 'Hasn’t connected. Ask your AI why',
  unanswered: 'Fire didn’t answer',
  unansweredShort: 'Fire didn’t answer',
} as const;

/** An app's press that failed: the engine's own words, else what is known, with the short sentence for its tile. */
export function appFailure(name: string, failed: unknown): Failure {
  const failure = pressFailure(failed, APP_COPY.unanswered, APP_COPY.timedOut(name));
  const short = failure.error === APP_COPY.unanswered ? APP_COPY.unansweredShort : failure.error === APP_COPY.timedOut(name) ? APP_COPY.timedOutShort : undefined;
  return { ...failure, ...(short ? { errorShort: short } : {}) };
}

/** The apps pane's rows, from the engine's homes: offered (on this machine, not connected), connected, or on its way.
 *  A found built-in app's "connect" is no step for the person: the engine names it for the "+"
 *  card's one click, and here it is the ticked box itself, so the app is ticked and connects like any other. */
export function appRows(homes: readonly Home[], connecting: ReadonlySet<string>, errors: Readonly<Record<string, string>>, failures: Readonly<Record<string, Failure>> = {}): AppRow[] {
  return homes.filter((h) => h.state !== 'leaving').map((h) => {
    const action = h.action === 'connect' ? undefined : h.action;
    const connected = h.state === 'connected' && !action;
    const waiting = !action && h.state === 'available' && connecting.has(h.id) && !errors[h.id];
    const words = connected || action ? undefined : waiting ? 'Connecting' : h.state === 'available' ? undefined
      : h.state === 'not connected' || h.state === 'waiting' ? (h.reason || progressWords(h)) : progressWords(h);
    const press = errors[h.id] && failures[h.id]?.error === errors[h.id] ? failures[h.id] : undefined;
    const details = press?.errorDetails || h.details;
    const short = { [APP_COPY.timedOut(h.name)]: APP_COPY.timedOutShort, ...(h.reason && h.short ? { [h.reason]: h.short } : {}), ...(h.note && h.noteShort ? { [h.note]: h.noteShort } : {}), ...(press?.errorShort ? { [press.error]: press.errorShort } : {}) };
    return { id: h.id, name: h.name, agent: h.agent, short, offered: (!!action || h.state === 'available') && !waiting, connected, words,
      ...(action ? { action, reason: h.reason, ...(h.step ? { step: h.step } : {}), ...(h.bytes ? { bytes: h.bytes } : {}), ...(h.with ? { with: h.with } : {}) } : connected && h.note ? { reason: h.note } : {}),
      ...(h.secondaryAction ? { secondaryAction: h.secondaryAction } : {}),
      ...(h.account ? {account: h.account} : {}), ...(details ? { details } : {}), error: errors[h.id] };
  });
}

/** The steps that are a failure to try again (the engine's, connection_setup.py). */
const FAILED = new Set(['retry', 'retry-install', 'start-orca']);

/** What an app's tile says, and its one button: `press` connects the app, `act` is the step the engine names. A connected
 *  app has none, and a line only where something didn't work. An app nothing is known about yet has its name and Connect. */
export function plainRow(app: AppRow, pressed: boolean): {
  line?: string; failed?: boolean; state?: 'connecting' | 'connected'; button?: { label: string; full?: string; does: 'press' | 'act' };
} {
  if (app.connected) return { state: 'connected', ...(app.reason ? { line: app.reason } : {}) };
  const button = actionButton(app.action, app.name, app.step);
  const step = button ? { ...button, does: 'act' as const } : undefined;
  if (app.error) return { line: app.error, failed: true, button: step ?? { label: APP_COPY.again, does: 'press' } };
  // A failure says what went wrong, whatever its button does about it; one that stopped brings what it said (`details`).
  if (step && (FAILED.has(app.action!) || (app.details && app.reason))) return { ...(app.reason ? { line: app.reason, failed: true } : {}), button: step };
  // The button says the step, and the engine's reason what it is for or what is waited for. Hermes' own steps have the
  // button alone: their sentences are too long for a tile.
  if (step) return { line: app.action!.includes('hermes') ? undefined : app.reason, button: step };
  if (app.action) return pressed && app.action === 'joining' ? { state: 'connecting' } : { line: app.reason };
  if (pressed || app.words === APP_COPY.connecting) return { state: 'connecting' };
  if (app.offered) return { button: { label: APP_STEPS.connect, does: 'press' } };
  return { line: app.words, ...(app.words && app.details ? { failed: true } : {}), button: { label: APP_COPY.again, does: 'press' } };
}

/** An app that is on this machine and lacks only a part, which Get adds ("Needs its command-line tool"). */
export const lacks = (app: AppRow): boolean => app.action === 'install' && !!app.reason?.startsWith(APP_COPY.needs);
/** What the tile of an app to install says: what it needs, when it is here already, and what Get adds. */
export const needsLine = (app: AppRow): string | undefined =>
  [lacks(app) && app.reason, takesLine(app)].filter(Boolean).join('\u00a0· ') || undefined;

/** Where an app stands when setup opens: connected, ready to connect, a step first (its sign-in), failed, being installed. */
export const standing = (app: AppRow): number => (app.connected ? 0 : app.action === 'installing' ? 4 : plainRow(app, false).failed ? 3 : app.action && app.action !== 'joining' ? 2 : 1);
