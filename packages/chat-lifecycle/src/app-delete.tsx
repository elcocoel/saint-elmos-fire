// Delete in a chat's menu: for another app's chat, when that app's own commands (GET /api/commands) delete a chat
// (`chats.<app>.delete`). The user says yes first, next to what was clicked; an agent never can.
'use client';

import { useEffect, useState } from 'react';
import { commandCatalogue } from '@elmo/side-pane/command-catalogue';
import { homeOfId } from '@elmo/orca-client/offers';
import { deleteChat } from '@elmo/orca-client/chat-lifecycle-api';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { Trash } from '@phosphor-icons/react';
import type { ChatMenuEntry } from './ChatMenu';
import type { ChatMenuOptions } from './lifecycle-context';

type Open = Readonly<{ sessionId: string; options: ChatMenuOptions }>;

export function useAppDelete(menu: Open | null, { title, say, refreshTree }: {
  title: (sessionId: string) => string | null | undefined; say: (text: string) => void; refreshTree: () => Promise<void>;
}) {
  const [deletes, setDeletes] = useState<string | null>(null);
  const [asked, setAsked] = useState<{ sessionId: string; trigger: HTMLElement } | null>(null);
  const home = menu ? homeOfId(menu.sessionId) : null;
  useEffect(() => {
    if (!home) return;
    let current = true;
    void commandCatalogue({ id: home, state: 'connected' })
      .then((commands) => { if (current) setDeletes(commands.some((command) => command.name === `chats.${home}.delete` && command.support.state === 'supported') ? home : null); }, () => {});
    return () => { current = false; };
  }, [home]);
  return {
    entries: ({ sessionId, options }: Open): ChatMenuEntry[] => deletes === null || homeOfId(sessionId) !== deletes ? [] : [
      { key: 'delete', label: 'Delete', icon: <Trash />,
        onSelect: () => setAsked({ sessionId, trigger: options.anchor instanceof HTMLElement ? options.anchor : document.body }) },
    ],
    question: asked && <ActionConfirm pending={{ action: { label: 'Delete' }, title: title(asked.sessionId) || 'this chat', trigger: asked.trigger }}
      onClose={() => setAsked(null)}
      onConfirm={() => {
        setAsked(null);
        void deleteChat(asked.sessionId).then(refreshTree)
          .catch((error: unknown) => say(error instanceof Error ? error.message : String(error)));
      }} />,
  };
}
