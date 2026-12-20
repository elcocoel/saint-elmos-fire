import { SettingsPage, SettingsRow } from '@elmo/ui/SettingsPage';
import { SettingsPicker } from '@elmo/side-pane/SettingsPicker';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import AgentDashboard, { popOutAgentDashboard } from './AgentDashboard';
import { FolderOpen } from '@phosphor-icons/react';
import { pickFolder } from '@elmo/orca-client/projects-api';
import { useConnectedTrees } from '@elmo/orca-client/connected-trees';
import { allChats, allHiddenChats } from '@elmo/orca-client/orca-tree';
import { offers } from '@elmo/orca-client/offers';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { EffortSegments } from '@elmo/ui/orca/components/native-chat/ModelChoiceList';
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

function Segments<T extends string>({ name, description, value, options, onChange }: {
  name: string; description?: string; value: T; options: Record<T, string>; onChange: (value: T) => void;
}) {
  return <SettingsRow label={name} description={description}>{({ labelId }) =>
    <EffortSegments labelledBy={labelId} current={value}
      efforts={Object.entries(options).map(([value, label]) => ({ value, label: label as string }))}
      onChoose={value => onChange(value as T)} />}</SettingsRow>;
}
function Toggle({ name, value, disabled, change, describedBy }: {
  name: string; value: boolean; disabled?: boolean; change: () => void; describedBy?: string;
}) {
  return <button type="button" role="switch" className="fm-view-switch" aria-label={name} aria-checked={value} aria-describedby={describedBy}
    disabled={disabled} onClick={event => { if (event.nativeEvent.isTrusted) change(); }}><span aria-hidden /></button>;
}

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

  const directory = <div className="fm-window-terminal-directory"><input className="fm-setting-field" aria-label="Terminal directory" readOnly
    title={prefs.floatingDirectory || '~'} value={prefs.floatingDirectory} placeholder="~" />
    <button type="button" className="fm-overlay-control fm-settings-icon-button" aria-label="Choose floating workspace directory" disabled={busy}
      onClick={event => { if (event.nativeEvent.isTrusted) void chooseDirectory(); }}><FolderOpen size={17} aria-hidden /></button>
    {prefs.floatingDirectory && <button type="button" className="fm-overlay-control" aria-label="Clear terminal directory"
      onClick={() => saveWindowPreferences({ floatingDirectory: '' })}>Clear</button>}</div>;
  return <section className="fm-window-controls" aria-label="Floating workspace" data-surface-human-only="">
    <SettingsRow label="Floating workspace" description="A terminal over the window, opened from its own button.">{({ helpId }) =>
      <Toggle name="Floating workspace" describedBy={helpId} value={prefs.floatingEnabled}
        change={() => saveWindowPreferences({ floatingEnabled: !prefs.floatingEnabled })} />}</SettingsRow>
    {prefs.floatingEnabled && <SettingsRow label="Terminal directory" description="Where the floating terminal starts.">{directory}</SettingsRow>}
    {prefs.floatingEnabled && <Segments name="Floating workspace button" description="Where the button that opens it sits."
      value={prefs.buttonLocation} options={{ floating: 'Floating', status: 'Status bar' }} onChange={buttonLocation => saveWindowPreferences({ buttonLocation })} />}
    {notice && <p role="status">{notice}</p>}
  </section>;
}

