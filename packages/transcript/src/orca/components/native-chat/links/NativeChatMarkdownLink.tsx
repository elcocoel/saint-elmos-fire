// Ported from stablyai/orca @ ccd4592:
//   src/renderer/src/components/sidebar/comment-markdown-element-renderers.tsx (the chat's markdown anchor and its click)
//   src/renderer/src/components/native-chat/links/actions/use-native-chat-link-actions.ts,
//     use-native-chat-file-link-click.ts, native-chat-link-target-actions.ts, native-chat-file-link-toasts.ts
//     (a file link's click: the actions popover on a plain click, a modified click opens it, ⇧ with the default app)
//   src/renderer/src/components/link-actions/LinkActionPopover.tsx (the popover: the path with Copy file path, the rows
//     with their shortcuts)
//   src/renderer/src/components/terminal-pane/links/files/terminal-file-link-actions.ts (the rows: Open file, Open with
//     default app, Reveal in Finder; a folder opens in Finder)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Changes (the coordinator's yes to each):
//   1. Why: a model's link to a local file was an ordinary web link on the page, so a click took Fire's own tab to
//      http://127.0.0.1:<port>/<path> ("Not found") and the voice page was gone. Every href is routed as Orca routes
//      it (../../../shared/native-chat-href-routing.ts): a web link is Fire's own link (a new tab); a file link
//      (absolute, file:, ~/, relative to the chat's workspace, with :line or #L10) never navigates the page.
//   2. A plain click: Orca's popover, in the overlay language, just above the click. Its rows are Orca's, as the engine
//      can act on them (file_links.py): a file in the chat's workspace "Open in Orca" (Orca's editor at the line, Orca
//      raised; Fire has no editor of its own yet), "Open with default app", "Reveal in Finder"; a file outside it
//      the last two (Orca's RPC opens only workspace files); a folder "Open in Finder" and "Reveal in Finder". A
//      modified click runs the first row (⇧: the default app), as Orca does. A miss is Orca's words on the floor's notice
//      ("File not found: …", "Couldn't resolve … in this workspace").
//   3. Not carried: the underline only for paths that exist, linking bare paths in
//      prose, hover peeks, Orca's "Terminal link settings" gear, browser choices for a local .html file, Switch
//      workspace for a workspace root.
//   4. (file handling: a file opens on the computer, not in Orca, which overrides Orca's default
//      for the click) A plain click opens the file with the Mac's default app (a folder in Finder), never Orca and never
//      the page: Orca's "Open with default app", with Orca's rule that a click never runs anything (the engine reveals
//      launchable binaries, bundles and archives in Finder, and a script shows as text in Fire's viewer, else in
//      Finder). Orca's popover moved to the right-click (Orca's own right-click on a link has the same rows plus Copy
//      Path, which the popover's head carries), at the pointer. ⌘-click is Orca's "Open file": Fire's own viewer
//      beside the chat where the door has one (@elmo/transcript/file-open-context) and the engine can read the file, else
//      Orca's editor for a workspace file, else the default app. ⇧⌘-click is the default app, as in Orca.
//   5. (this overrides 4 where the door has a viewer) A plain click on a
//      file Fire's viewer can read opens it there; ⌘-click takes the job the plain click had (the default app, or Finder
//      by the engine's rule). A folder, and a door without a viewer, keep 4.
//   7. A press on a link or path to a picture opens it in the one large view every picture of a chat has
//      (../media/NativeChatFilePreview.tsx), with or without a viewer beside the chat; its other ways stay.
//   6. (bot item links: a click on an item link in the user's bot's Home Chat reloaded the whole Fire window)
//      An agent's `[words](item:<n>)` opens item n in the bot's item view, in the bot's own group, as Orca's
//      native-chat-markdown-item-links.tsx opens it, where the door provides an opener for the chat's bot
//      (../../../../item-link-context.ts); elsewhere the words stay plain, as in Orca. It carries no href, so nothing
//      about it navigates. Any other link whose target the URL rule dropped (an `orca://` or any other scheme that isn't
//      the web's or a file's) gets no href either, as Orca's anchor does (`href || undefined`): an empty href took the
//      page to its own address, which reloaded the window.
//   8. A web link's other way is Fire's own browser beside the chat (native-chat-web-link-actions.ts, "Orca Browser"):
//      ⇧⌘-click, or its row in the same right-click popover ("System Browser", "Fire Browser", Copy link). The plain click
//      and ⌘-click stay the system's browser. Orca asks on a plain click, and gives ⇧ the other browser by a setting.
'use client';

