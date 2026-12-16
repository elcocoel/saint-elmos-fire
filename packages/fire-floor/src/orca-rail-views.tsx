/// <reference types="vite/client" />
'use client';

import { lazy, Suspense } from 'react';
import type { HomeSectionViewProps, HomeSectionViews } from '@elmo/side-pane/HomeSections';
import { WorldSectionView, type WorldSectionSpec } from '@elmo/side-pane/WorldSectionView';
import { ListWithDetailsView, type ListActionDialogProps } from '@elmo/side-pane/ListWithDetailsView';
import type { StatusDescription } from '@elmo/side-pane/checks-and-status';
import type { ChangesDescription } from '@elmo/side-pane/changes-and-diff';
import type { ListWithDetailsDescription } from '@elmo/side-pane/list-with-details';
import explorerDescription from '../../../packages/saint-elmo-contract/world/homes/orca/explorer.json';
import { WorkspaceExplorer, type DirectoryTreeDescription } from './WorkspaceExplorer';
import type { WorldTreeDescription } from '@elmo/side-pane/WorldTreeView';
import type { SettingsDescription } from '@elmo/side-pane/settings-form';
import type { ThreadDescription } from '@elmo/side-pane/thread';
import type { GalleryDescription } from '@elmo/side-pane/gallery';
import type { BoardDescription } from '@elmo/side-pane/board';
type SectionDescription = GalleryDescription | ThreadDescription | BoardDescription | SettingsDescription | ListWithDetailsDescription | ChangesDescription | StatusDescription | WorldTreeDescription | DirectoryTreeDescription;

// world_check validates the shipped JSON before it can register as a view.
const descriptions = Object.values(import.meta.env ? import.meta.glob<SectionDescription>(
  ['../../../packages/saint-elmo-contract/world/homes/*/*.json',
    '!../../../packages/saint-elmo-contract/world/homes/orca/{owned-settings,project-settings}.json'],
  { eager: true, import: 'default' },
) : { explorer: explorerDescription as DirectoryTreeDescription });
const ChangesAndDiffView = lazy(() => import('@elmo/side-pane/ChangesAndDiffView').then(m => ({ default: m.ChangesAndDiffView })));

const ChecksAndStatusView = lazy(() => import('@elmo/side-pane/ChecksAndStatusView').then(m => ({ default: m.ChecksAndStatusView })));

const ThreadView = lazy(() => import('@elmo/side-pane/ThreadView').then(m => ({ default: m.ThreadView })));

import { asCategories, fieldsFromApp, useAppSettingsDescription } from '@elmo/side-pane/app-settings-form';

const SettingsFormView = lazy(() => import('@elmo/side-pane/SettingsFormView').then(m => ({ default: m.SettingsFormView })));

/** A connected app's settings in the rail: its shipped form, or its own list read from the installed app. */
function AppSettingsFormView({ description, ...props }: HomeSectionViewProps & { description: SettingsDescription }) {
  const { description: spec } = useAppSettingsDescription(props.home.id, description, props.home.state === 'connected');
  return spec ? <Suspense fallback={null}><SettingsFormView {...props} description={fieldsFromApp(description) ? asCategories(spec) : spec} /></Suspense> : null;
}

const BoardView = lazy(() => import('@elmo/side-pane/BoardView').then(m => ({ default: m.BoardView })));

const WorldTreeView = lazy(() => import('@elmo/side-pane/WorldTreeView').then(m => ({ default: m.WorldTreeView })));

const SavedSessionHandoff = lazy(() => import('./SavedSessionHandoff'));
const actionDialogs = { 'agent-continuation': (props: ListActionDialogProps) =>
  <Suspense fallback={null}><SavedSessionHandoff {...props} /></Suspense> };

function isDirectoryTree(description: DirectoryTreeDescription | WorldTreeDescription): description is DirectoryTreeDescription {
  return description.source.kind === 'directory';
}

