import { SettingsFoldLabel, SettingsPage, SettingsRow } from '@elmo/ui/SettingsPage';
import { DisclosureSummary } from '@elmo/ui/DisclosureSummary';
import { SearchField } from '@elmo/ui/SearchField';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Plus, ArrowCounterClockwise, X } from '@phosphor-icons/react';
import { useScopedCommands } from '@elmo/surface/keys';
import { fail, ok } from '@elmo/surface/command-kit';
import {
  bindingConflicts, chordFromEvent, effectiveBindings, getShortcutState, saveShortcut,
  setShortcutRecording, shortcutById, shortcutKeys, shortcutPlatform, shortcuts, subscribeToShortcuts,
} from '@elmo/ui/shortcuts';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import ShortcutFileActions from './ShortcutFileActions';
import { SettingsPicker } from '@elmo/side-pane/SettingsPicker';
import '@elmo/side-pane/settings-form.css';
import './keyboard-shortcuts.css';

const terminalPolicies = { 'fire-first': 'Fire first', 'terminal-first': 'Terminal first' } as const;
const filters = ['All', 'Modified', 'Unassigned', 'Conflicts'] as const;
type Filter = typeof filters[number];
const groups = [
  ['global', 'Global'], ['tabs', 'Tabs and Panes'], ['agent', 'Agents'], ['terminal', 'Terminal'],
  ['chat', 'Chat and Speech'], ['editor', 'Editor'], ['explorer', 'Explorer'],
  ['settings', 'Settings'], ['viewer', 'Image Viewer'], ['comment', 'Comments'], ['hud', 'HUD'],
] as const;

