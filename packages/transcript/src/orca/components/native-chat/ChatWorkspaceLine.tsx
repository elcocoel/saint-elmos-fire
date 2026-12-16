// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/native-chat/composer/controls/NativeChatComposerWorkspace.tsx
//   src/shared/worktree/git-identity-display.ts (the branch, or "Commit abc1234 (not a branch)")
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes:
//   - Orca's footer line (machine · checkout · kind · branch) is the whole composer's final row,
//     below the text and voice controls in either layout. Fire's composer files are lifted,
//     so the line is portalled into its dock grid rather than added to their markup.
//   - Data from GET /api/chats/{id}/where (the server joins Orca's session.tabs.listAll, worktree.list,
//     repo.list and status.get), not Orca's store. The branch is a label to copy, not Orca's branch
//     picker (that needs Orca's source-control internals). Copy uses navigator.clipboard, not Electron.
//   - Orca's container queries become a measured width: the machine shows from 32rem (24rem with no
//     branch), the checkout from 24rem when a branch is shown; the branch always shows.
//   - Read-only chats carry on here: another app's read-only chat whose app said it can't carry it
//     on (its own notOffered.continue) says so in one quiet line here, in the app's words. Otherwise nothing: a send
//     asks the app to carry it on, and what comes back is shown (zero rules). A live copy says, for as
//     long as it's open, which chat it carries on and that the app's own chat is untouched (the engine's notice of the
//     move is turn-scoped, so the copy's first turn would clear it).
'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { GitBranch, GitCommit, HardDrives } from '@phosphor-icons/react';

import { useChatWhere, type ChatWhere } from '@elmo/orca-client/chat-settings';
import { WorkspaceFolderMark } from '@elmo/ui/WorkspaceFolderMark';
import { notOfferedReason } from '@elmo/orca-client/offers';

const KIND_LABEL: Readonly<Record<NonNullable<ChatWhere['kind']>, string>> = {
  worktree: 'Worktree',
  main: 'Main checkout',
  folder: 'Folder',
};

export type WorkspaceIdentity =
  | Readonly<{ kind: 'branch'; label: string; copy: string; tooltip: string }>
  | Readonly<{ kind: 'detached'; label: string; copy: string; tooltip: string }>;

/** Orca's git identity: the branch, else the short head as "Commit abc1234 (not a branch)". */
export function workspaceIdentity(where: Pick<ChatWhere, 'branch' | 'head'>): WorkspaceIdentity | null {
  const branch = (where.branch ?? '').replace(/^refs\/heads\//, '').trim();
  if (branch) return { kind: 'branch', label: branch, copy: branch, tooltip: branch };
  const head = (where.head ?? '').trim().slice(0, 7);
  if (!head) return null;
  return {
    kind: 'detached',
    label: `Commit ${head} (not a branch)`,
    copy: head,
    tooltip: `Detached HEAD at ${head}. You are viewing a commit, not a branch.`,
  };
}

/** Which of Orca's widths the line is at: 0 below @sm (24rem), 1 below @lg (32rem), 2 at or past it. */
export function workspaceLineTier(widthPx: number, remPx = 16): 0 | 1 | 2 {
  return widthPx >= 32 * remPx ? 2 : widthPx >= 24 * remPx ? 1 : 0;
}

/** A new measured width, kept only when it moves the line to another tier: what the line shows depends on nothing
 *  else, so a divider drag or a panel sliding does not draw the line again on every frame. */
export function nextLineWidth(current: number, measured: number): number {
  return workspaceLineTier(current) === workspaceLineTier(measured) ? current : measured;
}

/** What the line shows at a given width (Orca's @sm 24rem / @lg 32rem rules). */
export function workspaceLineParts(where: ChatWhere, widthPx: number, remPx = 16) {
  const identity = workspaceIdentity(where);
  const sm = widthPx >= 24 * remPx;
  const lg = widthPx >= 32 * remPx;
  return {
    machine: where.machine && (identity ? lg : sm) ? where.machine : null,
    checkout: where.checkout && (!identity || sm) ? where.checkout : null,
    kind: where.kind ? KIND_LABEL[where.kind] : null,
    identity,
  };
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard?.writeText(text);
  } catch {
    // Clipboard refused (no focus or permission): nothing else to do.
  }
}

/** The quiet line for a read-only chat of another app that can't be carried on here, or null. */
export function readOnlyLine(where: Pick<ChatWhere, 'sessionId' | 'readOnly' | 'carriesOn'>): string | null {
  if (!where.readOnly || where.carriesOn) return null;
  const why = notOfferedReason(where.sessionId, 'continue');
  return why ? `Read-only here. ${why}` : null;
}

/** The quiet line for a live copy of another app's read-only chat, or null. */
export function continuedLine(where: Pick<ChatWhere, 'continues'>): string | null {
  const source = where.continues;
  return source ? `Carried on in a live copy of ${source.title}. ${source.app}'s own chat is untouched.` : null;
}

