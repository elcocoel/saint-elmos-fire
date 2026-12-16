// A door scoped to its own folder (@elmo/orca-client/tree-scope): the lane's line while the folder holds no chat in any
// connected app, with New chat, which opens the new-chat dialog in the folder for the door's default app (the rail's
// pick when it names none). And which notices reach that door: those of its folder's chats and workspaces, and those
// about no chat at all (a door's own alerts). Fire's window has no scope and uses neither.
'use client';

import { useCallback } from 'react';
import { useChatLifecycle } from '@elmo/chat-lifecycle/ChatLifecycle';
import { useCompanionValue } from '@elmo/orca-client/companion-projection';
import { pickedHome } from '@elmo/orca-client/homes';
import { allChats, allHiddenChats, type OrcaTree } from '@elmo/orca-client/orca-tree';
import { useTreeScope } from '@elmo/orca-client/tree-scope';
import type { Notice } from './notifications/rules';

type Trees = Readonly<Record<string, OrcaTree>>;

const holdsChats = (trees: Trees | null | undefined) =>
  Object.values(trees ?? {}).some((tree) => allChats(tree).length > 0 || allHiddenChats(tree).length > 0);

/** "Select a chat." while the folder holds chats; else the door's line and New chat. */
export function ScopeEmpty({ line }: { line: string }) {
  const scope = useTreeScope();
  const lifecycle = useChatLifecycle();
  const trees = useCompanionValue((snapshot) => snapshot?.trees ?? null);
  if (holdsChats(trees)) return <>Select a chat.</>;
  const app = scope?.app && trees?.[scope.app] ? scope.app : pickedHome();
  const start = trees?.[app]?.start;
  return <>
    {line}
    {lifecycle && start && scope?.folder ? <>
      {' '}
      <button type="button" className="fm-connect-copy" data-scope-new-chat=""
        onClick={(event) => {
          event.currentTarget.blur();
          lifecycle.startIn({ worktreeId: start.worktreeId, name: start.name, path: start.path, app });
        }}>New chat</button>
    </> : null}
  </>;
}

/** For useNotifications: in a scoped door, whether a notice is about the folder (or about no chat or workspace). */
export function useScopeAdmits(scoped: boolean): ((notice: Notice) => boolean) | undefined {
  const trees = useCompanionValue((snapshot) => (scoped ? snapshot?.trees ?? null : null));
  return useCallback((notice: Notice) => {
    if (!notice.chat && !notice.workspace) return true;
    for (const tree of Object.values(trees ?? {})) {
      for (const chat of [...allChats(tree), ...allHiddenChats(tree)]) {
        if (chat.sessionId === notice.chat || (!notice.chat && chat.workspace.id === notice.workspace)) return true;
      }
      if (!notice.chat && tree.projects.some((project) => project.workspaces.some((workspace) => workspace.id === notice.workspace))) return true;
    }
    return false;
  }, [trees]);
}
