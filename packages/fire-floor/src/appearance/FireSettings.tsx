import { saveEditorSettings, useEditorSettings } from '@elmo/files/editor-settings';
import type { ItemView } from '@elmo/orca-client/companion-api';
import { OrcaTurnDiffCard } from '@elmo/transcript/orca/components/native-chat/OrcaEditDiff';
import { orcaTurnDiff } from '@elmo/transcript/orca/shared/native-chat-edit-diff';
import SupportSettings from './SupportSettings';
import NotificationSettings from '../notifications/NotificationSettings';
import KeyboardShortcuts from './KeyboardShortcuts';
import ConnectedUpdates from './ConnectedUpdates';
import WindowSettings, { FloatingWorkspaceSettings } from './WindowSettings';
import { useWindowPreferences } from './window-preferences';
import { ClaudeCodeThemeSyncRow } from './TerminalAppearanceSettings';
import TerminalSettings from './TerminalSettings';
import PhoneSettings from './PhoneSettings';
import MessageBoxSetting from './MessageBoxSetting';
import DeveloperPermissions from './DeveloperPermissions';
import OpenInSettings from './OpenInSettings';
import StatsUsage from './StatsUsage';
import ReadingSettings, { GitIgnoredFilesSetting } from './ReadingSettings';
import CommandLineTools from './CommandLineTools';
import SessionSearch from './SessionSearch';
import WorkspaceDefaultSettings from './WorkspaceDefaultSettings';
import { SettingsFormView } from '@elmo/side-pane/SettingsFormView';
import { BotsSettingsPane } from '@elmo/side-pane/bot-page/settings/BotsSettingsPane';
import { openInOrca } from '@elmo/orca-client/chat-lifecycle-api';
import { WORKSPACE_TREE_VIEW } from '@elmo/side-pane/HomeSections';
import type { SettingsDescription } from '@elmo/side-pane/settings-form';
import projectSettings from '../../../../packages/saint-elmo-contract/world/homes/orca/project-settings.json';
import { SettingsFoldLabel, SettingsPage, SettingsRow, SettingsSections, SettingsSwitchRow } from '@elmo/ui/SettingsPage';
import { settingsCategories, settingsCategory, type SettingsCategory } from './settings-organization';
import { appSettings, nearSameName, useAppSettings } from './app-settings';
// Settings rows adapted from stablyai/orca @ ccd4592: appearance/{LeftSidebarAppearanceSetting,
// chat/AppearanceChatSection,chat/ChatFontFamilySetting}, sidebar/SidebarSettingsHelpMenu.
// MIT, Copyright (c) 2026 Lovecast Inc. Fire owns the values and the window.
import { DisclosureSummary } from '@elmo/ui/DisclosureSummary';
import { RangeSlider } from '@elmo/ui/RangeSlider';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { SettingsSearch, type SettingsTab } from './SettingsSearch';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowSquareOut, SlidersHorizontal } from '@phosphor-icons/react';
import { desktopWindows, FirstRunOverlay, FirstRunPanel } from '@elmo/first-run/FirstRunPanel';
import '@elmo/first-run/first-run.css';
import { SettingsPicker } from '@elmo/side-pane/SettingsPicker';
import { appleKeyboard } from '@elmo/ui/client-platform';
import { useDismiss } from '@elmo/ui/dismiss';
import { DELETION_PREFERENCES, DELETION_PREFERENCES_KEY, readDeletionPreferences, saveDeletionPreference } from '@elmo/ui/deletion-preferences';
import { loadShortcutState, shortcutsEnabled } from '@elmo/ui/shortcuts';
import { EffortSegments } from '@elmo/ui/orca/components/native-chat/ModelChoiceList';
import { useChatWidth } from '@elmo/orca-client/chat-settings';
import { connectedHomes, type HomeSection } from '@elmo/orca-client/homes';
import type { RailSettings } from '@elmo/side-pane/CompanionShell';
import { usePhoneState } from '@elmo/side-pane/PhonePair';
import { usePhoneWidth } from '@elmo/side-pane/phone';
import type { WorkspaceSettings } from '@elmo/side-pane/workspace-sidebar';
import { getChatWidthOptions, nativeChatContentMaxWidth, type NativeChatWidth } from '@elmo/orca-client/orca/shared/native-chat-appearance-width';
import { surfaceActions } from '@elmo/surface/actions';
import { action, fail, ok } from '@elmo/surface/command-kit';
import { useChatLifecycle, type ChatLifecycle } from '@elmo/chat-lifecycle/lifecycle-context';
import { openSetup } from '@elmo/first-run/setup-store';
import { AppThemeSettings } from './AppThemeSettings';
import { useAppLook } from './app-look';
import { applyPreferences, CHAT_DEFAULTS, DEFAULTS, normalizeAppearance, readPreferences, SAME_AS_IDE, STORAGE_KEY, type FireAppearance } from './preferences';
import { McpSettings } from './McpSettings';
import { OrcaChatHistorySetting } from './OrcaChatHistorySetting';
import { notificationsEnabled } from '../notifications/rules';
import type { Notifications } from '../notifications/useNotifications';
import './settings.css';
import './mcp-settings.css';

const updatesEnabled = import.meta.env?.VITE_FIRE_CONNECTED_UPDATES !== 'off';
const permissionTab = 'macOS permissions';
const orcaSettingsEnabled = import.meta.env?.VITE_FIRE_SETTINGS_FORM !== 'off';

const showMcp = import.meta.env.VITE_MCP_CONNECTORS !== '0';
// A connected app's page is `app:<app>:<page>`; Fire's pages inside an app's list start with `@`.
const PROJECTS = '@projects', COMMAND_LINE = '@command-line', MCP = '@mcp', BOTS = '@bots';
/** Orca's own Agents page (owned-settings.json), where Orca's chat history row sits after its groups. */
const ORCA_AGENTS = 'agents';
const appTab = (home: string, page: string) => `app:${home}:${page}`;

