// Fire host file: the side panel's lifecycle pieces.
//   RowCloseButton   the (x) on a chat row (shown on hover or focus, over the row's age); it
//                    hides the chat, which keeps running ("Stop and close" is in the row's right-click menu)
//   HiddenFold       a quiet "N hidden" fold per workspace, before the closed one: the chats this door hides,
//                    each with its live dot; a click brings one back into a pane, a right-click opens its menu
//   WorkspaceActions the (+) new chat and (...) Open-in-Orca menu on a workspace row
//   ClosedFold       a quiet "N closed" fold per workspace; a click reopens (agentSession.reveal)
//   HiddenMark       a quiet mark on chats Orca's sidebar does not show
// Each reads the lifecycle context and renders nothing without it (tests, previews).
'use client';

import { chatTitleText } from '@elmo/orca-client/chat-title';
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { DotsThree, EyeSlash, Plus, X } from '@phosphor-icons/react';
import { FINGER_HOLD } from '@elmo/ui/finger-hold';
import { Tooltip } from '@elmo/ui/Tooltip';
import { useDismiss } from '@elmo/ui/dismiss';
import { keepMenuWhole } from '@elmo/ui/menu-whole';
import { CornerClose } from '@elmo/ui/SurfaceHead';
import { ActionConfirm } from '@elmo/ui/ActionConfirm';
import { asksBeforeAction } from '@elmo/ui/deletion-preferences';
import { agentName, relativeAge, rowState, STATE_WORDS, type RowState, type TreeChat, type TreeClosedChat, type TreeWorkspace } from '@elmo/orca-client/orca-tree';
import { useChatLifecycle } from './lifecycle-context';
import { homeOfId, useNotOffered, useOffers } from '@elmo/orca-client/offers';
import { agentOf } from '@elmo/orca-client/offers';
import { AgentIcon } from '@elmo/ui/orca/components/agent/AgentIcon';

export const HIDDEN_IN_ORCA = 'hidden in Orca';
/** The x's words, on a row and on a pane tab. */
export const HIDE_HINT = 'Hide';

export function HiddenMark() {
  return (
    <span className="fm-hidden-mark" title="Hidden in Orca" aria-label={HIDDEN_IN_ORCA}>
      <EyeSlash aria-hidden="true" />
    </span>
  );
}

/** The row's x: hides the chat; with an older provider that has no `hide`, Orca's close as before. */
export function RowCloseButton({ sessionId, title }: { sessionId: string; title: string }) {
  const lifecycle = useChatLifecycle();
  if (!lifecycle) return null;
  const busy = lifecycle.pending.has(sessionId);
  return (
    <Tooltip label="Hide" side="top">
      <button
        type="button"
        className="fm-row-close"
        aria-label={`Hide ${title}`}
        data-hide-session-id={sessionId}
        disabled={busy}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          event.currentTarget.blur(); // a held Space goes to push-to-talk
          if (lifecycle.hide) lifecycle.hide(sessionId);
          else lifecycle.requestClose(sessionId, event.currentTarget.parentElement?.querySelector('[data-session-id]') ?? null);
        }}
      >
        <X aria-hidden="true" />
      </button>
    </Tooltip>
  );
}