function describedViews(home: string) {
  return Object.fromEntries(descriptions.filter(d => d.version === 1 && d.home === home).flatMap(description => {
    if (description.kind === 'list-with-details' && import.meta.env?.VITE_FIRE_LIST_DETAILS !== 'off') {
      return [[description.section, Object.assign(
        (props: HomeSectionViewProps) => <ListWithDetailsView {...props} description={description} actionDialogs={actionDialogs} />,
        { ownsHeader: true as const, ...(description.detail.placement === 'center' && { centerDetail: true as const }) },
      )] as const];
    }
    if (description.kind === 'gallery') {
      const installed = description.gallery.installed;
      const disabled = import.meta.env?.VITE_FIRE_GALLERY === 'off';
      if (disabled && (!installed || import.meta.env?.VITE_FIRE_LIST_DETAILS === 'off')) return [];
      const shown = disabled && installed
        ? { ...description, ...installed, kind: 'list-with-details' as const,
          actions: installed.actions.filter(action => !action.galleryOnly),
          header: { ...description.header, search: description.header.search && { ...description.header.search, server: false },
            workspace: description.header.workspace && { ...description.header.workspace,
              source: { ...description.header.workspace.source, preferred: undefined } } } }
        : description;
      return [[description.section, Object.assign(
        (props: HomeSectionViewProps) => <ListWithDetailsView {...props} description={shown} actionDialogs={actionDialogs} />,
        { ownsHeader: true as const, centerDetail: true as const },
      )] as const];
    }
    if (description.kind === 'changes-and-diff' && import.meta.env?.VITE_FIRE_CHANGES_DIFF !== 'off') {
      return [[description.section, Object.assign(
        (props: HomeSectionViewProps) => <Suspense fallback={null}><ChangesAndDiffView {...props} description={description} /></Suspense>,
        { ownsHeader: true as const, centerDetail: true as const },
      )] as const];
    }
    if (description.kind === 'checks-and-status' && import.meta.env?.VITE_FIRE_CHECKS_STATUS !== 'off') {
      return [[description.section, Object.assign(
        (props: HomeSectionViewProps) => <Suspense fallback={null}><ChecksAndStatusView {...props} description={description} /></Suspense>,
        { ownsHeader: true as const, ...((description.fullDetails || description.collections[0].metricPlacement === 'center') && { centerDetail: true as const }) },
      )] as const];
    }
    if (description.kind === 'thread' && import.meta.env?.VITE_FIRE_THREAD !== 'off') {
      return [[description.section, Object.assign(
        (props: HomeSectionViewProps) => <Suspense fallback={null}><ThreadView {...props} description={description} /></Suspense>,
        { ownsHeader: true as const, ...(description.inbox && description.history ? { centerDetail: true as const } : {}) },
      )] as const];
    }
    if (description.kind === 'settings-form' && import.meta.env?.VITE_FIRE_SETTINGS_FORM !== 'off') {
      // Every setting the app lists has a row; what Fire also sets keeps Fire's value inside Fire.
      return [[description.section, Object.assign(
        (props: HomeSectionViewProps) => <AppSettingsFormView {...props} description={description} />,
        { ownsHeader: true as const, centerDetail: true as const },
      )] as const];
    }
    if (description.kind === 'board' && import.meta.env?.VITE_FIRE_BOARD !== 'off') {
      return [[description.section, Object.assign(
        (props: HomeSectionViewProps) => <Suspense fallback={null}><BoardView {...props} description={description} /></Suspense>,
        { ownsHeader: true as const, centerDetail: true as const, centerSurface: true as const },
      )] as const];
    }
    if (description.kind === 'tree' && isDirectoryTree(description)) {
      const explorer = (props: HomeSectionViewProps) => <WorkspaceExplorer {...props} description={description} />;
      return description.section === 'explorer'
        ? [[description.section, explorer] as const, ['workspace-search', explorer] as const]
        : [[description.section, explorer] as const];
    }
    if (description.kind === 'tree' && import.meta.env?.VITE_FIRE_TREE !== 'off') {
      return [[description.section, Object.assign(
        (props: HomeSectionViewProps) => <Suspense fallback={null}><WorldTreeView {...props} description={description} /></Suspense>,
        { ownsHeader: true as const, ...(description.open?.placement === 'center' && { centerDetail: true as const }) },
      )] as const];
    }
    return [];
  }));
}

const activate = { label: 'Open workspace', target: 'row',
  arguments: (row: Record<string, unknown>) => typeof row.id === 'string' ? { workspace: row.id } : null } as const;

