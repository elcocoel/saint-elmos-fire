import { SettingsButton, SettingsFold, SettingsNote, SettingsPage, SettingsRow } from '@elmo/ui/settings/parts';
import { SettingsRows } from '@elmo/ui/settings/described';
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
import './keyboard-shortcuts.css';

const terminalPolicies = { 'fire-first': 'Fire first', 'terminal-first': 'Terminal first' } as const;
const filters = ['All', 'Modified', 'Unassigned', 'Conflicts'] as const;
type Filter = typeof filters[number];
const groups = [
  ['global', 'Global'], ['tabs', 'Tabs and Panes'], ['agent', 'Agents'], ['terminal', 'Terminal'],
  ['chat', 'Chat and Speech'], ['editor', 'Editor'], ['explorer', 'Explorer'],
  ['settings', 'Settings'], ['viewer', 'Image Viewer'], ['comment', 'Comments'], ['hud', 'HUD'],
] as const;

export default function KeyboardShortcuts({ onPendingChange }: {
  navigation?: ReactNode; onPendingChange?: (dirty: boolean, busy: boolean) => void;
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

  return <SettingsPage title="Keyboard shortcuts" card>
        <SettingsRows rows={[{ kind: 'picker', name: 'Shortcuts in terminal', help: 'Which one gets a key that Fire and the terminal both use.', userOnly: true,
          value: state.terminalPolicy, off: busy, options: Object.entries(terminalPolicies).map(([value, label]) => ({ value, label })),
          set: policy => void save({ terminalPolicy: policy === 'terminal-first' ? policy : 'fire-first' }) }]} />
        <ShortcutFileActions onPendingChange={onPendingChange} />
        {error && !error.id && <SettingsNote tone="error">{error.text}</SettingsNote>}
        <SettingsFold label="Customize shortcuts" description="Find a command and record its keys." value={`${rows.length} commands`}>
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
                  const fixed = action.fixed || action.unavailable;
                  const note = [action.fixed && 'Fixed recovery shortcut',
                    conflicts.length > 0 && `Conflicts with ${conflicts.map(id => shortcutById.get(id)?.label).join(', ')}.`].filter(Boolean).join(' ');
                  const ask = (label: string, bindings: string[] | null) => (event: { currentTarget: HTMLButtonElement }) => setChangePending({ label, title: action.label,
                    trigger: event.currentTarget, id: action.id, change: { platform, action: action.id, bindings } });
                  return <SettingsRow key={action.id} label={action.label} humanOnly data-shortcut-command={action.id} data-unassigned={bindings.length ? undefined : ''}
                    data-modified={changed ? '' : undefined}
                    description={error?.id === action.id ? <>{note} <span role="alert">{error.text}</span></> : note}>
                    <div className="fm-shortcut-keys">
                      {!action.unavailable && !bindings.length && recordingAt < 0 && <span className="fm-shortcut-unassigned">Unassigned</span>}
                      {bindings.map((chord, index) => <span key={chord} className="fm-shortcut-binding">
                        <SettingsButton label={`Record ${action.label}, binding ${index + 1}`} unavailable={disabled}
                          onClick={event => start(action.id, index, event.currentTarget)}>
                          {recordingAt === index ? 'Press keys…' : shortcutKeys(chord, platform).map((key, i) => <kbd key={i}>{key}</kbd>)}
                        </SettingsButton>
                        {!fixed && <SettingsButton icon={<X aria-hidden />} label={`Remove ${action.label}, binding ${index + 1}`}
                          disabled={disabled} onClick={ask('Remove Shortcut', bindings.filter((_, slot) => slot !== index))} />}
                      </span>)}
                      {recordingAt === bindings.length && <span role="status" className="fm-shortcut-unassigned">Press keys…</span>}
                      {!fixed && bindings.length < 8 && <SettingsButton icon={<Plus aria-hidden />} disabled={busy || !!recording}
                        label={`Add shortcut for ${action.label}`} onClick={event => start(action.id, bindings.length, event.currentTarget)} />}
                      {active && <SettingsButton onClick={finish}>Cancel</SettingsButton>}
                      {!fixed && <SettingsButton icon={<ArrowCounterClockwise aria-hidden />} label={`Reset ${action.label}`}
                        disabled={disabled || !changed} onClick={ask('Reset Shortcut', null)} />}
                    </div>
                  </SettingsRow>;
                })}
              </section>;
            })}
          </div>
        </div></SettingsFold>
    {changePending && <ActionConfirm portal={changePending.trigger.closest('dialog') ?? undefined}
      pending={{ action: { label: changePending.label }, title: changePending.title, trigger: changePending.trigger, cancelLabel: 'Cancel' }}
      onClose={() => setChangePending(undefined)} onConfirm={event => {
        if (!event.nativeEvent.isTrusted) return;
        setChangePending(undefined);
        void save(changePending.change, changePending.id);
      }} />}
  </SettingsPage>;
}