export default function WindowSettings({ navigation, area }: { navigation?: ReactNode; area: 'daily' | 'appearance' | 'support' }) {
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
  const dashboardButton = <button type="button" className="fm-overlay-control" onClick={event => {
    if (prefs.dashboard === 'in-window') { showDashboard(value => !value); return; }
    setPending({ label: 'Open agent dashboard', trigger: event.currentTarget, apply: popOutAgentDashboard });
  }}>{dashboardOpen && prefs.dashboard === 'in-window' ? 'Close' : 'Open'}</button>;
  const footer = <>
    {notice && <p role="status">{notice}</p>}
    {pending && <ActionConfirm pending={{ action: { label: pending.label }, title: pending.detail,
      trigger: pending.trigger, cancelLabel: 'Cancel' }} onClose={() => setPending(undefined)} onConfirm={event => {
      if (!event.nativeEvent.isTrusted) return;
      const apply = pending.apply;
      setPending(undefined);
      void runWindowAction(apply);
    }} />}
  </>;
  // Daily use: the window's behaviour in one card.
  if (area === 'daily') return <SettingsPage title="Window" navigation={navigation} contentClass="fm-window-controls" humanOnly card footer={footer}>
    {tray && <SettingsRow label="Minimize to tray on close" description="Closing the window keeps Fire running in the tray.">{({ helpId }) =>
      <Toggle name="Minimize to tray on close" describedBy={helpId} value={minimizeToTray === true} disabled={busy || minimizeToTray === undefined} change={setTray} />}</SettingsRow>}
    {desktop && <SettingsRow label="Keep awake" description="Stop this machine from sleeping.">
      <span className="fm-window-awake">
        {native && <output>{native.active ? 'Active' : 'Inactive'}</output>}
        <SettingsPicker label="Keep awake" display={native ? awakeModes[native.mode] : 'Reading…'} editable={!!native && !busy}
          options={Object.entries(awakeModes).map(([id, label]) => ({ label, checked: native?.mode === id,
            action: () => setAwake(id as AwakeMode),
          }))} />
      </span></SettingsRow>}
    <SettingsRow label="Agent dashboard" description="Experimental. Every working agent on one board.">{dashboardButton}</SettingsRow>
    {dashboardOpen && prefs.dashboard === 'in-window' && <AgentDashboard />}
  </SettingsPage>;
  // Appearance: the window's own look in one card, the status bar's indicators in another.
  if (area === 'appearance') return <>
    <SettingsPage title="Window" navigation={navigation} contentClass="fm-window-controls" humanOnly card footer={footer}>
      {desktop && <SettingsRow label="Show menu bar icon" description="Fire’s icon in the menu bar.">{({ helpId }) =>
        <Toggle name="Show menu bar icon" describedBy={helpId} value={native?.menuBar === true} disabled={!native || busy} change={() => {
          const visible = native?.menuBar !== true;
          void runWindowAction(async () => {
            if ((await writeNative({ setting: 'menuBar', visible }))?.menuBar !== visible) throw new Error('Menu bar preference couldn’t be saved.');
          });
        }} />}</SettingsRow>}
      {shellMenuBar && <SettingsRow label="Show menu bar icon" description="Fire’s icon in the menu bar.">{({ helpId }) =>
        <Toggle name="Show menu bar icon" describedBy={helpId} value={prefs.menuBar} disabled={busy} change={() => {
          const visible = !prefs.menuBar;
          void runWindowAction(async () => {
            if (!await setMenuBarIcon(visible)) throw new Error('Menu bar preference couldn’t be saved.');
          });
        }} />}</SettingsRow>}
      <Segments name="Agent dashboard" description="Where the agent dashboard opens." value={prefs.dashboard}
        options={{ 'in-window': 'In window', 'pop-out': 'Pop out' }} onChange={dashboard => saveWindowPreferences({ dashboard })} />
    </SettingsPage>
    <SettingsPage title="Status bar" humanOnly card description={<p>What the bar along the bottom of the window shows.</p>}>
      {Object.entries(statusIndicators).map(([key, name]) => <SettingsRow label={name} key={key}>
        <Toggle name={name} value={prefs.indicators[key as StatusIndicator]} change={() =>
          saveWindowPreferences({ indicators: { ...prefs.indicators, [key]: !prefs.indicators[key as StatusIndicator] } })} />
      </SettingsRow>)}
    </SettingsPage>
  </>;
  // Updates & help: what Fire can do to its own window, each a row with its button.
  return <SettingsPage title="Window" navigation={navigation} contentClass="fm-window-controls" humanOnly card footer={footer}>
    {(Object.keys(actions) as (keyof typeof actions)[]).filter(action => action === 'forceReload' || windowCapability('window.action'))
      .sort((a, b) => Object.keys(actionRows).indexOf(a) - Object.keys(actionRows).indexOf(b)).map(action => {
      const label = actions[action], row = actionRows[action];
      return <SettingsRow key={action} label={row.name} description={row.line}>
        <button type="button" className="fm-overlay-control" aria-label={label} disabled={busy}
          onClick={event => setPending({ label, trigger: event.currentTarget,
            detail: action === 'quit' ? 'Idle Fire bridges can close after 15 minutes.' : undefined, apply: async () => {
            if (action === 'forceReload' && !windowCapability('window.action')) { location.reload(); return; }
            if (await windowCall('window.action', { action, confirmed: true }) !== true) throw new Error('Window action unavailable.');
            if (action === 'developerTools') setNotice('Developer tools enabled for this window.');
          } })}>{row.verb}</button>
      </SettingsRow>;
    })}
    {windowCapability('window.action') && <SettingsRow label="Quit and stop sessions" description="Stops every active session, then quits.">
      <button type="button" className="fm-overlay-control" aria-label="Quit Fire and stop sessions" disabled={busy || !trees}
        onClick={event => quitAndStop(event.currentTarget)}>Quit</button>
    </SettingsRow>}
  </SettingsPage>;
}