const orcaDefaultPage = appSettings.orca?.description.defaultPage ?? '';
const projects = projectSettings as SettingsDescription;
const pageWords = (description: SettingsDescription, groups: readonly string[]) => description.groups
  .filter(group => groups.includes(group.id))
  .flatMap(group => [group.label, ...group.fields.flatMap(field => [field.label, field.help])]).join(' ');
const tabOrders = [{ value: 'mru', label: 'Recently used' }, { value: 'strip', label: 'Tab strip order' }];
const sidebarModes = [{ value: 'default', label: 'Default' }, { value: 'tinted', label: 'Tinted' }];
const isMac = () => appleKeyboard();
type Update = (changes: Partial<FireAppearance>) => void;

function FontField({ label, description, value, placeholder, onSave, onPreview }: {
  label: string; description?: string; value: string; placeholder: string; onSave: (font: string) => void; onPreview?: (font: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const editing = useRef(false);
  // The stored value follows the text as it is typed (so closing Settings keeps it and the window shows it at once);
  // while typing, the stored, trimmed value doesn't overwrite the text.
  useEffect(() => { if (!editing.current) setDraft(value); }, [value]);
  const keep = (text: string) => {
    const font = normalizeAppearance({ chatFont: text }).chatFont;
    if (font === text.trim() && font !== value) onSave(font);
  };
  return <SettingsRow label={label} description={description}>{({ helpId }) => <input className="fm-setting-field" type="text" maxLength={100}
    aria-label={label} aria-describedby={helpId} value={draft} placeholder={placeholder} onFocus={() => { editing.current = true; }}
    onChange={e => { setDraft(e.target.value); onPreview?.(e.target.value); if (!(e.nativeEvent as InputEvent).isComposing) keep(e.target.value); }}
    onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur(); }}
    onBlur={() => { editing.current = false; const font = normalizeAppearance({ chatFont: draft }).chatFont; setDraft(font); onSave(font); onPreview?.(''); }} />}</SettingsRow>;
}

function SizeField({ label, description, value, min, max, onSave }: {
  label: string; description?: string; value: number | null; min: number; max: number; onSave: (size: number | null) => void;
}) {
  const [draft, setDraft] = useState(value?.toString() ?? '');
  useEffect(() => setDraft(value?.toString() ?? ''), [value]);
  return <SettingsRow label={label} description={description}>{({ helpId }) => <span className="fm-settings-edit" data-unit="">
    <input type="number" aria-label={label} aria-describedby={helpId} className="fm-setting-number" placeholder="Auto" value={draft} min={min} max={max}
      onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
      onBlur={() => { const next = draft ? Math.min(max, Math.max(min, Math.round(Number(draft)))) : null;
        setDraft(next?.toString() ?? ''); onSave(next); }} /><span className="fm-settings-field-unit">px</span></span>}</SettingsRow>;
}

// General navigation rows follow Orca's GeneralPane and RecentTabOrderControl.
function TabConfirmations({ value, update }: { value: NonNullable<ChatLifecycle['liveTabs']>; update: NonNullable<ChatLifecycle['setTabPreferences']> }) {
  return <>
    <SettingsSwitchRow label="Closing a pinned tab" checked={value.confirmPinned} onToggle={() => update({ ...value, confirmPinned: !value.confirmPinned })} />
    <SettingsSwitchRow label="Closing an active chat or terminal" checked={value.confirmActive} onToggle={() => update({ ...value, confirmActive: !value.confirmActive })} />
  </>;
}

function DeletionRows() {
  const [prefs, setPrefs] = useState(() => readDeletionPreferences());
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (event.key === DELETION_PREFERENCES_KEY || event.key === null) setPrefs(readDeletionPreferences());
    };
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, []);
  // A confirmation only for a delete Fire offers: artifacts have none yet (the catalogue has no artifacts.delete), so
  // that row waits until one does.
  const [artifactDelete, setArtifactDelete] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void fetch('/api/commands', { signal: controller.signal }).then(response => response.ok ? response.json() : null)
      .then((reply: { result?: { commands?: { name?: string }[] } } | null) => {
        if (reply?.result?.commands?.some(command => command.name === 'artifacts.delete')) setArtifactDelete(true);
      }).catch(() => {});
    return () => controller.abort();
  }, []);
  return <>
    {(['workspace', 'automation', ...(artifactDelete ? ['artifact'] as const : [])] as const).map(kind =>
      <SettingsSwitchRow key={kind} label={DELETION_PREFERENCES[kind]} checked={prefs[kind]} onToggle={() => {
        try { setPrefs(saveDeletionPreference(kind, !prefs[kind])); setFailed(false); }
        catch { setFailed(true); }
      }} />)}
    {failed && <p role="alert">Delete preferences couldn’t be saved.</p>}
  </>;
}