const hostedChecks: WorldSectionSpec = {
  kinds: ['hostedReview'], groups: { hostedReview: 'Pull requests' }, families: ['hostedReview', 'github', 'gitlab'],
  repo: true, workspace: true, empty: 'No pull request for this branch.',
};

const ORCA_VIEWS: Readonly<Record<string, WorldSectionSpec>> = {
  search: {
    kinds: ['workspace', 'hostTab'], groups: { workspace: 'Workspaces', hostTab: 'Browser tabs' },
    families: ['workspaces', 'placement'], commandPrefixes: ['workspaces.', 'hostTabs.'], empty: 'No workspaces or browser tabs.',
    selectRows: (items) => items.filter(({ ref, entity }) => ref.kind === 'workspace' || entity.type === 'browser' || entity.kind === 'browser'),
    actions: { 'workspaces.activate': activate },
  },
  tasks: {
    kinds: ['hostedWorkItem', 'githubRepository', 'gitlabConnection', 'linearConnection', 'jiraConnection'],
    groups: { hostedWorkItem: 'Tasks', githubRepository: 'Providers', gitlabConnection: 'Providers',
      linearConnection: 'Providers', jiraConnection: 'Providers' },
    families: ['github', 'gitlab', 'linear', 'jira'], repo: true, empty: 'No tasks for this scope.',
  },
  artifacts: {
    kinds: ['orcaCapability'], groups: { orcaCapability: 'Library' }, families: ['files', 'chats'], commandPrefixes: ['artifacts.', 'chats.artifactLink'],
    empty: 'No artifacts.', unavailable: 'Orca’s artifact library is unavailable on this host.',
    selectRows: (items) => items.filter(({ ref }) => ref.id === 'artifacts.list'),
  },
  skills: {
    kinds: ['skillCatalog'], groups: { skillCatalog: 'Skills' }, families: ['chats'], commandPrefixes: ['skills.'],
    workspace: true, empty: 'No skills in this workspace.',
  },
  automations: {
    kinds: ['automation', 'automationRun'], groups: { automation: 'Automations', automationRun: 'Recent runs' },
    families: ['automations'], empty: 'No automations or runs.',
    actions: {
      'automations.runNow': { label: 'Run now', target: 'row' },
      'automations.delete': { label: 'Delete automation', target: 'row' },
    },
  },
  'agent-dashboard': {
    kinds: ['run', 'task', 'dispatch', 'worker'], groups: { run: 'Runs', task: 'Tasks', dispatch: 'Dispatches', worker: 'Workers' },
    families: ['orchestration'], empty: 'No orchestration activity.',
    actions: { 'orchestration.runShow': { label: 'Refresh run', target: 'row' } },
  },
  activity: {
    kinds: ['hostNotice', 'notice', 'chat'], groups: { hostNotice: 'Notifications', notice: 'Notices', chat: 'Chats' },
    families: ['notifications', 'chats'], empty: 'No recent activity.',
    selectRows: (items) => items.filter(({ ref, entity }) =>
      ref.kind !== 'chat' || ['working', 'blocked', 'waiting', 'done', 'failed'].includes(String(entity.status))),
  },
  'workspace-board': {
    kinds: ['workspace'], groups: { workspace: 'Workspaces' }, families: ['workspaces'], empty: 'No workspaces.',
    actions: { 'workspaces.activate': activate },
  },
  agents: {
    kinds: ['vaultRecord'], groups: { vaultRecord: 'Saved sessions' }, families: ['history'], empty: 'No saved sessions.',
  },
  'attached-worktrees': {
    kinds: ['workspace'], groups: { workspace: 'Attached worktrees' }, families: ['workspaces'], workspace: true,
    empty: 'No worktrees attached to this folder.',
    selectRows: (items, workspace) => items.filter(({ entity }) => entity.parent === workspace?.id),
    actions: { 'workspaces.activate': activate },
  },
  'pr-checks': hostedChecks,
  'source-control': {
    kinds: ['gitStatus'], groups: { gitStatus: 'Changes' }, families: ['files'], commandPrefixes: ['git.'],
    workspace: true, empty: 'No changes in this workspace.',
    selectRows: (items, workspace) => items.filter(({ entity }) => entity.workspace === workspace?.id),
    actions: { 'git.fetch': { label: 'Fetch', target: 'workspace' } },
  },
  checks: hostedChecks,
  ports: {
    kinds: ['workspacePort'], groups: { workspacePort: 'Ports' }, families: ['screens'], commandPrefixes: ['terminals.scan', 'terminals.stop', 'terminals.probe'],
    workspace: true, repo: true, empty: 'No listening ports in this workspace.',
  },
};

