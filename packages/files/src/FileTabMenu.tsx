// Ported from stablyai/orca @ ccd4592: src/renderer/src/components/tab-bar/EditorFileTabContextMenu.tsx (a file tab's
// right-click: Close, Close Others, Copy Path, Reveal in Finder)
// MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
// Fire uses its shared menu at the pointer. Bulk close acts on unpinned file tabs in this pane.
// Relative path actions use the viewer's authorized stat result.
import { CornerClose } from '@elmo/ui/SurfaceHead';
import { menuEnd } from '@elmo/ui/signs-edge';
import { useDismiss } from '@elmo/ui/dismiss';
import './files.css';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react';
import { createPortal } from 'react-dom';
import { Copy, FileX, FolderOpen, X } from '@phosphor-icons/react';
import { fileAction, statFile, isFileProblem } from './files-api';

export type FileTabMenuRequest = Readonly<{ tabId: string; sessionId: string; path: string; x: number; y: number }>;

export function FileTabMenu({
  request,
  onClose,
  onCloseTab,
  onCloseOthers,
  tools,
  onNotice,
}: {
  request: FileTabMenuRequest;
  onClose: () => void;
  onCloseTab: (tabId: string) => void;
  onCloseOthers: (tabId: string) => void;
  onNotice?: (text: string) => void;
  tools?: { pinned: boolean; pin: () => void; closeAll: () => void; markdown: () => void;
    preferences: () => void; addPath?: (path: string) => void };
}): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    const edge = 8;
    setPlace({
      left: Math.min(Math.max(edge, request.x), menuEnd(request.y) - box.width - edge),
      top: Math.min(Math.max(edge, request.y), window.innerHeight - box.height - edge),
    });
  }, [request.x, request.y]);
  useDismiss(true, onClose, [ref]);
  const run = useCallback((action: () => void | Promise<void>) => {
    onClose();
    void action();
  }, [onClose]);
  const copyPath = async () => {
    try {
      await navigator.clipboard.writeText(request.path);
      onNotice?.('Copied');
    } catch {
      onNotice?.('Couldn’t copy');
    }
  };
  const [relativePath, setRelativePath] = useState<string | null>(null);
  const hasTools = Boolean(tools);
  useEffect(() => {
    let current = true;
    setRelativePath(null);
    if (hasTools) void statFile(request.sessionId, request.path).then(facts => {
      if (current && !isFileProblem(facts)) setRelativePath(facts.relativePath);
    });
    return () => { current = false; };
  }, [request.sessionId, request.path, hasTools]);
  const relative = async (action: 'copy' | 'add') => {
    if (!relativePath) return;
    if (action === 'add') tools?.addPath?.(relativePath);
    else try { await navigator.clipboard.writeText(relativePath); onNotice?.('Copied'); }
    catch { onNotice?.('Couldn’t copy'); }
  };
  const item = (label: string, action: () => void | Promise<void>, disabled = false) => <button disabled={disabled} type="button" role="menuitem" className="fm-overlay-item" onClick={() => run(action)}>
    <span className="fm-file-tab-menu-gap" aria-hidden/><span className="fm-overlay-item-name">{label}</span>
  </button>;
  const reveal = async () => {
    const failed = await fileAction(request.sessionId, request.path, 'reveal');
    if (failed) onNotice?.(failed);
  };
  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label="File tab"
      aria-modal="true"
      className="fm-overlay fm-overlay--menu fm-file-tab-menu fm-has-corner-close"
      data-file-tab-menu=""
      style={place ? { left: place.left, top: place.top } : { left: request.x, top: request.y, visibility: 'hidden' }}
    >
      <CornerClose onClose={onClose} />
      <button type="button" role="menuitem" className="fm-overlay-item" disabled={tools?.pinned} onClick={() => run(() => onCloseTab(request.tabId))}>
        <FileX aria-hidden />
        <span className="fm-overlay-item-name">Close</span>
      </button>
      <button type="button" role="menuitem" className="fm-overlay-item" onClick={() => run(() => onCloseOthers(request.tabId))}>
        <span className="fm-file-tab-menu-gap" aria-hidden />
        <span className="fm-overlay-item-name">Close others</span>
      </button>
      {tools && item('Close all editor tabs', tools.closeAll)}
      {tools && item(tools.pinned ? 'Unpin tab' : 'Pin tab', tools.pin)}
      {tools && /\.(?:md|mdx|markdown)$/i.test(request.path) && item('Open Markdown preview', tools.markdown)}
      <hr className="fm-overlay-divider" />
      <button type="button" role="menuitem" className="fm-overlay-item" onClick={() => run(copyPath)}>
        <Copy aria-hidden />
        <span className="fm-overlay-item-name">Copy path</span>
      </button>
      {tools && item('Copy relative path', () => relative('copy'), !relativePath)}
      {tools?.addPath && item('Add path to chat', () => relative('add'), !relativePath)}
      {tools && item('Editor settings', tools.preferences)}
      {/* the action goes through the chat or workspace the file belongs to (files-api fileAction) */}
      {request.sessionId ? <button type="button" role="menuitem" className="fm-overlay-item" onClick={() => run(reveal)}>
        <FolderOpen aria-hidden />
        <span className="fm-overlay-item-name">Show in folder</span>
      </button> : null}
    </div>,
    document.body,
  );
}
