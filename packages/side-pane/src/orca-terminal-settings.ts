// The four terminal settings Orca's settings.get serves (main/runtime/client/settings/runtime-client-settings.ts:100-107):
// trim gutter on copy, scroll to bottom on input, scrollback rows, word separators. Orca's web client merges the host's
// answer over its own stored copy on every read (web-preferences-store.ts getRuntimeBackedStoredSettings →
// settleRuntimeSettings), and settings.update leaves these four alone, so an edit holds on the client until the next read.
// Fire does the same with its own copy (terminal-preferences.ts): the read writes Orca's values into it.
import { invokeViewCommand } from './view-command';
import { readField } from './list-with-details';
import { loadTerminalPreferences, setTerminalPreferences, type TerminalPreferences } from './terminal-preferences';

type Served = Pick<TerminalPreferences, 'copyTrimsGutter' | 'scrollOnUserInput' | 'scrollback' | 'wordSeparator'>;

/** settings.get's answer as Orca's client reads it (its runtime-client-settings normalisation: absent = on, the
 *  scrollback clamped 1,000–50,000, the separators Orca's default). Keys an older Orca doesn't send stay unset. */
export function servedTerminalSettings(result: unknown): Partial<Served> {
  const settings = readField(result, 'settings');
  if (!settings || typeof settings !== 'object') return {};
  const values = settings as Record<string, unknown>;
  const served: Partial<Served> = {};
  if ('terminalCopyTrimsGutter' in values) served.copyTrimsGutter = values.terminalCopyTrimsGutter !== false;
  if ('terminalScrollOnUserInput' in values) served.scrollOnUserInput = values.terminalScrollOnUserInput !== false;
  if (typeof values.terminalScrollbackRows === 'number' && Number.isFinite(values.terminalScrollbackRows)) {
    served.scrollback = Math.min(50000, Math.max(1000, Math.floor(values.terminalScrollbackRows)));
  }
  if (typeof values.terminalWordSeparator === 'string') served.wordSeparator = values.terminalWordSeparator;
  return served;
}

let reading: Promise<void> | undefined;
let readAt = 0;
const FRESH_MS = 30_000;

/** Read Orca's served values and settle them into Fire's copy; one read at a time, at most once per 30 s (a terminal
 *  opening, the settings page showing). Failures leave Fire's copy as it is, as Orca's web client keeps its own. */
export function settleOrcaTerminalSettings(platform: string, force = false): Promise<void> {
  if (reading || (!force && Date.now() - readAt < FRESH_MS)) return reading ?? Promise.resolve();
  reading = invokeViewCommand('settings.get', undefined, {}).then(result => {
    readAt = Date.now();
    const served = servedTerminalSettings(result);
    const current = loadTerminalPreferences(platform);
    const changed = (Object.keys(served) as (keyof Served)[]).filter(key => served[key] !== current[key]);
    if (changed.length) setTerminalPreferences(Object.fromEntries(changed.map(key => [key, served[key]])), platform);
  }, () => {}).finally(() => { reading = undefined; });
  return reading;
}