export default function KeyboardShortcuts({ navigation, onPendingChange }: {
  navigation: ReactNode; onPendingChange?: (dirty: boolean, busy: boolean) => void;
}) {
  const state = useSyncExternalStore(subscribeToShortcuts, getShortcutState);
  const platform = shortcutPlatform();
  const overrides = state.platformBindings[platform];
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('All');
  const [recording, setRecording] = useState<{ id: string; index: number }>();
  const [busy, setBusy] = useState(false);
  const [changePending, setChangePending] = useState<{ label: string; title: string; trigger: HTMLButtonElement;
    change: Parameters<typeof saveShortcut>[0]; id: string }>();
  const [error, setError] = useState<{ id?: string; text: string }>();
  const search = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>();
  const rows = useMemo(() => shortcuts.filter(action => !action.unavailable).map(action => {
    const bindings = effectiveBindings(action.id, platform, overrides);
    return { action, bindings, changed: Object.hasOwn(overrides ?? {}, action.id),
      conflicts: bindingConflicts(action.id, bindings, platform, overrides ?? {}) };
  }), [platform, overrides]);
  const term = query.trim().toLowerCase();
  const searchRows = rows.filter(({ action, bindings }) =>
    [action.label, groups.find(([id]) => id === action.scope)?.[1], ...bindings.flatMap(chord =>
      [shortcutKeys(chord, platform).join('+'), chord.replace(/\b(Key|Digit)/g, '')])]
      .some(value => value?.toLowerCase().includes(term)));
  const byFilter = {
    All: searchRows,
    Unassigned: searchRows.filter(row => !row.bindings.length), Modified: searchRows.filter(row => row.changed),
    Conflicts: searchRows.filter(row => row.conflicts.length),
  };
  const visible = byFilter[filter];

  async function save(change: Parameters<typeof saveShortcut>[0], id?: string) {
    setBusy(true);
    setError(undefined);
    try { await saveShortcut(change); }
    catch { setError({ id, text: id ? 'Fire couldn’t save this shortcut.' : 'Fire couldn’t save the terminal preference.' }); }
    finally { setBusy(false); }
  }

  function start(id: string, index: number, button: HTMLButtonElement) {
    trigger.current = button;
    setError(undefined);
    setShortcutRecording(true);
    setRecording({ id, index });
  }
  function finish() {
    setShortcutRecording(false);
    setRecording(undefined);
    trigger.current?.focus();
  }
  useEffect(() => () => setShortcutRecording(false), []);
  // Search Settings' key runs this (the window as data): the page's search field takes the keyboard. Settings'
  // own search field (SettingsSearch.tsx) answers the same command; the one on screen that asks first takes it.
  useScopedCommands('settings search field', () => search.current, {
    'settings.search': { description: 'Put the keyboard in Settings’ search field (Search Settings).', run: () => {
      if (!search.current?.getClientRects().length) return fail('unavailable', 'The Keyboard shortcuts page is not open.');
      search.current.focus();
      return ok({ said: 'The search field has the keyboard.' });
    } },
  }, { anywhere: true });
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (!recording) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.isTrusted || event.repeat) return;
      const chord = chordFromEvent(event);
      if (chord === 'Escape') { finish(); return; }
      if (!chord) return;
      const { id, index } = recording;
      const row = rows.find(item => item.action.id === id);
      if (!row) return;
      if (row.action.indexed && !chord.endsWith('Digit1')) {
        setError({ id, text: 'Press the shortcut for item 1. Items 2–9 use the same modifiers.' });
        return;
      }
      // Bare typing keys are reserved in the application and tab scopes, where a text field may have focus.
      if (['global', 'tabs', 'agent'].includes(row.action.scope) && /^(?:Key[A-Z]|Digit[0-9]|Space|Tab|Enter|Escape|Backspace)$/.test(chord)) {
        setError({ id, text: 'Add a modifier or choose a function key.' });
        return;
      }
      const next = [...row.bindings];
      next[index] = chord;
      const conflicts = bindingConflicts(id, next, platform, overrides ?? {});
      if (new Set(next).size !== next.length || conflicts.length) {
        const labels = conflicts.map(key => shortcutById.get(key)?.label).join(', ');
        setError({ id, text: labels ? 'Already assigned to ' + labels + '.' : 'This shortcut is already assigned here.' });
        return;
      }
      finish();
      void save({ platform, action: id, bindings: next }, id);
    };
    window.addEventListener('keydown', keys, true);
    return () => window.removeEventListener('keydown', keys, true);
  }, [platform, recording, rows, overrides]);

  return <SettingsPage title="Keyboard shortcuts" navigation={navigation} contentClass="fm-shortcut-content" card>
        <SettingsRow label="Shortcuts in terminal" description="Which one gets a key that Fire and the terminal both use.">{({ helpId }) =>
          <div data-surface-human-only=""><SettingsPicker label="Shortcuts in terminal" describedBy={helpId} display={terminalPolicies[state.terminalPolicy]} editable={!busy}
            options={(['fire-first', 'terminal-first'] as const).map(policy => ({
              label: terminalPolicies[policy], checked: state.terminalPolicy === policy,
              action: () => void save({ terminalPolicy: policy }),
            }))} /></div>}
        </SettingsRow>
        <ShortcutFileActions onPendingChange={onPendingChange} />
        {error && !error.id && <p role="alert" className="fm-shortcut-warning">{error.text}</p>}
        <details className="fm-shortcut-customize"><DisclosureSummary><SettingsFoldLabel label="Customize shortcuts"
          description="Find a command and record its keys." value={`${rows.length} commands`} /></DisclosureSummary>
        <div className="fm-shortcut-columns">
          <div className="fm-shortcut-filters">
            <div className="fm-shortcut-search-heading"><label htmlFor="fm-shortcut-search">Find shortcuts</label>
              <span role="status">{visible.length} of {rows.length}</span></div>
            <SearchField ref={search} id="fm-shortcut-search" label="Search keyboard shortcuts" placeholder="Search command or keys"
              value={query} change={setQuery} clearLabel="Clear shortcut search" />
            <nav aria-label="Filter shortcuts">
              {filters.map(item => <button key={item} type="button" className="fm-overlay-item" aria-pressed={filter === item} onClick={() => setFilter(item)}>
                {item}<span>{byFilter[item].length}</span>
              </button>)}
            </nav>
          </div>
          <div className="fm-shortcut-list" role="region" aria-label="Shortcut commands" tabIndex={0}>
            {!visible.length && <p>No shortcuts match.</p>}
            {groups.map(([scope, title]) => {
              const commands = visible.filter(row => row.action.scope === scope);
              if (!commands.length) return null;
              return <section aria-label={title} key={scope}>
                <h2>{title}</h2>
                {commands.map(({ action, bindings, changed, conflicts }) => {
                  const active = recording?.id === action.id;
                  const recordingAt = active ? recording.index : -1;
                  const disabled = busy || !!recording || action.fixed || action.unavailable;
                  return <div className="fm-shortcut-row fr-row" key={action.id} data-shortcut-command={action.id} data-unassigned={!bindings.length || undefined} data-modified={changed || undefined}>
                    <div className="fm-shortcut-action">
                      <span className="fr-row-name">{action.label}</span>
                      {action.fixed && <p>Fixed recovery shortcut</p>}
                      {conflicts.length > 0 && <p className="fm-shortcut-warning">
                        Conflicts with {conflicts.map(id => shortcutById.get(id)?.label).join(', ')}.
                      </p>}
                      {error?.id === action.id && <p role="alert" className="fm-shortcut-warning">{error.text}</p>}
                    </div>
                    <div className="fm-shortcut-keys" data-surface-human-only="">
                      {!action.unavailable && !bindings.length && recordingAt < 0 && <span className="fm-shortcut-unassigned">Unassigned</span>}
                      {bindings.map((chord, index) => <span key={chord} className="fm-shortcut-binding">
                        <button type="button" className="fm-overlay-control" aria-label={`Record ${action.label}, binding ${index + 1}`}
                          aria-disabled={disabled} onClick={event => { if (!disabled) start(action.id, index, event.currentTarget); }}>
                          {recordingAt === index ? 'Press keys…' : shortcutKeys(chord, platform).map((key, i) => <kbd key={i}>{key}</kbd>)}
                        </button>
                        {!action.fixed && !action.unavailable && <button type="button" className="fm-shortcut-icon" aria-label={`Remove ${action.label}, binding ${index + 1}`}
                          disabled={disabled} onClick={event => setChangePending({ label: 'Remove Shortcut', title: action.label,
                            trigger: event.currentTarget, id: action.id, change: { platform, action: action.id,
                              bindings: bindings.filter((_, slot) => slot !== index) } })}><X size={14} aria-hidden /></button>}
                      </span>)}
                      {recordingAt === bindings.length && <span role="status" className="fm-shortcut-unassigned">Press keys…</span>}
                      {!action.fixed && !action.unavailable && bindings.length < 8 && <button type="button" className="fm-shortcut-icon" disabled={busy || !!recording}
                        aria-label={`Add shortcut for ${action.label}`} onClick={event => start(action.id, bindings.length, event.currentTarget)}><Plus size={15} aria-hidden /></button>}
                      {active && <button type="button" className="fm-overlay-control" onClick={finish}>Cancel</button>}
                      {!action.fixed && !action.unavailable && <button type="button" className="fm-shortcut-icon" disabled={disabled || !changed}
                        aria-label={`Reset ${action.label}`} onClick={event => setChangePending({ label: 'Reset Shortcut', title: action.label, trigger: event.currentTarget,
                          id: action.id, change: { platform, action: action.id, bindings: null } })}>
                        <ArrowCounterClockwise size={15} aria-hidden />
                      </button>}
                    </div>
                  </div>;
                })}
              </section>;
            })}
          </div>
        </div></details>
    {changePending && <ActionConfirm portal={changePending.trigger.closest('dialog') ?? undefined}
      pending={{ action: { label: changePending.label }, title: changePending.title, trigger: changePending.trigger, cancelLabel: 'Cancel' }}
      onClose={() => setChangePending(undefined)} onConfirm={event => {
        if (!event.nativeEvent.isTrusted) return;
        setChangePending(undefined);
        void save(changePending.change, changePending.id);
      }} />}
  </SettingsPage>;
}