const COPILOT_VIEWS: Readonly<Record<string, WorldSectionSpec>> = {
  'copilot.timeline': {
    chat: true, kinds: ['item'], groups: { item: 'Transcript' }, families: [], empty: 'No messages in this session.',
    selectRows: (items) => items.filter(({ entity }) => typeof entity.text === 'string' && entity.text.trim()),
  },
  'copilot.tasks': {
    chat: true, kinds: ['childWork'], groups: { childWork: 'Subagents' }, families: [], empty: 'No subagent activity.',
  },
  'copilot.usage': {
    kinds: ['usagePool'], groups: { usagePool: 'Plan usage' }, families: [], empty: 'No plan usage is available.',
    unavailable: 'Copilot’s plan usage is unavailable.',
  },
  'copilot.agents': {
    kinds: ['agentKind'], groups: { agentKind: 'Agent types' }, families: [], empty: 'No agent types are available.',
  },
  'copilot.plugins': {
    kinds: ['plugin'], groups: { plugin: 'Installed plugins' }, families: [], empty: 'No plugins installed.',
  },
  'copilot.permissions': {
    chat: true, kinds: ['request'], groups: { request: 'Pending requests' }, families: [], empty: 'No pending requests.',
  },
  'copilot.settings': {
    kinds: ['appSettings'], groups: { appSettings: 'Effective settings' }, families: [], empty: 'No settings are available.',
  },
  'copilot.accounts': {
    kinds: ['account'], groups: { account: 'Active account' }, families: [], empty: 'No account status is available.',
  },
};

const GEMINI_VIEWS: Readonly<Record<string, WorldSectionSpec>> = {
  'gemini.workspace': {
    kinds: ['workspace'], groups: { workspace: 'Working directories' }, families: ['workspaces'],
    empty: 'No Gemini CLI working directories.',
  },
  'gemini.agents': {
    kinds: ['childWork'], groups: { childWork: 'Recorded subagents' }, families: ['chats'],
    empty: 'No Gemini CLI subagent recordings.',
  },
  'gemini.extensions': {
    kinds: ['plugin'], groups: { plugin: 'Installed extensions' }, families: ['plugins'],
    empty: 'No installed Gemini CLI extensions.',
  },
  'gemini.permissions': {
    chat: true, kinds: ['request'], groups: { request: 'Pending approvals' }, families: ['chats'],
    empty: 'No pending Gemini CLI approvals.',
  },
  'gemini.usage': {
    kinds: ['vaultRecord'], groups: { vaultRecord: 'Saved sessions' }, families: ['history'],
    empty: 'No Gemini CLI session usage.',
    selectRows: (items) => items.filter(({ entity }) => Number(entity.totalTokens) > 0),
    detail: ({ entity }) => typeof entity.totalTokens === 'number'
      ? `${entity.totalTokens.toLocaleString()} tokens` : undefined,
  },
  'gemini.settings': {
    kinds: ['appSettings'], groups: { appSettings: 'Settings' }, families: ['settings'],
    empty: 'No Gemini CLI settings have been saved.',
    detail: ({ entity }) => Object.entries(typeof entity.values === 'object' && entity.values
      ? entity.values : {}).map(([key, value]) => `${key.replace('.', ' · ')} ${String(value)}`).join(', ') || undefined,
  },
};