export function WorkspaceActions({ workspace, path, preferAgent, launchCommand, menuOpen, setMenuOpen, extra, onDelete, onOpenIn }: {
  workspace: TreeWorkspace;
  path?: string | null;
  preferAgent?: string | null;
  launchCommand?: { home: string; name: string };
  menuOpen?: boolean;
  setMenuOpen?: (open: boolean) => void;
  extra?: (close: () => void) => ReactNode;
  onDelete?: (workspace: TreeWorkspace) => Promise<void>;
  onOpenIn?: (workspace: TreeWorkspace, anchor: HTMLElement) => void;
}) {
  const lifecycle = useChatLifecycle();
  const [localOpen, setLocalOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<HTMLElement>();
  const [deleting, setDeleting] = useState(false);
  const open = menuOpen ?? localOpen;
  const setOpen = setMenuOpen ?? setLocalOpen;
  const root = useRef<HTMLSpanElement>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  useDismiss(open, () => setOpen(false), [root]);
  // The menu hangs under its row inside the list: near the list's end it would show one line of itself.
  const menu = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => { if (open && menu.current) keepMenuWhole(menu.current); }, [open]);
  // Every layer for any app: another app's workspace has the + when that app offers new chats, and no Orca menu.
  const canStart = useOffers(workspace.id, 'start');
  const cannot = useNotOffered(workspace.id, 'start'); // a new chat is core: an app that can't says why on its +
  const orcas = homeOfId(workspace.id) === null;
  const hasMenu = orcas || !!onOpenIn;
  if (!lifecycle || workspace.unregistered || (!canStart && !cannot && !hasMenu)) return null;
  const inOrca = (action: 'archive' | 'delete') => {
    setOpen(false);
    lifecycle.openInOrca(action, { worktree: workspace.id });
  };
  const remove = async () => {
    if (!onDelete || deleting) return;
    setConfirmDelete(undefined);
    setDeleting(true);
    try { await onDelete(workspace); }
    catch { lifecycle.notify?.('Workspace couldn’t be deleted.'); menuTrigger.current?.focus(); }
    finally { setDeleting(false); }
  };
  return (
    <span className="fm-ws-actions" ref={root} data-open={open ? '' : undefined} onPointerDown={(event) => event.stopPropagation()}>
      {canStart || cannot ? <Tooltip label={canStart ? 'New chat' : cannot} side="top">
        <button
          type="button"
          className="fm-ws-action"
          aria-label={`New chat in ${workspace.name}`}
          aria-disabled={canStart ? undefined : true}
          onClick={(event) => {
            event.stopPropagation();
            event.currentTarget.blur();
            if (!canStart) {
              if (cannot) lifecycle.notify?.(cannot); // the app's own reason, in one line; nothing starts
              return;
            }
            lifecycle.startIn({ worktreeId: workspace.id, name: workspace.name, path, preferAgent, launchCommand });
          }}
        >
          <Plus aria-hidden="true" />
        </button>
      </Tooltip> : null}
      {hasMenu ? <Tooltip label="More" side="top">
        <button
          type="button"
          className="fm-ws-action"
          aria-label={`More for ${workspace.name}`}
          ref={menuTrigger}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={(event) => {
            event.stopPropagation();
            setOpen(!open);
          }}
        >
          <DotsThree aria-hidden="true" weight="bold" />
        </button>
      </Tooltip> : null}
      {open && hasMenu ? (
        <span className="fm-ws-menu fm-has-corner-close" role="menu" ref={menu}>
          <CornerClose onClose={() => setOpen(false)} />
          {extra?.(() => setOpen(false))}
          {onOpenIn && <button type="button" role="menuitem" className="fm-ws-menu-item" onClick={() => {
            const anchor = root.current?.parentElement?.querySelector<HTMLElement>('.fm-row--workspace') ?? menuTrigger.current;
            setOpen(false);
            if (anchor) onOpenIn(workspace, anchor);
          }}>Open in…</button>}
          {orcas && <button type="button" role="menuitem" className="fm-ws-menu-item" onClick={() => inOrca('archive')}>Archive in Orca…</button>}
          {onDelete ? <button type="button" role="menuitem" className="fm-ws-menu-item" data-surface-human-only=""
            disabled={deleting} onClick={() => {
              setOpen(false);
              if (asksBeforeAction('workspaces.remove')) {
                setConfirmDelete(root.current?.parentElement?.querySelector<HTMLElement>('[data-workspace-key]') ?? menuTrigger.current ?? undefined);
              }
              else void remove();
            }}>Delete Workspace</button>
            : orcas && <button type="button" role="menuitem" className="fm-ws-menu-item" onClick={() => inOrca('delete')}>Delete in Orca…</button>}
        </span>
      ) : null}
      {confirmDelete && <ActionConfirm
        pending={{ action: { label: 'Delete Workspace' }, title: workspace.name, trigger: confirmDelete }}
        onClose={() => setConfirmDelete(undefined)} onConfirm={() => void remove()} />}
    </span>
  );
}

export function ClosedFold({
  closed,
  depth,
  now,
  depthStyle,
  renderFold,
  caret,
  open: shownOpen,
  onToggle,
}: {
  closed: readonly TreeClosedChat[] | undefined;
  depth: number;
  now: number;
  depthStyle: (depth: number) => CSSProperties;
  /** The panel's own fold (head.settle motion). */
  renderFold: (open: boolean, children: ReactNode) => ReactNode;
  caret: ReactNode;
  /** Held by the panel, so the fold stays as it was while its workspace is folded away; else its own. */
  open?: boolean;
  onToggle?: () => void;
}) {
  const lifecycle = useChatLifecycle();
  const [ownOpen, setOwnOpen] = useState(false);
  const open = shownOpen ?? ownOpen;
  const toggle = () => { if (onToggle) onToggle(); else setOwnOpen((was) => !was); };
  if (!lifecycle || !closed?.length) return null;
  const where = homeOfId(closed[0]!.sessionId) === null ? ' in Orca' : '';
  return (
    <>
      <button
        type="button"
        className="fm-row fm-row--muted fm-row--closed-head"
        data-depth={depth}
        style={depthStyle(depth)}
        aria-expanded={open}
        data-older-fold=""
        title={lifecycle.previewClosed ? `Chats closed${where}. Click one to preview its history.` : `Chats closed${where}; their history is kept. Click one to reopen it.`}
        onClick={() => toggle()}
      >
        {caret}
        <span className="fm-label">{closed.length} closed</span>
      </button>
      {renderFold(open, closed.map((chat) => {
        const busy = lifecycle.pending.has(chat.sessionId);
        const title = lifecycle.previewClosed ? chatTitleText(chat.title) : chat.title;
        const age = relativeAge(chat.lastActiveAt, now);
        return (
          <button
            key={chat.sessionId}
            type="button"
            className="fm-row fm-row--closed"
            data-depth={depth}
            style={depthStyle(depth)}
            data-closed-session-id={chat.sessionId}
            aria-disabled={chat.selectable ? undefined : 'true'}
            aria-busy={busy || undefined}
            title={[
              title,
              `${agentName(agentOf(chat.sessionId, chat.agent))} · closed${age ? ` · ${age}` : ''}${chat.messageCount ? ` · ${chat.messageCount} messages` : ''}`,
              chat.selectable ? (lifecycle.previewClosed ? 'Click to preview' : 'Click to reopen (history intact)') : 'Not reopenable on this instance (outside FIRE_ALLOWED_CHATS)',
            ].join('\n')}
            onClick={(event) => {
              event.currentTarget.blur();
              if (!chat.selectable || busy) return;
              if (lifecycle.previewClosed) lifecycle.previewClosed(chat.sessionId);
              else lifecycle.reopen(chat.sessionId);
            }}
          >
            <span className="fm-glyph" aria-label={agentName(agentOf(chat.sessionId, chat.agent))}><AgentIcon agent={chat.agent} /></span>
            <span className="fm-label">{title}</span>
            <span className="fm-trail">{busy ? '…' : age}</span>
          </button>
        );
      }))}
    </>
  );
}