import { FINGER_HOLD } from '@elmo/ui/finger-hold';
import { SurfaceHead } from '@elmo/ui/SurfaceHead';
import { useDismiss } from '@elmo/ui/dismiss';
import { systemWord } from '@elmo/ui/client-platform';
import { clickKey } from '@elmo/ui/shortcuts';
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowSquareOut, Check, Copy, FileText, Globe } from '@phosphor-icons/react';
import { FileOpenContext, type FileOpener } from '../../../../file-open-context';
import { FIRE_BROWSER, PageOpenContext, SYSTEM_BROWSER } from '../../../../page-open-context';
import { openLink } from '@elmo/ui/open-link';
import { BotItemLinkContext, botItemReferenceNumber, type BotItemLinkOpener } from '../../../../item-link-context';
import { NativeChatScopeContext, NativeChatTextAttachmentOpener } from '../media/text/NativeChatTextAttachments';
import { isPicturePath } from '../../../shared/native-chat-text-attachment-references';
import { createNativeChatFileHref, nativeChatFileLinkTarget, routeNativeChatHref, type FileLinkLocation } from '../../../shared/native-chat-href-routing';
import './native-chat-links.css';

/** Fire's own link (MarkdownView's `a`), for a web link and anything that isn't a file. */
const FIRE_LINK = 'text-[var(--text-primary)] underline decoration-[var(--text-tertiary)] underline-offset-2 transition-colors hover:decoration-[var(--text-primary)]';

type Resolved = { path: string; exists: boolean; directory: boolean; inWorkspace: boolean; readable: boolean };
type How = 'orca' | 'default' | 'reveal' | 'viewer';
type Row = { label: string; how: How; shortcut?: 'click' | 'primary'; external?: boolean };

/** Orca's rows for what a link points at (terminal-file-link-actions.ts), as the engine can act on it. With Fire's
 *  viewer and a file it can read, the plain click is
 *  "Open file" (the viewer beside the chat), ⌘-click the default app (or Finder, by the engine's rule), then Orca's
 *  editor and Finder. Without a viewer, or for a folder, the plain click is the default app as before and ⌘-click
 *  Orca's editor. */
export function nativeChatFileLinkRows(target: Pick<Resolved, 'directory' | 'inWorkspace'> & { readable?: boolean }, viewer = false): Row[] {
  if (target.directory) {
    const rows: Row[] = [{ label: systemWord('openFolder'), how: 'default', shortcut: 'click' }, { label: systemWord('reveal'), how: 'reveal', external: true }];
    return rows.filter((row) => row.how === 'default' || row.label !== rows[0].label); // on Linux both say "Open folder": one row
  }
  if (viewer && target.readable) {
    return [
      { label: 'Open file', how: 'viewer', shortcut: 'click' },
      { label: 'Open with default app', how: 'default', shortcut: 'primary' },
      ...(target.inWorkspace ? [{ label: 'Open in Orca', how: 'orca' } as Row] : []),
      { label: systemWord('reveal'), how: 'reveal', external: true },
    ];
  }
  return [
    { label: 'Open with default app', how: 'default', shortcut: 'click' },
    ...(target.inWorkspace ? [{ label: 'Open in Orca', how: 'orca', shortcut: 'primary' } as Row] : []),
    { label: systemWord('reveal'), how: 'reveal', external: true },
  ];
}

/** What a click does: a plain one (or ⇧) the "click" row; ⌘ (or Ctrl) the ⌘-click row; ⇧⌘ the default app (Orca). */
export function nativeChatFileLinkClickHow(rows: readonly Row[], event: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean }): How {
  if (event.metaKey || event.ctrlKey) return event.shiftKey ? 'default' : rows.find((row) => row.shortcut === 'primary')?.how ?? 'default';
  return rows.find((row) => row.shortcut === 'click')?.how ?? 'default';
}