function InterfaceRows({ prefs, update }: { prefs: FireAppearance; update: Update }) {
  return <>
    <AppThemeSettings />
    <FontField label="App font" description="The font of Fire’s own text. Empty follows the theme." value={prefs.ideFont}
      placeholder="Theme default" onSave={ideFont => update({ ideFont })} />
    <SettingsSwitchRow label="Reduce visual effects" description="No blur, window material or settle motion."
      checked={prefs.reduceEffects} onToggle={() => update({ reduceEffects: !prefs.reduceEffects })} />
    <SettingsRow label="Sidebar appearance" description="Tinted gives the sidebar a colour of its own.">{({ labelId }) =>
      <EffortSegments labelledBy={labelId} efforts={sidebarModes} current={prefs.tinted ? 'tinted' : 'default'}
        onChoose={mode => update({ tinted: mode === 'tinted' })} />}</SettingsRow>
    {prefs.tinted && <>
      <SettingsRow label="Sidebar tint" description="The colour, as a hex code.">
        <input className="fm-setting-field" aria-label="Sidebar tint" key={prefs.tint} defaultValue={prefs.tint} maxLength={7}
          onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}
          onBlur={event => { const tint = event.currentTarget.value.trim(); if (/^#[a-f0-9]{6}$/i.test(tint)) update({ tint }); else event.currentTarget.value = prefs.tint; }} />
      </SettingsRow>
      <SettingsRow label="Tint strength"><span className="fm-settings-slider"><RangeSlider label="Tint strength" min={0} max={35} value={prefs.strength}
        valueText={prefs.strength + '%'} change={strength => update({ strength })} /><output>{prefs.strength}%</output></span></SettingsRow>
    </>}
    <SettingsSwitchRow label="Show status bar" description="The bar along the bottom of the window."
      checked={prefs.statusBar} onToggle={() => update({ statusBar: !prefs.statusBar })} />
  </>;
}

// Which panel draws Orca's workspaces.
const sidebarOrganizers = [{ value: 'orca', label: 'Orca’s organization' }, { value: 'fire', label: 'Fire’s earlier one' }];

const pinsLabel = 'Show pinned workspaces in their original lists';
function WorkspaceRows({ settings }: { settings: NonNullable<RailSettings['workspacePreferences']> }) {
  const { organizer, setOrganizer } = settings;
  return <>
    {organizer && setOrganizer && <SettingsRow label="Sidebar" description="How the panel orders and folds Orca’s workspaces.">{({ labelId }) =>
      <EffortSegments labelledBy={labelId} efforts={sidebarOrganizers} current={organizer}
        onChoose={value => setOrganizer(value === 'fire' ? 'fire' : 'orca')} />}</SettingsRow>}
    <SettingsSwitchRow label={pinsLabel} description="A pinned workspace also stays in its project’s list."
      checked={settings.duplicatePins} onToggle={() => settings.setDuplicatePins(!settings.duplicatePins)} />
  </>;
}

function ProjectName({ name, save }: { name: string; save: (value: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState(name);
  useEffect(() => { setDraft(name); }, [name]);
  return <SettingsRow label="Display name"><input type="text" className="fm-setting-field" aria-label="Display name" maxLength={200} value={draft}
    onChange={(event) => setDraft(event.target.value)}
    onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.currentTarget.blur(); }}
    onBlur={() => {
      const next = draft.trim();
      if (next && next !== name) void save(next).then((saved) => { if (!saved) setDraft(name); });
      else setDraft(name);
    }} /></SettingsRow>;
}

const orcaHome = { id: 'orca' };

function ProjectSettings({ settings, leave, onPendingChange }: {
  settings?: WorkspaceSettings;
  leave: (go: () => void, trigger?: HTMLElement) => void; onPendingChange: (dirty: boolean, busy: boolean) => void;
}) {
  const [choice, choose] = useState('');
  const [registered, setRegistered] = useState<{ id: string; repo: string; name: string }[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    void fetch('/api/world?home=orca&kind=repo', { signal: controller.signal }).then(async response => {
      if (!response.ok) return;
      const snapshot = await response.json() as { entities: { ref: { id: string }; entity: { name?: string } }[] };
      if (!controller.signal.aborted) setRegistered(snapshot.entities.flatMap(({ ref, entity }) => entity.name
        ? [{ id: ref.id, repo: ref.id, name: entity.name }] : []));
    }).catch(() => {});
    return () => controller.abort();
  }, []);
  const projects = [...(settings?.projects ?? []), ...registered.filter(row => !settings?.projects.some(item => item.repo === row.repo))];
  const project = projects.find(item => item.repo === (choice || settings?.selectedRepo)) ?? projects.find(item => item.repo);
  if (!project?.repo) return <p className="fm-world-note" role="status">No projects.</p>;
  return <>
    <SettingsPage title="Project" card>
      <SettingsRow label="Project" description="The project whose settings show below."><SettingsPicker label="Project" display={project.name} options={projects.flatMap(item => item.repo ? [{
        label: item.name, checked: item.repo === project.repo, action: () => leave(() => choose(item.repo!)),
      }] : [])} /></SettingsRow>
      {settings && <ProjectName name={project.name} save={name => settings.renameProject(project.repo!, name)} />}
    </SettingsPage>
    <SettingsFormView key={project.repo} home={orcaHome} description={projectSettings as SettingsDescription} repo={project.repo}
      pageNavigation={null} hidePageNavigation scopeTitle={project.name} onPendingChange={onPendingChange}
      openProject={repo => leave(() => choose(repo))} />
  </>;
}

function ChatRows({ prefs, update, items }: { prefs: FireAppearance; update: Update; items?: readonly ItemView[] }) {
  const [width, setWidth] = useChatWidth();
  const [preview, setPreview] = useState('');
  const { excerpt, code, diff } = useMemo(() => {
    const latestUser = items?.findLastIndex(item => item.kind === 'message' && item.role === 'user') ?? -1;
    const turn = items?.slice(Math.max(0, latestUser)) ?? [];
    const reply = turn.findLast(item => item.kind === 'message' && item.role === 'assistant')?.text;
    return {
      excerpt: turn.find(item => item.kind === 'message' && item.text)?.text,
      code: reply?.match(/```[^\n]*\n([\s\S]*?)```/)?.[1]?.trim(),
      diff: orcaTurnDiff(turn),
    };
  }, [items]);
  const previewFont = normalizeAppearance({ chatFont: preview }).chatFont || prefs.chatFont || prefs.ideFont;
  return <>
    <SettingsSwitchRow label="Use terminal colours in chat" description="Chat takes the terminal theme’s text and background." humanOnly
      checked={prefs.chatMatchTerminal} onToggle={() => update({ chatMatchTerminal: !prefs.chatMatchTerminal })} />
    <SettingsRow label="Contrast" description="Chat text against its background. 100 is the theme’s own.">
      <span className="fm-settings-slider"><RangeSlider label="Contrast" min={50} max={150} value={prefs.contrast} change={contrast => update({ contrast })} /><output>{prefs.contrast}</output></span>
    </SettingsRow>
    <FontField label="Font family" description="The font of chat text." value={prefs.chatFont} onSave={chatFont => update({ chatFont })} onPreview={setPreview}
      placeholder={prefs.ideFont ? SAME_AS_IDE : 'Theme default'} />
    <SizeField label="Text size" description="Chat text. Empty follows the theme." min={12} max={20} value={prefs.textSize} onSave={textSize => update({ textSize })} />
    <SizeField label="Code text size" description="Code in chat. Empty follows the theme." min={10} max={18} value={prefs.codeSize} onSave={codeSize => update({ codeSize })} />
    <SettingsSwitchRow label="Show changed files below replies" description="The files a reply changed, listed under it."
      checked={prefs.turnDiffs} onToggle={() => update({ turnDiffs: !prefs.turnDiffs })} />
    <SettingsRow label="Width" description="How wide the transcript runs.">{({ labelId }) =>
      <EffortSegments labelledBy={labelId} efforts={getChatWidthOptions()} current={width} onChoose={w => setWidth(w as NativeChatWidth)} />}</SettingsRow>
    {excerpt && <aside className="fm-font-preview" aria-label="Current conversation preview"
      style={{ maxWidth: nativeChatContentMaxWidth(width), fontFamily: previewFont && previewFont !== SAME_AS_IDE ? `"${previewFont}", var(--font-sans)` : undefined }}>
      <span>{excerpt.slice(0, 280)}</span>{code && <code>{code.split('\n').slice(0, 3).join('\n')}</code>}
      {diff && prefs.turnDiffs && <OrcaTurnDiffCard diff={diff} />}
    </aside>}
    <SettingsRow label="Reset chat appearance" description="Every chat setting above back to its default.">
      <button type="button" className="fm-overlay-control" aria-label="Reset chat appearance" onClick={() => {
        update(CHAT_DEFAULTS); setWidth('comfortable'); setPreview('');
      }}>Reset</button></SettingsRow>
  </>;
}

function RailSwitch({ home, section, refresh }: { home: string; section: HomeSection; refresh: RailSettings['refresh'] }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const visible = section.railVisible === true;
  const label = ['artifacts', 'automations', 'skills'].includes(section.id) ? `${section.label} button` : section.label;
  async function toggle() {
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      const response = await fetch('/api/commands', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operation: 'invoke', action: 'settings.rail.setVisibility',
          arguments: { home, section: section.id, visible: !visible },
        }),
      });
      if (!response.ok || (await response.json()).ok !== true) throw new Error();
      await refresh();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return <>
    <SettingsSwitchRow label={label} checked={visible} busy={busy} humanOnly onToggle={() => void toggle()} />
    {error && <p className="fm-setting-rail-help" role="alert">Fire couldn’t update {section.label}.</p>}
  </>;
}