const PI_VIEWS: Readonly<Record<string, WorldSectionSpec>> = {
  'pi.tree': COPILOT_VIEWS['copilot.timeline'],
  'pi.subagents': COPILOT_VIEWS['copilot.tasks'],
  'pi.prompts': COPILOT_VIEWS['copilot.permissions'],
  'pi.settings': {
    ...GEMINI_VIEWS['gemini.settings'],
    empty: 'No Pi settings have been saved.',
  },
  'pi.usage': {
    ...GEMINI_VIEWS['gemini.usage'],
    empty: 'No Pi session statistics have been recorded.',
  },
  'pi.models': {
    chat: true, kinds: ['chatOptions'], groups: { chatOptions: 'Current model' }, families: ['chats'],
    empty: 'Select a Pi session to view its model.',
    detail: ({ entity }) => typeof entity.model === 'string' ? entity.model : undefined,
  },
};

const HERMES_VIEWS: Readonly<Record<string, WorldSectionSpec>> = {
  'hermes.sessions': {
    kinds: ['vaultRecord'], groups: { vaultRecord: 'Sessions' }, families: ['history'],
    empty: 'No saved Hermes sessions.',
  },
  'hermes.profiles': {
    kinds: ['workspace'], groups: { workspace: 'Profiles' }, families: ['workspaces'],
    selectRows: (items) => items.filter(({ entity }) => entity.kind === 'profile'),
    empty: 'No Hermes profiles are available.',
  },
  'hermes.projects': {
    kinds: ['project'], groups: { project: 'Projects' }, families: ['workspaces'],
    selectRows: (items) => items.filter(({ entity }) => entity.id !== 'hermes~x-fire-groups:hermes'),
    empty: 'No Hermes projects are available.',
  },
  'hermes.schedules': {
    kinds: ['automation'], groups: { automation: 'Scheduled jobs' }, families: ['automations'],
    detail: ({ entity }) => entity.enabled ? 'Enabled' : 'Paused',
    empty: 'No Hermes jobs are scheduled.',
  },
};

const NOD_VIEWS: Readonly<Record<string, WorldSectionSpec>> = {
  'nod.scheduled': {
    kinds: ['automation', 'automationRun'], groups: { automation: 'Schedules', automationRun: 'Recent runs' },
    families: [], empty: 'No schedules or runs.',
  },
  'nod.usage': {
    kinds: ['workUsage'], groups: { workUsage: 'Work usage' }, families: [], empty: 'No usage is available.',
    selectRows: (items) => items.filter(({ entity }) => entity.scope === 'lane'),
    detail: ({ entity }) => {
      const { inputTokens, outputTokens } = entity;
      return typeof inputTokens === 'number' && typeof outputTokens === 'number'
        ? `${inputTokens.toLocaleString()} input · ${outputTokens.toLocaleString()} output` : undefined;
    },
  },
  'nod.settings': {
    kinds: ['appSettings'], groups: { appSettings: 'Configuration' }, families: [],
    empty: 'No Nod configuration is available.',
  },
};

function worldViews(specs: Readonly<Record<string, WorldSectionSpec>>) {
  return Object.fromEntries(Object.entries(specs).map(([id, spec]) => [
    id, (props: HomeSectionViewProps) => <WorldSectionView {...props} spec={spec} />,
  ]));
}

function CopilotUnavailable({ section }: HomeSectionViewProps) {
  return <p className="fm-world-note">{section.label} is available in Copilot CLI.</p>;
}

function PiCli({ section }: HomeSectionViewProps) {
  return <p className="fm-world-note">{section.label} is available in the Pi terminal.</p>;
}

function HermesUnavailable({ section }: HomeSectionViewProps) {
  return <p className="fm-world-note">{section.label} is available in Hermes Desktop.</p>;
}

const fallbackViews: HomeSectionViews = {
  orca: worldViews(ORCA_VIEWS),
  pi: { ...worldViews(PI_VIEWS), 'pi.cli': PiCli },
  gemini: worldViews(GEMINI_VIEWS),
  hermes: { ...worldViews(HERMES_VIEWS), kanban: HermesUnavailable, 'hermes.unavailable': HermesUnavailable },
  copilot: { ...worldViews(COPILOT_VIEWS), 'copilot.unavailable': CopilotUnavailable },
  nod: worldViews(NOD_VIEWS),
};

export const HOME_SECTION_VIEWS: HomeSectionViews = Object.fromEntries(
  [...new Set([...Object.keys(fallbackViews), ...descriptions.map(description => description.home)])]
    .map(home => [home, { ...fallbackViews[home], ...describedViews(home) }]),
);