async function readReply(reply: Response): Promise<{ ok?: boolean; error?: string } & Partial<Resolved>> {
  return (await reply.json().catch(() => ({}))) as { ok?: boolean; error?: string } & Partial<Resolved>;
}

/** Where a chat's file link points (GET …/files/resolve), or the engine's words for why it can't say. */
export async function resolveNativeChatFileLink(chatId: string, pathText: string, fetchImpl: typeof fetch = fetch): Promise<Resolved | string> {
  const reply = await fetchImpl(`/api/chats/${encodeURIComponent(chatId)}/files/resolve?${new URLSearchParams({ path: pathText })}`);
  const body = await readReply(reply);
  if (!reply.ok || !body.ok || typeof body.path !== 'string') return body.error || `Couldn't resolve ${pathText} in this workspace`;
  return { path: body.path, exists: !!body.exists, directory: !!body.directory, inWorkspace: !!body.inWorkspace, readable: !!body.readable };
}

/** One of Orca's actions on it (POST …/files/open): null when it ran, `view-as-text` when the engine left a script for
 *  the viewer (`textInViewer`), else the words for why not. */
export async function openNativeChatFileLink(
  chatId: string,
  target: FileLinkLocation,
  how: Exclude<How, 'viewer'>,
  fetchImpl: typeof fetch = fetch,
  textInViewer = false,
): Promise<string | null | { outcome: 'view-as-text' }> {
  const reply = await fetchImpl(`/api/chats/${encodeURIComponent(chatId)}/files/open`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      path: target.pathText,
      how,
      ...(target.line ? { line: target.line } : {}),
      ...(target.line && target.column ? { column: target.column } : {}),
      ...(textInViewer ? { textInViewer: true } : {}),
    }),
  });
  const body = (await reply.json().catch(() => ({}))) as { ok?: boolean; error?: string; outcome?: string };
  if (reply.ok && body.ok) return body.outcome === 'view-as-text' ? { outcome: 'view-as-text' } : null;
  return body.error || `Couldn't open ${target.pathText}`;
}

type Request = { target: FileLinkLocation; resolved: Resolved; viewer: FileOpener | null; x: number; y: number; anchor: HTMLElement };

/** Run one of a link's ways: the engine's (default app, Finder, Orca), or Fire's viewer beside the chat. */
async function runFileLinkAction(
  chatId: string,
  target: FileLinkLocation,
  resolved: Resolved,
  how: How,
  viewer: FileOpener | null,
  notify: (text: string) => void,
): Promise<void> {
  const inViewer = () => viewer?.({ sessionId: chatId, path: resolved.path, line: target.line, column: target.column });
  if (how === 'viewer') {
    inViewer();
    return;
  }
  const textInViewer = how === 'default' && !!viewer && resolved.readable && !resolved.directory;
  const result = await openNativeChatFileLink(chatId, target, how, fetch, textInViewer).catch((error: unknown) => (error instanceof Error ? error.message : String(error)));
  if (typeof result === 'string') notify(result);
  else if (result?.outcome === 'view-as-text') inViewer();
}

/** A local file link's ways, for any element that is one (a markdown link, a tool run's target): the plain click
 *  (the default app), ⌘-click (Fire's viewer, else Orca), and the right-click's menu, which `menu` draws. */
