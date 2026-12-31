// Ported from stablyai/orca @ ccd4592:
//   src/shared/native-chat/native-chat-file-link-hooks.ts (useNativeChatFileLinkExistsFrom, useRecheck…WhenSettled)
//   src/renderer/src/components/native-chat/links/actions/use-native-chat-file-link-existence.tsx
//     (NativeChatFileLinkExistenceProvider: one checker per chat view; useRecheckNativeChatFileLinksWhenTurnEnds)
//   src/renderer/src/components/native-chat/links/actions/native-chat-file-link-existence.ts (the checker's host: which
//     detected paths it asks about, and how)
//   src/renderer/src/components/sidebar/CommentMarkdown.tsx (remarkNativeChatFileLinks: the pass over a message's tree)
//   src/renderer/src/components/native-chat/markdown/NativeChatMarkdown.tsx (`linkifyFilePaths`: the assistant's
//     words, reasoning, notices; `streaming` answers only from what is known until the text settles)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes (a local path in a reply opens the file):
//   1. A path in an agent's words, as plain text or inline code, is a file link once the chat's host finds it, as in
//      Orca (./native-chat-file-link-tree.ts): absolute, `~/`, relative to the chat's folder, with `:line`, a bare
//      filename in inline code. It is the same link a markdown link to the file is (./NativeChatMarkdownLink.tsx, through
//      the transcript's MarkdownView host): a click opens it with the Mac's default app, ⌘-click in Fire's viewer, the
//      right-click Orca's menu. Fire's link look and tokens; inline code keeps its own (Orca: the code follows the link).
//   2. The host the checker asks is the engine's resolve route for this chat (GET …/files/resolve, file_links.py), in
//      place of Orca's batched stat: `exists` there is the answer; a refusal (the path isn't one the chat names, or
//      can't resolve) is "plain"; an engine or Orca outage rejects, so it is retried, never read as a missing file.
//      Folder text (`src/`) and network shares (`//host/…`) are never asked about, as in Orca.
//   3. Reaches Fire's MarkdownView through its host hook (MarkdownViewHostContext): each row that links paths adds the
//      pass to the host above it, so only a row whose answers changed renders again; the components stay the host's,
//      so nothing remounts.
//   4. The same rows draw a mermaid block as its diagram once their text has settled (Orca: `renderMermaid={!streaming}`).
'use client';

