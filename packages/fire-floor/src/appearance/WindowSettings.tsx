import { SettingsButton, SettingsControls, SettingsField, SettingsNote, SettingsPicker } from '@elmo/ui/settings/parts';
import { SettingsGroups, SettingsRows, type SettingRow } from '@elmo/ui/settings/described';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import AgentDashboard, { popOutAgentDashboard } from './AgentDashboard';
import { FolderOpen } from '@phosphor-icons/react';
import { pickFolder } from '@elmo/orca-client/projects-api';
import { useConnectedTrees } from '@elmo/orca-client/connected-trees';
import { allChats, allHiddenChats } from '@elmo/orca-client/orca-tree';
import { offers } from '@elmo/orca-client/offers';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import {
  awakeModes, confirmWindowAction, saveWindowPreferences, setMenuBarIcon, statusIndicators, useNativeWindowPreferences, useWindowPreferences,
  windowCall, windowCapability, type AwakeMode, type StatusIndicator,
} from './window-preferences';

type Pending = { label: string; detail?: string; trigger: HTMLElement; apply: () => Promise<void> };
const actions = { restart: 'Restart Fire', quit: 'Quit Fire, keep sessions', forceReload: 'Force reload', developerTools: 'Enable developer tools' };
// Each window action as a row: its name, what it does, its button.
const actionRows: Record<keyof typeof actions, { name: string; line: string; verb: string }> = {
  forceReload: { name: 'Reload Fire', line: 'Load Fire’s page again.', verb: 'Reload' },
  restart: { name: 'Restart Fire', line: 'Quit and open Fire again.', verb: 'Restart' },
  quit: { name: 'Quit, keep sessions', line: 'Agents keep running while Fire is closed.', verb: 'Quit' },
  developerTools: { name: 'Developer tools', line: 'Inspect this window.', verb: 'Enable' },
};

const inWords = <T extends string>(options: Record<T, string>) => (Object.entries(options) as [T, string][]).map(([value, label]) => ({ value, label }));

function activeSessions(trees: Readonly<Record<string, Parameters<typeof allChats>[0]>> | undefined) {
  const visible = Object.values(trees ?? {}).flatMap(tree => [...allChats(tree), ...allHiddenChats(tree)]);
  return [...new Map(visible.filter(chat => chat.state === 'working' || chat.state === 'blocked' || chat.state === 'waiting')
    .map(chat => [chat.sessionId, chat])).values()];
}

