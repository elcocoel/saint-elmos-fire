import { useId, useMemo, useRef, useState } from 'react';
import { SearchField } from '@elmo/ui/SearchField';
import { shortcutsEnabled } from '@elmo/ui/shortcuts';
import { useScopedCommands } from '@elmo/surface/keys';
import { fail, ok } from '@elmo/surface/command-kit';

// Page keywords describe controls that Fire actually renders. Results name the page and its owner.
// A connected app's pages bring their own words: their groups' and settings' names and help.
const keywords: Record<string, string> = {
  General: 'tabs closing pinned workspaces sources delete confirmation open files apps',
  Interface: 'appearance themes light dark system font effects sidebar tint status bar pinned explorer git ignored files',
  Chat: 'use terminal colours colors contrast font text code size turn diffs show changed files below replies width',
  Editor: 'auto save delay diff whitespace unchanged regions wrapping file tree spellcheck markdown review notes',
  Input: 'middle click paste selection', Terminal: 'font size weight ligatures theme colours colors cursor clipboard scroll rendering gpu images padding',
  Phone: 'mobile pairing connection lan relay machine qr devices', 'macOS permissions': 'microphone camera screen recording accessibility full disk automation local network usb bluetooth',
  'Agent Session Search': 'session history indexing search computer', Notifications: 'agent task complete input bell machines hidden workspaces sound volume suppress delivery recent',
  Rail: 'side panel workspace search tasks artifacts skills automations dashboard activity explorer agents source control checks ports',
  'Keyboard shortcuts': 'key bindings keys commands conflicts modified unassigned terminal', Window: 'menu bar status indicators terminal dashboard keep awake restart quit developer tools',
  Updates: 'versions channel stable beta delay releases servers app update', 'Stats & Usage': 'analytics agents activity usage providers',
  'Connectors and MCPs': 'tools servers mcp projects connectors', Help: 'getting started setup diagnostics feedback crash changelog',
};
const categoryKeywords: Record<string, string> = {
  daily: ['Tabs preview reuse files Workspaces nest nesting worktrees from other tools sources Open in apps closing pinned delete confirmation', keywords.Input, keywords['Keyboard shortcuts'], keywords.Notifications,
    'auto save delay spellcheck markdown review notes terminal interaction right-click to paste focus follows mouse copy on select clipboard OSC 52 scroll speed scrollback word separators Option Alt GPU acceleration window minimize tray keep awake floating workspace terminal directory agent dashboard'].join(' '),
  appearance: [keywords.Interface, keywords.Chat, keywords.Rail, 'pinned workspaces visibility show hide',
    'Editor default diff view whitespace unchanged regions word wrap file tree terminal font weight ligatures themes colours colors cursor images padding menu bar icon status indicators toggle button location phone mobile button'].join(' '),
  agents: keywords['Connectors and MCPs'],
  connections: keywords.Phone,
  privacy: [keywords['macOS permissions'], keywords['Agent Session Search'], 'allow publishing public artifact links'].join(' '),
  support: [keywords.Updates, keywords.Help, keywords['Stats & Usage'], 'restart quit force reload developer tools'].join(' '),
};

export type SettingsTab = { value: string; label: string; owner?: string; keywords?: string;
  /** The names of an app page's settings: search lists each match with its page, as Orca's does. */
  settings?: string[] };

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
    return tabs.flatMap((tab): Result[] => {
      const owner = tab.owner ?? 'Fire Settings';
      // An app page's matching settings, each named with its page and app (Orca's search); else the page itself.
      const settings = [...new Set(tab.settings ?? [])].filter(name => terms.every(term => name.toLocaleLowerCase().includes(term)));
      if (settings.length) return settings.map(name => ({ section: tab.value, text: name, owner: `${tab.label} · ${owner}`, query: name }));
      const text = [tab.label, owner, categoryKeywords[tab.value], tab.keywords].join(' ').toLocaleLowerCase();
      return terms.every(term => text.includes(term)) ? [{ section: tab.value, text: tab.label, owner }] : [];
    });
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
      </li>)}</ul> : <p role="status">No settings match.</p>}
    </nav>}
  </section>;
}