/** The line itself: machine · checkout · kind · branch, small and faint. */
export function ChatWorkspaceLine({ where, widthPx }: { where: ChatWhere; widthPx: number }) {
  const parts = workspaceLineParts(where, widthPx);
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 1200);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = (what: string, text: string) => {
    void copyText(text);
    setCopied(what);
  };
  const readOnly = readOnlyLine(where) ?? continuedLine(where);
  if (!parts.machine && !parts.checkout && !parts.identity && !readOnly) return null;
  return (
    <span className="fm-where" aria-label="Where this chat works">
      {readOnly ? (
        <span className="fm-where-part fm-where-readonly" role="note" title={readOnly}>
          <span className="fm-where-text">{readOnly}</span>
        </span>
      ) : null}
      {parts.machine ? (
        <span className="fm-where-part" title={parts.machine}>
          <HardDrives aria-hidden="true" />
          <span className="fm-where-text">{parts.machine}</span>
        </span>
      ) : null}
      {parts.checkout ? <WorkspaceFolderMark path={where.path} name={parts.checkout} kind={parts.kind}
        copied={copied === 'checkout'} onCopy={() => copy('checkout', parts.checkout ?? '')} /> : null}
      {parts.identity ? (
        <button
          type="button"
          className="fm-where-part"
          title={copied === 'identity' ? 'Copied' : parts.identity.tooltip}
          aria-label={`Copy ${parts.identity.copy}`}
          onClick={() => copy('identity', parts.identity?.copy ?? '')}
        >
          {parts.identity.kind === 'branch' ? <GitBranch aria-hidden="true" /> : <GitCommit aria-hidden="true" />}
          <span className="fm-where-text fm-where-mono">{parts.identity.label}</span>
        </button>
      ) : null}
    </span>
  );
}

type Placement = Readonly<{ host: HTMLElement }>;

/** The dock this element sits in (Fire's `[data-widget="control-dock"]`). */
function dockOf(anchor: HTMLElement | null): HTMLElement | null {
  return (anchor?.closest('[data-widget="control-dock"]') as HTMLElement | null) ?? (anchor?.closest('.se-control-dock') as HTMLElement | null);
}

/** The full composer block, after all its controls, including a stacked voice bay. */
function placeLine(dock: HTMLElement | null): HTMLElement | null {
  return dock?.querySelector<HTMLElement>('.se-control-dock-layout') ?? null;
}

/**
 * Puts the "where" line in the final row of the whole composer block. Renders a hidden anchor in place; the line goes in
 * through a portal, and follows Fire's composer if it re-creates its markup.
 */
export function ComposerWhereLine({ sessionId }: { sessionId: string | null | undefined }) {
  const where = useChatWhere(sessionId);
  const anchor = useRef<HTMLSpanElement>(null);
  const [placement, setPlacement] = useState<Placement | null>(null);
  const [width, setWidth] = useState(0);

  const attach = useCallback(() => {
    const place = placeLine(dockOf(anchor.current));
    setPlacement((current) => {
      if (current && place && current.host.parentElement === place) {
        if (place.lastElementChild !== current.host) place.appendChild(current.host);
        return current;
      }
      current?.host.remove();
      if (!place) return null;
      const host = document.createElement('span');
      host.className = 'fm-where-host fm-where-host--block';
      place.appendChild(host);
      return { host };
    });
  }, []);

  useLayoutEffect(() => {
    attach();
    const dock = dockOf(anchor.current) ?? anchor.current?.parentElement;
    if (!dock) return;
    const watcher = new MutationObserver((records) => {
      // Our own line's changes are not Fire's composer changing.
      if (records.every((r) => (r.target as Element).closest?.('.fm-where-host'))) return;
      attach();
    });
    watcher.observe(dock, { childList: true, subtree: true });
    return () => watcher.disconnect();
  }, [attach]);

  useEffect(() => () => placement?.host.remove(), [placement]);

  useEffect(() => {
    const host = placement?.host;
    const parent = host?.parentElement;
    if (!host || !parent) return;
    // Its width from the observer's own entry (no layout read per tick; a window resize reaches it as a resize of the
    // host), and kept only when it changes what the line shows.
    const keep = (measured: number) => setWidth((current) => nextLineWidth(current, measured));
    keep(host.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => {
      const box = entries[entries.length - 1]?.borderBoxSize?.[0];
      keep(box ? box.inlineSize : host.getBoundingClientRect().width);
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, [placement]);

  return (
    <>
      <span ref={anchor} className="fm-where-anchor" aria-hidden="true" />
      {placement && where ? createPortal(<ChatWorkspaceLine where={where} widthPx={width} />, placement.host) : null}
    </>
  );
}
