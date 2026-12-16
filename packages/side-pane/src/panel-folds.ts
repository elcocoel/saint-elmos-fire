// fire host file (per-app memory: the UI remembers the chats that were open or closed when switching from one app on
// the rail to another). The side panel's folds, kept per app on the rail: the sections
// folded (Now, a project), the workspaces opened or closed by hand, and the "earlier" folds opened. Per browser only;
// storage can be missing or blocked, so every access is guarded, and a broken entry reads as nothing folded.
import { ORCA_HOME } from '@elmo/orca-client/homes';

export type PanelFolds = Readonly<{
  /** Section keys folded: 'now', 'project:<id>'. */
  sections: readonly string[];
  /** Workspaces the person opened (true) or closed (false); the rest follow openByDefault. */
  workspaces: Readonly<Record<string, boolean>>;
  /** Workspaces whose "earlier" fold is open. */
  earlier: readonly string[];
  /** Orca's organization: Orca's collapsed groups the person opened (true) or folded (false) in Fire; the
   *  rest follow Orca's own (ui.collapsedGroups). Absent in an entry written before. */
  groups?: Readonly<Record<string, boolean>>;
  /** Orca's organization: the view fields (filters, sort, grouping) the person chose in Fire's controls,
   *  standing in for Orca's own (ui.get); the rest stay Orca's. */
  view?: Readonly<Record<string, unknown>>;
}>;

export const NO_FOLDS: PanelFolds = { sections: [], workspaces: {}, earlier: [] };
const KEY = 'fire.panel-folds';
/** The Orca view fields Fire's workspace controls set (WorkspaceSidebarControls.tsx), all named as Orca's ui names them. */
const VIEW_FIELDS = new Set(['showSleepingWorkspaces', 'alwaysShowDefaultBranchWorkspace', 'hideDefaultBranchWorkspace',
  'hideAutomationGeneratedWorkspaces', 'hideCliCreatedWorkspaces', 'hideDetachedHeadWorkspaces', 'filterRepoIds',
  'groupBy', 'sortBy', 'showActiveOnly', 'showWorkspaceLineage']);
/** Enough for any panel; an older entry past it is the first to go. */
const MAX_ENTRIES = 500;

export const foldsKey = (home: string): string => (home === ORCA_HOME ? KEY : `${KEY}.${home}`);

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string').slice(-MAX_ENTRIES) : [];

export function readFolds(home: string): PanelFolds {
  try {
    const raw = window.localStorage.getItem(foldsKey(home));
    const value = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
    if (!value || typeof value !== 'object') return NO_FOLDS;
    const workspaces: Record<string, boolean> = {};
    const kept = value.workspaces && typeof value.workspaces === 'object' ? (value.workspaces as Record<string, unknown>) : {};
    for (const [id, open] of Object.entries(kept).slice(-MAX_ENTRIES)) if (typeof open === 'boolean') workspaces[id] = open;
    const folds: PanelFolds = { sections: strings(value.sections), workspaces, earlier: strings(value.earlier) };
    const groups: Record<string, boolean> = {};
    const keptGroups = value.groups && typeof value.groups === 'object' ? (value.groups as Record<string, unknown>) : {};
    for (const [key, open] of Object.entries(keptGroups).slice(-MAX_ENTRIES)) if (typeof open === 'boolean') groups[key] = open;
    const view: Record<string, unknown> = {};
    const keptView = value.view && typeof value.view === 'object' ? (value.view as Record<string, unknown>) : {};
    for (const [key, chosen] of Object.entries(keptView)) {
      const list = Array.isArray(chosen) && chosen.every((item) => typeof item === 'string');
      if (VIEW_FIELDS.has(key) && (typeof chosen === 'boolean' || typeof chosen === 'string' || list)) view[key] = chosen;
    }
    return {
      ...folds,
      ...(Object.keys(groups).length || 'groups' in value ? { groups } : {}),
      ...(Object.keys(view).length ? { view } : {}),
    };
  } catch {
    return NO_FOLDS;
  }
}

export function writeFolds(home: string, folds: PanelFolds): void {
  try {
    window.localStorage.setItem(foldsKey(home), JSON.stringify(folds));
  } catch {
    // a browser that keeps nothing opens each load as the panel's defaults say
  }
}
