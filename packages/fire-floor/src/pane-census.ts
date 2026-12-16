import { rowState, type PlacedChat } from '@elmo/orca-client/orca-tree';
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
  pane: string; chat: string; workspace: string; workspaceName: string; projectName: string;
  agent: string; agentName: string; title: string; active: boolean; status: ReturnType<typeof rowState>;
  bucket: 'attention' | 'working' | 'done' | 'idle'; stateChangedAt: number | null;
  unseen: boolean; monitoring: boolean; signal?: string;
};
type CensusRow = { ref: { home: string; id: string; kind: 'pane' | 'paneAgent' }; entity: Pane | AgentPane };

export function paneLeaves(node: TabGroupLayoutNode | null): string[] {
  if (!node) return [];
  return node.type === 'leaf' ? [node.groupId] : [...paneLeaves(node.first), ...paneLeaves(node.second)];
}

export const paneAgentId = (window: string, pane: string, chat: string) => JSON.stringify([window, pane, chat]);
const buckets: Record<AgentPane['status'], AgentPane['bucket']> = {
  blocked: 'attention', waiting: 'attention', failed: 'attention', working: 'working', done: 'done', idle: 'idle',
};
const signals = { blocked: 'Needs approval', waiting: 'Needs an answer', failed: 'Turn failed' } as const;

export function paneCensus(state: SplitState, chats: ReadonlyMap<string, PlacedChat>, home: string, window: string): CensusRow[] {
  const rows: CensusRow[] = [];
  const base = { home, window, source: { via: 'engine', name: 'GET /api/world' } } as const;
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
      const chat = chats.get(tab);
      if (!chat?.selectable || !chat.agent) continue;
      const id = paneAgentId(window, pane, tab);
      const status = rowState(chat);
      const signal = status in signals ? signals[status as keyof typeof signals] : undefined;
      rows.push({ ref: { home, id, kind: 'paneAgent' }, entity: {
        ...base, id, pane, chat: tab, workspace: chat.workspace.id, workspaceName: chat.workspace.name,
        projectName: chat.project.name, agent: chat.agent, agentName: agentIconName(chat.agent),
        title: chat.title || chat.workspace.name, active: tab === group.activeTabId, status,
        bucket: buckets[status], stateChangedAt: chat.lastActiveAt,
        unseen: !!chat.attention, monitoring: chat.background,
        signal: signal ?? (chat.background ? 'Monitoring' : undefined),
      } });
    }
  }
  return rows;
}