export function useNativeChatFileLink(target: FileLinkLocation | null) {
  const scope = useContext(NativeChatScopeContext);
  const beside = useContext(FileOpenContext);
  const preview = useContext(NativeChatTextAttachmentOpener);
  const viewerFor = (resolved: Resolved): FileOpener | null =>
    preview && isPicturePath(resolved.path) ? ({ path }) => preview(path) : beside;
  const [request, setRequest] = useState<Request | null>(null);
  const chatId = scope?.sessionId ?? null;
  const notify = (text: string) => scope?.onNotice?.(text);
  /** Where the link points, or null after telling the reader why it can't be acted on. */
  const resolveOrSay = async (): Promise<Resolved | null> => {
    if (!chatId || !target) return null;
    const resolved = await resolveNativeChatFileLink(chatId, target.pathText).catch(() => `Couldn't resolve ${target.pathText} in this workspace`);
    if (typeof resolved === 'string') return (notify(resolved), null);
    if (!resolved.exists) return (notify(`File not found: ${resolved.path}`), null);
    return resolved;
  };
  const onClick = (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const keys = { metaKey: event.metaKey, ctrlKey: event.ctrlKey, shiftKey: event.shiftKey };
    void resolveOrSay().then((resolved) => {
      if (!resolved || !chatId || !target) return;
      const viewer = viewerFor(resolved);
      const how = nativeChatFileLinkClickHow(nativeChatFileLinkRows(resolved, !!viewer), keys);
      void runFileLinkAction(chatId, target, resolved, how, viewer, notify);
    });
  };
  // Right-click (and the keyboard's menu key): Orca's actions, at the pointer.
  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const anchor = event.currentTarget;
    // A keyboard-opened menu has no pointer position; anchor under the link instead (Orca).
    const bounds = anchor.getBoundingClientRect();
    const keyboard = event.clientX === 0 && event.clientY === 0;
    const x = keyboard ? bounds.left : event.clientX;
    const y = keyboard ? bounds.top : event.clientY;
    void resolveOrSay().then((resolved) => {
      if (resolved && target) setRequest({ target, resolved, viewer: viewerFor(resolved), x, y, anchor });
    });
  };
  const menu = request ? (
    <NativeChatLinkActionPopover
      request={request}
      viewer={!!request.viewer}
      onRun={(how) => {
        if (chatId) void runFileLinkAction(chatId, request.target, request.resolved, how, request.viewer, notify);
      }}
      onNotice={notify}
      onClose={() => setRequest(null)}
    />
  ) : null;
  return { onClick, onContextMenu, menu };
}

/** An agent's link to one of its bot's items: opens it in the bot's item view (change 6). No href: it never navigates. */
function BotItemLink({ number, open, children }: { number: number; open: BotItemLinkOpener; children?: ReactNode }) {
  return (
    <a role="link" tabIndex={0} className={`${FIRE_LINK} cursor-pointer`} data-bot-item-link={number}
      onClick={(event) => { event.preventDefault(); event.stopPropagation(); open(number); }}
      onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); open(number); } }}>
      {children}
    </a>
  );
}

export function NativeChatMarkdownLink({ href, children }: { href?: string; children?: ReactNode }) {
  const openItem = useContext(BotItemLinkContext);
  const itemNumber = botItemReferenceNumber(href);
  const target = itemNumber === null ? nativeChatFileLinkTarget(href) : null;
  const link = useNativeChatFileLink(target);
  if (itemNumber !== null) {
    return openItem ? <BotItemLink number={itemNumber} open={openItem}>{children}</BotItemLink> : <>{children}</>;
  }
  if (!target) {
    const route = routeNativeChatHref(href);
    const url = route.kind === 'web' ? route.url : href;
    const external = typeof url === 'string' && /^https?:\/\//i.test(url);
    return external ? <WebLink url={url}>{children}</WebLink> : <a href={url || undefined} className={FIRE_LINK}>{children}</a>;
  }
  return (
    <>
      <a
        href={createNativeChatFileHref(target.pathText)}
        title={target.pathText}
        className={FIRE_LINK}
        data-native-chat-file-link={target.pathText}
        onClick={link.onClick}
        {...FINGER_HOLD}
        onContextMenu={link.onContextMenu}
        onAuxClick={(event) => {
          if (event.button === 1) event.preventDefault(); // a middle click must not open the engine's address either
        }}
      >
        {children}
      </a>
      {link.menu}
    </>
  );
}