// A view the rail can show or hide. The workspace tree is the side panel itself, which Orca never hides either: no switch.
const railChoice = (section: HomeSection) => section.railVisible !== undefined && section.view !== WORKSPACE_TREE_VIEW;

// One section per app: which of its views have a button in the rail.
function RailSections({ homes, refresh }: RailSettings) {
  return <>{homes.map(home => <SettingsPage key={home.id} title={homes.length > 1 ? `${home.name} in the rail` : 'Rail'} card
    description={<p>Which of {home.name}’s views have a button in the rail.</p>}>
    {home.sections?.map(section =>
      <RailSwitch key={section.id} home={home.id} section={section} refresh={refresh} />)}
  </SettingsPage>)}</>;
}

function SettingsWindow({ chatItems, prefs, update, close, workspaceSettings, rail, initialSection, notifications }: {
  chatItems?: readonly ItemView[]; prefs: FireAppearance; update: Update; close: () => void; workspaceSettings?: WorkspaceSettings; rail: RailSettings;
  initialSection?: string; notifications?: Notifications;
}) {
  const [mounted, setMounted] = useState<HTMLDivElement | null>(null);
  const pending = useRef({ dirty: false, busy: false });
  const [leaving, setLeaving] = useState<{ trigger: HTMLElement; go: () => void }>();
  const [searchAttempt, revealAgain] = useState(0);
  const [initialQuery, setInitialQuery] = useState<string | undefined>(() => initialSection === 'Terminal' ? 'Terminal' : undefined);
  const edits = useRef(new Map<string, { dirty: boolean; busy: boolean }>());
  const reporters = useRef(new Map<string, (dirty: boolean, busy: boolean) => void>());
  const reporter = (id: string) => {
    if (!reporters.current.has(id)) reporters.current.set(id, (dirty, busy) => {
      edits.current.set(id, { dirty, busy });
      pending.current = { dirty: [...edits.current.values()].some(edit => edit.dirty), busy: [...edits.current.values()].some(edit => edit.busy) };
    });
    return reporters.current.get(id)!;
  };
  const leave = (go: () => void, trigger?: HTMLElement) => {
    if (pending.current.busy) return;
    if (!pending.current.dirty) { go(); return; }
    const active = trigger ?? document.activeElement;
    setLeaving({ go, trigger: active instanceof HTMLElement ? active : mounted ?? document.body });
  };
  const closeSettings = () => { if (!leaving) leave(close); };
  useDismiss(!desktopWindows(), closeSettings, [], { outside: false });
  const lifecycle = useChatLifecycle();
  const [phone] = usePhoneState();
  const oneColumn = usePhoneWidth();
  const editor = useEditorSettings();
  const tabPrefs = lifecycle?.liveTabs;
  const setTabPreferences = lifecycle?.setTabPreferences;
  const [selectedSection, setSection] = useState(() => initialSection === 'Orca' ? appTab('orca', orcaDefaultPage)
    : initialSection === 'Orca Agents' ? appTab('orca', ORCA_AGENTS)
    : initialSection === 'Projects' ? appTab('orca', PROJECTS) : settingsCategory(initialSection));
  const showOrca = orcaSettingsEnabled && (selectedSection.startsWith(appTab('orca', '')) || workspaceSettings
    || rail.homes.some(home => home.id === 'orca' && home.state === 'connected'));
  const railHomes = rail.homes.flatMap(home => {
    const sections = home.sections?.filter(railChoice);
    return sections?.length ? [{ ...home, sections }] : [];
  });
  // The shell that can read the system's permission states says so; no other window shows the page.
  const permissions = window.fireShell?.capabilities.includes('permissions.status') === true;
  const sidebar = rail.workspacePreferences ?? workspaceSettings;
  const { floatingEnabled } = useWindowPreferences();
  // Each connected app keeps its own pages, in its own order and names; Fire adds the app's command-line tools and
  // MCP registration as pages of that app.
  const ownSettings = useAppSettings(rail.homes);
  const appGroups = rail.homes.flatMap(home => {
    const owner = home.name + ' Settings';
    const connected = home.state === 'connected';
    const own = (home.id === 'orca' ? showOrca : orcaSettingsEnabled && connected) ? ownSettings[home.id] : undefined;
    const registration = connected && showMcp && !!home.settings?.mcpRegistration;
    // The app's own MCP page (Gemini's "MCP", Codex's "MCP servers") keeps its name and place and holds Fire's
    // registration first; Fire adds its own page only when the app has none, so no list has two of one name.
    const mcpPage = registration ? own?.pages.find(page => nearSameName(page.label, 'MCP servers'))?.id : undefined;
    const mcpWords = 'MCP servers connectors registration tools';
    const tabs: SettingsTab[] = [
      ...(own?.pages.map(page => ({ value: appTab(home.id, page.id), label: page.label, owner,
        keywords: pageWords(own.description, page.groups) + (page.id === mcpPage ? ' ' + mcpWords : ''),
        settings: own.description.groups.filter(group => page.groups.includes(group.id)).flatMap(group => group.fields.map(field => field.label)) })) ?? []),
      // Orca's Settings › Bots (BotsSettingsPane), read from and written to Orca as its own page is; directly above Projects, as
      // Orca's own list has it (settings-navigation-foundations.ts).
      ...(own && home.id === 'orca' && connected ? [{ value: appTab(home.id, BOTS), label: 'Bots', owner,
        keywords: 'bots enable automatic cleanup bot workspaces slack linear github google composio key accounts' }] : []),
      ...(own && home.id === 'orca' ? [{ value: appTab(home.id, PROJECTS), label: 'Projects', owner, keywords: pageWords(projects, projects.groups.map(group => group.id)) }] : []),
      ...(connected && home.settings?.commandLine ? [{ value: appTab(home.id, COMMAND_LINE), label: 'Command-line tools', owner,
        keywords: 'command-line tools cli shell command agent skills' }] : []),
      ...(registration && !mcpPage ? [{ value: appTab(home.id, MCP), label: 'MCP servers', owner, keywords: mcpWords }] : []),
    ];
    const landing = own?.description.defaultPage && appTab(home.id, own.description.defaultPage);
    return tabs.length ? [{ home, owner, own, tabs, mcpPage, landing: tabs.find(tab => tab.value === landing) ?? tabs[0] }] : [];
  });
  // These are Fire preferences even when the corresponding app has no native page or isn't connected.
  const connected = connectedHomes(rail.homes).filter(home => !home.settingsOnly);
  const appPreferences = [
    { id: 'orca', body: <details key="orca" className="fm-reading-advanced">
      <DisclosureSummary><SettingsFoldLabel label="Orca" description="Workspaces, floating terminal and artifact links." /></DisclosureSummary>
      <WorkspaceDefaultSettings area="nesting" />
      <WorkspaceDefaultSettings />
      {sidebar && <WorkspaceRows settings={sidebar} />}
      <FloatingWorkspaceSettings />
      <WorkspaceDefaultSettings area="artifacts" />
    </details> },
    { id: 'claude-code', body: <details key="claude-code" className="fm-reading-advanced" data-surface-human-only="">
      <DisclosureSummary><SettingsFoldLabel label="Claude Code" description="Terminal theme sync." /></DisclosureSummary>
      <ClaudeCodeThemeSyncRow />
    </details> },
  ];
  const current = appPreferences.filter(item => connected.some(home => home.id === item.id));
  const others = appPreferences.filter(item => !current.includes(item));
  // Away from Agents & tools use the connected homes. On the page, respect its loaded inventory and app filter.
  const [codexToolsVisible, setCodexToolsVisible] = useState<boolean>();
  const codexTools = showMcp && codexToolsVisible !== false
    && connected.some(home => home.id === 'codex' && home.settings?.mcpRegistration !== false);
  const orcaRows = [
    { label: 'Nest workspaces', keywords: 'nesting workspace creation' },
    { label: 'Worktrees from other tools', keywords: 'sources custom remove' },
    { label: 'Claude Code worktrees', target: 'Claude Code' },
    { label: 'GSD' }, { label: 'Other locations' }, { label: 'Worktree root', keywords: 'add custom locations folder' },
    ...(sidebar?.organizer && sidebar.setOrganizer ? [{ label: 'Sidebar', keywords: 'organizer organization' }] : []),
    ...(sidebar ? [{ label: pinsLabel, keywords: 'pins' }] : []),
    { label: 'Floating workspace', keywords: floatingEnabled ? '' : 'terminal directory button location' },
    ...(floatingEnabled ? [{ label: 'Terminal directory', keywords: 'choose clear floating workspace folder' }, { label: 'Floating workspace button', keywords: 'location' }] : []),
    { label: 'Allow publishing public artifact links', keywords: 'artifacts share' },
  ];
  const fireRows: Partial<Record<SettingsCategory, SettingsTab['rows']>> = {
    daily: [
      ...(tabPrefs && setTabPreferences ? [{ label: 'Closing a pinned tab' }] : []),
      { label: 'Manage sessions', group: 'Orca', keywords: 'terminal recovery daemon restart kill refresh' },
      { label: 'Maximum running terminals', group: 'Orca', keywords: 'terminal limit' },
      ...(shortcutsEnabled ? [{ label: 'Legacy shortcuts', group: 'Orca', keywords: 'import shortcuts' }] : []),
    ],
    agents: [
      ...(codexTools ? [{ label: 'Codex tools' }] : []),
      ...(others.length ? [{ label: 'Other apps' }] : []),
      { label: 'Match Claude Code to terminal theme', keywords: 'sync colors colours' },
      { label: 'Orca' },
      ...orcaRows.map(row => ({ ...row, group: 'Orca' })),
    ],
  };
  const conditionalWords: Partial<Record<SettingsCategory, string>> = {
    daily: notificationsEnabled && notifications ? 'notifications agent task complete input bell machines hidden workspaces sound volume suppress delivery recent' : '',
    appearance: railHomes.flatMap(home => [home.name, 'rail side panel button visibility', ...home.sections.map(section => section.label)]).join(' '),
    agents: 'app preferences ' + (showMcp ? 'servers mcp projects connectors' : ''),
    privacy: permissions ? 'macOS permissions microphone camera screen recording accessibility full disk automation local network usb bluetooth' : '',
  };
  const fireTabs: SettingsTab[] = settingsCategories.filter(category => category.id !== 'connections' || phone)
    .map(category => ({ value: category.id, label: category.label, keywords: conditionalWords[category.id], rows: fireRows[category.id] }));
  const tabs = [...fireTabs, ...appGroups.flatMap(group => group.tabs)];
  const active = tabs.find(tab => tab.value === selectedSection) ?? fireTabs[0];
  const section = active.value;
  const owner = active.owner ?? 'Fire Settings';
  const appGroup = appGroups.find(group => group.tabs.some(tab => tab.value === section));
  const category = (appGroup ? '' : section) as SettingsCategory;
  const appPage = appGroup ? section.slice(appTab(appGroup.home.id, '').length) : '';
  const pageLine = appGroup ? undefined : settingsCategories.find(item => item.id === category)?.description;
  const choose = (next: string, trigger?: HTMLElement, query?: string) => {
    if (next === section && query === initialQuery) {
      if (query && active.rows) revealAgain(count => count + 1);
      return;
    }
    leave(() => { setInitialQuery(query); setSection(next); }, trigger);
  };

  useLayoutEffect(() => {
    const app = document.getElementById('root');
    const wasInert = app?.inert ?? false;
    if (app) app.inert = true;
    if (!desktopWindows()) mounted?.focus({ preventScroll: true });
    return () => { if (app) app.inert = wasInert; };
  }, [mounted]);

  // Search lands on the row even when its value arrives after navigation.
  useEffect(() => {
    const body = mounted?.querySelector('.fm-settings-page-scroll');
    if (!initialQuery || !body) return;
    const words = initialQuery.toLowerCase().split(/\s+/);
    const reveal = () => {
      // Match the exact name inside a fold, even when the summary mentions a child that is still loading.
      // A custom result name disambiguates a row from an app summary (Claude Code).
      const named = active.rows?.find(row => row.label === initialQuery);
      const selector = named?.target ? '.fr-row .fr-row-name' : '.fr-row-name';
      const target = named
        ? Array.from(body.querySelectorAll<HTMLElement>(selector)).find(row => row.textContent === (named.target ?? named.label))
        : Array.from(body.querySelectorAll<HTMLElement>('h2, h3')).find(row => row.textContent?.trim().toLowerCase() === initialQuery.toLowerCase())
          ?? Array.from(body.querySelectorAll<HTMLElement>('label, summary, .fr-row > span:first-child, .fm-settings-name > :first-child, [aria-label], h2, h3')).find(row => {
            const label = (row.getAttribute('aria-label') || row.textContent || '').trim().toLowerCase();
            return label.length < 160 && words.every(word => label.includes(word));
          });
      if (!target) return false;
      for (let node = target.parentElement; node && node !== body; node = node.parentElement) {
        if (node instanceof HTMLDetailsElement) node.open = true;
      }
      target.scrollIntoView({ block: 'center' });
      return true;
    };
    if (reveal()) return;
    const observer = new MutationObserver(() => { if (reveal()) observer.disconnect(); });
    observer.observe(body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [mounted, section, initialQuery, searchAttempt]);

  const scopes = [{ owner: 'Fire Settings', tabs: fireTabs, landing: fireTabs[0] }, ...appGroups];
  const navigation = <>
    <nav className="fm-settings-page-links fm-settings-owner" aria-label="Settings owners">
      <SettingsPicker label="Settings for" display={owner} options={[...scopes.map(scope => ({
        label: scope.owner, checked: scope.owner === owner, action: () => { if (scope.owner !== owner) choose(scope.landing.value); },
      })),
      // An app the preview knows but can't read (not installed): its line says why, and has no pages.
      ...rail.homes.filter(home => home.settingsOnly && home.state !== 'connected')
        .map(home => ({ label: `${home.name} Settings · ${home.reason ?? 'Not available'}`, checked: false, action: () => {} }))]} />
      {/* One column (a phone held upright): the page list is a picker beside the owner's, so the page has the width. */}
      {oneColumn && <SettingsPicker label="Page" display={active.label} options={(appGroup?.tabs ?? fireTabs).map(tab => ({
        label: tab.label, checked: section === tab.value, action: () => choose(tab.value) }))} />}
    </nav>
    <SettingsSearch tabs={tabs} pick={choose} />
    {!oneColumn && <nav className="fm-settings-page-links" aria-label={appGroup?.owner ?? 'Fire sections'}>
      {(appGroup?.tabs ?? fireTabs).map(tab => <button type="button" key={tab.value} className="fm-overlay-item"
        aria-current={section === tab.value ? 'page' : undefined}
        onClick={event => choose(tab.value, event.currentTarget)}>{tab.label}</button>)}
    </nav>}
  </>;
  return createPortal(<FirstRunOverlay windowKind="settings" onOutside={closeSettings}>
    <FirstRunPanel title="Settings" icon={<SlidersHorizontal aria-hidden />} aside={<span className="fm-section-label">{owner}</span>} onClose={closeSettings}>
    <div className="fm-connected-settings fm-settings-root" ref={setMounted} role="region" aria-label={owner} tabIndex={-1}
      data-mcp={(category === 'agents' && showMcp) || appPage === MCP || (!!appGroup?.mcpPage && appPage === appGroup.mcpPage) || undefined}>
      <div className="fm-settings-content">
        <SettingsPage key={section} title={active.label} navigation={navigation} description={pageLine && <p>{pageLine}</p>}>
          <SettingsSections>
            {appGroup ? <>
              {appPage === PROJECTS ? <ProjectSettings settings={workspaceSettings} leave={leave} onPendingChange={reporter('project')} />
                : appPage === BOTS ? <BotsSettingsPane openOrca={() => void openInOrca('settings').catch(() => undefined)} />
                : appPage === COMMAND_LINE ? <CommandLineTools app={appGroup.home.id} setup={() => { close(); openSetup(); }} />
                : appPage === MCP ? <McpSettings registrationApp={appGroup.home.id} />
                : appGroup.own && <SettingsFormView home={{ id: appGroup.home.id, state: appGroup.home.state }} description={appGroup.own.description}
                  page={appPage} pageNavigation={null} hidePageNavigation onPendingChange={reporter(appGroup.home.id)}
                  firstCard={appPage === appGroup.mcpPage ? <McpSettings registrationApp={appGroup.home.id} /> : undefined}
                  afterCards={appGroup.home.id === 'orca' && appPage === ORCA_AGENTS ? <OrcaChatHistorySetting /> : undefined} />}
            </> : <>
              {category === 'daily' && <>
                <MessageBoxSetting />
                <SettingsPage title="Tabs" card>
                  {tabPrefs && setTabPreferences && <SettingsRow label="Tab switching order" description="Where Switch Recent Tab goes next.">
                    {({ helpId }) => <SettingsPicker label="Tab switching order" describedBy={helpId}
                      display={tabOrders.find(option => option.value === tabPrefs.order)?.label ?? tabOrders[0].label}
                      options={tabOrders.map(option => ({ label: option.label, checked: tabPrefs.order === option.value,
                        action: () => setTabPreferences({ ...tabPrefs, order: option.value === 'strip' ? 'strip' : 'mru' }) }))} />}</SettingsRow>}
                  <SettingsSwitchRow label="Reuse a tab when opening files" description="Files open in one preview tab. Double-click the tab to keep it."
                    checked={editor.reusePreview} onToggle={() => saveEditorSettings({ reusePreview: !editor.reusePreview })} />
                </SettingsPage>
                <SettingsPage title="Workspaces" card><OpenInSettings /></SettingsPage>
                <SettingsPage title="Confirmations" card description={<p>Fire asks before each of these.</p>}>
                  {tabPrefs && setTabPreferences && <TabConfirmations value={tabPrefs} update={setTabPreferences} />}
                  <DeletionRows />
                </SettingsPage>
                {!shortcutsEnabled && <SettingsPage title="Keyboard shortcuts" card>
                  <SettingsSwitchRow label={'Open Settings with ' + (isMac() ? '⌘,' : 'Ctrl+,')} checked={prefs.settingsKey} onToggle={() => update({ settingsKey: !prefs.settingsKey })} />
                </SettingsPage>}
                <ReadingSettings section="Input" navigation={null} query={initialQuery} area="daily" />
                <ReadingSettings section="Editor" navigation={null} query={initialQuery} area="daily" />
                <TerminalSettings workspace={workspaceSettings?.workspace} area="daily" closeSettings={close} />
                <WindowSettings area="daily" />
                {notificationsEnabled && notifications && <NotificationSettings notifications={notifications} homes={rail.homes} navigation={null} />}
                {shortcutsEnabled && <AfterFirstPaint><KeyboardShortcuts navigation={null} onPendingChange={reporter('shortcuts')} /></AfterFirstPaint>}
              </>}
              {category === 'appearance' && <>
                <SettingsPage title="Interface" card>
                  <InterfaceRows prefs={prefs} update={update} />
                  <details className="fm-reading-advanced"><DisclosureSummary><SettingsFoldLabel label="File explorer"
                    description="File icons and Git-ignored files." /></DisclosureSummary>
                    <SettingsRow label="File icons" description="Icons beside files in the file explorer.">{({ helpId }) =>
                      <SettingsPicker label="File icons" describedBy={helpId} display={prefs.iconTheme === 'file-types' ? 'File type icons' : 'App icons'}
                        options={([{ value: 'built-in', label: 'App icons' }, { value: 'file-types', label: 'File type icons' }] as const)
                          .map(option => ({ label: option.label, checked: prefs.iconTheme === option.value, action: () => update({ iconTheme: option.value }) }))} />}
                    </SettingsRow>
                    <GitIgnoredFilesSetting query={initialQuery} />
                  </details>
                </SettingsPage>
                <SettingsPage title="Chat" card><ChatRows prefs={prefs} items={chatItems} update={update} /></SettingsPage>
                <ReadingSettings section="Editor" navigation={null} area="appearance" />
                <TerminalSettings workspace={workspaceSettings?.workspace} area="appearance" />
                <WindowSettings area="appearance" />
                {phone && <PhoneSettings state={phone} area="appearance" />}
                {railHomes.length > 0 && <RailSections homes={railHomes} refresh={rail.refresh} />}
              </>}
              {category === 'agents' && <>
                {showMcp && <McpSettings onCodexToolsVisibility={setCodexToolsVisible} />}
                <SettingsPage title="App preferences in Fire" card>
                  {current.map(item => item.body)}
                  {others.length > 0 && <details className="fm-reading-advanced">
                    <DisclosureSummary><SettingsFoldLabel label="Other apps" /></DisclosureSummary>
                    {others.map(item => item.body)}
                  </details>}
                </SettingsPage>
              </>}
              {category === 'connections' && phone && <PhoneSettings state={phone} area="connections" />}
              {category === 'privacy' && <>
                {permissions && <DeveloperPermissions navigation={null} title={permissionTab} />}
                <SessionSearch navigation={null} close={closeSettings} homes={rail.homes} />
              </>}
              {category === 'support' && <>
                {updatesEnabled && <ConnectedUpdates navigation={null} />}
                <SettingsPage title="Help" card><SupportSettings leave={closeSettings} />
                  <SettingsRow label="Changelog" description="What changed in each release.">
                    <a className="fm-overlay-control" href="https://github.com/elcocoel/fire-releases/releases" target="_blank" rel="noopener noreferrer">Open<ArrowSquareOut aria-hidden="true" /></a>
                  </SettingsRow>
                </SettingsPage>
                <StatsUsage navigation={null} labels={Object.fromEntries(rail.homes.map(home => [home.id, home.name]))} />
                <WindowSettings area="support" />
              </>}
            </>}
          </SettingsSections>
        </SettingsPage>
      </div>
      {leaving && <ActionConfirm
        pending={{ action: { label: 'Discard Changes' }, trigger: leaving.trigger, question: 'Discard unsaved settings?', cancelLabel: 'Cancel' }}
        onClose={() => setLeaving(undefined)} onConfirm={event => {
          if (!event.nativeEvent.isTrusted) return;
          setLeaving(undefined);
          leaving.go();
        }} />}
    </div>
    </FirstRunPanel>
  </FirstRunOverlay>, document.body);
}

/**
 * Mounts its children one frame after Settings first paints. The keyboard shortcuts list at the foot of Daily use is
 * about 2,300 of the page's 2,900 nodes and sits below the fold; drawn with the rest, it made opening Settings take
 * about 90 ms in WebKit. The page shows at once and the list arrives in the next frame; search lands on its rows as
 * on any row that arrives after navigation (the reveal effect above waits for them).
 */
function AfterFirstPaint({ children }: { children: ReactNode }) {
  const [painted, setPainted] = useState(false);
  useEffect(() => {
    let timer = 0;
    const frame = requestAnimationFrame(() => { timer = window.setTimeout(() => setPainted(true), 0); });
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); };
  }, []);
  return painted ? <>{children}</> : null;
}

