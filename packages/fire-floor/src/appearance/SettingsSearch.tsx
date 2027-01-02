import { useId, useMemo, useRef, useState } from 'react';
import { SearchField } from '@elmo/ui/SearchField';
import { systemWord } from '@elmo/ui/client-platform';
import { shortcutPlatform, shortcutsEnabled } from '@elmo/ui/shortcuts';
import { useScopedCommands } from '@elmo/surface/keys';
import { fail, ok } from '@elmo/surface/command-kit';
import { windowCapability } from './window-preferences';

// Page keywords describe controls that Fire actually renders. Results name the page and its owner.
// A connected app's pages bring their own words: their groups' and settings' names and help.
const categoryKeywords: Record<string, string> = {
  daily: [
    'Tabs preview reuse files Workspaces Open in apps closing delete confirmation middle click paste selection',
    'keyboard shortcuts', shortcutsEnabled ? 'key bindings keys commands conflicts modified unassigned keybindings file' : '',
    'auto save delay spellcheck markdown review notes terminal interaction right-click to paste focus follows mouse copy on select clipboard OSC 52',
    'trim gutter on copy scroll to bottom on input scroll speed scrollback rows word separators GPU acceleration', shortcutPlatform() === 'darwin' ? 'Option Alt' : '',
    windowCapability('window.tray') ? 'minimize tray' : '', 'window keep awake agent dashboard',
  ].join(' '),
  appearance: [
    'appearance themes light dark system font effects sidebar tint status bar explorer git ignored files show hide',
    'use terminal colours colors contrast font text code size turn diffs show changed files below replies width',
    'Editor default diff view whitespace unchanged regions word wrap file tree terminal font weight ligatures themes colours colors cursor images padding',
    systemWord('statusIcon'), 'status indicators agent dashboard',
  ].join(' '),
  connections: 'phone mobile pairing connection lan relay machine qr devices',
  privacy: 'session history indexing search computer',
  support: 'versions channel stable beta delay releases servers app update getting started setup diagnostics feedback report problem crash changelog analytics agents activity usage providers restart quit force reload developer tools',
};

export type SettingsTab = { value: string; label: string; owner?: string; keywords?: string;
  /** The names of an app page's settings: search lists each match with its page, as Orca's does. */
  settings?: string[];
  /** A Fire control inside a disclosure, with the displayed name to reveal when different. */
  rows?: { label: string; group?: string; keywords?: string; target?: string }[] };

export function SettingsSearch({ tabs, pick }: {
  tabs: SettingsTab[]; pick: (section: string, trigger: HTMLElement, query?: string) => void;
}) {
  const [query, setQuery] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const resultsId = useId();
  const results = useMemo(() => {
    const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return [];
    type Result = { section: string; text: string; owner: string; query?: string };
    const matches = tabs.flatMap((tab): Result[] => {
      const owner = tab.owner ?? 'Fire Settings';
      // An app page's matching settings, each named with its page and app (Orca's search); else the page itself.
      const settings = [...new Set(tab.settings ?? [])].filter(name => terms.every(term => name.toLocaleLowerCase().includes(term)));
      if (settings.length) return settings.map(name => ({ section: tab.value, text: name, owner: `${tab.label} · ${owner}`, query: name }));
      const rows = tab.rows?.filter(row => {
        const text = [row.label, row.keywords, terms.length > 1 ? row.group : ''].join(' ').toLocaleLowerCase();
        return terms.every(term => text.includes(term));
      });
      // A general search such as “terminal” still opens Fire’s terminal section before any specific action.
      const page = [tab.label, owner, categoryKeywords[tab.value]].join(' ').toLocaleLowerCase();
      const extra = tab.keywords?.toLocaleLowerCase() ?? '';
      const pageMatch = terms.every(term => page.includes(term) || extra.includes(term));
      const named = rows?.map(row => ({ section: tab.value, text: row.label, owner: `${tab.label} · ${owner}`, query: row.label })) ?? [];
      return pageMatch ? [{ section: tab.value, text: tab.label, owner }, ...named] : named;
    });
    // A native editor and Fire’s immediate terminal limit editor can share a name.
    // Keep the existing native result first for Enter in that case.
    const native = new Set(matches.filter(row => row.section.startsWith('app:')).map(row => row.text));
    const duplicate = (row: Result) => !row.section.startsWith('app:') && native.has(row.text);
    return [...matches.filter(row => !duplicate(row)), ...matches.filter(duplicate)];
  }, [query, tabs]);
  // Search Settings' key runs this through the page's keys (the window as data); the Keyboard shortcuts page's own field
  // answers the same command.
  useScopedCommands('settings search field', () => field.current, {
    'settings.search': { description: 'Put the keyboard in Settings’ search field (Search Settings).', run: (_args, context) => {
      if (context.key && !shortcutsEnabled) return fail('unavailable', 'Keyboard shortcuts are off.');
      const input = field.current;
      if (!input || !input.getClientRects().length) return fail('unavailable', 'Settings is not open.');
      input.focus();
      input.select();
      return ok({ said: 'The search field has the keyboard.' });
    } },
  }, { anywhere: true });
  function open(row: (typeof results)[number], trigger: HTMLElement) {
    pick(row.section, trigger, row.query ?? query.trim());
    setQuery('');
  }
  const label = 'Search settings';
  return <section className="fm-window-settings-search" aria-label={label}>
    <SearchField ref={field} label={label} value={query} change={setQuery} clearLabel="Clear settings search"
      aria-controls={resultsId} onKeyDown={event => {
        if (event.key === 'Enter' && results[0]) { event.preventDefault(); open(results[0], event.currentTarget); }
      }} />
    {query.trim() && <nav id={resultsId} className="fm-settings-page-links" aria-label="Settings search results">
      {results.length ? <ul>{results.map((row, index) => <li key={row.section + '\0' + row.text + '\0' + index}>
        <button type="button" className="fm-overlay-item" onClick={event => open(row, event.currentTarget)}>
          <span className="fm-overlay-item-name">{row.text}</span><span className="fm-overlay-item-secondary">{row.owner}</span>
        </button>
      </li>)}</ul> : <p role="status">No matches</p>}
    </nav>}
  </section>;
}