/** A web link: the system's browser, and Fire's own beside the chat where there is one (change 8). */
function WebLink({ url, children }: { url: string; children?: ReactNode }) {
  const inFire = useContext(PageOpenContext);
  const scope = useContext(NativeChatScopeContext);
  const [at, setAt] = useState<{ x: number; y: number; anchor: HTMLElement } | null>(null);
  return (
    <>
      <a href={url} target="_blank" rel="noopener noreferrer" className={FIRE_LINK}
        {...(inFire ? {
          onClick: (event: MouseEvent<HTMLElement>) => {
            if (!event.shiftKey || !(event.metaKey || event.ctrlKey)) return;
            event.preventDefault();
            inFire(url);
          },
          ...FINGER_HOLD,
          onContextMenu: (event: MouseEvent<HTMLElement>) => {
            event.preventDefault();
            event.stopPropagation();
            const anchor = event.currentTarget;
            const bounds = anchor.getBoundingClientRect();
            const keyboard = event.clientX === 0 && event.clientY === 0;
            setAt({ x: keyboard ? bounds.left : event.clientX, y: keyboard ? bounds.top : event.clientY, anchor });
          },
        } : {})}>
        {children}
      </a>
      {at && inFire ? <LinkActions at={at} icon={<Globe aria-hidden="true" />} text={url} copyLabel="Copy link" copiedNotice={null} failedNotice="Failed to copy link"
        onNotice={(text) => scope?.onNotice?.(text)} onClose={() => setAt(null)} rows={[
          { label: SYSTEM_BROWSER, external: true, keys: `${clickKey()} Click`, run: () => openLink(url) },
          { label: FIRE_BROWSER, external: false, keys: `⇧${clickKey()} Click`, run: () => inFire(url) },
        ]} /> : null}
    </>
  );
}

function NativeChatLinkActionPopover({
  request,
  viewer,
  onRun,
  onNotice,
  onClose,
}: {
  request: Request;
  viewer: boolean;
  onRun: (how: How) => void;
  onNotice: (text: string) => void;
  onClose: () => void;
}) {
  return <LinkActions at={request} icon={<FileText aria-hidden="true" />} text={request.resolved.path} copyLabel="Copy file path"
    copiedNotice="Copied file path" failedNotice="Failed to copy file path" onNotice={onNotice} onClose={onClose}
    rows={nativeChatFileLinkRows(request.resolved, viewer).map((row) => ({ label: row.label, external: row.external,
      keys: row.shortcut && (row.shortcut === 'click' ? 'Click' : `${clickKey()} Click`), run: () => onRun(row.how) }))} />;
}

function LinkActions({ at: request, icon, text, copyLabel, copiedNotice, failedNotice, rows, onNotice, onClose }: {
  at: { x: number; y: number; anchor: HTMLElement };
  icon: ReactNode;
  text: string;
  copyLabel: string;
  copiedNotice: string | null;
  failedNotice: string;
  rows: readonly { label: string; external?: boolean; keys?: string; run: () => void }[];
  onNotice: (text: string) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const close = useCallback((restore: boolean) => {
    onClose();
    if (restore && request.anchor.isConnected) request.anchor.focus({ preventScroll: true });
  }, [onClose, request.anchor]);

  // Just above the click, kept inside the window (Orca: side top, align start, 6 px off, 8 px from the edges).
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    const edge = 8;
    const left = Math.min(Math.max(edge, request.x), window.innerWidth - box.width - edge);
    const above = request.y - box.height - 6;
    setPlace({ left, top: above >= edge ? above : Math.min(request.y + 6, window.innerHeight - box.height - edge) });
  }, [request.x, request.y]);

  useDismiss(true, (how) => close(how === 'escape'), [ref]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (copiedNotice) onNotice(copiedNotice);
    } catch {
      onNotice(failedNotice);
    }
  };

  // aria-modal: Fire's push-to-talk leaves Space alone while it is open, so a focused row takes it.
  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-label="Link actions"
      className="fm-overlay fm-link-actions"
      data-link-action-popover=""
      style={place ? { left: place.left, top: place.top } : { left: request.x, top: request.y, visibility: 'hidden' }}
    >
      <SurfaceHead icon={icon} title={<span className="fm-link-actions-path" title={text}>{text}</span>} onClose={() => close(true)}>
        <button type="button" className="fm-close fm-link-actions-copy" aria-label={copied ? 'Copied' : copyLabel} title={copied ? 'Copied' : copyLabel} onClick={() => void copy()}>
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        </button>
      </SurfaceHead>
      {rows.map((row) => (
        <button
          key={row.label}
          type="button"
          className="fm-overlay-item fm-link-actions-row"
          onClick={() => {
            close(true);
            row.run();
          }}
        >
          {row.external ? <ArrowSquareOut aria-hidden /> : row.external === false ? <Globe aria-hidden /> : null}
          <span className="fm-overlay-item-name">{row.label}</span>
          {row.keys ? <kbd className="fm-link-actions-keys" data-key-hint="">{row.keys}</kbd> : null}
        </button>
      ))}
    </div>,
    document.body,
  );
}