export function FireSettings({ chatItems, open, setOpen, onOpen, workspaceSettings, rail, initialSection, onClose, notifications }: {
  chatItems?: readonly ItemView[]; open: boolean; setOpen: (value: boolean) => void; workspaceSettings?: WorkspaceSettings; rail: RailSettings;
  /** Opens Settings at their first page (app.settings: the key, the rail's button, an agent). */
  onOpen?: () => void;
  initialSection?: string; onClose?: () => void; notifications?: Notifications;
}) {
  const [prefs, setPrefs] = useState(() => readPreferences());
  useAppLook(prefs);
  const [reload, setReload] = useState<HTMLElement>();
  const update: Update = changes => {
    const next = normalizeAppearance({ ...readPreferences(prefs), ...changes });
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* Still applies in this window. */ }
    setPrefs(next);
  };
  useLayoutEffect(() => {
    applyPreferences(document.documentElement, prefs);
    return () => applyPreferences(document.documentElement, DEFAULTS);
  }, [prefs]);
  useEffect(() => {
    const sync = (e: StorageEvent) => { if (e.key === STORAGE_KEY || e.key === null) setPrefs(readPreferences()); };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  // Settings' key and the rail's button run this (the window as data); the key only while it is on (shortcuts, or the
  // opt-in Settings key).
  const settingsKey = useRef(prefs.settingsKey);
  settingsKey.current = prefs.settingsKey;
  useEffect(() => surfaceActions.register(action('app.settings', "Open Fire's Settings.", {}, [], (_args, context) => {
    if (context.key && !shortcutsEnabled && !settingsKey.current) return fail('unavailable', 'The Settings key is off.');
    (onOpen ?? (() => setOpen(true)))(); return ok({ said: 'Settings are open.' });
  })), [setOpen, onOpen]);
  useEffect(() => {
    if (!shortcutsEnabled) return;
    const load = () => { void loadShortcutState().catch(() => {}); };
    load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, []);
  // Force Reload's key runs this (the window as data). The user's own: it asks, and only the user answers.
  useEffect(() => surfaceActions.register(action('app.forceReload', 'Ask the user to reload Fire (Force Reload). The user’s own.', {}, [], (_args, context) => {
    if (context.key && !shortcutsEnabled) return fail('unavailable', 'Keyboard shortcuts are off.');
    if (context.key && !context.key.event.isTrusted) return fail('unavailable', 'Only the user’s own key reloads Fire.');
    const trigger = document.activeElement;
    setReload(trigger instanceof HTMLElement ? trigger : document.body);
    return ok({ said: 'Fire asks whether to reload.' });
  }, { userOnly: 'Only the user can reload Fire.' })), []);
  return <>{open && <SettingsWindow chatItems={chatItems} prefs={prefs} update={update} close={() => { setOpen(false); onClose?.(); }}
    workspaceSettings={workspaceSettings} rail={rail} initialSection={initialSection} notifications={notifications} />}
    {reload && <ActionConfirm portal={reload.closest('dialog[open]') as HTMLElement | null ?? undefined} destructive={false}
      pending={{ action: { label: 'Force Reload' }, trigger: reload, question: 'Reload Fire?', cancelLabel: 'Cancel' }}
      onClose={() => setReload(undefined)} onConfirm={event => {
        if (!event.nativeEvent.isTrusted) return;
        setReload(undefined);
        window.location.reload();
      }} />}
  </>;
}