/**
 * The chats this door hides in a workspace, still running in Orca. Drawn as the closed fold is
 * (a quiet head, then rows), with each row's live dot, and the head's own mark while it is folded, so a working,
 * blocked or waiting hidden chat still shows. A click brings the chat back into the focused pane; a right-click
 * opens its menu (Show, Stop and close).
 */
export function HiddenFold({
  hidden,
  depth,
  now,
  depthStyle,
  renderFold,
  caret,
  renderDot,
  open: shownOpen,
  onToggle,
}: {
  hidden: readonly TreeChat[] | undefined;
  depth: number;
  now: number;
  depthStyle: (depth: number) => CSSProperties;
  renderFold: (open: boolean, children: ReactNode) => ReactNode;
  caret: ReactNode;
  /** The panel's live dot (OrcaPanel's Dot), for a row or the folded head. */
  renderDot: (state: RowState, background?: boolean) => ReactNode;
  /** Held by the panel, so the fold stays as it was while its workspace is folded away; else its own. */
  open?: boolean;
  onToggle?: () => void;
}) {
  const lifecycle = useChatLifecycle();
  const [ownOpen, setOwnOpen] = useState(false);
  const open = shownOpen ?? ownOpen;
  const toggle = () => { if (onToggle) onToggle(); else setOwnOpen((was) => !was); };
  if (!lifecycle || !hidden?.length) return null;
  const live = (['blocked', 'waiting', 'working'] as const).find((state) => hidden.some((c) => c.state === state)) ?? null;
  return (
    <>
      <button
        type="button"
        className="fm-row fm-row--muted fm-row--hidden-head"
        data-depth={depth}
        style={depthStyle(depth)}
        aria-expanded={open}
        title="Chats hidden here; they keep running. Click one to bring it back into a pane."
        onClick={(event) => {
          event.currentTarget.blur();
          toggle();
        }}
      >
        {caret}
        <span className="fm-label">{hidden.length} hidden</span>
        {!open && live ? renderDot(live) : null}
      </button>
      {renderFold(open, hidden.map((chat) => {
        const busy = lifecycle.pending.has(chat.sessionId);
        const state = rowState(chat);
        const title = chat.tab ? chatTitleText(chat.title) : chat.title;
        const age = relativeAge(chat.lastActiveAt, now);
        return (
          <button
            key={chat.sessionId}
            type="button"
            className="fm-row fm-row--hidden"
            data-depth={depth}
            style={depthStyle(depth)}
            data-hidden-session-id={chat.sessionId}
            aria-disabled={chat.selectable ? undefined : 'true'}
            aria-busy={busy || undefined}
            title={[
              title,
              `${agentName(agentOf(chat.sessionId, chat.agent))} · hidden here, still running · ${STATE_WORDS[state]}${age ? ` · ${age}` : ''}`,
              chat.selectable ? 'Click to bring it back into a pane' : 'Not selectable on this instance (outside FIRE_ALLOWED_CHATS)',
            ].join('\n')}
            onClick={(event) => {
              event.currentTarget.blur();
              if (chat.selectable && !busy) lifecycle.show?.(chat.sessionId);
            }}
            {...FINGER_HOLD}
            onContextMenu={(event) => {
              if (!chat.selectable || !lifecycle.openChatMenu) return;
              event.preventDefault();
              lifecycle.openChatMenu(chat.sessionId, { x: event.clientX, y: event.clientY },
                { hidden: true, state: chat.state, anchor: event.currentTarget as unknown as Element });
            }}
          >
            <span className="fm-glyph" aria-label={agentName(agentOf(chat.sessionId, chat.agent))}><AgentIcon agent={chat.agent} /></span>
            <span className="fm-label">{title}</span>
            {renderDot(state, chat.background)}
            <span className="fm-trail">{busy ? '…' : age}</span>
          </button>
        );
      }))}
    </>
  );
}