export function FloatingWorkspaceSettings() {
  const prefs = useWindowPreferences();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  async function chooseDirectory() {
    setBusy(true);
    try {
      const path = await pickFolder(prefs.floatingDirectory || undefined);
      if (path) saveWindowPreferences({ floatingDirectory: path });
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Could not choose a folder.'); }
    finally { setBusy(false); }
  }

  return <SettingsRows rows={[
    { kind: 'switch', name: 'Floating workspace', help: 'A terminal over the window, opened from its own button.', userOnly: true, on: prefs.floatingEnabled,
      set: (floatingEnabled, event) => { if (event.nativeEvent.isTrusted) saveWindowPreferences({ floatingEnabled }); } },
    prefs.floatingEnabled && { kind: 'control', name: 'Terminal directory', help: 'Where the floating terminal starts.', userOnly: true, control: <SettingsControls>
      <SettingsField label="Terminal directory" readOnly title={prefs.floatingDirectory || '~'} value={prefs.floatingDirectory} placeholder="~" />
      <SettingsButton icon={<FolderOpen aria-hidden />} label="Choose floating workspace directory" trusted disabled={busy} onClick={() => void chooseDirectory()} />
      {prefs.floatingDirectory && <SettingsButton label="Clear terminal directory" onClick={() => saveWindowPreferences({ floatingDirectory: '' })}>Clear</SettingsButton>}
    </SettingsControls> },
    prefs.floatingEnabled && { kind: 'choice', name: 'Floating workspace button', help: 'Where the button that opens it sits.', userOnly: true, value: prefs.buttonLocation,
      options: inWords({ floating: 'Floating', status: 'Status bar' }), set: value => saveWindowPreferences({ buttonLocation: value === 'status' ? 'status' : 'floating' }) },
    !!notice && { kind: 'own', id: 'notice', piece: <SettingsNote live>{notice}</SettingsNote> },
  ]} />;
}

export default function WindowSettings({ area }: { navigation?: ReactNode; area: 'daily' | 'appearance' | 'support' }) {
  const prefs = useWindowPreferences();
  const [native, writeNative] = useNativeWindowPreferences();
  const [pending, setPending] = useState<Pending>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const trees = useConnectedTrees();
  const latestTrees = useRef(trees);
  latestTrees.current = trees;
  const [dashboardOpen, showDashboard] = useState(false);
  const desktop = windowCapability('window.preferences');
  // A shell without window.preferences that has its own menuBar call (the Mac shell): the row uses that.
  const shellMenuBar = !desktop && windowCapability('menuBar');
  const tray = windowCapability('window.tray');
  const [minimizeToTray, setMinimizeToTray] = useState<boolean>();
  useEffect(() => {
    if (!tray) return;
    let mounted = true;
    void windowCall('window.tray').then(result => {
      if (mounted && typeof (result as { minimize?: unknown })?.minimize === 'boolean') {
        setMinimizeToTray((result as { minimize: boolean }).minimize);
      }
    }).catch(() => { if (mounted) setNotice('Could not read the tray preference.'); });
    return () => { mounted = false; };
  }, [tray]);
  async function runWindowAction(apply: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setNotice('');
    try { await apply(); }
    catch (error) { setNotice(error instanceof Error ? error.message : 'Window action unavailable.'); }
    finally { setBusy(false); }
  }
  function setTray() {
    const minimize = !minimizeToTray;
    void runWindowAction(async () => {
      await windowCall('window.tray', { minimize, confirmed: true });
      const saved = await windowCall('window.tray') as { minimize?: boolean } | undefined;
      if (saved?.minimize !== minimize) throw new Error('Tray preference couldn’t be saved.');
      setMinimizeToTray(saved.minimize);
    });
  }
  function setAwake(mode: AwakeMode) {
    if (native?.mode === mode) return;
    void runWindowAction(async () => {
      if ((await writeNative({ setting: 'keepAwake', mode }))?.mode !== mode) throw new Error('Keep Awake couldn’t be saved.');
    });
  }
  function quitAndStop(trigger: HTMLButtonElement) {
    const open = activeSessions(trees);
    const title = 'Quit Fire and stop sessions';
    setPending({ label: title, detail: open.length
      ? open.slice(0, 6).map(chat => chat.title).join(', ') + (open.length > 6 ? ` +${open.length - 6}` : '')
      : 'No active sessions listed in Fire', trigger, apply: async () => {
      const reviewed = new Set(open.map(chat => chat.sessionId));
      let stopped = 0;
      for (const chat of open) {
        if (!chat.selectable || !offers(chat.sessionId, 'close')) continue;
        try {
          const result = await confirmWindowAction<{ acknowledged: boolean }>('stop-session', { sessionId: chat.sessionId });
          if (result.acknowledged === true) stopped++;
        } catch { /* Keep Fire open so any remaining sessions stay visible. */ }
      }
      if (stopped !== open.length) throw new Error(`Confirmed ${stopped} of ${open.length} stops. Fire is still open.`);
      if (activeSessions(latestTrees.current).some(chat => !reviewed.has(chat.sessionId)))
        throw new Error('Another session started. Review the active sessions.');
      if (await windowCall('window.action', { action: 'quitStopped', confirmed: true }) !== true)
        throw new Error('Could not quit Fire.');
    } });
  }
  const footer = <>
    {notice && <SettingsNote live>{notice}</SettingsNote>}
    {pending && <ActionConfirm pending={{ action: { label: pending.label }, title: pending.detail,
      trigger: pending.trigger, cancelLabel: 'Cancel' }} onClose={() => setPending(undefined)} onConfirm={event => {
      if (!event.nativeEvent.isTrusted) return;
      const apply = pending.apply;
      setPending(undefined);
      void runWindowAction(apply);
    }} />}
  </>;
  const inWindow = prefs.dashboard === 'in-window';
  // Daily use: the window's behaviour in one card.
  if (area === 'daily') return <SettingsGroups groups={[{ title: 'Window', userOnly: true, after: footer, rows: [
    tray && { kind: 'switch', name: 'Minimize to tray on close', help: 'Closing the window keeps Fire running in the tray.',
      on: minimizeToTray === true, off: busy || minimizeToTray === undefined, set: (_, event) => { if (event.nativeEvent.isTrusted) setTray(); } },
    desktop && { kind: 'control', name: 'Keep awake', help: 'Stop this machine from sleeping.', control: <SettingsControls>
      {native && <output>{native.active ? 'Active' : 'Inactive'}</output>}
      <SettingsPicker label="Keep awake" display={native ? awakeModes[native.mode] : 'Reading…'} editable={!!native && !busy}
        options={Object.entries(awakeModes).map(([id, label]) => ({ label, checked: native?.mode === id, action: () => setAwake(id as AwakeMode) }))} />
    </SettingsControls> },
    { kind: 'action', name: 'Agent dashboard', help: 'Experimental. Every working agent on one board.', verb: dashboardOpen && inWindow ? 'Close' : 'Open', run: event => {
      if (inWindow) { showDashboard(value => !value); return; }
      setPending({ label: 'Open agent dashboard', trigger: event.currentTarget, apply: popOutAgentDashboard });
    } },
    dashboardOpen && inWindow && { kind: 'own', id: 'dashboard', piece: <AgentDashboard /> },
  ] }]} />;
  // Appearance: the window's own look in one card, the status bar's indicators in another.
  const menuBar = (on: boolean, off: boolean, save: (visible: boolean) => Promise<boolean>): SettingRow => ({ kind: 'switch', name: 'Show menu bar icon',
    help: 'Fire’s icon in the menu bar.', on, off, set: (visible, event) => {
      if (event.nativeEvent.isTrusted) void runWindowAction(async () => { if (!await save(visible)) throw new Error('Menu bar preference couldn’t be saved.'); });
    } });
  if (area === 'appearance') return <SettingsGroups groups={[
    { title: 'Window', userOnly: true, after: footer, rows: [
      desktop && menuBar(native?.menuBar === true, !native || busy, async visible => (await writeNative({ setting: 'menuBar', visible }))?.menuBar === visible),
      shellMenuBar && menuBar(prefs.menuBar, busy, async visible => !!await setMenuBarIcon(visible)),
      { kind: 'choice', name: 'Agent dashboard', help: 'Where the agent dashboard opens.', value: prefs.dashboard,
        options: inWords({ 'in-window': 'In window', 'pop-out': 'Pop out' }), set: value => saveWindowPreferences({ dashboard: value === 'pop-out' ? value : 'in-window' }) },
    ] },
    { title: 'Status bar', userOnly: true, help: 'What the bar along the bottom of the window shows.', rows: inWords(statusIndicators).map(({ value: key, label }): SettingRow => ({
      kind: 'switch', name: label, on: prefs.indicators[key], set: (on, event) => {
        if (event.nativeEvent.isTrusted) saveWindowPreferences({ indicators: { ...prefs.indicators, [key]: on } });
      } })) },
  ]} />;
  // Updates & help: what Fire can do to its own window, each a row with its button.
  const canAct = windowCapability('window.action');
  return <SettingsGroups groups={[{ title: 'Window', userOnly: true, after: footer, rows: [
    ...(Object.keys(actionRows) as (keyof typeof actions)[]).filter(action => action === 'forceReload' || canAct).map((action): SettingRow => {
      const label = actions[action], row = actionRows[action];
      return { kind: 'action', name: row.name, help: row.line, verb: row.verb, called: label, off: busy, run: event => setPending({ label, trigger: event.currentTarget,
        detail: action === 'quit' ? 'Idle Fire bridges can close after 15 minutes.' : undefined, apply: async () => {
          if (action === 'forceReload' && !canAct) { location.reload(); return; }
          if (await windowCall('window.action', { action, confirmed: true }) !== true) throw new Error('Window action unavailable.');
          if (action === 'developerTools') setNotice('Developer tools enabled for this window.');
        } }) };
    }),
    canAct && { kind: 'action', name: 'Quit and stop sessions', help: 'Stops every active session, then quits.', verb: 'Quit',
      called: 'Quit Fire and stop sessions', off: busy || !trees, run: event => quitAndStop(event.currentTarget) },
  ] }]} />;
}
