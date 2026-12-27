import { rowState, type PlacedChat } from '@elmo/orca-client/orca-tree';
import { agentOf } from '@elmo/orca-client/offers';
import { agentIconName } from '@elmo/ui/orca/components/agent/AgentIcon';
import { isChatTab, type SplitState } from '@elmo/transcript/orca/store/split-model';
import type { TabGroupLayoutNode } from '@elmo/transcript/orca/shared/tab-types';

type WindowEntity = {
  home: string;
  id: string;
  window: string;
  source: { via: 'engine'; name: 'GET /api/world' };
};
type Pane = WindowEntity & { door: 'fire'; tabs: string[]; activeTab: string | null; focused: boolean };
type AgentPane = WindowEntity & {
  pane: string | null; chat: string; workspace: string; workspaceName: string; projectName: string;
  agent: string; agentName: string; title: string; active: boolean; status: ReturnType<typeof rowState>;
  bucket: 'attention' | 'working' | 'done' | 'idle'; stateChangedAt: number | null;
  unseen: boolean; monitoring: boolean; signal?: string;
};
type CensusRow = { ref: { home: string; id: string; kind: 'pane' | 'paneAgent' }; entity: Pane | AgentPane };

export function paneLeaves(node: TabGroupLayoutNode | null): string[] {
  if (!node) return [];
  return node.type === 'leaf' ? [node.groupId] : [...paneLeaves(node.first), ...paneLeaves(node.second)];
}

/** `pane` is '' for an agent whose chat is in no pane of this window. */
export const paneAgentId = (window: string, pane: string, chat: string) => JSON.stringify([window, pane, chat]);
/** Orca's lanes (dashboard-row-bucket.ts): a finished agent waits in Done until it is seen, then it is idle. */
const bucketOf = (status: AgentPane['status'], unseen: boolean): AgentPane['bucket'] =>
  status === 'blocked' || status === 'waiting' ? 'attention' : status === 'working' ? 'working'
    : status !== 'idle' && unseen ? 'done' : 'idle';
const signals = { blocked: 'Needs approval', waiting: 'Needs an answer', failed: 'Turn failed' } as const;

/** This window's panes and the agents in them; `everywhere` adds the app's other agents that work, wait or finished unseen. */
export function paneCensus(state: SplitState, chats: ReadonlyMap<string, PlacedChat>, home: string, window: string,
  everywhere = false): CensusRow[] {
  const rows: CensusRow[] = [];
  const placed = new Set<string>();
  const base = { home, window, source: { via: 'engine', name: 'GET /api/world' } } as const;
  const agentRow = (pane: string | null, tab: string, active: boolean): CensusRow | undefined => {
    const chat = chats.get(tab);
    if (!chat?.selectable || !chat.agent) return;
    placed.add(tab);
    const id = paneAgentId(window, pane ?? '', tab);
    const status = rowState(chat), unseen = !!chat.attention;
    const signal = status in signals ? signals[status as keyof typeof signals] : undefined;
    return { ref: { home, id, kind: 'paneAgent' }, entity: {
      ...base, id, pane, chat: tab, workspace: chat.workspace.id, workspaceName: chat.workspace.name,
      projectName: chat.project.name, agent: chat.agent, agentName: agentIconName(agentOf(tab, chat.agent)),
      title: chat.title || chat.workspace.name, active, status,
      bucket: bucketOf(status, unseen), stateChangedAt: chat.lastActiveAt,
      unseen, monitoring: chat.background,
      signal: signal ?? (chat.background ? 'Monitoring' : undefined),
    } };
  };
  for (const pane of paneLeaves(state.layout)) {
    const group = state.groups[pane];
    if (!group) continue;
    const chatTabs = group.tabOrder.filter(tab => isChatTab(tab));
    rows.push({ ref: { home, id: pane, kind: 'pane' }, entity: {
      ...base, id: pane, door: 'fire', tabs: chatTabs,
      activeTab: isChatTab(group.activeTabId) ? group.activeTabId : null,
      focused: pane === state.focusedGroupId,
    } });
    for (const tab of chatTabs) {
      const row = agentRow(pane, tab, tab === group.activeTabId);
      if (row) rows.push(row);
    }
  }
  if (everywhere) for (const tab of chats.keys()) {
    const row = placed.has(tab) ? undefined : agentRow(null, tab, false);
    if (row && (row.entity as AgentPane).bucket !== 'idle') rows.push(row);
  }
  return rows;
}