import { createContext, useContext, useEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { MarkdownViewHostContext, type MarkdownViewHost } from '@/shared/transcript-widgets/MarkdownView';
import MermaidBlock from '../../editor/diagrams/MermaidBlock';
import { linkNativeChatFilePaths, type FileLinkExists } from './native-chat-file-link-tree';
import {
  createNativeChatFileLinkChecker,
  type NativeChatFileLinkExistence,
  type NativeChatFileLinkSnapshot,
} from './native-chat-file-link-existence';

export const NativeChatFileLinkExistenceContext = createContext<NativeChatFileLinkExistence | null>(null);

type EngineTarget = { pathText: string };

/** One checker for a chat, asking the engine about the paths its words write. */
export function createEngineFileLinkExistence(chatId: string, fetchImpl: typeof fetch = (...args) => fetch(...args)): NativeChatFileLinkExistence {
  return createNativeChatFileLinkChecker<EngineTarget>({
    lookup: (link) => {
      // Why (Orca, resolveFileLinkTarget): folder text links only a workspace root, which this chat can't tell.
      // Why (Orca, mayCheckFileLinkTargetUnprompted): chat checks without a click, so a network share is never asked about.
      if (/[\\/]$/.test(link.pathText) || /^[\\/]{2}/.test(link.pathText)) return { kind: 'plain' };
      return { kind: 'ask', key: link.pathText, target: { pathText: link.pathText } };
    },
    ask: async ({ pathText }) => {
      const reply = await fetchImpl(`/api/chats/${encodeURIComponent(chatId)}/files/resolve?${new URLSearchParams({ path: pathText })}`);
      // Rejects when the engine or Orca cannot answer, so an outage is never taken as a missing file.
      if (reply.status >= 500) throw new Error(`The engine couldn't check ${pathText}`);
      if (!reply.ok) return false;
      const body = (await reply.json().catch(() => null)) as { ok?: boolean; exists?: boolean } | null;
      return !!body?.ok && !!body.exists;
    },
  });
}

// ── native-chat-file-link-hooks.ts ──

const subscribeToNothing = (): (() => void) => () => {};
const getNoSnapshot = (): null => null;

/** Undefined when this chat cannot open files, so nothing is underlined. */
export function useNativeChatFileLinkExistsFrom(existence: NativeChatFileLinkExistence | null, enabled: boolean, streaming: boolean): FileLinkExists | undefined {
  const watcher = useMemo(() => (enabled && existence ? existence.watch() : null), [enabled, existence]);
  const getSnapshot = watcher?.getSnapshot ?? getNoSnapshot;
  const snapshot: NativeChatFileLinkSnapshot | null = useSyncExternalStore(watcher?.subscribe ?? subscribeToNothing, getSnapshot, getSnapshot);
  // Why: text still streaming in ends mid-path; ask the host once the reply settles.
  return snapshot ? (streaming ? snapshot.peek : snapshot.check) : undefined;
}

/** Recheck when `busy` settles: a finished turn may have changed files, a returning host may now answer. */
function useRecheckNativeChatFileLinksWhenSettled(existence: NativeChatFileLinkExistence | null, busy: boolean): void {
  const seen = useRef<{ existence: NativeChatFileLinkExistence | null; busy: boolean } | null>(null);
  useEffect(() => {
    const previous = seen.current;
    seen.current = { existence, busy };
    if (existence && previous?.existence === existence && previous.busy && !busy) existence.recheck();
  }, [existence, busy]);
}

// ── use-native-chat-file-link-existence.tsx ──

/** One per chat view: paths in its transcript are checked on the chat's host; `busy` while a turn runs. */
export function NativeChatFileLinkExistenceProvider({ sessionId, busy = false, children }: { sessionId: string | null; busy?: boolean; children: ReactNode }) {
  const existence = useMemo(() => (sessionId ? createEngineFileLinkExistence(sessionId) : null), [sessionId]);
  useRecheckNativeChatFileLinksWhenSettled(existence, busy);
  return <NativeChatFileLinkExistenceContext.Provider value={existence}>{children}</NativeChatFileLinkExistenceContext.Provider>;
}

// ── CommentMarkdown.tsx's remarkNativeChatFileLinks, NativeChatMarkdown.tsx's linkifyFilePaths ──

type MarkdownTree = Parameters<typeof linkNativeChatFilePaths>[0];

function remarkNativeChatFileLinks(exists: FileLinkExists): () => (tree: MarkdownTree) => void {
  return () => (tree) => linkNativeChatFilePaths(tree, exists);
}

/** The host above, with the path pass added: a fresh host only when an answer this row shows changed. */
function withPathLinks(outer: MarkdownViewHost | null, exists: FileLinkExists): MarkdownViewHost {
  return { ...outer, remarkPlugins: [...(outer?.remarkPlugins ?? []), remarkNativeChatFileLinks(exists)] };
}

/** Paths in the markdown under it link once the chat's host finds them (Orca's `linkifyFilePaths`); `streaming` while
 *  its text still grows, so a half-written path is never asked about. */
export function NativeChatFilePathLinks({ streaming = false, children }: { streaming?: boolean; children: ReactNode }) {
  const exists = useNativeChatFileLinkExistsFrom(useContext(NativeChatFileLinkExistenceContext), true, streaming);
  const outer = useContext(MarkdownViewHostContext);
  const linked = useMemo(() => (exists ? withPathLinks(outer, exists) : outer), [outer, exists]);
  const host = useMemo(() => (streaming ? linked : { ...linked, diagram: MermaidBlock }), [linked, streaming]);
  return <MarkdownViewHostContext.Provider value={host}>{children}</MarkdownViewHostContext.Provider>;
}
